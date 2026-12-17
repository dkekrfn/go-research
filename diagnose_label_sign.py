"""
diagnose_label_sign.py —— 诊断标签与特征为何负相关

现象
----
冒烟测试里，标签（续弈终局比分差，to_play 视角）
与特征（extract_features，也是 to_play 视角）竟然负相关：

    corr(label, territory) = -0.41
    corr(label, liberty)   = -0.54

理论上应该正相关：一个对 to_play 有利的局面，续弈后 to_play 应该赢。

可能的原因（逐个排查）：
  A. 符号搞反了 —— 标签和特征用了不同的视角约定
  B. 采样有偏   —— 采样的局面本身有系统偏差
  C. 弱引擎特性 —— MCTS 引擎从"看着好"的局面反而更容易崩
  D. 真噪声     —— 8 个局面太少，负相关是随机波动

诊断方法：用**不依赖标签**的方式直接检验"好局面是否真的更容易赢"。
    好局面 = evaluate 高的那些
    坏局面 = evaluate 低的那些
    各自续弈若干局，比胜率。

    如果好局面胜率明显更高，说明信号存在，只是相关性估计被噪声污染；
    如果好局面胜率反而更低，那就是真问题，得找根因。
"""

from __future__ import annotations

import random
import statistics
import sys
import time

from go_board import BLACK, Board
from mcts import MCTSEngine, evaluate, extract_features


def continuation(board: Board, seed: int, sims: int = 10, rollout: int = 8):
    """续弈一局，返回 (终局比分差[to_play视角], to_play是否获胜)。"""
    start = board.to_play
    b = board.copy()
    ea = MCTSEngine(1.5, sims, seed=seed, max_rollout_moves=rollout)
    eb = MCTSEngine(1.5, sims, seed=seed + 104729, max_rollout_moves=rollout)
    for _ in range(300):
        if b.is_terminal():
            break
        if b.is_exhausted():
            b = b.play(None)
            b = b.play(None)
            break
        eng = ea if b.to_play == BLACK else eb
        mv, _ = eng.search(b)
        b = b.play(mv)

    bs, ws = b.score(7.5)
    m = (bs - ws) / (b.size * b.size)
    margin = m if start == BLACK else -m
    return margin, (margin > 0)


def main() -> None:
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 24
    k = int(sys.argv[2]) if len(sys.argv) > 2 else 4
    t0 = time.perf_counter()

    print("=" * 68)
    print("标签符号诊断")
    print("=" * 68)

    # 从 MCTS 自我对局采局面
    rng = random.Random(4242)
    positions = []
    while len(positions) < n:
        ea = MCTSEngine(1.5, 10, seed=len(positions) * 7, max_rollout_moves=8)
        eb = MCTSEngine(1.5, 10, seed=len(positions) * 7 + 500, max_rollout_moves=8)
        b = Board(9)
        game = []
        for _ in range(300):
            if b.is_terminal() or b.is_exhausted():
                break
            eng = ea if b.to_play == BLACK else eb
            mv, _ = eng.search(b)
            b = b.play(mv)
            game.append(b.copy())
        if len(game) >= 10:
            positions.append(game[len(game) // 3])

    evals = [evaluate(p) for p in positions]
    print(f"\n[1] {n} 个局面，evaluate 均值 {statistics.mean(evals):+.4f} "
          f"标准差 {statistics.pstdev(evals):.4f}")
    print(f"    取值范围 [{min(evals):+.3f}, {max(evals):+.3f}]")

    # 分成好/坏两组
    order = sorted(range(n), key=lambda i: evals[i])
    half = n // 2
    bad_idx = order[:half]
    good_idx = order[half:]

    print(f"\n[2] 好局面组（evaluate 高 {half} 个）均值 "
          f"{statistics.mean([evals[i] for i in good_idx]):+.4f}")
    print(f"    坏局面组（evaluate 低 {half} 个）均值 "
          f"{statistics.mean([evals[i] for i in bad_idx]):+.4f}")

    # 关键检验：好局面的续弈胜率
    print(f"\n[3] 续弈 {k} 局，比胜率…")
    results = {}
    for name, idxs in [("好局面", good_idx), ("坏局面", bad_idx)]:
        margins, wins = [], 0
        total = 0
        for j, i in enumerate(idxs):
            for rep in range(k):
                m, w = continuation(positions[i], seed=1 + i * 1000 + rep * 37)
                margins.append(m)
                wins += 1 if w else 0
                total += 1
        rate = wins / total
        results[name] = (rate, statistics.mean(margins), statistics.pstdev(margins))
        print(f"    {name}: 胜率 {rate:.1%}  比分差均值 {statistics.mean(margins):+.4f} "
              f"标准差 {statistics.pstdev(margins):.4f}")

    good_rate = results["好局面"][0]
    bad_rate = results["坏局面"][0]
    print(f"\n[4] 判定：")
    if good_rate > bad_rate + 0.08:
        print(f"    好局面胜率({good_rate:.1%}) 明显高于坏局面({bad_rate:.1%})")
        print("    → 信号存在。负相关是**小样本噪声**，不是符号错误。")
        print("    → 需要：更多局面 + 更大 K + bootstrap 区间。")
    elif good_rate < bad_rate - 0.08:
        print(f"    好局面胜率({good_rate:.1%}) 明显**低于**坏局面({bad_rate:.1%})")
        print("    → 存在真实的反向关系，需要深挖根因（可能是引擎特性）。")
    else:
        print(f"    好局面({good_rate:.1%}) 与坏局面({bad_rate:.1%}) 差别不大")
        print("    → 弱引擎下局面优劣几乎不可测，标签噪声压倒一切。")

    print(f"\n    用时 {time.perf_counter() - t0:.0f}s")


if __name__ == "__main__":
    main()
