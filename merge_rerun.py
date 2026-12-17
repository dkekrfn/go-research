"""
merge_rerun.py —— 把分批重跑的实验结果合并回网站数据

背景：这一轮修复了 MCTS 的探索折扣（未访问分支的探索分被多乘了 0.1，
导致算力塌到单一分支）。修复后所有依赖搜索的实验都必须重跑，
否则网站上的数字和代码对不上。

为什么需要这个脚本：
  experiments.py 的 --only 模式会写 site/data.json，多个进程并行时
  会互相覆盖。这个脚本把各组结果分别收进 logs/_run_*.json，
  最后一次性合并，顺便把 data_parts/ 的分片精简成「一个分片一个键」，
  避免旧数据混进新数据。

用法：
    python merge_rerun.py            # 合并已有的 run 文件
    python merge_rerun.py --report   # 只看各组状态，不写入
"""

from __future__ import annotations

import argparse
import glob
import json
import math
import os
from datetime import datetime

# run 文件名 -> 它负责的顶层键
RUN_GROUPS: dict[str, list[str]] = {
    "winrate": ["win_rate", "win_rate_vs_random"],
    "scaling": ["scaling"],
    "leaf": ["leaf_eval"],
    "ladder": ["ladder"],
    "leaffocus": ["leaf_focus"],
    "rollout": ["rollout_sweep"],
    "leafinfo": ["leaf_info"],
    "distribution": ["distribution"],
}

# 顶层键 -> data_parts/ 里的分片文件名
PART_FILES: dict[str, str] = {
    "win_rate": "_part_winrate.json",
    "win_rate_vs_random": "_part_winrate.json",
    "scaling": "_part_scaling.json",
    "leaf_eval": "_part_leafeval.json",
    "ladder": "_part_ladder.json",
    "leaf_focus": "_part_leaffocus.json",
    "rollout_sweep": "_part_rollout.json",
    "leaf_info": "_part_leafinfo.json",
    "distribution": "_part_distribution.json",
    # 特征 SNR 由 experiment_feature_snr.py 直接写进 data_parts/，
    # 合并时再搬进 site/data.json —— 这里也要登记，否则会被当成过期分片删掉
    "feature_snr": "_part_featuresnr.json",
    # 出路 A 基准标签：experiment_baseline_labels.py 直接写进 data_parts/
    "baseline_labels": "_part_baseline.json",
}


def load(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def sanitize(obj):
    """
    把 NaN / Infinity 这类数值换成 None。

    Python 的 json.dump 默认 allow_nan=True，会写出 `Infinity` / `NaN` ——
    这**不是合法 JSON**，浏览器的 JSON.parse 会直接抛错，
    于是内联数据和 data.json 两条路同时断掉，整页图表全渲染不出来。
    这个坑踩过一次：cv_ratio 在分母为负时算出 Infinity。
    """
    if isinstance(obj, dict):
        return {k: sanitize(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize(v) for v in obj]
    if isinstance(obj, float) and not math.isfinite(obj):
        return None
    return obj


def main() -> None:
    ap = argparse.ArgumentParser(description="合并重跑的实验数据")
    ap.add_argument("--report", action="store_true", help="只报告状态，不写入")
    args = ap.parse_args()

    site_data_path = os.path.join("site", "data.json")
    base = load(site_data_path) if os.path.exists(site_data_path) else {}

    merged: dict = dict(base)
    status: list[tuple[str, str, str]] = []

    for group, keys in RUN_GROUPS.items():
        run_path = os.path.join("logs", f"_run_{group}.json")
        if not os.path.exists(run_path):
            status.append((group, "缺失", "—"))
            continue
        part = load(run_path)
        got = [k for k in keys if k in part]
        if not got:
            status.append((group, "无结果", "—"))
            continue
        for k in got:
            merged[k] = part[k]
        status.append((group, "✅ 已更新", ", ".join(got)))

    # 特征 SNR 是独立脚本，直接写进 data_parts/
    snr_path = os.path.join("data_parts", "_part_featuresnr.json")
    if os.path.exists(snr_path):
        snr = load(snr_path)
        if "feature_snr" in snr:
            merged["feature_snr"] = snr["feature_snr"]
            status.append(("featuresnr", "✅ 已更新", "feature_snr"))

    # 深搜索标签稳定性检验：独立脚本，输出到 logs/
    deep_path = os.path.join("logs", "deep_label_stability.json")
    if os.path.exists(deep_path):
        # cv_ratio 在手工权重 R² 为负时是 Infinity —— sanitize 会把它转成 None
        merged["deep_label_stability"] = load(deep_path)
        status.append(("deep_stability", "✅ 已更新", "deep_label_stability"))

    # 出路 A：局面方 vs 强基准引擎，独立脚本直接写进 data_parts/
    base_path = os.path.join("data_parts", "_part_baseline.json")
    if os.path.exists(base_path):
        base_part = load(base_path)
        if "baseline_labels" in base_part:
            merged["baseline_labels"] = base_part["baseline_labels"]
            status.append(("baseline_labels", "✅ 已更新", "baseline_labels"))

    print("重跑结果状态：")
    for g, st, detail in status:
        print(f"  {g:<14} {st:<10} {detail}")

    if args.report:
        return

    # meta 更新
    elapsed = sum(
        load(os.path.join("logs", f"_run_{g}.json")).get("meta", {}).get("total_seconds", 0)
        for g in RUN_GROUPS
        if os.path.exists(os.path.join("logs", f"_run_{g}.json"))
    )
    merged["meta"] = {
        "total_seconds": round(elapsed, 1),
        "python_version": "3.13",
        "rerun_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "note": "探索折扣修复后重跑（未访问分支不再乘 0.1）",
    }

    # 写入前统一清洗：NaN / Infinity 不是合法 JSON，浏览器读不了
    merged = sanitize(merged)

    for out in ("data.json", site_data_path):
        with open(out, "w", encoding="utf-8") as f:
            # allow_nan=False：sanitize 之后不该再有 NaN/Infinity，
            # 真出现了就让这里直接报错，别再悄悄写出浏览器读不了的 JSON
            json.dump(merged, f, ensure_ascii=False, indent=2, allow_nan=False)
        print(f"  已写入 {out}")

    # 精简分片：一个分片只放一个键，避免旧数据覆盖新数据
    os.makedirs("data_parts", exist_ok=True)
    written = set()
    for key, fname in PART_FILES.items():
        if key not in merged:
            continue
        with open(os.path.join("data_parts", fname), "w", encoding="utf-8") as f:
            json.dump({key: merged[key]}, f, ensure_ascii=False, indent=2, allow_nan=False)
        written.add(fname)
        print(f"  已写入 data_parts/{fname}  ← {key}")

    # 清掉不再对应任何键的旧分片
    # ⚠️ protected 里是"被独立脚本直接写入 data_parts/ 的源文件"
    #    （_part_featuresnr.json、_part_baseline.json）。它们同时也是合并的输入，
    #    如果按"没被本次写入"就删，会把刚跑出来的源数据删掉 —— 踩过一次。
    protected = set(PART_FILES.values())
    for old in glob.glob(os.path.join("data_parts", "*.json")):
        name = os.path.basename(old)
        if name not in written and name not in protected:
            os.remove(old)
            print(f"  已删除过期分片 {name}")

    print("\n最终包含的实验组：")
    for key in sorted(k for k in merged if k not in ("meta", "board_size", "komi", "protocol")):
        print(f"  - {key}")


if __name__ == "__main__":
    main()
