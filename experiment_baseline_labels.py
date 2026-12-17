"""
experiment_baseline_labels.py —— 出路 A：局面方 vs 强基准引擎（补充实验）

为什么要有这个实验
------------------
主实验（特征级 SNR 分解）不需要标签，但它只能回答
"哪个特征在扰动下更稳"，回答不了"评估值准不准"。

要回答后者，标签必须来自**真实对局结果**。而 v1 试过的
"自对弈终局比分"在这个规模下不可用，实测证据：

    MCTS(15)：好局面胜率 54.2% vs 坏局面 41.7%   ← 有信号
    MCTS(10)：好局面胜率 47.5% vs 坏局面 52.5%   ← 信号消失

**弱引擎下局面优劣根本测不出来**，加 K 只能线性增加成本。

出路 A 的做法
-------------
不用"自己跟自己下"，改成"局面方 vs 一个固定的强基准"：
    局面的行棋方  用中等算力的引擎
    对手          用更强算力的引擎（固定强度，与局面无关）

这样标签衡量的是"这个局面在强手面前能扛多久"，
而不是"这局谁运气好"。对手强度与局面无关，
所以不会把局面的性质混进标签里。

这仍然不是完美的 ground truth，但比自对弈好得多：
它至少让"强引擎能赢"这件事与局面优劣挂钩。

强度平衡
--------
基准引擎的算力直接决定标签质量。实测（局面方 20 模拟，每档 6 局）：

    基准 60 模拟  ->  局面方胜率 18.8%   强度差太大，标签变成"强弱差"
    基准 40 模拟  ->  局面方胜率 50%     ✅ 平衡点
    基准 32 模拟  ->  局面方胜率 50%     ✅ 平衡点（本次采用）
    基准 24 模拟  ->  局面方胜率 50%     ✅ 平衡点
    基准 20 模拟  ->  局面方胜率 67%     变成同强度，失去对照意义

第一版用 60 模拟，局面方只有 18.8% 胜率 ——
标签主要反映"强弱差"而不是"局面优劣"，相关性全被噪声淹没。
这是实验设计的问题，不是结论，所以要重跑。

成本控制
--------
每局对战约 30 秒（局面向后推演到终局），48 个局面 × 3 局 ≈ 25 分钟。
"""

from __future__ import annotations

import json
import os
import random
import statistics
import time

from go_board import BLACK, Board
from mcts import MCTSEngine, extract_features
from pretrain import fit_weights


def vs_baseline(
    board: Board,
    seed: int,
    base_sims: int = 32,
    side_sims: int = 20,
    k_repeat: int = 3,
    rollout: int = 30,
) -> float:
    """
    局面方 vs 强基准，返回局面方（board.to_play）的平均净胜目（归一化）。

    局面方算力刻意低于基准 —— 如果两者一样强，
    结果又会退化成"两个弱引擎互相乱下"。
    """
    start = board.to_play
    total = 0.0

    for k in range(k_repeat):
        b = board.copy()
        eng_side = MCTSEngine(1.5, side_sims, seed=seed + k * 37, max_rollout_moves=rollout)
        eng_base = MCTSEngine(1.5, base_sims, seed=seed + k * 37 + 99991, max_rollout_moves=rollout)

        for _ in range(300):
            if b.is_terminal():
                break
            if b.is_exhausted():
                b = b.play(None)
                b = b.play(None)
                break
            engine = eng_side if b.to_play == start else eng_base
            move, _ = engine.search(b)
            b = b.play(move)

        black_score, white_score = b.score(7.5)
        margin = (black_score - white_score) / (b.size * b.size)
        total += margin if start == BLACK else -margin

    return total / k_repeat


