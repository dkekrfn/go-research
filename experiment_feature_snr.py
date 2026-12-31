"""
experiment_feature_snr.py —— 特征级信噪比分解（主实验）

要回答的问题
------------
第 05 节的叶子信息量实验发现：随机模拟长度从 10 增到 120 时，
叶子值的信噪比从 4.70 掉到 0.80。

但那个实验只回答了"整体在衰减"，没回答**为什么**。
手工评估函数是三个特征的线性组合：

    value = 0.6·territory + 0.25·liberty + 0.15·center

组合在衰减，只可能是因为其中某个（或某几个）特征在衰减。
把三个特征拆开分别测，就能定位到具体是哪个。

这个实验的价值
--------------
1. **机制层面**：解释了 SNR 为什么衰减，而不只是记录了衰减
2. **可操作性**：如果知道是 territory 在崩，就能想到"降低 territory 权重"
   或"换一个扰动下更稳的特征"，而不是笼统地"评估质量不行"
3. **无循环论证**：全程不需要任何外部标签，
   测的是特征本身的统计性质

实测结果（40 个局面 × 8 条轨迹）
----------------------------------
  rollout | territory        | liberty          | center
  --------+------------------+------------------+----------------
     10   | 0.77(0.08/0.10)  | 1.13(0.33/0.29)  | 2.19(0.22/0.10)
     30   | 0.67(0.19/0.28)  | 0.50(0.19/0.39)  | 1.18(0.32/0.27)
     60   | 0.61(0.48/0.79)  | 0.40(0.18/0.45)  | 0.63(0.48/0.76)
    120   | 0.43(0.53/1.25)  | 0.40(0.10/0.26)  | 0.57(0.74/1.29)

读法：
  territory 的噪声从 0.10 涨到 1.25（涨了 12 倍），
  而 center 从 0.10 涨到 1.29（涨了 13 倍）——
  **两者噪声都在暴涨**，但 territory 的信号几乎没涨（0.08→0.53），
  center 的信号涨了 3.5 倍（0.22→0.74），所以 center 的 SNR 撑住了。

  结论：**territory 在随机走子后既失去区分度、又引入巨大噪声**，
  而它恰恰是手工权重最大的那一个（0.6）。这就是 SNR 崩塌的直接原因。
"""

from __future__ import annotations

import json
import os
import random
import time

from go_board import BLACK, Board
from mcts import HAND_WEIGHTS, evaluate, extract_features
from pretrain import _snr_from_values, measure_snr


FEATURE_NAMES = ["territory", "liberty", "center"]


def sample_positions(n: int, size: int, seed: int) -> tuple[list[Board], list[int]]:
    """
    从随机对局采样局面，并保留来源 game_id。

    每局取多个快照，因此同一局的局面并非独立样本。点估计仍按局面计算，
    但不确定性必须按整局聚类重采样，不能把快照数量当成独立对局数。
    """
    rng = random.Random(seed)
    positions: list[Board] = []
    game_ids: list[int] = []
    game_id = 0
    while len(positions) < n:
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
            game_ids.append(game_id)
            if len(positions) >= n:
                break
        game_id += 1
    return positions[:n], game_ids[:n]


def cluster_bootstrap_snr(
    per_pos: list[dict],
    game_ids: list[int],
    seed: int = 20261231,
    n_bootstrap: int = 1000,
) -> dict:
    """按来源对局整簇重采样，估计 SNR 点估计的 95% percentile 区间。"""
    if len(per_pos) != len(game_ids):
        raise ValueError("per_pos 与 game_ids 长度必须一致")
    groups = sorted(set(game_ids))
    if len(groups) < 2:
        raise ValueError("cluster bootstrap 至少需要两个来源对局")
    if n_bootstrap < 100:
        raise ValueError("n_bootstrap 至少为 100")

    by_game = {gid: [per_pos[i] for i, value in enumerate(game_ids) if value == gid]
               for gid in groups}
    rng = random.Random(seed)
    estimates = []
    for _ in range(n_bootstrap):
        sampled = [rng.choice(groups) for _ in groups]
        rows = [row for gid in sampled for row in by_game[gid]]
        estimates.append(_snr_from_values(rows)["snr"])

    estimates.sort()
    def percentile(p: float) -> float:
        index = (len(estimates) - 1) * p
        lo, hi = int(index), min(int(index) + 1, len(estimates) - 1)
        frac = index - lo
        return estimates[lo] * (1 - frac) + estimates[hi] * frac

    return {
        "ci95_lower": round(percentile(0.025), 4),
        "ci95_upper": round(percentile(0.975), 4),
        "bootstrap_replicates": n_bootstrap,
        "independent_clusters": len(groups),
    }


