"""
experiment_value.py —— 第 3 周（12/24）交付：自对弈 → 价值网络 → 替换手工评估（Q5）

回答的问题
----------
只用规则和自我对弈（不依赖人类棋谱），能不能训练出一个价值网络
替换 mcts.py 里的手工评估函数？替换之后棋力与叶子信号质量有什么变化？

三段式流程
----------
1. 自对弈：当前纯 MCTS 下 N 局棋，记录决策局面与终局净胜目
   （标签从该局面行棋方视角给出，范围 [-1,1]）
2. 训练：小型 CNN 价值网络（MSE），留出 1 整局做测试，
   与手工评估在同一测试局上直接比 MSE / 相关系数
3. 对照：把价值网络接进 rollout 的叶子评估（leaf_eval="value"），
   与手工评估（leaf_eval="heuristic"）做固定模拟次数的胜率对照，
   并测叶子值信噪比 SNR（呼应 Q2/Q8/Q9 的主线）

诚实声明
--------
同一局的多个快照共享同一个终局标签，所以有效独立观测数是**局数**
而非快照数；train/test 按整局划分，避免把同局信息泄漏到测试集。
这是《研究地图》Q9 已经踩过并写明的口径限制，这里不重复犯。

运行：python experiment_value.py
输出：data_parts/_part_value_net.json、logs/value_net_v1.json
"""

from __future__ import annotations

import json
import math
import os
import random
import statistics
import time

from cnn import SmallCNN
from experiment_policy import clopper_pearson_lower
from go_board import BLACK, WHITE, Board
from mcts import MCTSEngine, evaluate, evaluate_for, rollout_board
from pretrain import _snr_from_values
from experiments import BOARD_SIZE, KOMI, ROLLOUT_MAIN, play_game
from run_metadata import build_run_metadata


TRAIN_GAMES = 8
SNAPSHOTS_PER_GAME = 16
SIM_SAMPLE = 40
EPOCHS = 35
LR = 0.015
MATCH_GAMES = 12
SNR_POSITIONS = 24
SNR_ROLLOUTS_PER = 8


def value_eval_fn(net: SmallCNN):
    """把 CNN 包装成 mcts.rollout 需要的 value_fn(board, color) 签名。"""
    def fn(board: Board, color: int) -> float:
        v = net.value(board)
        return v if board.to_play == color else -v
    return fn


# ---------------------------------------------------------------------------
# 1. 自对弈采样（标签 = 终局净胜目，从局面行棋方视角）
# ---------------------------------------------------------------------------


def collect_value_samples(
    games: int = TRAIN_GAMES,
    sims: int = SIM_SAMPLE,
    snapshots_per_game: int = SNAPSHOTS_PER_GAME,
    base_seed: int = 6000,
):
    samples = []
    completed_games = 0
    incomplete_games = 0
    for g in range(games):
        engine = MCTSEngine(simulations=sims, max_rollout_moves=ROLLOUT_MAIN, seed=base_seed + g)
        board = Board(BOARD_SIZE)
        records = []
        termination_reason = None

        for _ in range(200):
            if board.is_terminal():
                termination_reason = "terminal"
                break
            if board.is_exhausted():
                board = board.play(None)
                board = board.play(None)
                termination_reason = "exhausted"
                break
            records.append(board.copy())
            _, root = engine.search(board)
            best = root.most_visited_child(engine.rng)
            action = root.board.rowcol(best.move) if best.move is not None else None
            board = board.play(action)

        if termination_reason is None:
            if board.is_terminal():
                termination_reason = "terminal"
            elif board.is_exhausted():
                board = board.play(None)
                board = board.play(None)
                termination_reason = "exhausted"
            else:
                termination_reason = "move_limit"

        if termination_reason == "move_limit":
            incomplete_games += 1
            print(f"  自对弈第 {g+1}/{games} 局：达到 200 手上限，丢弃未完成终局标签")
            continue

        completed_games += 1
        b, w = board.score(KOMI)
        net_score = (b - w) / (BOARD_SIZE * BOARD_SIZE)
        # 同一局所有快照共享同一个已完成终局的比分标签。
        if len(records) > snapshots_per_game:
            idxs = sorted(set(
                round(i * (len(records) - 1) / (snapshots_per_game - 1))
                for i in range(snapshots_per_game)
            ))
        else:
            idxs = list(range(len(records)))
        for i in idxs:
            rec = records[i]
            label = net_score if rec.to_play == BLACK else -net_score
            samples.append((rec, max(-1.0, min(1.0, label)), g))
        print(f"  自对弈第 {g+1}/{games} 局：完成（{termination_reason}），{len(records)} 手，取 {len(idxs)} 个快照")

    return samples, {
        "requested_games": games,
        "completed_games": completed_games,
        "incomplete_games": incomplete_games,
    }


