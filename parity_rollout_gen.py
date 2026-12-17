"""
parity_rollout_gen.py —— 生成 rollout 轨迹对拍用例

背景
----
跨语言测试（parity_test.mjs）之前只覆盖了"单步评估"和"合法着法数"，
没覆盖**完整 rollout 轨迹**。结果 Python 端引擎 200 手不终局、
JS 端 12 手就终局，两边行为严重分叉，却没有任何测试报警。

这个脚本生成一批"给定局面 + 固定种子"的 rollout 轨迹，
让 JS 端用同样的种子跑一遍，逐步比对棋盘状态。

为什么能比对：Python 和 JS 的 mulberry32 / random.Random 不同，
所以不能指望同样的种子产生同样的轨迹。
**解法是把随机决策序列预先算好**，两边都按同一条指令序列执行。

具体做法：
1. Python 端跑 rollout，记录每一步选的是哪个棋盘下标
2. JS 端按同样的下标序列逐手落子
3. 比对每步之后的棋盘状态（棋子分布、to_play、ko_point）
"""

from __future__ import annotations

import json
import random
import sys

from go_board import BLACK, Board
from mcts import _random_legal_move, rollout_board


def rollout_trace(board: Board, rng: random.Random, max_moves: int = 200) -> dict:
    """
    跑一遍 rollout，返回每一步的状态快照和选点序列。

    复刻 mcts.rollout_board 的决策逻辑，但把"选了哪个点"记录下来。
    """
    sim = board.copy()
    sim.check_repetition = False
    color_at_start = sim.to_play
    n = sim.size * sim.size
    trace: list[dict] = []
    chosen: list[int | None] = []

    for _ in range(max_moves):
        if sim.consecutive_passes >= 2:
            break

        mv = _random_legal_move(sim, rng)
        if mv is None:
            real_moves = [m for m in sim.legal_move_indices() if m is not None]
            if not real_moves:
                sim = sim.play(None)
                chosen.append(None)
                trace.append(_snapshot(sim))
                continue
            mv = real_moves[rng.randrange(len(real_moves))]

        if sim.is_exhausted() and rng.random() < 0.5:
            sim = sim.play(None)
            chosen.append(None)
            trace.append(_snapshot(sim))
            continue

        sim = sim.play(sim.rowcol(mv))
        chosen.append(mv)
        trace.append(_snapshot(sim))

    return {
        "color_at_start": color_at_start,
        "chosen": chosen,
        "trace": trace,
        "final": _snapshot(sim),
    }


def _snapshot(board: Board) -> dict:
    return {
        "cells": list(board.cells),
        "to_play": board.to_play,
        "ko_point": board.ko_point,
        "consecutive_passes": board.consecutive_passes,
    }


def make_case(case_id: int, seed: int, size: int = 9, n_stones: int = 24) -> dict:
    """造一个中盘局面，跑 rollout 记录轨迹。"""
    rng = random.Random(seed)
    b = Board(size)

    # 随机撒子，避开复杂劫争（对拍要的是稳定可比，不是极端局面）
    placed = 0
    while placed < n_stones:
        i = rng.randrange(size * size)
        if b.cells[i] != 0:
            continue
        r, c = b.rowcol(i)
        if not b.is_legal(i):
            continue
        b = b.play((r, c))
        placed += 1

    result = rollout_trace(b, rng)
    return {
        "id": case_id,
        "seed": seed,
        "size": size,
        "start_cells": list(b.cells),
        "start_to_play": b.to_play,
        "color_at_start": result["color_at_start"],
        "chosen": result["chosen"],
        "trace": result["trace"],
        "final": result["final"],
    }


def main() -> None:
    n_cases = int(sys.argv[1]) if len(sys.argv) > 1 else 12
    cases = []
    for k in range(n_cases):
        cases.append(make_case(k, seed=9000 + k * 137))

    out = {
        "cases": cases,
        "summary": {
            "n_cases": len(cases),
            "total_steps": sum(len(c["chosen"]) for c in cases),
        },
    }
    with open("parity_rollout_cases.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)

    total = out["summary"]["total_steps"]
    print(f"生成 {len(cases)} 个用例，共 {total} 步轨迹")
    print("已写入 parity_rollout_cases.json")

    # 顺便报一下终局情况
    for c in cases:
        f = c["final"]
        print(
            f"  用例 {c['id']:>2}：{len(c['chosen']):>3} 手，"
            f"终局空点={f['cells'].count(0)}，"
            f"pass={f['consecutive_passes']}"
        )


if __name__ == "__main__":
    main()
