"""
experiment_policy.py —— 第 2 周（12/17）交付：CNN 策略网络接入 PUCT 先验（Q4）

回答的问题
----------
在 PUCT 公式 score(a) = Q(a) + c_puct * P(a) * sqrt(N) / (1 + N(a)) 里，
把均匀先验 P(a)=1/n 换成小型 CNN 策略网络输出的非均匀先验，
**相同模拟次数下能带来多少胜率与搜索效率增益？**

三段式流程
----------
1. 采样：用当前纯 MCTS 自对弈，把每个决策局面的根节点访问分布
   π(a) = visits(a) / total_visits 当作策略标签（AlphaGo 的做法，
   标签来自搜索本身，不需要人类棋谱）
2. 训练：小型 CNN 拟合 π，交叉熵损失；训练/测试按**整局**划分，
   避免同局快照共享信息造成虚高（见《研究地图》坑 12 的教训）
3. 对照：CNN 先验 MCTS vs 均匀先验 MCTS，固定模拟次数、黑白各半，
   同时测「搜索效率」——与高算力参考分布的 top1 命中率

口径与 mcts.py 主实验一致：9 路、komi 7.5、rollout 30、c_puct 1.5、
区域法计分、空点 <= 2 双方各停一手。

运行：python experiment_policy.py
输出：data_parts/_part_policy_prior.json（网站数据分片）
      logs/policy_prior_v1.json（原始日志）
"""

from __future__ import annotations

import json
import math
import os
import random
import time

from cnn import SmallCNN
from go_board import BLACK, WHITE, Board
from mcts import MCTSEngine
from experiments import BOARD_SIZE, KOMI, ROLLOUT_MAIN, play_game
from run_metadata import build_run_metadata


# ---------------------------------------------------------------------------
# 实验口径（固定，写进报告）
# ---------------------------------------------------------------------------
TRAIN_GAMES = 12         # 自对弈采样局数（独立局数决定泛化能力）
SNAPSHOTS_PER_GAME = 24  # 每局均匀取多少个决策快照
SIM_LABEL = 80           # 生成策略标签用的模拟次数（比对照算力高，标签更集中）
SIM_SAMPLE = 40          # 胜率对照用的模拟次数
EPOCHS = 60
LR = 0.02
HOLDOUT_GAMES = 2        # 留出 2 整局做测试
MATCH_GAMES = 12         # 胜率对照局数（黑白各半）
EFFICIENCY_POSITIONS = 8
REF_SIMS = 200           # 搜索效率参考分布的算力


def clopper_pearson_lower(wins: int, n: int, alpha: float = 0.05) -> float:
    """胜率的 Clopper-Pearson 双侧 95% 置信区间下限（直接二项求和，零依赖）。"""
    if wins == 0 or n == 0:
        return 0.0

    def tail(p: float) -> float:
        return sum(
            math.comb(n, k) * (p ** k) * ((1.0 - p) ** (n - k))
            for k in range(wins, n + 1)
        )

    lo, hi = 0.0, 1.0
    for _ in range(60):
        mid = (lo + hi) / 2.0
        if tail(mid) > alpha / 2.0:
            hi = mid
        else:
            lo = mid
    return lo



def _apply_project_stop(board: Board) -> tuple[Board, str | None]:
    """Apply the same terminal / near-full stop protocol used by play_game()."""
    if board.is_terminal():
        return board, "terminal"
    if board.is_exhausted():
        return board.play(None).play(None), "exhausted"
    return board, None


def policy_target_from_visits(
    visits: dict[int | None, int],
    board_size: int = BOARD_SIZE,
) -> list[float] | None:
    """将根节点访问次数转换为 81 点策略标签；pass 不属于 CNN 的 81 点输出。"""
    non_pass_total = sum(count for move, count in visits.items() if move is not None)
    if non_pass_total <= 0:
        return None
    target = [0.0] * (board_size * board_size)
    for move, count in visits.items():
        if move is not None and count > 0:
            if not 0 <= move < board_size * board_size:
                raise ValueError(f"非法棋盘索引: {move}")
            target[move] = count / non_pass_total
    return target


# ---------------------------------------------------------------------------
# 1. 自对弈采样（标签 = MCTS 根节点访问分布）
# ---------------------------------------------------------------------------


