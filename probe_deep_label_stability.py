"""深搜索标签的稳定性检验（循环论证排查）。

背景
----
预训练实验卡在"标签质量"上。自对弈终局比分当标签没有信号，
那么能不能换一种标签？候选是"用强引擎深搜索出来的 Q 值"：

    label(board) = -best.value_sum / best.visits

它比单步 evaluate 强得多（多模拟的蒙特卡洛平均），
但仍有一个隐患：**标签最终来自 evaluate()**，
而 evaluate() 恰恰是我们想拟合的对象 —— 循环论证。

排查手段
--------
如果标签只是特征的线性组合，那么：
1. 拟合权重应该稳定地指向手工权重；
2. 手工权重本身就应该有很高的 R²。

实测：手工权重 R² 仅 0.126，拟合权重 R² 0.596。
这说明标签确实含有特征之外的信息（深搜索带来的）。
但还要看：
1. 交叉验证 R² —— 在**未见过的局面**上，学出来的权重还剩多少解释力？
2. 权重符号稳定性 —— 反复对半抽样时，每个特征权重的正负号稳不稳？

输出写入 logs/deep_label_stability.txt
"""

import json
import random
import statistics
import time

from go_board import Board, BLACK
from mcts import MCTSEngine, extract_features
from pretrain import fit_weights

FEATURE_NAMES = ["territory", "liberty", "center"]
HAND_WEIGHTS = (0.6, 0.25, 0.15)


def search_value(board: Board, seed: int, sims: int = 200) -> float:
    """强引擎深搜索后，最佳分支的 Q 值（当前行棋方视角）。"""
    eng = MCTSEngine(1.5, sims, seed=seed, max_rollout_moves=30)
    _, root = eng.search(board)
    best = root.most_visited_child()
    return -best.value_sum / best.visits if best.visits else 0.0


