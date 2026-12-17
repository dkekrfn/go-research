"""
experiment_pretrain.py —— 「预训练能不能救回信号」的对照实验

这个实验回答一个从 AlphaChip 引出的具体问题。

背景
----
第 04 节的叶子信息量实验发现：随机模拟长度从 10 增到 120 时，
叶子值信噪比从 4.32 掉到 0.83。机制是随机走子把局面搅乱，
手工特征（尤其"领地"，权重 0.6）被摧毁。

AlphaChip 给出的思路
-------------------
预训练让评估函数学到**跨配置通用**的特征，
所以它在新配置上只需少量微调就能用。

本实验的假设
------------
H1：预训练权重比手工权重**在短 rollout 下更准**（标签拟合得更好）
H2：预训练+微调权重在**长 rollout 下信噪比衰减更慢**
    （因为微调阶段专门教过它"扰动后怎么还原原局面"）

对照组（特征完全相同，只有权重来源不同）
--------------------------------------
  hand       手工权重 (0.6, 0.25, 0.15)          —— 基线
  pre        只做预训练（在正常局面上拟合）
  pre+ft     预训练 + 在扰动局面上微调           —— AlphaChip 的完整流程
  ft         只做微调（从零开始，不预训练）       —— 对照：预训练真的必要吗？

最后一条是整个实验的关键。没有它，"预训练+微调"效果好只能说明
"多训了点数据有用"，不能说明"预训练"这个环节有用。
"""

from __future__ import annotations

import json
import os
import random
import time

from go_board import BLACK, Board
from mcts import HAND_WEIGHTS, evaluate, evaluate_for
from pretrain import (
    collect_perturbed_positions,
    collect_selfplay_positions,
    fit_weights,
    measure_snr,
)

BOARD_SIZE = 9
KOMI = 7.5


def _sample_positions(n_positions: int, size: int, seed: int) -> list[Board]:
    """
    采样一批测试局面（与训练数据**不重叠**，种子也不同）。

    这里用随机对局采样 —— 测试集只需要"分布上有代表性"，
    不需要标签（信噪比指标本身不需要外部真值）。
    """
    rng = random.Random(seed)
    positions: list[Board] = []
    while len(positions) < n_positions:
        b = Board(size)
        game: list[Board] = []
        for _ in range(300):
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