def pearson(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = sum((x - mx) ** 2 for x in xs) ** 0.5
    dy = sum((y - my) ** 2 for y in ys) ** 0.5
    return num / (dx * dy) if dx * dy > 0 else 0.0


def bootstrap_ci(xs, ys, n_boot: int = 300, seed: int = 7):
    rng = random.Random(seed)
    n = len(xs)
    vals = []
    for _ in range(n_boot):
        idx = [rng.randrange(n) for _ in range(n)]
        vals.append(pearson([xs[i] for i in idx], [ys[i] for i in idx]))
    vals.sort()
    return vals[int(0.025 * n_boot)], vals[int(0.975 * n_boot) - 1]


def r2(xs, ys, w):
    preds = [sum(wi * xi for wi, xi in zip(w, x)) for x in xs]
    my = sum(ys) / len(ys)
    ssr = sum((y - p) ** 2 for y, p in zip(ys, preds))
    sst = sum((y - my) ** 2 for y in ys)
    return 1 - ssr / sst if sst > 0 else 0.0


def sample_positions(n: int, size: int, seed: int) -> list[Board]:
    """从 MCTS 自我对局采局面（结构真实，好坏局面价值差异大）。

    ⚠️ 必须跳过**已经耗尽**的局面（空点 ≤ 2）。
    那种局面一开局就终局，局面方以 0:81 惨败，
    标签变成纯粹的"强弱差"，把局面性质完全盖掉。
    第一版就踩了这个坑，测出来的胜率是 0%。
    """
    positions: list[Board] = []
    idx = 0
    while len(positions) < n:
        ea = MCTSEngine(1.5, 20, seed=idx * 7, max_rollout_moves=10)
        eb = MCTSEngine(1.5, 20, seed=idx * 7 + 500, max_rollout_moves=10)
        b = Board(size)
        game: list[Board] = []
        for _ in range(300):
            if b.is_terminal() or b.is_exhausted():
                break
            eng = ea if b.to_play == BLACK else eb
            move, _ = eng.search(b)
            b = b.play(move)
            game.append(b.copy())
        idx += 1
        if len(game) >= 10:
            snap = game[len(game) // 3]
            if snap.is_exhausted():
                continue
            positions.append(snap)
    return positions[:n]


def run(
    n_positions: int = 48,
    base_sims: int = 32,
    side_sims: int = 20,
    k_repeat: int = 3,
    seed: int = 20261217,
) -> dict:
    t0 = time.perf_counter()
    print("=" * 70)
    print("出路 A：局面方 vs 强基准引擎（补充实验）")
    print("=" * 70)

    print(f"\n[1] 采样 {n_positions} 个局面…")
    positions = sample_positions(n_positions, 9, seed)
    print(f"    完成 ({time.perf_counter() - t0:.0f}s)")

    print(f"\n[2] 每局对战（局面方 {side_sims} 模拟 vs 基准 {base_sims} 模拟，"
          f"重复 {k_repeat} 局）…")
    labels = []
    for i, p in enumerate(positions):
        labels.append(vs_baseline(p, seed=seed + i * 100,
                                  base_sims=base_sims, side_sims=side_sims,
                                  k_repeat=k_repeat))
        if (i + 1) % 8 == 0:
            el = time.perf_counter() - t0
            print(f"    {i + 1}/{len(positions)} ({el:.0f}s)")

    sd = statistics.pstdev(labels)
    print(f"\n    标签均值 {statistics.mean(labels):+.4f}，标准差 {sd:.4f}")
    win_rate = sum(1 for l in labels if l > 0) / len(labels)
    print(f"    局面方胜率 {win_rate:.1%}（应该略低于 50%，因为对手更强）")

    feats = [extract_features(p) for p in positions]
    names = ["territory", "liberty", "center"]

    print("\n[3] 标签与特征的相关性")
    quality = {}
    for i, name in enumerate(names):
        xs = [f[i] for f in feats]
        r = pearson(xs, labels)
        lo, hi = bootstrap_ci(xs, labels)
        quality[name] = {"r": round(r, 4), "ci": [round(lo, 4), round(hi, 4)]}
        print(f"    {name:>10}: {r:+.4f}  区间 [{lo:+.2f}, {hi:+.2f}]")

    # 权重拟合 + 交叉验证
    print("\n[4] 用标签拟合权重，并与手工权重比较")
    samples = list(zip(positions, labels))
    w_fit = fit_weights(samples, alpha=1e-2)
    w_hand = (0.6, 0.25, 0.15)
    X = [list(f) for f in feats]
    print(f"    手工权重   R² = {r2(X, labels, w_hand):.4f}")
    print(f"    拟合权重   R² = {r2(X, labels, w_fit):.4f}   {tuple(round(v, 4) for v in w_fit)}")

    # 交叉验证：在没见过的局面上，学习权重还管用吗
    print("\n[5] 交叉验证（20 次随机对半）")
    rng = random.Random(5)
    cv_fit, cv_hand = [], []
    for _ in range(20):
        idxs = list(range(len(samples)))
        rng.shuffle(idxs)
        h = len(idxs) // 2
        tr = [samples[i] for i in idxs[:h]]
        te = [samples[i] for i in idxs[h:]]
        w = fit_weights(tr, alpha=1e-2)
        Xte = [list(extract_features(p)) for p, _ in te]
        yte = [y for _, y in te]
        cv_fit.append(r2(Xte, yte, w))
        cv_hand.append(r2(Xte, yte, w_hand))

    mf = statistics.mean(cv_fit)
    mh = statistics.mean(cv_hand)
    print(f"    拟合权重 R² = {mf:.4f} ± {statistics.pstdev(cv_fit):.4f}")
    print(f"    手工权重 R² = {mh:.4f} ± {statistics.pstdev(cv_hand):.4f}")
    print(f"    → 学习权重在**没见过的局面**上{'优于' if mf > mh else '不如'}手工权重"
          f"（{mf / mh:.2f} 倍）")

    # 权重符号稳定性
    print("\n[6] 权重符号稳定性（20 次对半，看符号是否一致）")
    signs = []
    for _ in range(20):
        idxs = list(range(len(samples)))
        rng.shuffle(idxs)
        h = len(idxs) // 2
        w = fit_weights([samples[i] for i in idxs[:h]], alpha=1e-2)
        signs.append([1 if v > 0 else -1 for v in w])
    for i, name in enumerate(names):
        pos = sum(1 for s in signs if s[i] > 0)
        print(f"    {name:>10}: 权重为正 {pos}/20 次")

    return {
        "config": {
            "n_positions": len(positions),
            "base_sims": base_sims,
            "side_sims": side_sims,
            "k_repeat": k_repeat,
        },
        "label_mean": round(statistics.mean(labels), 4),
        "label_sd": round(sd, 4),
        "side_win_rate": round(win_rate, 4),
        "label_quality": quality,
        "r2_hand": round(r2(X, labels, w_hand), 4),
        "r2_fit": round(r2(X, labels, w_fit), 4),
        "weights_fit": [round(v, 4) for v in w_fit],
        "cv_r2_fit_mean": round(mf, 4),
        "cv_r2_fit_sd": round(statistics.pstdev(cv_fit), 4),
        "cv_r2_hand_mean": round(mh, 4),
        "cv_r2_hand_sd": round(statistics.pstdev(cv_hand), 4),
        "sign_stability": {
            names[i]: sum(1 for s in signs if s[i] > 0) for i in range(3)
        },
        "elapsed": round(time.perf_counter() - t0, 1),
    }


def main() -> None:
    data = run()
    out_dir = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(out_dir, "data_parts", "_part_baseline.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"baseline_labels": data}, f, ensure_ascii=False, indent=2)
    print(f"\n数据已写入 {out}")
    print(f"总耗时 {data['elapsed']} 秒")


if __name__ == "__main__":
    main()