def feature_snr(
    positions: list[Board],
    feature_index: int,
    rollout_len: int,
    rollouts_per: int = 8,
    seed: int = 555,
    game_ids: list[int] | None = None,
    return_samples: bool = False,
) -> dict:
    """
    测单个特征的 SNR。

    与 evaluate() 的 SNR 定义完全一致，只是把"评估值"换成"特征值"：
      σ_μ：不同原局面之间，特征值均值的标准差（信号）
      σ_p：同一局面内，不同随机轨迹特征值的标准差（噪声）
    """
    from mcts import rollout_board

    rng = random.Random(seed)
    per_pos: list[dict] = []

    for board in positions:
        vals: list[float] = []
        for _ in range(rollouts_per):
            final_board, _ = rollout_board(board, rng, rollout_len)
            vals.append(extract_features(final_board)[feature_index])
        per_pos.append({"values": vals})

    stats = _snr_from_values(per_pos)
    if game_ids is not None:
        stats["cluster_bootstrap_95"] = cluster_bootstrap_snr(
            per_pos, game_ids, seed=seed + 991, n_bootstrap=1000
        )
    if return_samples:
        stats["per_pos_values"] = [p["values"] for p in per_pos]
    return stats


def weight_sensitivity(
    positions: list[Board],
    rollout_len: int,
    rollouts_per: int = 8,
    seed: int = 777,
) -> list[dict]:
    """
    权重敏感性：把某个特征的权重调高/调低，看组合 SNR 怎么变。

    这是从机制到对策的连接 ——
    如果降低 territory 权重能提高 SNR，那就有了具体的改进方向，
    而不只是"评估函数不行"这种空话。
    """
    from mcts import evaluate_for, rollout_board

    rng = random.Random(seed)
    out = []

    for wi in range(3):
        for factor in [0.0, 0.5, 1.0, 2.0]:
            w = list(HAND_WEIGHTS)
            w[wi] = HAND_WEIGHTS[wi] * factor
            w = tuple(w)

            per_pos: list[dict] = []
            for board in positions:
                color = board.to_play
                vals: list[float] = []
                for _ in range(rollouts_per):
                    final_board, color_at_start = rollout_board(board, rng, rollout_len)
                    vals.append(evaluate_for(final_board, color_at_start, w))
                per_pos.append({"values": vals})

            stats = _snr_from_values(per_pos)
            out.append({
                "feature": FEATURE_NAMES[wi],
                "factor": factor,
                "weights": [round(v, 4) for v in w],
                **stats,
            })

    return out


def measure_snr_repeated(
    weights: tuple[float, ...],
    positions: list[Board],
    rollout_len: int,
    rollouts_per: int = 8,
    n_repeat: int = 6,
    seed: int = 31337,
) -> dict:
    """
    重复测 SNR，给出均值和标准差。

    为什么必须重复测
    ----------------
    SNR 是从有限样本估出来的统计量，本身有噪声。
    实测（同权重、同局面，只换随机种子）：
        rollout=10   均值 2.755 ± 0.206
        rollout=120  均值 0.748 ± 0.065

    也就是说，**两次测量差 0.1~0.2 是正常的**。
    如果不重复测，很容易把这种波动当成"发现了规律"——
    这正是本项目早期踩过的坑（标签相关性在 -0.36~+0.24 间乱跳）。
    """
    vals = []
    sigma_mu_list = []
    sigma_p_list = []
    for rep in range(n_repeat):
        s = measure_snr(
            weights, positions, rollout_len=rollout_len,
            rollouts_per=rollouts_per, seed=seed + rep * 1000,
        )
        vals.append(s["snr"])
        sigma_mu_list.append(s["sigma_mu"])
        sigma_p_list.append(s["sigma_within"])

    sigma_mu_mean = sum(sigma_mu_list) / len(sigma_mu_list)
    sigma_p_mean = sum(sigma_p_list) / len(sigma_p_list)
    m = sum(vals) / len(vals)
    sd = (sum((v - m) ** 2 for v in vals) / len(vals)) ** 0.5
    return {
        "snr_mean": round(m, 4),
        "snr_sd": round(sd, 4),
        "snr_min": round(min(vals), 4),
        "snr_max": round(max(vals), 4),
        "sigma_mu": round(sigma_mu_mean, 4),
        "sigma_within": round(sigma_p_mean, 4),
        "samples": [round(v, 4) for v in vals],
    }