def collect_policy_samples(
    games: int = TRAIN_GAMES,
    sims: int = SIM_LABEL,
    snapshots_per_game: int = SNAPSHOTS_PER_GAME,
    base_seed: int = 3000,
):
    """
    返回 [(board, target_81, game_id), ...]。

    target 是合法着法上的访问分布；不合法点恒为 0。
    每局用不同种子，且训练/测试按 game_id 划分（整局不重叠）。
    """
    samples = []
    completed_games = 0
    incomplete_games = 0
    termination_counts = {"terminal": 0, "exhausted": 0, "move_limit": 0}
    for g in range(games):
        engine = MCTSEngine(simulations=sims, max_rollout_moves=ROLLOUT_MAIN, seed=base_seed + g)
        board = Board(BOARD_SIZE)
        records = []
        termination_reason = None

        for step in range(200):
            board, stop_reason = _apply_project_stop(board)
            if stop_reason:
                termination_reason = stop_reason
                break
            _, root = engine.search(board)
            visits = {m: c.visits for m, c in root.children.items()}
            target = policy_target_from_visits(visits)
            # 只记录至少有一个被访问的落点；pass 不在 81 点 CNN 输出中，
            # 因此必须从分母中排除，保证策略标签在棋盘落点上归一化为 1。
            if target is not None:
                records.append((board.copy(), target))
            # 复用同一次搜索的选子结果，避免重复搜索（保证标签与落子一致）
            best = root.most_visited_child(engine.rng)
            action = root.board.rowcol(best.move) if best.move is not None else None
            board = board.play(action)

        if termination_reason is None:
            board, stop_reason = _apply_project_stop(board)
            termination_reason = stop_reason or "move_limit"
        termination_counts[termination_reason] += 1
        if termination_reason == "move_limit":
            incomplete_games += 1
        else:
            completed_games += 1

        # 均匀取快照：避免相邻步高度相关
        if len(records) > snapshots_per_game:
            idxs = [round(i * (len(records) - 1) / (snapshots_per_game - 1)) for i in range(snapshots_per_game)]
            idxs = sorted(set(idxs))
        else:
            idxs = list(range(len(records)))
        for i in idxs:
            samples.append((records[i][0], records[i][1], g))
        print(f"  采样第 {g+1}/{games} 局：{len(records)} 步，取 {len(idxs)} 个快照，终止={termination_reason}")
    print(f"  自对弈终止统计：完成 {completed_games}/{games}，未完成 {incomplete_games}，原因={termination_counts}")
    return samples, {
        "requested_games": games,
        "completed_games": completed_games,
        "incomplete_games": incomplete_games,
        "termination_counts": termination_counts,
    }


# ---------------------------------------------------------------------------
# 2. 训练小型 CNN 策略网络
# ---------------------------------------------------------------------------


def train_policy(
    samples,
    epochs: int = EPOCHS,
    lr: float = LR,
    test_games: int = HOLDOUT_GAMES,
    seed: int = 42,
):
    """返回 (net, train_losses, test_metrics)；按整局留出测试集。"""
    net = SmallCNN("policy", seed=seed)
    net.opt.lr = lr
    holdout_ids = set(range(max(s[2] for s in samples) + 1 - test_games, max(s[2] for s in samples) + 1))
    train = [s for s in samples if s[2] not in holdout_ids]
    test = [s for s in samples if s[2] in holdout_ids]
    rng = random.Random(seed)

    losses = []
    for ep in range(epochs):
        rng.shuffle(train)
        ep_loss = 0.0
        for board, target, _ in train:
            ep_loss += net.train_step(board, target)
        losses.append(ep_loss / max(1, len(train)))
        if (ep + 1) % 10 == 0:
            print(f"  epoch {ep+1}/{epochs}: train_loss={losses[-1]:.4f}")

    # 留出局评估：top1 命中与交叉熵
    top1 = ce = uniform_ce = 0.0
    for board, target, _ in test:
        moves = board.legal_move_indices()
        n_legal = max(1, len([m for m in moves if m is not None]))
        priors = net.legal_priors(board, moves)
        best = max(priors, key=priors.get)
        tbest = max(range(81), key=lambda i: target[i])
        top1 += 1.0 if best == tbest else 0.0
        # Full soft-target cross entropy: -sum_i target_i * log(prior_i).
        # The previous argmax-only calculation was not cross entropy.
        ce -= sum(
            target[i] * math.log(max(priors.get(i, 1e-12), 1e-12))
            for i in range(len(target))
            if target[i] > 0
        )
        uniform_ce += math.log(n_legal)
    metrics = {
        "test_games": test_games,
        "test_positions": len(test),
        "uniform_baseline_ce": uniform_ce / max(1, len(test)),
        "holdout_top1_agreement": top1 / max(1, len(test)),
        "holdout_cross_entropy": ce / max(1, len(test)),
    }
    return net, losses, metrics


