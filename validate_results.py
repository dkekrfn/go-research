#!/usr/bin/env python3
"""Validate published experiment data against source shards and the technical report.

Run from the repository root: python validate_results.py
This is intentionally a consistency check, not a re-run of expensive experiments.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def load(path: Path):
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def close(a, b, *, tol=1e-9):
    return math.isclose(float(a), float(b), rel_tol=tol, abs_tol=tol)


def require(condition: bool, message: str):
    if not condition:
        raise SystemExit(f"[FAIL] {message}")
    print(f"[ok] {message}")


def completed_count(row):
    return int(row.get("completed_games", row["games"]))


def result_token(row, wins_key):
    """Report-facing wins/denominator token; denominator is completed games."""
    return f"{row[wins_key]}/{completed_count(row)}"


def metadata_errors(meta):
    """Return schema/required-field errors for one experiment run manifest."""
    errors = []
    if not isinstance(meta, dict):
        return ["run_metadata must be an object"]
    if meta.get("schema_version") != 1:
        errors.append("schema_version must equal 1")
    for key in ("created_at_utc", "python_version", "python_implementation",
                "platform", "seed_manifest", "parameters"):
        if key not in meta:
            errors.append(f"missing required field: {key}")
    return errors


def main():
    root_data = load(ROOT / "data.json")
    site_data = load(ROOT / "site" / "data.json")
    report = (ROOT / "TECHNICAL_REPORT.md").read_text(encoding="utf-8")

    require(root_data == site_data, "data.json 与 site/data.json 完全一致")

    shard_count = 0
    for path in sorted((ROOT / "data_parts").glob("*.json")):
        shard = load(path)
        for key, value in shard.items():
            if key == "meta":
                continue
            require(key in root_data and root_data[key] == value,
                    f"{path.relative_to(ROOT)} 的 {key} 已合并进 data.json")
        shard_count += 1
    require(shard_count > 0, f"检查了 {shard_count} 个实验数据分片")

    checks = [
        ("win_rate_vs_random", "mcts_wins"),
        ("win_rate", "mcts_wins"),
    ]
    for section, wins_key in checks:
        row = root_data[section]
        wins, requested = row[wins_key], row["games"]
        completed = completed_count(row)
        require(0 <= completed <= requested,
                f"{section} 完成局数不超过请求局数")
        require(len(row.get("detail", [])) == requested,
                f"{section} 明细局数与请求局数={requested} 一致")
        if row.get("detail") and any("completed" in game for game in row["detail"]):
            require(all(isinstance(game.get("completed"), bool) for game in row["detail"]),
                    f"{section} 每条明细都明确标记 completed")
            observed = sum(1 for game in row["detail"] if game["completed"])
            require(observed == completed,
                    f"{section} 明细中的完成局数与汇总一致")
        expected_rate = wins / completed if completed else 0.0
        require(close(row["win_rate"], expected_rate),
                f"{section} 胜率与 {wins}/{completed} 完成局一致")

    scaling = root_data["scaling"]["points"]
    for point in scaling:
        completed = completed_count(point)
        require(0 <= completed <= point["games"],
                f"算力档 {point['simulations']} 完成局数不超过请求局数")
        expected_rate = point["wins"] / completed if completed else 0.0
        require(close(point["win_rate"], expected_rate),
                f"算力档 {point['simulations']} 胜率与完成局战绩一致")

    for section, wins_key in (("policy_prior", "cnn_wins"), ("value_net", "value_net_wins")):
        row = root_data[section]["match"]
        completed = completed_count(row)
        require(0 <= completed <= row["games"],
                f"{section} 完成局数不超过请求局数")
        require(len(row.get("detail", [])) == row["games"],
                f"{section} 明细局数与请求局数={row['games']} 一致")
        if row.get("detail") and any("completed" in game for game in row["detail"]):
            require(all(isinstance(game.get("completed"), bool) for game in row["detail"]),
                    f"{section} 每条明细都明确标记 completed")
            observed = sum(1 for game in row["detail"] if game["completed"])
            require(observed == completed,
                    f"{section} 明细中的完成局数与汇总一致")
        expected_rate = row[wins_key] / completed if completed else 0.0
        require(close(row["win_rate"], expected_rate),
                f"{section} 胜率与 {row[wins_key]}/{completed} 完成局一致")

    # 报告为人工撰写的解释文本；若数据更新，CI 会要求同步审阅并更新这些数字。
    required_report_values = [
        result_token(root_data["win_rate_vs_random"], "mcts_wins"),
        result_token(root_data["win_rate"], "mcts_wins"),
        " → ".join(f"{round(p['win_rate'] * 100):.0f}%" for p in scaling),
        result_token(root_data["policy_prior"]["match"], "cnn_wins"),
        result_token(root_data["value_net"]["match"], "value_net_wins"),
    ]
    for value in required_report_values:
        require(value in report, f"技术报告包含最新关键结果：{value}")

    # 主实验元数据在根层；独立实验元数据嵌套在各自结果对象中。
    metadata_locations = []
    if "run_metadata" in root_data:
        metadata_locations.append(("main", root_data["run_metadata"]))
    for section in ("feature_snr", "policy_prior", "value_net"):
        payload = root_data.get(section)
        if isinstance(payload, dict) and "run_metadata" in payload:
            metadata_locations.append((section, payload["run_metadata"]))
    for label, meta in metadata_locations:
        errors = metadata_errors(meta)
        require(not errors, f"{label} run_metadata schema and required fields valid"
                + (f": {', '.join(errors)}" if errors else ""))

    print("\n实验数据一致性检查通过。注意：此检查不代替重新运行实验。")


if __name__ == "__main__":
    main()
