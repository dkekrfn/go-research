"""
experiments.py —— 实验脚本：验证 MCTS 的算力如何转化为棋力

这个脚本产出网站的实验数据（写到 site/data.json）。它回答五个问题：

  Q1  MCTS 能战胜随机对手吗？                     -> 胜率（随机基线）
  Q2  MCTS 能战胜"单步贪心"对手吗？              -> 胜率（贪心基线，主实验）
  Q3  搜索次数增加，胜率会不会上升？              -> 算力-胜率曲线
  Q4  搜索树把算力集中在了哪些分支上？            -> 访问次数分布（网站可视化）
  Q5  叶子评估策略 vs rollout 长度               -> 关键对照实验

运行：python experiments.py
"""

from __future__ import annotations

import json
import os
import random
import time
from dataclasses import dataclass, field

from go_board import BLACK, WHITE, Board
from mcts import (
    MCTSEngine,
    RandomEngine,
    evaluate_for,
    rollout_board,
    score_terminal,
)
from run_metadata import build_run_metadata

# ---------------------------------------------------------------------------
# 实验口径（所有实验共用，必须固定并在报告中写明）
# ---------------------------------------------------------------------------
BOARD_SIZE = 9
KOMI = 7.5

# 主实验用的 rollout 长度。
# 依据：exp_rollout.py 的对照实验显示 rollout ∈ {30, 60, 120} 的胜率相同，
# 但耗时差 2.6 倍（62.6s / 101.9s / 161.4s，各 2 局 200 次模拟）。
# rollout 只在"叶子评估用启发式"时起随机化作用，短一点不影响棋力。
ROLLOUT_MAIN = 30

# 叶子评估对照实验必须用长 rollout：
# 只有 rollout 足够长，随机走子才能走到终局，"终局计分"这个叶子值才有意义；
# 否则它会退化成启发式评估，两种策略就无从对比了。
ROLLOUT_LONG = 120


@dataclass
class GameResult:
    """一局对局的结果记录；达到步数上限的局不视为有效胜负样本。"""

    black_engine: str
    white_engine: str
    winner: str          # 'black' / 'white' / 'draw' / 'incomplete'
    black_score: float
    white_score: float
    moves: int
    seconds: float
    completed: bool
    termination_reason: str
    move_log: list = field(default_factory=list)


def play_game(
    black_engine,
    white_engine,
    size: int = BOARD_SIZE,
    komi: float = KOMI,
    max_moves: int = 200,
    verbose: bool = False,
) -> GameResult:
    """
    下一局棋，返回结果。

    协议（评估口径，必须固定并在报告里写明）：
      - 棋盘：9x9
      - 贴目：komi = 7.5（白方）
      - 对局停止：双方连续 pass；或触发项目近满盘条件（空点数 <= 2，自动补双方 pass）
      - 计分：区域法，不做死活判定
      - 每手无时间限制，按引擎自己的设定模拟次数
      - 达到 max_moves 仍未终局时标记为 incomplete，不将当前盘面比分当作胜负
    """
    board = Board(size)
    t0 = time.perf_counter()
    move_log = []

    termination_reason = None
    for _ in range(max_moves):
        if board.is_terminal():
            termination_reason = "terminal"
            break

        # 停手规则（必须固定并写进评估口径）：
        # 双方都不愿意 pass 时棋局会一直拖下去，因此规定：
        # 项目近满盘提前停止条件：空点数 <= 2 时自动补双方各一次 pass。
        # 这是为限制对局长度设定的实验代理，不等价于标准围棋的“无合法着法”。
        # 判定走 Board.is_exhausted()，与训练采样、JS 端 go.js 共用同一口径。
        if board.is_exhausted():
            board = board.play(None)
            board = board.play(None)  # 双方各停一手 -> 终局
            termination_reason = "exhausted"
            break

        engine = black_engine if board.to_play == BLACK else white_engine
        action, _ = engine.search(board)

        if action is not None:
            # 引擎返回的是 (row, col)，合法性由引擎内部保证，这里再校验一次
            r, c = action
            if not board.is_legal(board.idx(r, c)):
                raise ValueError(f"引擎返回非法着法: {action}")
        board = board.play(action)
        move_log.append(action)

        if verbose:
            print(f"  第{board.move_number}手 {action}")
            print(board.to_ascii())
            print()

    if termination_reason is None:
        if board.is_terminal():
            termination_reason = "terminal"
        elif board.is_exhausted():
            board = board.play(None)
            board = board.play(None)
            termination_reason = "exhausted"
        else:
            termination_reason = "move_limit"
    completed = termination_reason in ("terminal", "exhausted")

    elapsed = time.perf_counter() - t0
    black_score, white_score = board.score(komi)
    if not completed:
        winner = "incomplete"
    elif black_score > white_score:
        winner = "black"
    elif white_score > black_score:
        winner = "white"
    else:
        winner = "draw"

    return GameResult(
        black_engine=black_engine.__class__.__name__ + str(getattr(black_engine, "simulations", "")),
        white_engine=white_engine.__class__.__name__ + str(getattr(white_engine, "simulations", "")),
        winner=winner,
        black_score=black_score,
        white_score=white_score,
        moves=board.move_number,
        seconds=elapsed,
        move_log=move_log,
        completed=completed,
        termination_reason=termination_reason,
    )