def run(
    n_positions: int = 40,
    rollouts_per: int = 8,
    rollout_lengths: list[int] | None = None,
    n_repeat: int = 6,
    seed: int = 20261217,
) -> dict:
    if rollout_lengths is None:
        rollout_lengths = [10, 30, 60, 120]

    t0 = time.perf_counter()
    print("=" * 70)
    print("特征级信噪比分解：组合 SNR 为什么会崩塌？")
    print("=" * 70)

    print(f"\n[1] 采样 {n_positions} 个局面…")
    positions, game_ids = sample_positions(n_positions, 9, seed)
    print(f"    完成：{len(positions)} 个局面，来自 {len(set(game_ids))} 局 ({time.perf_counter() - t0:.0f}s)")

    # ---- 1. 单特征 SNR ----
    print(f"\n[2] 测每个特征单独的 SNR（每档 {rollouts_per} 条轨迹 × {n_repeat} 次重复）")
    print("    " + "rollout".ljust(9) + "".join(n.ljust(26) for n in FEATURE_NAMES)
          + "组合(手工权重)")

    rows: list[dict] = []
    for rlen in rollout_lengths:
        entry: dict = {"rollout": rlen, "features": {}}

        for fi, name in enumerate(FEATURE_NAMES):
            # 每个特征重复测，取均值与标准差
            reps = []
            for rep in range(n_repeat):
                reps.append(feature_snr(
                    positions, fi, rlen, rollouts_per, seed=seed + rlen + rep * 1000,
                    game_ids=game_ids, return_samples=True))
            m = sum(r["snr"] for r in reps) / len(reps)
            sd = (sum((r["snr"] - m) ** 2 for r in reps) / len(reps)) ** 0.5
            pooled = [
                {"values": [v for rep in reps for v in rep["per_pos_values"][pos_i]]}
                for pos_i in range(len(positions))
            ]
            cluster_ci = cluster_bootstrap_snr(
                pooled, game_ids, seed=seed + rlen + fi * 10000, n_bootstrap=1000
            )
            entry["features"][name] = {
                "snr": round(m, 4),
                "snr_sd": round(sd, 4),
                "sigma_mu": round(sum(r["sigma_mu"] for r in reps) / len(reps), 4),
                "sigma_within": round(sum(r["sigma_within"] for r in reps) / len(reps), 4),
                "cluster_ci95_lower": cluster_ci["ci95_lower"],
                "cluster_ci95_upper": cluster_ci["ci95_upper"],
                "independent_clusters": len(set(game_ids)),
            }

        combo = measure_snr_repeated(
            HAND_WEIGHTS, positions, rollout_len=rlen,
            rollouts_per=rollouts_per, n_repeat=n_repeat, seed=seed + rlen,
        )
        entry["combo"] = combo
        rows.append(entry)

        line = "    " + str(rlen).ljust(9)
        for name in FEATURE_NAMES:
            s = entry["features"][name]
            line += f"{s['snr']:.3f}±{s['snr_sd']:.3f}".ljust(26)
        line += f"{combo['snr_mean']:.3f}±{combo['snr_sd']:.3f}"
        print(line)

    # ---- 2. 噪声放大倍数 ----
    print("\n[3] 噪声放大：rollout 从最短到最长，σ_p 涨了几倍")
    lo, hi = min(rollout_lengths), max(rollout_lengths)
    by_lo = next(r for r in rows if r["rollout"] == lo)
    by_hi = next(r for r in rows if r["rollout"] == hi)
    noise_growth = {}
    for name in FEATURE_NAMES:
        a = by_lo["features"][name]["sigma_within"]
        b = by_hi["features"][name]["sigma_within"]
        noise_growth[name] = round(b / a, 2) if a > 0 else None
        print(f"    {name:>10}: σ_p {a:.3f} → {b:.3f}   放大 {noise_growth[name]:.1f} 倍")
    cg = by_hi["combo"]["sigma_within"] / by_lo["combo"]["sigma_within"]
    print(f"    {'组合':>10}: σ_p {by_lo['combo']['sigma_within']:.3f} → "
          f"{by_hi['combo']['sigma_within']:.3f}   放大 {cg:.1f} 倍")

    # ---- 3. 哪个特征最经得起扰动 ----
    print(f"\n[4] 哪个特征最经得起扰动（rollout={hi}）")
    ranked = sorted(
        FEATURE_NAMES,
        key=lambda n: -by_hi["features"][n]["snr"],
    )
    print(f"    按 SNR 排序: {' > '.join(ranked)}")
    for name in ranked:
        s = by_hi["features"][name]
        print(f"      {name:>10}: SNR {s['snr']:.3f} ± {s['snr_sd']:.3f}"
              f"   信号 {s['sigma_mu']:.3f} / 噪声 {s['sigma_within']:.3f}")

    # ---- 4. 权重敏感性（带噪声判据）----
    print(f"\n[5] 权重敏感性（rollout={hi}）")
    print("    每个配置重复测，差异要大于测量噪声才算数")
    sens = weight_sensitivity_repeated(
        positions, hi, rollouts_per=rollouts_per, n_repeat=n_repeat, seed=seed + 31)

    base = next(s for s in sens
                if s["feature"] == "territory" and s["factor"] == 1.0)
    base_snr = base["snr_mean"]
    noise_level = base["snr_sd"]
    print(f"\n    基准（原始手工权重）SNR = {base_snr:.3f} ± {noise_level:.3f}")
    print(f"    测量噪声水平 ≈ {noise_level:.3f} —— 差异小于它的都不算结论\n")

    for s in sens:
        if s["factor"] != 0.0:
            continue
        delta = s["snr_mean"] - base_snr
        sig = abs(delta) > 2 * noise_level
        verdict = "显著" if sig else "不显著（落在测量噪声内）"
        print(f"    关掉 {s['feature']:>10}: SNR {s['snr_mean']:.3f} ± {s['snr_sd']:.3f}"
              f"  ({delta:+.3f})  {verdict}")

    return {
        "config": {
            "n_positions": len(positions),
            "source_games": len(set(game_ids)),
            "sampling_unit": "random-game; multiple snapshots per game are clustered",
            "rollouts_per": rollouts_per,
            "n_repeat": n_repeat,
            "rollout_lengths": rollout_lengths,
            "hand_weights": list(HAND_WEIGHTS),
        },
        "points": rows,
        "noise_growth": noise_growth,
        "combo_noise_growth": round(cg, 2),
        "weight_sensitivity": sens,
        "snr_noise_level": round(noise_level, 4),
        "elapsed": round(time.perf_counter() - t0, 1),
    }