# ---------------------------------------------------------------------------
# 2. 训练价值网络 + 留出局对照手工评估
# ---------------------------------------------------------------------------


def _corr(xs: list[float], ys: list[float]) -> float:
    mx, my = statistics.fmean(xs), statistics.fmean(ys)
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    return num / (dx * dy) if dx > 1e-12 and dy > 1e-12 else 0.0


def train_value(samples, epochs: int = EPOCHS, lr: float = LR, test_game: int | None = None, seed: int = 42):
    net = SmallCNN("value", seed=seed)
    net.opt.lr = lr
    test_game = test_game if test_game is not None else max(s[2] for s in samples)
    train = [s for s in samples if s[2] != test_game]
    test = [s for s in samples if s[2] == test_game]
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

    # 留出局：直接和手工评估比
    y = [t for _, t, _ in test]
    v_pred = [net.value(b) for b, _, _ in test]
    h_pred = [evaluate(b) for b, _, _ in test]
    mse = lambda pred: sum((p - t) ** 2 for p, t in zip(pred, y)) / max(1, len(y))
    metrics = {
        "test_games": 1,
        "test_positions": len(test),
        "label_mean": statistics.fmean(y),
        "label_sd": statistics.pstdev(y),
        "value_net_mse": mse(v_pred),
        "hand_eval_mse": mse(h_pred),
        "value_net_corr": _corr(v_pred, y),
        "hand_eval_corr": _corr(h_pred, y),
    }
    return net, losses, metrics


# ---------------------------------------------------------------------------
# 3. 胜率对照：价值网络评估 vs 手工评估
# ---------------------------------------------------------------------------


def play_match(net: SmallCNN, games: int = MATCH_GAMES, sims: int = SIM_SAMPLE, base_seed: int = 7000):
    """价值网络评估 vs 手工评估；复用统一对局终局与截断判定。"""
    vf = value_eval_fn(net)
    details = []
    net_wins = 0
    completed_games = 0

    for g in range(games):
        net_is_black = (g % 2 == 0)
        mk = {
            BLACK: MCTSEngine(
                simulations=sims, max_rollout_moves=ROLLOUT_MAIN, seed=base_seed + g * 2,
                leaf_eval="value" if net_is_black else "heuristic",
                value_fn=vf,
            ),
            WHITE: MCTSEngine(
                simulations=sims, max_rollout_moves=ROLLOUT_MAIN, seed=base_seed + g * 2 + 1,
                leaf_eval="value" if not net_is_black else "heuristic",
                value_fn=vf,
            ),
        }
        result = play_game(mk[BLACK], mk[WHITE], size=BOARD_SIZE, komi=KOMI)
        winner = result.winner
        net_win = result.completed and winner == ("black" if net_is_black else "white")
        if result.completed:
            completed_games += 1
            net_wins += int(net_win)
        details.append({
            "game": g + 1,
            "value_net_color": "black" if net_is_black else "white",
            "winner": winner,
            "value_net_win": net_win,
            "black_score": result.black_score,
            "white_score": result.white_score,
            "moves": result.moves,
            "seconds": round(result.seconds, 2),
            "completed": result.completed,
            "termination_reason": result.termination_reason,
        })
        status = "未完成" if not result.completed else ("胜" if net_win else "负")
        print(f"  对局 {g+1}/{games}: 价值网({'黑' if net_is_black else '白'}) {status} "
              f"黑{result.black_score:.1f}:白{result.white_score:.1f} {result.moves}手 {result.seconds:.2f}s")

    win_rate = net_wins / completed_games if completed_games else 0.0
    return {
        "simulations": sims,
        "games": games,
        "completed_games": completed_games,
        "incomplete_games": games - completed_games,
        "value_net_wins": net_wins,
        "win_rate": win_rate,
        "ci95_lower": clopper_pearson_lower(net_wins, completed_games),
        "detail": details,
    }


# ---------------------------------------------------------------------------
# 4. 叶子值信噪比：网络评估是否扛得住随机扰动
# ---------------------------------------------------------------------------


