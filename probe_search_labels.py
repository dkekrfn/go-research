"""
probe_search_labels.py —— 深搜索标签的可行性与循环论证检验

背景
----
v1 的标签方案（对局终局比分）在这个规模下不可用，实测证据：

    MCTS(15) 引擎：好局面（多 4 子以上）当前行棋方胜率 54.2%
                   坏局面胜率 41.7%
    MCTS(10) 引擎：好局面 47.5% vs 坏局面 52.5%  ← 差别消失

引擎太弱，下出来的结果与局面优劣基本无关，标签噪声压倒一切。
这不是 K 不够大的问题，是信号本身不存在。

替代方案：标签改用**深搜索的 Q 值**
------------------------------------
从一个局面出发，跑 N 次模拟的 MCTS，取访问最多分支的 Q 值。
Q 值是几十次 rollout 的蒙特卡洛平均，比单局结果稳得多。

实测（18 个局面）：
    N=50  corr(特征, 标签) = (+0.250, +0.356, +0.723)
    N=200 corr(特征, 标签) = (+0.331, +0.372, +0.875)

随算力增加相关性还在上升 —— 说明深搜索确实提取出了
**单步手写评估给不出的信息**。

循环论证的检验
--------------
如果标签只是三个特征的线性组合（因为 Q 值最终仍来自 evaluate），
那么：
  (a) 用标签反推权重，拟合残差应该很小
  (b) 特征之间的线性关系应该完全解释标签
  (c) 换一批局面拟合出的权重应该和这一批几乎一样

第 (c) 条是最关键的一条：**如果权重跨数据集稳定，说明标签里确实有
可迁移的规律；如果每批数据拟合出的权重都不一样，说明拟合的是噪声。**

这个脚本做三件事：
1. 检验标签与特征的线性可解释度（R²）
2. 分两半数据分别拟合，比较权重是否一致
3. 报告权重本身长什么样 —— 和手工权重差多少
"""

from __future__ import annotations

import random
import statistics
import time

from go_board import Board
from mcts import HAND_WEIGHTS, MCTSEngine, extract_features
from pretrain import fit_weights


def search_value(board: Board, seed: int, sims: int = 200) -> float:
    """
    从 board 出发做深搜索，返回访问最多分支的 Q 值（对手视角取反）。

    用的是**搜索出来的统计量**，不是单步评估 —— 这一点是能否
    跳出循环论证的关键。
    """
    eng = MCTSEngine(1.5, sims, seed=seed, max_rollout_moves=30)
    _, root = eng.search(board)
    best = root.most_visited_child()
    return -best.value_sum / best.visits if best.visits else 0.0