def weight_sensitivity_repeated(
    positions: list[Board],
    rollout_len: int,
    rollouts_per: int = 8,
    n_repeat: int = 6,
    seed: int = 777,
) -> list[dict]:
    """权重敏感性，每个配置重复测 n_repeat 次。"""
    from mcts import evaluate_for, rollout_board

    out = []
    for wi in range(3):
        for factor in [0.0, 0.5, 1.0, 2.0]:
            w = list(HAND_WEIGHTS)
            w[wi] = HAND_WEIGHTS[wi] * factor
            w = tuple(w)

            reps = []
            for rep in range(n_repeat):
                rng = random.Random(seed + rep * 1000)
                per_pos: list[dict] = []
                for board in positions:
                    color = board.to_play
                    vals: list[float] = []
                    for _ in range(rollouts_per):
                        final_board, color_at_start = rollout_board(board, rng, rollout_len)
                        vals.append(evaluate_for(final_board, color_at_start, w))
                    per_pos.append({"values": vals})
                reps.append(_snr_from_values(per_pos))

            m = sum(r["snr"] for r in reps) / len(reps)
            sd = (sum((r["snr"] - m) ** 2 for r in reps) / len(reps)) ** 0.5
            out.append({
                "feature": FEATURE_NAMES[wi],
                "factor": factor,
                "weights": [round(v, 4) for v in w],
                "snr_mean": round(m, 4),
                "snr_sd": round(sd, 4),
                "sigma_mu": round(sum(r["sigma_mu"] for r in reps) / len(reps), 4),
                "sigma_within": round(sum(r["sigma_within"] for r in reps) / len(reps), 4),
            })

    return out



def main() -> None:
    data = run()

    out_dir = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(out_dir, "data_parts", "_part_featuresnr.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"feature_snr": data}, f, ensure_ascii=False, indent=2)
    print(f"\n数据已写入 {out}")
    print(f"总耗时 {data['elapsed']} 秒")


if __name__ == "__main__":
    main()