class GreedyEngine:
    """
    贪心引擎：只用一步评估函数挑最好的一手，不做任何搜索。

    作用：给 MCTS 一个"像样但不强的"对手。
    如果只跟纯随机对手比，MCTS 的胜率会饱和到 100%，
    就算力-强度关系就测不出来了。有了贪心基线，曲线才有区分度。
    """

    def __init__(self, seed: int | None = None, temperature: float = 0.0):
        """
        temperature > 0 时在候选着法中随机取样（软化贪心），避免过于确定。
        """
        self.rng = random.Random(seed)
        self.temperature = temperature
        self.last_search_stats: dict = {}

    def search(self, board: Board):
        from mcts import evaluate_for

        moves = board.legal_move_indices()
        real = [m for m in moves if m is not None]
        if not real:
            return None, None

        if self.temperature <= 0:
            # 纯贪心：选评估值最高的一手
            best = max(real, key=lambda m: evaluate_for(board.play(board.rowcol(m)), board.to_play))
            return board.rowcol(best), None

        # 软化贪心：按评估值加权随机取样
        values = [evaluate_for(board.play(board.rowcol(m)), board.to_play) for m in real]
        shifted = [v - min(values) + 1e-6 for v in values]
        total = sum(shifted)
        r = self.rng.random() * total
        acc = 0.0
        for m, w in zip(real, shifted):
            acc += w
            if acc >= r:
                return board.rowcol(m), None
        return board.rowcol(real[-1]), None


def _make_opponent(kind: str, seed: int):
    if kind == "random":
        return RandomEngine(seed=seed)
    return GreedyEngine(seed=seed)


def experiment_win_rate(
    simulations: int = 200,
    games: int = 8,
    size: int = BOARD_SIZE,
    seed: int = 2026,
    opponent: str = "greedy",
    rollout: int = ROLLOUT_MAIN,
) -> dict:
    """
    Q1/Q2: MCTS vs 基线对手 —— 胜率实验。

    关键设计：
      1. 交换先后手。黑先 MCTS 与黑先基线各占一半，消除贴目带来的系统偏差。
      2. 基线可选：'random'（纯随机）或 'greedy'（贪心）。
         纯随机太弱，MCTS 胜率会饱和到 100%，测不出算力差异；
         所以主实验用贪心基线，随机基线作为补充对照。
    """
    print(f"\n=== 胜率：MCTS({simulations}次模拟, rollout={rollout}) vs {opponent}，{games} 局 ===")
    results = []
    mcts_wins = 0
    total = 0

    for g in range(games):
        # 交替让 MCTS 先手 / 后手，抵消贴目带来的偏差
        mcts_is_black = (g % 2 == 0)
        mcts = MCTSEngine(simulations=simulations, seed=seed + g, max_rollout_moves=rollout)
        base = _make_opponent(opponent, seed + 1000 + g)
        black, white = (mcts, base) if mcts_is_black else (base, mcts)

        res = play_game(black, white, size=size)
        # 注意：res.winner 是 'black'/'white' 字符串，引擎方颜色也要转成字符串再比
        mcts_won = res.winner == ("black" if mcts_is_black else "white")
        if res.completed:
            total += 1
            mcts_wins += 1 if mcts_won else 0

        print(
            f"  局{g+1}: MCTS执{'黑' if mcts_is_black else '白'} "
            f"-> {res.winner if res.completed else '未完成'} "
            f"({res.black_score:.1f} : {res.white_score:.1f}), "
            f"{res.moves}手, {res.seconds:.1f}秒"
        )
        results.append({
            "game": g + 1,
            "mcts_color": "black" if mcts_is_black else "white",
            "winner": res.winner,
            "black_score": res.black_score,
            "white_score": res.white_score,
            "moves": res.moves,
            "seconds": round(res.seconds, 2),
            "completed": res.completed,
            "termination_reason": res.termination_reason,
        })

    win_rate = mcts_wins / total if total else 0.0
    print(f"  >>> MCTS 胜率: {mcts_wins}/{total} = {win_rate:.1%}")

    return {
        "simulations": simulations,
        "games": games,
        "completed_games": total,
        "incomplete_games": games - total,
        "opponent": opponent,
        "rollout": rollout,
        "mcts_wins": mcts_wins,
        "win_rate": win_rate,
        "detail": results,
    }


