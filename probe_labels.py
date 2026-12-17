"""
probe_labels.py —— 探测：标签噪声到底要压到什么程度才够用

背景
----
诊断脚本跑出的相关性在样本量增加时乱跳：

    6 局 ->  36 样本   territory=-0.360  liberty=-0.189  center=-0.151
   12 局 ->  72 样本   territory=+0.076  liberty=+0.299  center=+0.038
   24 局 -> 138 样本   territory=+0.023  liberty=-0.059  center=+0.088
   40 局 -> 240 样本   territory=+0.240  liberty=+0.003  center=-0.072

两个原因叠加：

1. **样本不独立**。一局对局取 6 个快照，6 个快照共用同一个终局比分，
   所以"240 个样本"的真实独立观测数只有 40 个 —— 相关系数的误差棒
   比看上去大得多。

2. **单局比分噪声大**。9 路棋上一局随便谁失误 10 点，比分差就翻盘了。
   用一局的最终比分给中途的快照当标签，等于把后续几十手的运气
   硬塞给了这个快照。

要同时解决这两点，标签必须改成：
  **从该局面出发，独立续弈 K 次，取平均终局比分**。

- 续弈从局面出发 -> 标签由该局面直接决定，不再被后续走势主导
- K 次独立       -> 噪声按 sqrt(K) 缩小
- 每个局面独立采样 -> 样本真正独立

这个脚本要回答的问题
------------------
K 取多少才够？方法是：对同一批局面，分别用前 1/2/4/8/16/32 次续弈的
平均值当标签，看相关性能不能**稳定**下来。

"稳定"怎么量化？—— 用 bootstrap：对局面重采样 200 次，
每次算一个相关系数，取 95% 区间。区间宽度就是噪声大小。
如果 K=8 时区间是 [-0.05, +0.35]，K=32 时是 [+0.18, +0.30]，
那 K=32 才算够用。

用法：python probe_labels.py --positions 60 --kmax 32
"""

from __future__ import annotations

import argparse
import json
import random
import time

from go_board import BLACK, Board
from mcts import MCTSEngine, extract_features


# ---------------------------------------------------------------------------
# 标签：从局面出发独立续弈 K 次，取平均终局比分
# ---------------------------------------------------------------------------


def continuation_value(
    board: Board,
    seed: int,
    simulations: int = 12,
    rollout: int = 10,
    komi: float = 7.5,
    max_moves: int = 200,
) -> float:
    """
    从 board 出发，双方各用一个 MCTS 引擎续弈到终局，
    返回**从 board.to_play 视角**的归一化比分差（[-1,1]）。

    关键：每一行棋方都用 MCTS 下，不是随机。
    理由是标签要代表"双方正常下棋时这个局面的价值"，
    如果双方都随机，标签测的就只是"当前谁的子多"，学不到东西。

    终局口径与 experiments.py 的 play_game() 一致：
    空点降到 2 个以内就双方各停一手终局。
    """
    start_color = board.to_play
    b = board.copy()
    eng_a = MCTSEngine(1.5, simulations, seed=seed, max_rollout_moves=rollout)
    eng_b = MCTSEngine(1.5, simulations, seed=seed + 104729, max_rollout_moves=rollout)

    for _ in range(max_moves):
        if b.is_terminal():
            break
        if b.is_exhausted():
            b = b.play(None)
            b = b.play(None)
            break
        engine = eng_a if b.to_play == BLACK else eng_b
        move, _ = engine.search(b)
        b = b.play(move)

    black_score, white_score = b.score(komi)
    margin = (black_score - white_score) / (b.size * b.size)
    return margin if start_color == BLACK else -margin


# ---------------------------------------------------------------------------
# 局面采样
# ---------------------------------------------------------------------------


def sample_positions(n_positions: int, size: int, seed: int) -> list[Board]:
    """
    从随机对局里采快照。

    每局只取 1 个快照（默认第 1/3 处），保证样本之间**尽量独立** ——
    同一局的多个快照共享后续走势，会让相关性估计偏乐观。
    """
    rng = random.Random(seed)
    positions: list[Board] = []
    while len(positions) < n_positions:
        b = Board(size)
        game: list[Board] = []
        for _ in range(300):
            if b.is_terminal():
                break
            if b.is_exhausted():
                b = b.play(None)
                b = b.play(None)
                break
            moves = [m for m in b.legal_move_indices() if m is not None]
            if not moves:
                b = b.play(None)
                continue
            b = b.play(b.rowcol(rng.choice(moves)))
            game.append(b.copy())
        if len(game) < 6:
            continue
        # 取中段快照：太早只有空盘，太晚已经定死
        idx = len(game) // 3
        positions.append(game[idx])
    return positions[:n_positions]


# ---------------------------------------------------------------------------
# 统计
# ---------------------------------------------------------------------------


