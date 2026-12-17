"""
experiment_pretrain.py —— 「预训练能不能救回信号」的对照实验（v2）

这个实验回答一个从 AlphaChip 引出的具体问题。

背景
----
第 04 节的叶子信息量实验发现：随机模拟长度从 10 增到 120 时，
叶子值信噪比从 4.70 掉到 0.80。机制是随机走子把局面搅乱，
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

============================================================
v2 相对 v1 改了什么（以及为什么）
============================================================

v1 的诊断数据（标签与特征的相关性）：
    6 局 ->  36 样本   territory=-0.360  liberty=-0.189  center=-0.151
   12 局 ->  72 样本   territory=+0.076  liberty=+0.299  center=+0.038
   24 局 -> 138 样本   territory=+0.023  liberty=-0.059  center=+0.088
   40 局 -> 240 样本   territory=+0.240  liberty=+0.003  center=-0.072

相关性随样本量增加而乱跳，说明**标签噪声盖过了信号**。两个原因：

1. **样本不独立**
   v1 一局取 6 个快照，6 个快照共用同一个终局比分。
   "240 个样本"的真实独立观测数只有 40 个 ——
   相关系数的误差棒比看上去大得多。

2. **单局比分噪声大**
   用一局的最终比分给中途快照当标签，等于把后续几十手的运气
   硬塞给了这个快照。实测：同一个局面重复续弈 6 次，
   终局比分差的标准差高达 0.55~0.69（归一化范围才 [-1,1]）。

v2 的三处修改：
- 局面从 **MCTS 自我对局**里采（不是随机对局）——
  随机对局的局面太乱，好坏局面几乎没区别，价值差异被人为抹平
- 标签 = 从该局面出发**独立续弈 K 次取平均** ——
  标签由该局面直接决定，且噪声按 sqrt(K) 缩小
- 每个局面**只采一个**快照，样本真正独立

另外新增一个关键测量：**信噪比的可靠性检验**。
SNR 本身也是有噪声的统计量（40 个局面 × 8 条轨迹），
如果不检验它的稳定性，跨方法的 SNR 比较就没有意义。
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
    fit_weights,
    measure_snr,
)


BOARD_SIZE = 9
KOMI = 7.5


# ---------------------------------------------------------------------------
# 一、局面采样：MCTS 自我对局
# ---------------------------------------------------------------------------


def sample_selfplay_positions(
    n_positions: int,
    size: int = BOARD_SIZE,
    seed: int = 4242,
    simulations: int = 20,
    rollout: int = 10,
) -> list[Board]:
    """
    从 MCTS vs MCTS 的对局里采快照。

    为什么用 MCTS 对局而不是随机对局
    ------------------------------
    随机对局的局面几乎是随机的，"好局面"和"坏局面"的价值差异很小，
    而终局结果的随机性却一样大 —— 标签里几乎没有信号。
    MCTS 对局的局面有真实的结构差异，标签才可能区分得开。

    实测（弱引擎 MCTS(15)）：好局面（多 4 子以上）当前行棋方胜率 54.2%，
    坏局面 41.7%。信号确实存在，但很弱 —— 这正是需要 K 次平均的原因。

    每局只取 1 个快照，保证样本之间相互独立。
    """
    from mcts import MCTSEngine

    rng = random.Random(seed)
    positions: list[Board] = []

    while len(positions) < n_positions:
        eng_a = MCTSEngine(1.5, simulations, seed=seed + len(positions) * 7,
                           max_rollout_moves=rollout)
        eng_b = MCTSEngine(1.5, simulations, seed=seed + len(positions) * 7 + 500,
                           max_rollout_moves=rollout)

        b = Board(size)
        game: list[Board] = []
        for _ in range(300):
            if b.is_terminal():
                break
            if b.is_exhausted():
                b = b.play(None)
                b = b.play(None)
                break
            engine = eng_a if b.to_play == BLACK else eng_b
            move, _ = engine.search(b)
            b = b.play(move)
            game.append(b.copy())

        if len(game) < 10:
            continue

        # 取中段快照：太早只有空盘，太晚已经定死
        positions.append(game[len(game) // 3])

    return positions[:n_positions]


# ---------------------------------------------------------------------------
# 二、标签：从局面出发独立续弈 K 次，取平均终局比分
# ---------------------------------------------------------------------------


def continuation_value(
    board: Board,
    seed: int,
    simulations: int = 20,
    rollout: int = 10,
    komi: float = KOMI,
) -> float:
    """
    从 board 出发，双方各用一个 MCTS 引擎续弈到终局，
    返回**从 board.to_play 视角**的归一化比分差（[-1,1]）。

    双方都用 MCTS（不是随机）：随机对局的终局结果几乎纯噪声，
    测出来的是"谁的子多"而不是"这个局面好不好"。
    """
    from mcts import MCTSEngine

    start_color = board.to_play
    b = board.copy()
    eng_a = MCTSEngine(1.5, simulations, seed=seed, max_rollout_moves=rollout)
    eng_b = MCTSEngine(1.5, simulations, seed=seed + 104729, max_rollout_moves=rollout)

    for _ in range(300):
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


def collect_labels(
    positions: list[Board],
    k: int,
    seed: int = 777,
    simulations: int = 20,
    rollout: int = 10,
    progress_every: int = 5,
    t0: float = 0.0,
) -> list[list[float]]:
    """
    每个局面做 k 次独立续弈，返回 values[i][j] = 第 i 个局面第 j 次续弈的比分差。

    保留全部 k 次的原始值（而不是只存平均），
    这样后面可以分析"标签噪声随 K 怎么缩小"，以及不同 K 下的拟合差异。
    """
    values: list[list[float]] = []
    for i, board in enumerate(positions):
        row = [
            continuation_value(
                board, seed=seed + i * 1000 + j * 37,
                simulations=simulations, rollout=rollout,
            )
            for j in range(k)
        ]
        values.append(row)
        if progress_every and (i + 1) % progress_every == 0:
            elapsed = time.perf_counter() - t0
            rate = (i + 1) / elapsed if elapsed > 0 else 0
            print(f"      {i + 1}/{len(positions)} 局面 "
                  f"({elapsed:.0f}s, {rate:.2f} 局面/秒)")
    return values


# ---------------------------------------------------------------------------
# 三、统计工具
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
    xs: list[float], ys: list[float], n_boot: int = 300, seed: int = 7
) -> tuple[float, float]:
    """
    对样本重采样，给相关系数的 95% 区间。

    为什么必须给区间而不只是点估计
    ------------------------------
    标签噪声大的时候，相关系数本身就是个噪声很大的统计量。
    只看点估计的话，"+0.24"和"0.00"没法区分，
    结论就会随样本量反复横跳 —— 这正是 v1 的失败之处。
    """
    rng = random.Random(seed)
    n = len(xs)
    vals: list[float] = []
    for _ in range(n_boot):
        idx = [rng.randrange(n) for _ in range(n)]
        vals.append(pearson([xs[i] for i in idx], [ys[i] for i in idx]))
    vals.sort()
    return vals[int(0.025 * n_boot)], vals[int(0.975 * n_boot) - 1]


def label_quality(
    positions: list[Board], labels: list[float]
) -> dict:
    """标签质量诊断：标签与各特征的相关性 + bootstrap 区间。"""
    from mcts import extract_features

    names = ["territory", "liberty", "center"]
    feats = [extract_features(b) for b in positions]
    out = {}
    for i, name in enumerate(names):
        xs = [f[i] for f in feats]
        r = pearson(xs, labels)
        lo, hi = bootstrap_ci(xs, labels)
        out[name] = {"r": round(r, 4), "ci": [round(lo, 4), round(hi, 4)]}

    ev = [evaluate(b) for b in positions]
    r = pearson(ev, labels)
    lo, hi = bootstrap_ci(ev, labels)
    out["evaluate"] = {"r": round(r, 4), "ci": [round(lo, 4), round(hi, 4)]}
    return out


# ---------------------------------------------------------------------------
# 四、信噪比的可靠性检验
# ---------------------------------------------------------------------------


def snr_reliability(
    weights: tuple[float, ...],
    positions: list[Board],
    rollout_len: int,
    n_repeat: int = 5,
    rollouts_per: int = 8,
    seed: int = 31337,
) -> dict:
    """
    同一组权重、同一批局面，重复测量 SNR 多次，看它本身有多稳。

    为什么必须做这个检查
    ------------------
    SNR = σ_μ / σ_p，是从有限样本估出来的统计量，本身有噪声。
    如果 SNR 的重复测量散布比方法之间的差异还大，
    那"pre+ft 衰减更慢"这种结论就是噪声，不能写进报告。

    这个检验把"方法的差异"和"测量本身的噪声"分开了。
    """
    from pretrain import _snr_from_values

    vals = []
    for rep in range(n_repeat):
        stats = measure_snr(
            weights, positions, rollout_len=rollout_len,
            rollouts_per=rollouts_per, seed=seed + rep * 1000,
        )
        vals.append(stats["snr"])

    m = sum(vals) / len(vals)
    sd = (sum((v - m) ** 2 for v in vals) / len(vals)) ** 0.5
    return {
        "snr_mean": round(m, 4),
        "snr_sd": round(sd, 4),
        "snr_min": round(min(vals), 4),
        "snr_max": round(max(vals), 4),
        "samples": [round(v, 4) for v in vals],
    }


# ---------------------------------------------------------------------------
# 五、主流程
# ---------------------------------------------------------------------------


def run(
    n_positions: int = 60,
    k: int = 16,
    sims: int = 20,
    rollout: int = 10,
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

    print("=" * 70)
    print("预训练对照实验 v2：预训练能不能救回信号？")
    print("=" * 70)

    # ---------- 1. 采样局面 ----------
    print(f"\n[1] 采样 {n_positions} 个局面（MCTS 自我对局）…")
    positions = sample_selfplay_positions(
        n_positions, BOARD_SIZE, seed=seed, simulations=sims, rollout=rollout
    )
    print(f"    完成 ({time.perf_counter() - t0:.0f}s)")

    # ---------- 2. 采集标签 ----------
    print(f"\n[2] 每个局面做 {k} 次独立续弈…")
    values = collect_labels(
        positions, k, seed=seed + 1, simulations=sims, rollout=rollout,
        t0=t0,
    )

    # 标签噪声的直接度量：同一局面内 k 次续弈的标准差
    within = []
    for row in values:
        m = sum(row) / len(row)
        within.append((sum((x - m) ** 2 for x in row) / len(row)) ** 0.5)
    avg_within = sum(within) / len(within)
    print(f"\n    单次续弈的标签噪声（局面内标准差均值）= {avg_within:.4f}")
    print(f"    K={k} 平均后的理论噪声 = {avg_within / (k ** 0.5):.4f}")

    # ---------- 3. 标签质量随 K 的变化 ----------
    print(f"\n[3] 标签质量随 K 的变化（相关性 [95% bootstrap 区间]）")
    print("    " + "K".ljust(6) + "territory".ljust(26) + "liberty".ljust(26) + "center")
    quality_by_k = {}
    for kk in [k_ for k_ in [1, 2, 4, 8, 16] if k_ <= k]:
        labels = [sum(row[:kk]) / kk for row in values]
        q = label_quality(positions, labels)
        quality_by_k[kk] = q
        line = "    " + str(kk).ljust(6)
        for name in ["territory", "liberty", "center"]:
            e = q[name]
            line += f"{e['r']:+.3f} [{e['ci'][0]:+.2f},{e['ci'][1]:+.2f}]".ljust(26)
        print(line)

    # 用最终 K 的标签做训练
    train = [(positions[i], sum(values[i]) / k) for i in range(len(positions))]
    quality = quality_by_k[k]
    print(f"\n    最终 K={k} 的标签质量：")
    for name, e in quality.items():
        print(f"      corr(label, {name:10}) = {e['r']:+.4f}  区间 {e['ci']}")

    # ---------- 4. 拟合各组权重 ----------
    print("\n[4] 拟合权重…")
    perturbed = collect_perturbed_positions(
        train, n_rollouts=ft_rollouts, max_rollout=ft_max_rollout, seed=seed + 2
    )
    print(f"    微调样本 {len(perturbed)} 个（扰动局面，标签=原局面价值）")

    w_pre = fit_weights(train, alpha=1e-2)
    combined = train + perturbed
    w_preft = fit_weights(combined, alpha=1e-2)
    w_ft = fit_weights(perturbed, alpha=1e-2)

    print(f"    手工权重     = {tuple(round(v, 4) for v in HAND_WEIGHTS)}")
    print(f"    预训练权重   = {tuple(round(v, 4) for v in w_pre)}")
    print(f"    预训练+微调  = {tuple(round(v, 4) for v in w_preft)}")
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

    # ---------- 5. 信噪比测量 ----------
    print(f"\n[5] 测量信噪比（{n_test_positions} 个测试局面 × {rollouts_per} 条轨迹）…")
    test_positions = _sample_test_positions(n_test_positions, BOARD_SIZE, seed + 999)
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

    # ---------- 6. 衰减率 ----------
    print("\n[6] 衰减率（SNR 从最短到最长 rollout 的下降倍数）")
    decay = {}
    for key in weights:
        by_r = {r["rollout"]: r["snr"] for r in rows if r["method"] == key}
        lo = by_r.get(min(rollout_lengths))
        hi = by_r.get(max(rollout_lengths))
        if lo and hi:
            decay[key] = round(lo / hi, 3)
            print(f"    {labels_cn[key]:<12} {lo:.3f} → {hi:.3f}   衰减 {decay[key]:.2f} 倍")

    # ---------- 7. SNR 自身的可靠性 ----------
    print("\n[7] SNR 测量本身的可靠性（同权重重复测 5 次）")
    reliability = {}
    for key in weights:
        rel = snr_reliability(
            weights[key], test_positions, rollout_len=max(rollout_lengths),
            rollouts_per=rollouts_per, seed=seed + 555,
        )
        reliability[key] = rel
        print(f"    {labels_cn[key]:<12} 均值 {rel['snr_mean']:.3f} ± {rel['snr_sd']:.3f} "
              f"(范围 {rel['snr_min']:.3f}~{rel['snr_max']:.3f})")

    spread = max(r["snr_sd"] for r in reliability.values())
    print(f"\n    最大重复测量标准差 = {spread:.3f}")
    print("    → 若方法之间的 SNR 差异小于这个量级，差异就属于噪声。")

    weight_table = {
        "hand": {"territory": HAND_WEIGHTS[0], "liberty": HAND_WEIGHTS[1], "center": HAND_WEIGHTS[2]},
        "pre": {"territory": round(w_pre[0], 4), "liberty": round(w_pre[1], 4), "center": round(w_pre[2], 4)},
        "pre+ft": {"territory": round(w_preft[0], 4), "liberty": round(w_preft[1], 4), "center": round(w_preft[2], 4)},
        "ft": {"territory": round(w_ft[0], 4), "liberty": round(w_ft[1], 4), "center": round(w_ft[2], 4)},
    }

    return {
        "config": {
            "n_positions": len(positions),
            "k_repeats": k,
            "simulations": sims,
            "rollout": rollout,
            "n_test_positions": n_test_positions,
            "rollouts_per": rollouts_per,
            "rollout_lengths": rollout_lengths,
            "ft_rollouts": ft_rollouts,
            "ft_max_rollout": ft_max_rollout,
            "train_samples": len(train),
            "finetune_samples": len(perturbed),
            "label_noise_single": round(avg_within, 4),
            "label_noise_at_k": round(avg_within / (k ** 0.5), 4),
        },
        "label_quality_by_k": quality_by_k,
        "label_quality": quality,
        "points": rows,
        "decay": decay,
        "weights": weight_table,
        "snr_reliability": reliability,
        "elapsed": round(time.perf_counter() - t0, 1),
    }


def _sample_test_positions(n_positions: int, size: int, seed: int) -> list[Board]:
    """
    采样测试局面（与训练集**不重叠**）。

    用随机对局采样是可以的：信噪比指标不需要外部真值，
    只要求局面在分布上有代表性。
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
        if not game:
            continue
        step = max(1, len(game) // 8)
        for snap in game[::step]:
            positions.append(snap)
            if len(positions) >= n_positions:
                break
    return positions[:n_positions]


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