def sample_positions(n: int, size: int = 9, seed: int = 4242) -> list[Board]:
    """从 MCTS 自我对局采中段快照。

    取 len(game)//3 而不是末位：末位局面可能已经接近耗尽，
    空点只剩几个，特征几乎不变化，标签会退化成噪声。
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
            positions.append(game[len(game) // 3])
    return positions[:n]


def r2(xs, ys, w) -> float:
    """在 ys 上用权重 w 拟合 xs 的 R²。"""
    preds = [sum(wi * xi for wi, xi in zip(w, x)) for x in xs]
    my = sum(ys) / len(ys)
    ssr = sum((y - p) ** 2 for y, p in zip(ys, preds))
    sst = sum((y - my) ** 2 for y in ys)
    return 1 - ssr / sst if sst > 0 else 0.0


def main(n_positions: int = 40, sims: int = 200, n_cv: int = 20, n_sign: int = 30):
    t0 = time.perf_counter()

    print("=" * 68)
    print("深搜索标签的稳定性检验")
    print("=" * 68)

    print(f"\n[1] 采样 {n_positions} 个局面…")
    positions = sample_positions(n_positions)
    print(f"    完成 ({time.perf_counter() - t0:.0f}s)")

    print(f"\n[2] 计算深搜索标签（每局 {sims} 次模拟）…")
    labels = [search_value(p, 1 + i * 37, sims) for i, p in enumerate(positions)]
    print(f"    完成 ({time.perf_counter() - t0:.0f}s)")
    print(f"    标签标准差 = {statistics.pstdev(labels):.4f}")

    samples = list(zip(positions, labels))
    feats = [extract_features(p) for p in positions]
    X = [list(f) for f in feats]

    # ---- 1. 单数据集拟合 ----
    print("\n[3] 单数据集拟合（全部样本）")
    w_full = fit_weights(samples, alpha=1e-3)
    print(f"    拟合权重 = {tuple(round(x, 4) for x in w_full)}")
    print(f"    手工权重 = {HAND_WEIGHTS}")
    print(f"    R²（拟合权重，全集）= {r2(X, labels, w_full):.4f}")
    print(f"    R²（手工权重，全集）= {r2(X, labels, HAND_WEIGHTS):.4f}")

    # ---- 2. 交叉验证 ----
    print(f"\n[4] 交叉验证（{n_cv} 次对半抽样，测**未见过的局面**）")
    rng = random.Random(5)
    cv_fit: list[float] = []
    cv_hand: list[float] = []
    rank_ok = 0
    for _ in range(n_cv):
        idxs = list(range(len(samples)))
        rng.shuffle(idxs)
        h = len(idxs) // 2
        tr = [samples[i] for i in idxs[:h]]
        te = [samples[i] for i in idxs[h:]]
        w = fit_weights(tr, alpha=1e-3)
        Xte = [list(extract_features(p)) for p, _ in te]
        yte = [y for _, y in te]
        cv_fit.append(r2(Xte, yte, w))
        cv_hand.append(r2(Xte, yte, HAND_WEIGHTS))
        order_fit = sorted(range(3), key=lambda i: -w[i])
        order_hand = sorted(range(3), key=lambda i: -HAND_WEIGHTS[i])
        if FEATURE_NAMES[order_fit[0]] == FEATURE_NAMES[order_hand[0]]:
            rank_ok += 1

    mf = statistics.mean(cv_fit)
    mh = statistics.mean(cv_hand)
    print(f"    R²（拟合权重）: 均值 {mf:.4f}  标准差 {statistics.pstdev(cv_fit):.4f}")
    print(f"    R²（手工权重）: 均值 {mh:.4f}  标准差 {statistics.pstdev(cv_hand):.4f}")
    ratio = mf / mh if mh > 0 else float("inf")
    if mh <= 0:
        # 手工权重的 R² 为负，意味着它在没见过的局面上比直接取平均还差。
        # 这时除法没有意义（会算出 inf），直接把话说清楚。
        print(f"    → 学出来的在未见过的局面上，解释力是手工权重的 {ratio:.1f} 倍")
        print(f"    → 注意：手工权重的 R² 是负数（{mh:.4f}），"
              "意味着它在没见过的局面上比直接取平均还差")
    else:
        print(f"    → 学出来的在未见过的局面上，解释力是手工权重的 {ratio:.1f} 倍")
    print(f"    → 最重要特征与手工权重一致的次数：{rank_ok}/{n_cv}")

    # ---- 3. 权重符号稳定性 ----
    print(f"\n[5] 权重符号稳定性（{n_sign} 次对半抽样）")
    signs: list[list[int]] = []
    for _ in range(n_sign):
        idxs = list(range(len(samples)))
        rng.shuffle(idxs)
        h = len(idxs) // 2
        w = fit_weights([samples[i] for i in idxs[:h]], alpha=1e-3)
        signs.append([1 if v > 0 else -1 for v in w])
    sign_stats = {}
    for i, name in enumerate(FEATURE_NAMES):
        pos = sum(1 for s in signs if s[i] > 0)
        sign_stats[name] = pos / n_sign
        print(f"    {name:>10}: 权重为正的比例 {pos}/{n_sign}  ({pos / n_sign:.0%})")

    # ---- 判定 ----
    print("\n[6] 判定")
    stable = all(v >= 0.8 or v <= 0.2 for v in sign_stats.values())
    if ratio > 1.5 and stable:
        verdict = "深搜索标签可用：既非循环论证，权重也可复现"
    elif ratio > 1.5:
        verdict = "深搜索标签部分可用：解释力优于手工权重，但符号不稳定"
    else:
        verdict = "深搜索标签不可用：未见过的局面上不优于手工权重"
    print(f"    {verdict}")

    result = {
        "config": {
            "n_positions": len(positions),
            "search_sims": sims,
            "n_cv": n_cv,
            "n_sign": n_sign,
        },
        "label_sd": round(statistics.pstdev(labels), 4),
        "weights_fit": [round(x, 4) for x in w_full],
        "weights_hand": list(HAND_WEIGHTS),
        "r2_full_fit": round(r2(X, labels, w_full), 4),
        "r2_full_hand": round(r2(X, labels, HAND_WEIGHTS), 4),
        "cv_r2_fit_mean": round(mf, 4),
        "cv_r2_fit_sd": round(statistics.pstdev(cv_fit), 4),
        "cv_r2_hand_mean": round(mh, 4),
        "cv_r2_hand_sd": round(statistics.pstdev(cv_hand), 4),
        "cv_ratio": round(ratio, 2),
        "rank_match": f"{rank_ok}/{n_cv}",
        "sign_positive_rate": {k: round(v, 3) for k, v in sign_stats.items()},
        "verdict": verdict,
        "elapsed": round(time.perf_counter() - t0, 1),
    }
    with open("logs/deep_label_stability.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(f"\n总耗时 {result['elapsed']}s  → logs/deep_label_stability.json")


if __name__ == "__main__":
    main()