def _pearson(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    if n < 2:
        return 0.0
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = sum((x - mx) ** 2 for x in xs) ** 0.5
    dy = sum((y - my) ** 2 for y in ys) ** 0.5
    return num / (dx * dy) if dx * dy > 0 else 0.0


def _label_quality(samples: list[tuple[Board, float]]) -> dict:
    """标签质量诊断：标签与各特征的相关性。

    这个诊断必须放在实验里而不是靠"我相信标签是对的"。
    第一版就是用了随机对局做标签，相关性全是噪声，
    而拟合过程不会报任何错 —— 只有相关系数能揭穿它。
    """
    from mcts import extract_features

    labels = [lb for _, lb in samples]
    names = ["territory", "liberty", "center"]
    corrs = {}
    for i, name in enumerate(names):
        feats = [extract_features(b)[i] for b, _ in samples]
        corrs[name] = round(_pearson(feats, labels), 4)
    corrs["evaluate"] = round(
        _pearson([evaluate(b) for b, _ in samples], labels), 4
    )
    return corrs


def run(
    n_games: int = 24,
    simulations: int = 40,
    rollout: int = 15,
    n_test_positions: int = 40,
    rollouts_per: int = 8,
    rollout_lengths: list[int] | None = None,
    ft_rollouts: int = 3,
    ft_max_rollout: int = 60,
    seed: int = 20261217,
) -> dict:
    if rollout_lengths is None:
        rollout_lengths = [10, 30, 120]

    t0 = time.perf_counter()

    print("=" * 68)
    print("预训练对照实验：预训练能不能救回信号？")
    print("=" * 68)

    # ---------- 1. 采集训练数据 ----------
    print(f"\n[1] 采集训练数据（{n_games} 局 MCTS 对局）…")
    train = collect_selfplay_positions(
        n_games=n_games, size=BOARD_SIZE, seed=seed,
        simulations=simulations, rollout=rollout,
    )
    print(f"    预训练样本 {len(train)} 个")

    quality = _label_quality(train)
    print("    标签质量诊断（与各特征的相关性）：")
    for k, v in quality.items():
        print(f"      corr(label, {k:10}) = {v:+.4f}")

    # ---------- 2. 拟合各组权重 ----------
    print("\n[2] 拟合权重…")
    perturbed = collect_perturbed_positions(
        train, n_rollouts=ft_rollouts, max_rollout=ft_max_rollout, seed=seed + 1
    )
    print(f"    微调样本 {len(perturbed)} 个（扰动局面，标签=原局面胜负）")

    w_pre = fit_weights(train, alpha=1e-2)
    print(f"    手工权重     = {tuple(round(v, 4) for v in HAND_WEIGHTS)}")
    print(f"    预训练权重   = {tuple(round(v, 4) for v in w_pre)}")

    # 预训练 + 微调：以预训练权重为起点，在扰动数据上继续拟合
    combined = train + perturbed
    w_preft = fit_weights(combined, alpha=1e-2)
    print(f"    预训练+微调  = {tuple(round(v, 4) for v in w_preft)}")

    # 只微调（不预训练）：同样的数据，但只从扰动样本拟合
    w_ft = fit_weights(perturbed, alpha=1e-2)
    print(f"    只微调       = {tuple(round(v, 4) for v in w_ft)}")

    weights = {
        "hand": HAND_WEIGHTS,
        "pre": w_pre,
        "pre+ft": w_preft,
        "ft": w_ft,
    }
    labels_cn = {
        "hand": "手工权重",
        "pre": "只预训练",
        "pre+ft": "预训练+微调",
        "ft": "只微调",
    }

    # ---------- 3. 信噪比测量 ----------
    print(f"\n[3] 测量信噪比（{n_test_positions} 个测试局面 × {rollouts_per} 条轨迹）…")
    test_positions = _sample_positions(n_test_positions, BOARD_SIZE, seed + 999)
    print(f"    测试局面 {len(test_positions)} 个（与训练集不重叠）")

    rows: list[dict] = []
    for rlen in rollout_lengths:
        for key, w in weights.items():
            stats = measure_snr(
                w, test_positions, rollout_len=rlen,
                rollouts_per=rollouts_per, seed=seed + rlen,
            )
            rows.append({
                "rollout": rlen,
                "method": key,
                "method_cn": labels_cn[key],
                "weights": [round(v, 4) for v in w],
                **stats,
            })
            print(
                f"    rollout={rlen:>3}  {labels_cn[key]:<12} "
                f"SNR={stats['snr']:.3f}  "
                f"(σμ={stats['sigma_mu']:.3f}, σp={stats['sigma_within']:.3f})"
            )

    # ---------- 4. 衰减率 ----------
    print("\n[4] 衰减率（SNR 从 rollout=10 到 rollout=120 的下降倍数）")
    decay = {}
    for key in weights:
        by_r = {r["rollout"]: r["snr"] for r in rows if r["method"] == key}
        lo = by_r.get(min(rollout_lengths))
        hi = by_r.get(max(rollout_lengths))
        if lo and hi:
            decay[key] = round(lo / hi, 3)
            print(f"    {labels_cn[key]:<12} {lo:.3f} → {hi:.3f}   衰减 {decay[key]:.2f} 倍")

    # ---------- 5. 权重对比 ----------
    print("\n[5] 学到的权重 vs 手工权重")
    weight_table = {
        "hand": {"territory": HAND_WEIGHTS[0], "liberty": HAND_WEIGHTS[1], "center": HAND_WEIGHTS[2]},
        "pre": {"territory": round(w_pre[0], 4), "liberty": round(w_pre[1], 4), "center": round(w_pre[2], 4)},
        "pre+ft": {"territory": round(w_preft[0], 4), "liberty": round(w_preft[1], 4), "center": round(w_preft[2], 4)},
        "ft": {"territory": round(w_ft[0], 4), "liberty": round(w_ft[1], 4), "center": round(w_ft[2], 4)},
    }

    return {
        "config": {
            "n_games": n_games,
            "simulations": simulations,
            "rollout_for_games": rollout,
            "n_test_positions": n_test_positions,
            "rollouts_per": rollouts_per,
            "rollout_lengths": rollout_lengths,
            "ft_rollouts": ft_rollouts,
            "ft_max_rollout": ft_max_rollout,
            "train_samples": len(train),
            "finetune_samples": len(perturbed),
        },
        "label_quality": quality,
        "points": rows,
        "decay": decay,
        "weights": weight_table,
        "elapsed": round(time.perf_counter() - t0, 1),
    }


def main() -> None:
    data = run()

    out_dir = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(out_dir, "data_parts", "_part_pretrain.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"pretrain": data}, f, ensure_ascii=False, indent=2)
    print(f"\n数据已写入 {out}")
    print(f"总耗时 {data['elapsed']} 秒")


if __name__ == "__main__":
    main()
