"""
verify_forecast.py —— 复现网站棋盘上的「AI 逐手推演」数值

背景：界面上每个圈旁边写的百分比，是「这个点分到的模拟次数占比」。
不是策略网络的输出概率，也不是胜率。这个脚本按 app.js 的同一套逻辑
（每手独立引擎、400 次模拟、沿最佳着法推进）跑一遍，把每手的前三候选
和占比打印出来，用来核对界面上看到的数字到底怎么来的。
"""

from __future__ import annotations

import random
import time

from go_board import Board
from mcts import MCTSEngine


def main() -> None:
    sims = 400
    PLY = 3

    board = Board(9)
    t0 = time.perf_counter()

    for ply in range(PLY):
        if board.is_terminal() or board.is_exhausted():
            break

        color = board.to_play
        engine = MCTSEngine(simulations=sims, seed=random.randrange(10**9))
        _move, root = engine.search(board)

        visits = {m: c.visits for m, c in root.children.items()}
        total = sum(visits.values())
        ranked = sorted(
            ((m, v) for m, v in visits.items() if m is not None and m >= 0),
            key=lambda kv: -kv[1],
        )[:3]
        branches = len([m for m in visits if m is not None and m >= 0])

        print(f"\n第 {ply + 1} 手（{'黑' if color else '白'}）"
              f"  合法分支 {branches} 个，总模拟 {total} 次")
        for rank, (idx, v) in enumerate(ranked, 1):
            r, c = divmod(idx, 9)
            print(f"   第 {rank} 名 ({r + 1},{c + 1})  {v:>4} 次   "
                  f"占比 {v / total * 100:5.2f}%")

        # 算力集中度：前 1 / 前 3 / 前 10 名占了多少
        allv = sorted((v for m, v in visits.items() if m is not None and m >= 0),
                      reverse=True)
        print(f"   集中度：top1 {allv[0] / total:.1%} ｜ "
              f"top3 {sum(allv[:3]) / total:.1%} ｜ "
              f"top10 {sum(allv[:10]) / total:.1%}"
              f"   （平均每分支 {total / branches:.1f} 次）")

        board = board.play(divmod(ranked[0][0], 9))

    print(f"\n总耗时 {time.perf_counter() - t0:.1f} 秒")


if __name__ == "__main__":
    main()
