"""
parity_gen.py —— 生成跨语言一致性测试的测试数据

这个脚本被 parity_test.mjs 调用（反过来）：
它用 Python 版引擎跑一批固定局面的评估与搜索，把结果写成 JSON，
再由 JS 读取同一批局面，独立算出结果，两边对比。

为什么必须这样做：
Python 版与 JS 版是两套独立实现。历史上出现过三类"只有一边有"的 bug：
  1. JS 的 evaluate 把颜色写死（黑方视角整体反转）
  2. JS 的 pass 先验没压低（pass 吸走全部算力）
  3. JS 的搜索下降逻辑与 Python 不同步
它们都不会让页面报错，只是让"网站能玩"和"数据可信"变成两件事。

单语言自检抓不到这类问题 —— 必须真的拿两个实现对比。
"""

from __future__ import annotations

import json
import os
import random
import sys

from go_board import BLACK, WHITE, Board
from mcts import MCTSEngine, evaluate, extract_features

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "parity_cases.json")


def build_cases() -> list[dict]:
    """构造一批有代表性的局面，覆盖不同的形状与行棋方。"""
    cases: list[dict] = []
    rng = random.Random(20261217)

    for k in range(8):
        b = Board(9)
        n_moves = rng.choice([0, 3, 12, 25, 40, 55, 70, 85])
        for _ in range(n_moves):
            if b.is_terminal():
                break
            moves = [m for m in b.legal_move_indices() if m is not None]
            if not moves:
                b = b.play(None)
                continue
            b = b.play(b.rowcol(rng.choice(moves)))

        feats = extract_features(b)
        black, white = b.score(7.5)

        cases.append({
            "id": k,
            "cells": list(b.cells),
            "toPlay": b.to_play,
            "evaluate": evaluate(b),
            "features": list(feats),
            "score": [black, white],
            "moveNumber": b.move_number,
            "legalCount": len([m for m in b.legal_move_indices() if m is not None]),
        })

    return cases


def search_cases(cases: list[dict]) -> list[dict]:
    """对每个局面跑一次搜索，记录着法与访问分布。"""
    out = []
    for c in cases:
        b = Board(9)
        for i, v in enumerate(c["cells"]):
            b.cells[i] = v
        b.to_play = c["toPlay"]

        engine = MCTSEngine(simulations=120, seed=42, max_rollout_moves=120)
        move, root = engine.search(b)

        visits = {str(m): ch.visits for m, ch in root.children.items()}
        out.append({
            "id": c["id"],
            "move": list(move) if move is not None else None,
            "visits": visits,
            "total": sum(visits.values()),
            "branches": len(root.children),
        })
    return out


def main() -> int:
    cases = build_cases()
    searches = search_cases(cases)

    payload = {
        "cases": cases,
        "searches": searches,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    print(f"已生成 {len(cases)} 个测试局面 -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