def measure_leaf_snr(net: SmallCNN, positions: int = SNR_POSITIONS, rollouts_per: int = SNR_ROLLOUTS_PER):
    rng = random.Random(8888)
    boards = []
    for _ in range(positions):
        b = Board(BOARD_SIZE)
        for _ in range(rng.randint(8, 30)):
            b = b.play(rng.choice(b.legal_moves()))
        boards.append(b)

    vf = value_eval_fn(net)
    out = {}
    for rollout_len in (30, 120):
        r = random.Random(555)
        hand_pos, net_pos = [], []
        for board in boards:
            hv, nv = [], []
            for _ in range(rollouts_per):
                final_board, color_at_start = rollout_board(board, r, rollout_len)
                hv.append(evaluate_for(final_board, color_at_start))
                nv.append(vf(final_board, color_at_start))
            hand_pos.append({"values": hv})
            net_pos.append({"values": nv})
        h_snr = _snr_from_values(hand_pos)
        n_snr = _snr_from_values(net_pos)
        out[f"rollout_{rollout_len}"] = {
            "hand_snr": h_snr["snr"],
            "value_net_snr": n_snr["snr"],
            "hand_sigma_mu": h_snr["sigma_mu"],
            "hand_sigma_within": h_snr["sigma_within"],
            "value_net_sigma_mu": n_snr["sigma_mu"],
            "value_net_sigma_within": n_snr["sigma_within"],
        }
        print(f"  SNR rollout={rollout_len}: 手工 {h_snr['snr']:.3f} vs 价值网 {n_snr['snr']:.3f}")
    return {"positions": positions, "rollouts_per": rollouts_per, "points": out}


def main():
    t0 = time.perf_counter()
    print("=== 第 3 周（12/24）Q5：自对弈 → 价值网络 → 替换手工评估 ===")
    print("1) 自对弈采样（标签 = 终局净胜目）")
    samples, sampling = collect_value_samples()
    if len({sample[2] for sample in samples}) < 2:
        raise RuntimeError("完成的自对弈局数不足 2，无法进行整局留出训练/测试")
    print("2) 训练 CNN 价值网络（留出 1 整局，与手工评估直接对比）")
    net, losses, holdout = train_value(samples)
    print(f"  留出局：{holdout}")
    print("3) 胜率对照：价值网络评估 vs 手工评估")
    match = play_match(net)
    print("4) 叶子值信噪比 SNR（rollout 30 / 120）")
    snr = measure_leaf_snr(net)

    result = {
        "config": {
            "board_size": BOARD_SIZE,
            "komi": KOMI,
            "rollout": ROLLOUT_MAIN,
            "c_puct": 1.5,
            "simulations": SIM_SAMPLE,
            "train_games": TRAIN_GAMES,
            "snapshots_per_game": SNAPSHOTS_PER_GAME,
            "self_play_sampling": sampling,
            "epochs": EPOCHS,
            "lr": LR,
            "cnn": "3x9x9 -> conv3x3(8,tanh) -> 1x1(1) -> global-avg -> tanh",
            "label": "终局净胜目归一化到 [-1,1]，从局面行棋方视角；同局快照共享标签",
            "seed_manifest": {
                "self_play_base_seed": 6000,
                "training_and_shuffle_seed": 42,
                "match_base_seed": 7000,
                "snr_position_seed": 8888,
                "snr_rollout_seed": 555,
            },
        },
        "run_metadata": build_run_metadata(
            seed_manifest={
                "self_play_base_seed": 6000,
                "training_and_shuffle_seed": 42,
                "match_base_seed": 7000,
                "snr_position_seed": 8888,
                "snr_rollout_seed": 555,
            },
            parameters={
                "train_games": TRAIN_GAMES,
                "snapshots_per_game": SNAPSHOTS_PER_GAME,
                "match_games": MATCH_GAMES,
                "snr_positions": SNR_POSITIONS,
                "snr_rollouts_per_position": SNR_ROLLOUTS_PER,
                "epochs": EPOCHS,
                "learning_rate": LR,
            },
        ),
        "train": {
            "samples": len(samples),
            "independent_games": len({sample[2] for sample in samples}) - 1,
            "initial_loss": losses[0],
            "final_loss": losses[-1],
            "holdout": holdout,
        },
        "match": match,
        "snr": snr,
        "elapsed": round(time.perf_counter() - t0, 1),
    }
    os.makedirs("data_parts", exist_ok=True)
    os.makedirs("logs", exist_ok=True)
    with open("data_parts/_part_value_net.json", "w", encoding="utf-8") as f:
        json.dump({"value_net": result}, f, ensure_ascii=False, indent=2)
    with open("logs/value_net_v1.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(f"\n完成，用时 {result['elapsed']}s：价值网胜率 {match['win_rate']:.1%} "
          f"(CI95 下限 {match['ci95_lower']:.1%})，已写入 data_parts/_part_value_net.json")


if __name__ == "__main__":
    main()