# ---------------------------------------------------------------------------
# 3. 对照：胜率 + 搜索效率
# ---------------------------------------------------------------------------


def play_match(
    net: SmallCNN,
    games: int = MATCH_GAMES,
    sims: int = SIM_SAMPLE,
    base_seed: int = 4000,
):
    """CNN 先验 vs 均匀先验；复用统一对局终局与截断判定。"""
    prior_fn = lambda board, moves: net.legal_priors(board, moves)
    details = []
    cnn_wins = 0
    completed_games = 0

    for g in range(games):
        cnn_is_black = (g % 2 == 0)
        mk_engines = {
            BLACK: MCTSEngine(simulations=sims, max_rollout_moves=ROLLOUT_MAIN, seed=base_seed + g * 2,
                              prior_fn=prior_fn if cnn_is_black else None),
            WHITE: MCTSEngine(simulations=sims, max_rollout_moves=ROLLOUT_MAIN, seed=base_seed + g * 2 + 1,
                              prior_fn=prior_fn if not cnn_is_black else None),
        }
        result = play_game(mk_engines[BLACK], mk_engines[WHITE], size=BOARD_SIZE, komi=KOMI)
        winner = result.winner
        cnn_win = result.completed and winner == ("black" if cnn_is_black else "white")
        if result.completed:
            completed_games += 1
            cnn_wins += int(cnn_win)
        details.append({
            "game": g + 1,
            "cnn_color": "black" if cnn_is_black else "white",
            "winner": winner,
            "cnn_win": cnn_win,
            "black_score": result.black_score,
            "white_score": result.white_score,
            "moves": result.moves,
            "seconds": round(result.seconds, 2),
            "completed": result.completed,
            "termination_reason": result.termination_reason,
        })
        status = "未完成" if not result.completed else ("胜" if cnn_win else "负")
        print(f"  对局 {g+1}/{games}: CNN({'黑' if cnn_is_black else '白'}) {status} "
              f"黑{result.black_score:.1f}:白{result.white_score:.1f} {result.moves}手 {result.seconds:.2f}s")

    win_rate = cnn_wins / completed_games if completed_games else 0.0
    return {
        "simulations": sims,
        "games": games,
        "completed_games": completed_games,
        "incomplete_games": games - completed_games,
        "cnn_wins": cnn_wins,
        "win_rate": win_rate,
        "ci95_lower": clopper_pearson_lower(cnn_wins, completed_games),
        "detail": details,
    }


def measure_search_efficiency(
    net: SmallCNN,
    positions: int = EFFICIENCY_POSITIONS,
    sims: int = SIM_SAMPLE,
    ref_sims: int = REF_SIMS,
    base_seed: int = 5000,
):
    """
    在独立生成的局面上，比较两组 40 模拟的分布与「200 模拟均匀先验参考分布」
    的一致程度。指标：top1 命中率、L1 距离、有效分支数（熵的 exp）。
    """
    prior_fn = lambda board, moves: net.legal_priors(board, moves)
    boards = []
    rng = random.Random(base_seed)
    for p in range(positions):
        b = Board(BOARD_SIZE)
        for _ in range(rng.randint(8, 30)):
            b = b.play(rng.choice(b.legal_moves()))
        boards.append(b)

    def dist(engine, board):
        _, root = engine.search(board)
        total = sum(c.visits for c in root.children.values()) or 1
        return {m: c.visits / total for m, c in root.children.items()}

    top1 = {"uniform": 0, "cnn": 0}
    l1 = {"uniform": 0.0, "cnn": 0.0}
    eff = {"uniform": 0.0, "cnn": 0.0}

    for p, board in enumerate(boards):
        ref = dist(MCTSEngine(simulations=ref_sims, max_rollout_moves=ROLLOUT_MAIN, seed=9000 + p), board)
        ref_top = max(ref, key=ref.get)
        for label, pf in (("uniform", None), ("cnn", prior_fn)):
            d = dist(MCTSEngine(simulations=sims, max_rollout_moves=ROLLOUT_MAIN,
                                seed=base_seed + p, prior_fn=pf), board)
            top1[label] += 1 if max(d, key=d.get) == ref_top else 0
            l1[label] += sum(abs(d.get(m, 0.0) - ref.get(m, 0.0)) for m in set(d) | set(ref)) / 2.0
            eff[label] += math.exp(-sum(v * math.log(v) for v in d.values() if v > 0))
        print(f"  效率诊断 {p+1}/{positions}")

    return {
        "positions": positions,
        "simulations": sims,
        "ref_simulations": ref_sims,
        "ref_top1_match_rate": {
            "uniform": top1["uniform"] / positions,
            "cnn_prior": top1["cnn"] / positions,
        },
        "l1_distance_to_ref": {
            "uniform": l1["uniform"] / positions,
            "cnn_prior": l1["cnn"] / positions,
        },
        "effective_branches": {
            "uniform": eff["uniform"] / positions,
            "cnn_prior": eff["cnn"] / positions,
        },
    }


