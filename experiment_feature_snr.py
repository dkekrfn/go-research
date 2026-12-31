"""
experiment_feature_snr.py —— 特征级信噪比分解实验

研究目的
--------
将叶子评估拆分为 territory、liberty、center 三个手工特征，
分别测量不同原始局面之间的信号，以及同一局面在随机 rollout
扰动下的噪声。该实验用于分析特征对随机轨迹扰动的敏感性，
不是直接的棋力评测。

采样单位
--------
每条独立随机自对弈轨迹最多贡献一个局面快照；每个快照内部重复
多个 rollout，以估计组内扰动。这样可避免把同一条对局中的多个
相关快照误当成独立局面样本。

结果解释边界
------------
脚本运行后生成的结果文件才是本次实验数据的来源。不要在此处维护
手工复制的历史数值；历史结果、当前代码结果和报告结论应明确区分。
SNR 描述特征值区分局面的能力与轨迹噪声之比，不等同于围棋棋力。
"""

from __future__ import annotations

import json
import os
import random
import time

from go_board import BLACK, Board
from mcts import HAND_WEIGHTS, evaluate, extract_features
from pretrain import _snr_from_values, measure_snr
from run_metadata import build_run_metadata


FEATURE_NAMES = ["territory", "liberty", "center"]


def sample_positions(n: int, size: int, seed: int) -> list[Board]:
    """
    采样测试局面：每条独立随机自对弈轨迹只抽取一个快照。

    SNR 的组间项是不同原局面叶子均值的离散程度。若同一随机对局贡献
    多个相邻快照，这些局面会共享大量历史状态，不能把它们当作 n 个
    独立采样单位。因此这里每局只贡献一个快照；重复 rollout 仍在同一
    原局面内进行，用于估计组内扰动。
    """
    rng = random.Random(seed)
    positions: list[Board] = []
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
        candidates = game[::step]
        positions.append(rng.choice(candidates))
    return positions


def feature_snr(
    positions: list[Board],
    feature_index: int,
    rollout_len: int,
    rollouts_per: int = 8,
    seed: int = 555,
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

    return _snr_from_values(per_pos)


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
    重复测量用于观察有限样本估计的波动范围。标准差是重复测量间的
    离散程度，不应直接解释为总体置信区间。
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
    positions = sample_positions(n_positions, 9, seed)
    print(f"    完成 ({time.perf_counter() - t0:.0f}s)")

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
                    positions, fi, rlen, rollouts_per, seed=seed + rlen + rep * 1000))
            m = sum(r["snr"] for r in reps) / len(reps)
            sd = (sum((r["snr"] - m) ** 2 for r in reps) / len(reps)) ** 0.5
            entry["features"][name] = {
                "snr": round(m, 4),
                "snr_sd": round(sd, 4),
                "sigma_mu": round(sum(r["sigma_mu"] for r in reps) / len(reps), 4),
                "sigma_within": round(sum(r["sigma_within"] for r in reps) / len(reps), 4),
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
    print("    每个配置重复测；以下阈值仅作描述，不构成统计显著性检验")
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
        exceeds_descriptive_threshold = abs(delta) > 2 * noise_level
        verdict = (
            "超过描述性波动阈值（非显著性检验）"
            if exceeds_descriptive_threshold
            else "未超过描述性波动阈值"
        )
        print(f"    关掉 {s['feature']:>10}: SNR {s['snr_mean']:.3f} ± {s['snr_sd']:.3f}"
              f"  ({delta:+.3f})  {verdict}")

    return {
        "config": {
            "n_positions": len(positions),
            "rollouts_per": rollouts_per,
            "n_repeat": n_repeat,
            "rollout_lengths": rollout_lengths,
            "hand_weights": list(HAND_WEIGHTS),
            "seed": seed,
            "seed_derivation": "sample_positions=seed; feature repeats=seed+rollout+rep*1000; combo=seed+rollout; weight_sensitivity=seed+31",
        },
        "run_metadata": build_run_metadata(
            seed_manifest={
                "base_seed": seed,
                "feature_repeat_seed_formula": "seed + rollout_length + repeat_index * 1000",
                "combo_seed_formula": "seed + rollout_length",
                "weight_sensitivity_seed": seed + 31,
            },
            parameters={
                "n_positions_requested": n_positions,
                "rollouts_per": rollouts_per,
                "n_repeat": n_repeat,
                "rollout_lengths": rollout_lengths,
            },
        ),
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