def experiment_scaling(
    sim_counts: list[int] | None = None,
    games: int = 2,
    size: int = BOARD_SIZE,
    seed: int = 77,
    opponent: str = "greedy",
    rollout: int = ROLLOUT_MAIN,
) -> dict:
    """
    Q3: 搜索次数越多，胜率越高吗？

    这是 MCTS 的"算力-强度"关系曲线，是 AlphaGo 那篇论文里
    "更多计算带来更强棋力"这一核心主张的最小复现版本。

    基线用贪心引擎：纯随机太弱，胜率会饱和，算力差异测不出来。
    """
    if sim_counts is None:
        sim_counts = [40, 100, 200]

    print(f"\n=== 算力-胜率曲线（基线={opponent}，每档 {games} 局）===")
    rows = []

    for sims in sim_counts:
        wins = 0
        completed_games = 0
        for g in range(games):
            mcts_is_black = (g % 2 == 0)
            mcts = MCTSEngine(
                simulations=sims, seed=seed + g * 31 + sims, max_rollout_moves=rollout
            )
            base = _make_opponent(opponent, seed + 500 + g)
            black, white = (mcts, base) if mcts_is_black else (base, mcts)
            res = play_game(black, white, size=size)
            if res.completed:
                completed_games += 1
                if res.winner == ("black" if mcts_is_black else "white"):
                    wins += 1
        rate = wins / completed_games if completed_games else 0.0
        rows.append({"simulations": sims, "games": games, "completed_games": completed_games, "incomplete_games": games - completed_games, "wins": wins, "win_rate": rate})
        print(f"  模拟 {sims:>4} 次 -> 胜率 {wins}/{completed_games} 完成局 = {rate:.0%}（未完成 {games - completed_games} 局）")

    return {"points": rows, "opponent": opponent, "rollout": rollout}