def pearson(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    if n < 2:
        return 0.0
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = sum((x - mx) ** 2 for x in xs) ** 0.5
    dy = sum((y - my) ** 2 for y in ys) ** 0.5
    return num / (dx * dy) if dx * dy > 0 else 0.0


def bootstrap_ci(
    xs: list[float], ys: list[float], n_boot: int = 200, seed: int = 7
) -> tuple[float, float]:
    """对样本重采样，给相关系数的 95% 区间。"""
    rng = random.Random(seed)
    n = len(xs)
    vals: list[float] = []
    for _ in range(n_boot):
        idx = [rng.randrange(n) for _ in range(n)]
        bx = [xs[i] for i in idx]
        by = [ys[i] for i in idx]
        vals.append(pearson(bx, by))
    vals.sort()
    lo = vals[int(0.025 * n_boot)]
    hi = vals[int(0.975 * n_boot) - 1]
    return lo, hi


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--positions", type=int, default=60)
    ap.add_argument("--kmax", type=int, default=32)
    ap.add_argument("--simulations", type=int, default=12)
    ap.add_argument("--rollout", type=int, default=10)
    ap.add_argument("--seed", type=int, default=20261217)
    args = ap.parse_args()

    t0 = time.perf_counter()
    print("=" * 70)
    print("标签噪声探测：多局平均能把相关性稳定到什么程度")
    print("=" * 70)

    print(f"\n[1] 采样 {args.positions} 个局面…")
    positions = sample_positions(args.positions, 9, args.seed)
    print(f"    完成 ({time.perf_counter() - t0:.0f}s)")

    print(f"\n[2] 每个局面做 {args.kmax} 次独立续弈…")
    # values[i][k] = 第 i 个局面第 k 次续弈的比分差
    values: list[list[float]] = []
    for i, p in enumerate(positions):
        row = [
            continuation_value(
                p, seed=args.seed + i * 1000 + k * 37,
                simulations=args.simulations, rollout=args.rollout,
            )
            for k in range(args.kmax)
        ]
        values.append(row)
        if (i + 1) % 5 == 0:
            rate = (i + 1) / (time.perf_counter() - t0)
            print(f"    {i + 1}/{len(positions)} 局面完成 "
                  f"({time.perf_counter() - t0:.0f}s, {rate:.2f} 局面/秒)")

    # 每个局面内部的标准差 —— 标签噪声的直接度量
    within_sd = []
    for row in values:
        m = sum(row) / len(row)
        within_sd.append((sum((x - m) ** 2 for x in row) / len(row)) ** 0.5)
    avg_within = sum(within_sd) / len(within_sd)
    print(f"\n    局面内部标准差均值 = {avg_within:.4f}（单次续弈的标签噪声）")
    print(f"    K 次平均后理论噪声 = {avg_within / (args.kmax ** 0.5):.4f}")

    # 特征
    feats = [extract_features(p) for p in positions]
    names = ["territory", "liberty", "center"]

    print(f"\n[3] 相关性随 K 的变化（K = 用的续弈次数）")
    print("    格式：相关系数 [95% bootstrap 区间]")
    print("    " + "K".ljust(6) + "".join(n.ljust(28) for n in names))

    results = {}
    ks = [k for k in [1, 2, 4, 8, 16, 32] if k <= args.kmax]
    for k in ks:
        labels = [sum(row[:k]) / k for row in values]
        line = "    " + str(k).ljust(6)
        entry = {}
        for i, name in enumerate(names):
            xs = [f[i] for f in feats]
            r = pearson(xs, labels)
            lo, hi = bootstrap_ci(xs, labels)
            entry[name] = {"r": round(r, 4), "ci": [round(lo, 4), round(hi, 4)]}
            line += f"{r:+.3f} [{lo:+.2f},{hi:+.2f}]".ljust(28)
        print(line)
        results[k] = entry

    # 噪声随 K 的实测下降
    print(f"\n[4] 标签噪声随 K 的实测下降")
    for k in ks:
        jitter = []
        for i in range(len(values)):
            sub = values[i][:k]
            m = sum(sub) / len(sub)
            jitter.append((sum((x - m) ** 2 for x in sub) / len(sub)) ** 0.5 / (k ** 0.5))
        print(f"    K={k:>3}  平均标签标准差 = {sum(jitter) / len(jitter):.4f}")

    out = {
        "positions": len(positions),
        "kmax": args.kmax,
        "simulations": args.simulations,
        "rollout": args.rollout,
        "within_sd": round(avg_within, 4),
        "by_k": results,
        "elapsed": round(time.perf_counter() - t0, 1),
    }
    with open("logs/probe_labels.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(f"\n用时 {out['elapsed']} 秒，结果写入 logs/probe_labels.json")


if __name__ == "__main__":
    main()