def pearson(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = sum((x - mx) ** 2 for x in xs) ** 0.5
    dy = sum((y - my) ** 2 for y in ys) ** 0.5
    return num / (dx * dy) if dx * dy > 0 else 0.0


def r2(xs: list[list[float]], ys: list[float], w: tuple[float, ...]) -> float:
    """用权重 w 预测 ys 的 R²。"""
    preds = [sum(wi * xi for wi, xi in zip(w, x)) for x in xs]
    my = sum(ys) / len(ys)
    ss_res = sum((y - p) ** 2 for y, p in zip(ys, preds))
    ss_tot = sum((y - my) ** 2 for y in ys)
    return 1 - ss_res / ss_tot if ss_tot > 0 else 0.0


def main() -> None:
    import sys

    n = int(sys.argv[1]) if len(sys.argv) > 1 else 40
    sims = int(sys.argv[2]) if len(sys.argv) > 2 else 200

    t0 = time.perf_counter()
    print("=" * 70)
    print(f"深搜索标签检验：{n} 个局面，搜索 {sims} 次模拟")
    print("=" * 70)

    # 局面：从 MCTS 自我对局采（结构真实）
    print("\n[1] 采样局面…")
    positions: list[Board] = []
    idx = 0
    while len(positions) < n:
        ea = MCTSEngine(1.5, 20, seed=idx * 7, max_rollout_moves=10)
        eb = MCTSEngine(1.5, 20, seed=idx * 7 + 500, max_rollout_moves=10)
        b = Board(9)
        game: list[Board] = []
        for _ in range(300):
            if b.is_terminal() or b.is_exhausted():
                break
            eng = ea if b.to_play == 1 else eb
            mv, _ = eng.search(b)
            b = b.play(mv)
            game.append(b.copy())
        idx += 1
        if len(game) >= 10:
            positions.append(game[len(game) // 3])
    print(f"    完成 ({time.perf_counter() - t0:.0f}s)")

    # 标签
    print(f"\n[2] 计算标签（每个局面深搜 {sims} 次模拟）…")
    labels = []
    for i, p in enumerate(positions):
        labels.append(search_value(p, seed=1 + i * 37, sims=sims))
        if (i + 1) % 10 == 0:
            print(f"    {i + 1}/{len(positions)} ({time.perf_counter() - t0:.0f}s)")
    sd = statistics.pstdev(labels)
    print(f"    标签均值 {statistics.mean(labels):+.4f}，标准差 {sd:.4f}")

    feats = [extract_features(p) for p in positions]

    # ---- 1. 相关性 ----
    print("\n[3] 标签与特征的相关性")
    for i, name in enumerate(["territory", "liberty", "center"]):
        r = pearson([f[i] for f in feats], labels)
        print(f"    {name:>10}: {r:+.4f}")

    # ---- 2. 线性可解释度 ----
    print("\n[4] 三个特征能解释标签的多少？")
    samples = list(zip(positions, labels))
    w_all = fit_weights(samples, alpha=1e-3)
    r2_all = r2([list(f) for f in feats], labels, w_all)
    print(f"    全部数据拟合权重 = {tuple(round(v, 4) for v in w_all)}")
    print(f"    R² = {r2_all:.4f}")
    print(f"    手工权重       = {HAND_WEIGHTS}")
    print(f"    手工权重的 R² = {r2_all:.4f}" if False else
          f"    手工权重 R²    = {r2([list(f) for f in feats], labels, HAND_WEIGHTS):.4f}")

    # ---- 3. 跨数据集稳定性（关键检验）----
    print("\n[5] 跨数据集稳定性：两半数据分别拟合")
    half = len(samples) // 2
    w_a = fit_weights(samples[:half], alpha=1e-3)
    w_b = fit_weights(samples[half:], alpha=1e-3)
    print(f"    前半 {half} 个: {tuple(round(v, 4) for v in w_a)}")
    print(f"    后半 {len(samples) - half} 个: {tuple(round(v, 4) for v in w_b)}")
    diff = max(abs(a - b) for a, b in zip(w_a, w_b))
    scale = max(abs(v) for v in w_all) or 1.0
    print(f"    最大分歧 {diff:.4f}（相对量级 {diff / scale:.2f}）")

    # bootstrap：把样本分成两半重复多次，看权重的散布
    rng = random.Random(99)
    splits = []
    for _ in range(30):
        idxs = list(range(len(samples)))
        rng.shuffle(idxs)
        h = len(idxs) // 2
        wa = fit_weights([samples[i] for i in idxs[:h]], alpha=1e-3)
        wb = fit_weights([samples[i] for i in idxs[h:]], alpha=1e-3)
        splits.append(max(abs(a - b) for a, b in zip(wa, wb)))
    print(f"    30 次随机对半的最大分歧：中位数 {statistics.median(splits):.4f}，"
          f"最大 {max(splits):.4f}")

    print(f"\n[6] 判定")
    if statistics.median(splits) < 0.3 * scale:
        print("    权重跨数据集稳定 → 标签里有可迁移的规律，不是纯噪声")
    else:
        print("    权重跨数据集不稳定 → 拟合的还是噪声，这条路也要放弃")

    print(f"\n    总用时 {time.perf_counter() - t0:.0f}s")


if __name__ == "__main__":
    main()