def main():
    t0 = time.perf_counter()
    print("=== 第 2 周（12/17）Q4：CNN 策略网络先验 ===")
    print("1) 自对弈采样（标签 = MCTS 访问分布）")
    samples, self_play_stats = collect_policy_samples()
    print("2) 训练 CNN 策略网络（留出 2 整局做测试）")
    net, losses, holdout = train_policy(samples)
    print(f"  留出局：{holdout}")
    print("3) 胜率对照：CNN 先验 vs 均匀先验")
    match = play_match(net)
    print("4) 搜索效率诊断：与 200 模拟参考分布的吻合度")
    efficiency = measure_search_efficiency(net)

    result = {
        "config": {
            "board_size": BOARD_SIZE,
            "komi": KOMI,
            "rollout": ROLLOUT_MAIN,
            "c_puct": 1.5,
            "simulations": SIM_SAMPLE,
            "label_simulations": SIM_LABEL,
            "holdout_games": HOLDOUT_GAMES,
            "train_games": TRAIN_GAMES,
            "snapshots_per_game": SNAPSHOTS_PER_GAME,
            "epochs": EPOCHS,
            "lr": LR,
            "cnn": "3x9x9 -> conv3x3(8,tanh) -> 1x1(1) -> masked softmax",
            "pass_prior_discount": 0.05,
            "policy_target": "non-pass visits normalized over 81 board points; pass excluded",
            "seed_manifest": {
                "self_play_base_seed": 3000,
                "training_and_shuffle_seed": 42,
                "match_base_seed": 4000,
                "efficiency_base_seed": 5000,
                "reference_base_seed": 9000,
            },
        },
        "run_metadata": build_run_metadata(
            seed_manifest={
                "self_play_base_seed": 3000,
                "training_and_shuffle_seed": 42,
                "match_base_seed": 4000,
                "efficiency_base_seed": 5000,
                "reference_base_seed": 9000,
            },
            parameters={
                "train_games": TRAIN_GAMES,
                "snapshots_per_game": SNAPSHOTS_PER_GAME,
                "label_simulations": SIM_LABEL,
                "match_games": MATCH_GAMES,
                "epochs": EPOCHS,
                "learning_rate": LR,
            },
        ),
        "train": {
            "self_play": self_play_stats,
            "samples": len(samples),
            "initial_loss": losses[0],
            "final_loss": losses[-1],
            "holdout": holdout,
        },
        "match": match,
        "efficiency": efficiency,
        "elapsed": round(time.perf_counter() - t0, 1),
    }
    os.makedirs("data_parts", exist_ok=True)
    os.makedirs("logs", exist_ok=True)
    with open("data_parts/_part_policy_prior.json", "w", encoding="utf-8") as f:
        json.dump({"policy_prior": result}, f, ensure_ascii=False, indent=2)
    with open("logs/policy_prior_v1.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(f"\n完成，用时 {result['elapsed']}s：CNN 先验胜率 {match['win_rate']:.1%} "
          f"(CI95 下限 {match['ci95_lower']:.1%})，已写入 data_parts/_part_policy_prior.json")


if __name__ == "__main__":
    main()