def experiment_search_distribution(
    simulations: int = 200, size: int = BOARD_SIZE, seed: int = 314
) -> dict:
    """
    Q4: 搜索树把算力集中在了哪里？

    开局空盘上 MCTS 会怎么分配它的 200 次模拟？
    观察根节点各分支的访问次数，就能直观看到 MCTS 的"注意力"分布。
    这是网站"搜索过程可视化"板块的数据来源。
    """
    print(f"\n=== 搜索算力分布（{simulations} 次模拟）===")
    board = Board(size)
    engine = MCTSEngine(simulations=simulations, seed=seed)
    move, root = engine.search(board)

    visits = {m: c.visits for m, c in root.children.items()}
    total = sum(visits.values())
    # 按访问次数排序，取前 12 个
    top = sorted(visits.items(), key=lambda kv: -kv[1])[:12]

    print(f"  最优着法: {move}")
    print(f"  根节点分支数: {len(visits)}，总访问次数: {total}")
    print("  前 12 个分支的算力分配：")
    dist = []
    board_size = board.size
    for mv, v in top:
        pct = v / total * 100
        # mv 是棋盘下标（int），None 表示停一手
        label = "pass" if mv is None else f"({mv // board_size},{mv % board_size})"
        bar = "#" * int(pct / 2)
        print(f"    {label:>8}  {v:>4} 次  {pct:>5.1f}%  {bar}")
        dist.append({
            "move": None if mv is None else [mv // board_size, mv % board_size],
            "label": label,
            "visits": v,
            "percent": round(pct, 2),
        })
    return {
        "simulations": simulations,
        "best_move": None if move is None else list(move),
        "total_branches": len(visits),
        "total_visits": total,
        "distribution": dist,
    }


def experiment_leaf_eval(
    games: int = 2,
    size: int = BOARD_SIZE,
    seed: int = 909,
    rollout: int = ROLLOUT_LONG,
) -> dict:
    """
    Q5（关键对照）：叶子评估策略与 rollout 长度的联合影响。

    这是本项目最重要的一个实验结论。MCTS 有两个"评估"位置：
      1. 叶子节点（leaf）：模拟结束后给这个局面打分
      2. 根节点选子：比较各分支的统计量

    本项目对比两种叶子评估：
      "score"     —— 用随机 rollout 走到终局后的计分
      "heuristic" —— 直接用启发式评估函数给 rollout 结束时的局面打分

    **为什么 heuristic 完胜 score**：
    随机 rollout 会把棋盘重新瓜分一遍，最终的棋子分布几乎与原局面无关。
    所以"终局计分"这个叶子值几乎不携带原局面的信息 —— MCTS 学不到任何东西。
    而启发式评估至少是在评估"模拟后的局面"，它与原局面有某种关联。

    这个结论直接回答了"去掉深度学习后还剩什么"：
    搜索框架本身不够，**叶子评估的质量才是决定性的**。
    AlphaGo 正是用价值网络替代了这个手工评估函数。

    同时对照 rollout 长度：rollout 越长越有机会走到终局（score 才有意义），
    但也越慢。启发式评估则不需要走到终局，短 rollout 足矣。
    """
    print(f"\n=== 叶子评估策略 x rollout 长度（基线=greedy，每档 {games} 局）===")
    rows = []

    for rollout_len in (30, 120):
        for leaf in ("heuristic", "score"):
            for sims in (60, 200):
                wins = 0
                completed_games = 0
                for g in range(games):
                    mcts_is_black = (g % 2 == 0)
                    mcts = MCTSEngine(
                        simulations=sims,
                        seed=seed + g * 7 + sims + rollout_len,
                        leaf_eval=leaf,
                        max_rollout_moves=rollout_len,
                    )
                    base = GreedyEngine(seed=seed + 100 + g)
                    black, white = (mcts, base) if mcts_is_black else (base, mcts)
                    res = play_game(black, white, size=size)
                    if res.completed:
                        completed_games += 1
                        if res.winner == ("black" if mcts_is_black else "white"):
                            wins += 1
                rate = wins / completed_games if completed_games else 0.0
                rows.append({
                    "leaf_eval": leaf,
                    "simulations": sims,
                    "rollout": rollout_len,
                    "games": games,
                    "completed_games": completed_games,
                    "incomplete_games": games - completed_games,
                    "wins": wins,
                    "win_rate": rate,
                })
                label = "启发式评估" if leaf == "heuristic" else "终局计分"
                print(
                    f"  rollout={rollout_len:>3} 叶子={label:<10} 模拟 {sims:>4} 次 "
                    f"-> 胜率 {wins}/{games} = {rate:.0%}"
                )

    return {"points": rows, "opponent": "greedy"}


def experiment_compute_ladder(
    pairs: list[tuple[int, int]] | None = None,
    games: int = 4,
    size: int = BOARD_SIZE,
    seed: int = 2027,
    rollout: int = 10,
    max_moves: int = 200,
) -> dict:
    """
    Q6：算力阶梯 —— 棋力随算力怎么涨？

    这是"算力→棋力"这条主线**最干净的测量方式**，比和手工基线对打更好：
      - 不需要设计一个"刚好合适"的对手
      - 两边是同一个引擎、同一个评估函数，**唯一的差别就是模拟次数**
      - 消除了"评估函数强弱"这个混淆变量

    做法：强引擎（模拟次数多）对弱引擎（模拟次数少），交换先后手各半，
    观察强引擎的胜率。若算力真的换来了棋力，强引擎的胜率应显著高于 50%。

    参数说明（与主实验不同，此处单独记录）：
      - rollout = 10：MCTS 对 MCTS 的对局很长，两边引擎都要跑模拟，
        rollout 缩短是唯一能负担得起算力阶梯实验的办法。
      - 单局最多 200 手。若达到上限仍未终局，该局标记为 incomplete，
        不进入强弱方胜率的分母；结果中同时报告未完成局数。
      这两个参数在本实验内部**完全一致**，因此不影响"只变模拟次数"的对照有效性。
    """
    if pairs is None:
        pairs = [(200, 40), (200, 100)]

    print(f"\n=== 算力阶梯（每档 {games} 局，rollout={rollout}，单局上限 {max_moves} 手）===")
    rows = []

    for strong_sims, weak_sims in pairs:
        strong_wins = 0
        completed_games = 0
        for g in range(games):
            strong_is_black = (g % 2 == 0)
            strong = MCTSEngine(
                simulations=strong_sims, seed=seed + g * 13 + strong_sims, max_rollout_moves=rollout
            )
            weak = MCTSEngine(
                simulations=weak_sims, seed=seed + g * 13 + weak_sims + 5000, max_rollout_moves=rollout
            )
            black, white = (strong, weak) if strong_is_black else (weak, strong)
            res = play_game(black, white, size=size, max_moves=max_moves)
            if res.completed:
                completed_games += 1
                if res.winner == ("black" if strong_is_black else "white"):
                    strong_wins += 1
        rate = strong_wins / completed_games if completed_games else 0.0
        rows.append({
            "strong": strong_sims,
            "weak": weak_sims,
            "games": games,
            "completed_games": completed_games,
            "incomplete_games": games - completed_games,
            "strong_wins": strong_wins,
            "win_rate": rate,
            "rollout": rollout,
            "max_moves": max_moves,
        })
        print(
            f"  MCTS({strong_sims}) vs MCTS({weak_sims}) "
            f"-> 强方胜率 {strong_wins}/{completed_games} 完成局 = {rate:.0%} "
            f"（未完成 {games - completed_games} 局）"
        )

    return {"points": rows, "rollout": rollout, "max_moves": max_moves}


def experiment_rollout_sweep(
    rollouts: list[int] | None = None,
    simulations: int = 200,
    games: int = 4,
    size: int = BOARD_SIZE,
    seed: int = 404,
    opponent: str = "greedy",
) -> dict:
    """
    Q7（方法论实验）：随机模拟要走多少步才合适？

    这是 MCTS 里一个容易被忽略的超参数：
      - rollout = 0  ：不做随机模拟，叶子值就是当前局面的评估值。
                      MCTS 退化成确定性的树搜索。
      - rollout 越长：随机走子把局面搅得越乱。
                      **如果叶子打分靠"终局比分"，长 rollout 是必需的；**
                      **如果叶子打分靠"当前局面的启发式"，长 rollout 反而是噪声。**

    这个实验同时解释了本项目的两个设计选择：
      1. 主实验为什么用 rollout=30（启发式叶子 + 短随机化）
      2. 叶子评估对照实验为什么必须用 rollout=120（让"终局计分"真的能走到终局）

    同时它也是一个"评估噪声"的可视化：随机走得越远，信息损失越大。
    """
    if rollouts is None:
        rollouts = [0, 10, 30, 120]

    print(f"\n=== rollout 长度扫描（{simulations} 次模拟，基线={opponent}，每档 {games} 局）===")
    rows = []

    for rlen in rollouts:
        wins = 0
        completed_games = 0
        t0 = time.perf_counter()
        for g in range(games):
            mcts_is_black = (g % 2 == 0)
            mcts = MCTSEngine(
                simulations=simulations, seed=seed + g * 29 + rlen, max_rollout_moves=rlen
            )
            base = _make_opponent(opponent, seed + 700 + g)
            black, white = (mcts, base) if mcts_is_black else (base, mcts)
            res = play_game(black, white, size=size)
            if res.completed:
                completed_games += 1
                if res.winner == ("black" if mcts_is_black else "white"):
                    wins += 1
        rate = wins / completed_games if completed_games else 0.0
        dt = time.perf_counter() - t0
        rows.append({
            "rollout": rlen,
            "games": games,
            "completed_games": completed_games,
            "incomplete_games": games - completed_games,
            "wins": wins,
            "win_rate": rate,
            "seconds": round(dt, 1),
        })
        print(f"  rollout={rlen:>4} -> 胜率 {wins}/{games} = {rate:.0%}   耗时 {dt:>6.1f} 秒")

    return {"points": rows, "simulations": simulations, "opponent": opponent}


def experiment_leaf_focus(
    games: int = 6,
    size: int = BOARD_SIZE,
    seed: int = 8888,
    simulations: int = 200,
    rollout: int = ROLLOUT_LONG,
) -> dict:
    """
    Q2 的聚焦版本：叶子评估策略的 A/B 对照，加足样本量。

    为什么单独做一遍：完整矩阵（experiment_leaf_eval）每格只有 2 局，
    统计功效太低 —— 2 局只能区分"压倒性差异"和"没有差异"，
    区分不了"差 20%"。核心结论必须站得住，所以这里只做最关键的那一格，
    把局数提上去。

    设置：rollout=120（让"随机终局计分"真的能走到终局）、
          模拟 200 次、同一贪心基线、黑白各半。
    """
    print(f"\n=== 叶子评估聚焦对照（rollout={rollout}，模拟 {simulations} 次，每档 {games} 局）===")
    rows = []

    for leaf in ("heuristic", "score"):
        wins = 0
        completed_games = 0
        detail = []
        for g in range(games):
            mcts_is_black = (g % 2 == 0)
            mcts = MCTSEngine(
                simulations=simulations,
                seed=seed + g * 37 + (0 if leaf == "heuristic" else 9000),
                leaf_eval=leaf,
                max_rollout_moves=rollout,
            )
            base = GreedyEngine(seed=seed + 500 + g)
            black, white = (mcts, base) if mcts_is_black else (base, mcts)
            res = play_game(black, white, size=size)
            won = res.completed and res.winner == ("black" if mcts_is_black else "white")
            completed_games += 1 if res.completed else 0
            wins += 1 if won else 0
            detail.append({
                "game": g + 1,
                "mcts_color": "black" if mcts_is_black else "white",
                "winner": res.winner,
                "black_score": res.black_score,
                "white_score": res.white_score,
                "moves": res.moves,
                "seconds": round(res.seconds, 2),
                "completed": res.completed,
                "termination_reason": res.termination_reason,
            })
        rate = wins / completed_games if completed_games else 0.0
        rows.append({
            "leaf_eval": leaf,
            "simulations": simulations,
            "rollout": rollout,
            "games": games,
            "completed_games": completed_games,
            "incomplete_games": games - completed_games,
            "wins": wins,
            "win_rate": rate,
            "detail": detail,
        })
        label = "启发式评估" if leaf == "heuristic" else "终局计分优先（未终局回退启发式）"
        print(f"  叶子={label:<10} -> 胜率 {wins}/{completed_games} 完成局 = {rate:.0%}（未完成 {games - completed_games} 局）")

    return {"points": rows, "opponent": "greedy"}


def _pearson(xs: list[float], ys: list[float]) -> float:
    """皮尔逊相关系数。样本量不足时返回 0。"""
    n = len(xs)
    if n < 3:
        return 0.0
    mx = sum(xs) / n
    my = sum(ys) / n
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    if sxx <= 0 or syy <= 0:
        return 0.0
    return sxy / (sxx ** 0.5 * syy ** 0.5)


def _sample_positions(n_positions: int, size: int, seed: int) -> list:
    """
    采样一批局面：从随机对局中按手数均匀截取。

    截取多个不同阶段的局面，才能让"原局面质量"有足够的分布范围，
    否则相关系数无从计算（所有参考值都一样）。
    """
    rng = random.Random(seed)
    positions = []
    while len(positions) < n_positions:
        b = Board(size)
        game = []
        for _ in range(200):
            if b.is_terminal():
                break
            moves = [m for m in b.legal_move_indices() if m is not None]
            if not moves:
                b = b.play(None)
                continue
            b = b.play(b.rowcol(rng.choice(moves)))
            game.append(b.copy())
        if not game:
            continue
        step = max(1, len(game) // 8)
        for snap in game[::step]:
            positions.append(snap)
            if len(positions) >= n_positions:
                break
    return positions[:n_positions]


def experiment_leaf_information(
    n_positions: int = 40,
    rollouts_per: int = 8,
    rollouts: list[int] | None = None,
    size: int = BOARD_SIZE,
    seed: int = 555,
) -> dict:
    """
    Q2 的**决定性测量**：叶子值还携带多少原局面的信息？

    为什么需要这个实验：
    胜率对照实验的样本量太小（每档 6 局），只能区分"压倒性差异"和"没有差异"，
    区分不了"差 20%"，撑不起核心结论。这里换一种测法——直接测量信息量。

    两种打分方式，按 MCTS 的**真实实现**来（重要）：
      "heuristic"：无论走到哪，都用启发式评估函数给终局局面打分
      "score"    ：走到终局就用终局比分；**没走到终局就退回启发式评估**
                   （这就是 rollout() 里的真实 fallback，所以 rollout 很短时
                     这两种策略其实是同一件事）

    测量指标（不需要任何"真实棋力"参考值）：

    **信噪比 SNR = σ_μ / mean(σ_p)**

      σ_μ  ：不同原局面之间，叶子值均值的标准差
             ——叶子值区分局面的能力
      σ_p  ：同一局面内，不同随机轨迹给出的叶子值的标准差
             ——叶子值被随机走子扰动的大小

      SNR 高 = 叶子值能分清好坏，且不被噪声淹没 → 搜索能学到东西
      SNR 低 = 叶子值分不清局面，只剩噪声     → 搜索在拟合噪声

    为什么不用"真实棋力"当参考：本项目没有可靠的真值（9 路、手工评估函数），
    拿自己的评估函数当真值会形成循环论证。信噪比不需要外部真值。

    另外附带一个相关系数（与原局面的启发式评估值相关），
    但它**对启发式打分天然有偏**，只作辅助参考。
    """
    if rollouts is None:
        rollouts = [10, 30, 120]

    print(f"\n=== 叶子信息量测量（{n_positions} 个局面 × {rollouts_per} 条轨迹）===")
    positions = _sample_positions(n_positions, size, seed)

    rows = []
    for rlen in rollouts:
        rng = random.Random(seed + rlen)
        per_pos: list[dict] = []

        for board in positions:
            color = board.to_play
            reference = evaluate_for(board, color)
            heur_vals: list[float] = []
            score_vals: list[float] = []
            terminal_hits = 0
            for _ in range(rollouts_per):
                final_board, color_at_start = rollout_board(board, rng, rlen)
                h_val = evaluate_for(final_board, color_at_start)
                if final_board.consecutive_passes >= 2:
                    terminal_hits += 1
                    s_val = score_terminal(final_board, color_at_start)
                else:
                    # MCTS 的真实 fallback：没走到终局就用启发式评估
                    s_val = h_val
                heur_vals.append(h_val)
                score_vals.append(s_val)
            per_pos.append({
                "reference": reference,
                "heur": heur_vals,
                "score": score_vals,
                "terminal": terminal_hits,
            })

        def stats(key: str) -> dict:
            means = [sum(p[key]) / len(p[key]) for p in per_pos]
            m = sum(means) / len(means)
            sigma_mu = (sum((x - m) ** 2 for x in means) / len(means)) ** 0.5
            within = []
            for p in per_pos:
                lst = p[key]
                mm = sum(lst) / len(lst)
                within.append((sum((x - mm) ** 2 for x in lst) / len(lst)) ** 0.5)
            sigma_p = sum(within) / len(within)
            refs = [p["reference"] for p in per_pos]
            return {
                "sigma_mu": round(sigma_mu, 4),
                "sigma_within": round(sigma_p, 4),
                "snr": round(sigma_mu / sigma_p, 4) if sigma_p > 0 else 0.0,
                "corr_with_reference": round(_pearson(means, refs), 4),
            }

        h_stats = stats("heur")
        s_stats = stats("score")
        term_rate = sum(p["terminal"] for p in per_pos) / (len(per_pos) * rollouts_per)

        print(f"  rollout={rlen:>3}  走到终局 {term_rate * 100:>3.0f}%  |  "
              f"启发式 SNR={h_stats['snr']:.3f}  终局计分 SNR={s_stats['snr']:.3f}  |  "
              f"相关 启发式 {h_stats['corr_with_reference']:+.3f} / 计分 {s_stats['corr_with_reference']:+.3f}")

        rows.append({
            "rollout": rlen,
            "terminal_rate": round(term_rate, 4),
            "heuristic": h_stats,
            "score": s_stats,
        })

    return {
        "n_positions": len(positions),
        "rollouts_per": rollouts_per,
        "points": rows,
        "metric_note": "SNR = 叶子值区分不同局面的能力 / 叶子值被随机走子扰动的大小",
    }


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="生成网站实验数据")
    parser.add_argument(
        "--only",
        choices=["all", "win_rate", "scaling", "leaf", "leaf_focus", "leaf_info",
                 "ladder", "rollout", "distribution"],
        default="all",
        help="只跑指定的一组实验（用于分段执行）",
    )
    parser.add_argument(
        "--out",
        default=None,
        help="输出文件名（默认写 data.json 与 site/data.json）。指定后只写这一个文件。",
    )
    args = parser.parse_args()

    print("=" * 60)
    print("围棋 MCTS 实验 —— 生成网站数据")
    print("=" * 60)

    t0 = time.perf_counter()
    data = {
        "board_size": BOARD_SIZE,
        "komi": KOMI,
        "protocol": "区域法计分，不做死活判定；双方连续 pass 或空点数<=2触发项目近满盘提前停止",
        "rollout_main": ROLLOUT_MAIN,
    }

    if args.only in ("all", "win_rate"):
        data["win_rate"] = experiment_win_rate(simulations=200, games=12, opponent="greedy")
        data["win_rate_vs_random"] = experiment_win_rate(
            simulations=200, games=6, opponent="random", seed=2027
        )
    if args.only in ("all", "scaling"):
        # 局数从 2 提到 10：2 局的胜率只有 0/50/100 三档，噪声完全盖过
        # 信号（实测出现过 100% -> 0% -> 100% 的锯齿），撑不起"算力越多
        # 越强"的结论。10 局能把粒度压到 10%，曲线才有可读性。
        data["scaling"] = experiment_scaling(
            sim_counts=[40, 100, 200, 400], games=10, opponent="greedy"
        )
    if args.only in ("all", "leaf"):
        data["leaf_eval"] = experiment_leaf_eval(games=5)
    if args.only in ("all", "leaf_focus"):
        data["leaf_focus"] = experiment_leaf_focus(games=10)
    if args.only in ("all", "leaf_info"):
        data["leaf_info"] = experiment_leaf_information()
    if args.only in ("all", "ladder"):
        data["ladder"] = experiment_compute_ladder(games=8)
    if args.only in ("all", "rollout"):
        data["rollout_sweep"] = experiment_rollout_sweep(games=8)
    if args.only in ("all", "distribution"):
        data["distribution"] = experiment_search_distribution(simulations=200)

    data["meta"] = {
        "total_seconds": round(time.perf_counter() - t0, 1),
    }
    data["run_metadata"] = build_run_metadata(
        seed_manifest={
            "win_rate_vs_greedy": 2026,
            "win_rate_vs_random": 2027,
            "scaling": 77,
            "leaf_eval": 909,
            "leaf_focus": 8888,
            "leaf_information": 555,
            "compute_ladder": 2027,
            "rollout_sweep": 404,
            "search_distribution": 314,
        },
        parameters={
            "only": args.only,
            "board_size": BOARD_SIZE,
            "komi": KOMI,
            "rollout_main": ROLLOUT_MAIN,
            "groups": [
                name for name in (
                    "win_rate", "scaling", "leaf", "leaf_focus", "leaf_info",
                    "ladder", "rollout", "distribution",
                ) if args.only in ("all", name)
            ],
        },
    )
    data["meta"]["python_version"] = data["run_metadata"]["python_version"].split()[0]

    # 同时写到项目根目录和 site/ 目录（网站从 site/data.json 读取）
    # 分段执行（--only）时与已有数据合并，避免覆盖其它实验的结果
    site_out = os.path.join("site", "data.json")
    merged = {}
    if args.only != "all" and os.path.exists(site_out):
        try:
            with open(site_out, encoding="utf-8") as f:
                merged = json.load(f)
        except (OSError, json.JSONDecodeError):
            merged = {}
    merged.update(data)

    if args.out:
        targets = [args.out]
    else:
        targets = ["data.json", site_out]
    for out in targets:
        with open(out, "w", encoding="utf-8") as f:
            json.dump(merged, f, ensure_ascii=False, indent=2)
        print(f"数据已写入 {out}")
    print(f"总耗时 {data['meta']['total_seconds']} 秒")


if __name__ == "__main__":
    main()
