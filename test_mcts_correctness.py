"""
test_mcts_correctness.py —— MCTS 正确性专项测试

MCTS 的价值符号最容易出错：rollout 返回的价值是"从某一方视角"，
回传时要在父子之间交替取反。一旦有一层符号错了，
引擎会系统性地偏好错误的走法——而且不会崩溃，只是"变笨"，
这正是最难发现的一类 bug。

这里用**可验证的不变量**来检测，而不是靠感觉。
"""

import unittest

from go_board import BLACK, WHITE, Board
from mcts import MCTSEngine, evaluate, evaluate_for, rollout


class TestEvaluationSymmetry(unittest.TestCase):
    """评估函数的黑白对称性。"""

    def test_evaluate_is_black_white_symmetric(self):
        """
        同一个局面，只切换行棋方，评估值应完全相反。

        原理：evaluate 返回的是"从当前行棋方视角"的相对优劣。
        棋盘不变、换了谁走，那么"我"的处境就变成了原来的"对手"，
        评估值必须取反。

        这正是检测"把颜色写死"这类 bug 的关键测试 ——
        写死 BLACK/WHITE 时，黑方视角的领地统计会整体反转，
        导致引擎"越走越蠢"，而且不会崩溃，只是静默地变弱。
        """
        b = Board(9)
        b.cells[b.idx(4, 4)] = BLACK
        b.cells[b.idx(3, 3)] = WHITE
        b.cells[b.idx(5, 5)] = WHITE
        b.to_play = BLACK
        v_black = evaluate(b)

        # 棋盘完全不变，只把行棋方换成白方
        b2 = b.copy()
        b2.to_play = WHITE
        v_white = evaluate(b2)

        self.assertAlmostEqual(
            v_black, -v_white, places=6,
            msg="评估函数不满足行棋方对称 —— 很可能把颜色写死了",
        )

    def test_evaluate_color_swap_with_turn_swap_is_equivalent(self):
        """
        黑白互换 **且** 行棋方互换 = 完全等价的局面，评估值应相等。

        （这一条是我最初写错的地方：等价局面的评估值应该相等而不是相反，
          记下来免得以后又踩。）
        """
        b = Board(9)
        b.cells[b.idx(4, 4)] = BLACK
        b.cells[b.idx(3, 3)] = WHITE
        b.to_play = BLACK
        v1 = evaluate(b)

        b2 = Board(9)
        b2.cells[b2.idx(4, 4)] = WHITE
        b2.cells[b2.idx(3, 3)] = BLACK
        b2.to_play = WHITE
        v2 = evaluate(b2)

        self.assertAlmostEqual(v1, v2, places=6)

    def test_evaluate_for_matches_manual_sign(self):
        """evaluate_for 与手算符号一致。"""
        b = Board(9)
        b.cells[b.idx(4, 4)] = BLACK
        b.to_play = BLACK
        # 从黑方视角 = evaluate（因为 to_play 就是黑）
        self.assertAlmostEqual(evaluate_for(b, BLACK), evaluate(b), places=6)
        # 从白方视角 = 取反
        self.assertAlmostEqual(evaluate_for(b, WHITE), -evaluate(b), places=6)


class TestRolloutSign(unittest.TestCase):
    """rollout 返回值的符号约定。"""

    def test_rollout_value_is_from_starting_player_view(self):
        """
        rollout 返回的价值必须是从**起始行棋方**视角的。

        用**终局局面**验证，因为随机 rollout 会冲掉人为构造的优劣，
        导致结果充满噪声、无法断言符号（这是第一次写这个测试时踩的坑）。

        终局时 rollout 直接用计分给结果，是完全确定的。
        """
        import random
        rng = random.Random(0)

        # 黑方大优，且轮到黑方走 -> 价值应为正
        b1 = Board(9)
        for r in range(6, 9):
            for c in range(9):
                b1.cells[b1.idx(r, c)] = BLACK
        b1.cells[b1.idx(0, 0)] = WHITE
        b1.to_play = BLACK
        b1.consecutive_passes = 2  # 已是终局
        v1 = rollout(b1, rng, max_moves=60)
        self.assertGreater(v1, 0.0, "黑方大优且轮到黑方走，rollout 应返回正值")

        # 同一个终局，轮到白方走 -> 价值应取反
        b2 = b1.copy()
        b2.to_play = WHITE
        v2 = rollout(b2, rng, max_moves=60)
        self.assertAlmostEqual(v1, -v2, places=6,
                               msg="rollout 的价值未随行棋方取反")


class TestSearchInvariants(unittest.TestCase):
    """MCTS 搜索的结构性不变量。"""

    def test_visits_sum_equals_simulations(self):
        """根节点所有孩子的访问次数之和 = 模拟次数。"""
        b = Board(9)
        engine = MCTSEngine(simulations=60, seed=1)
        _, root = engine.search(b)
        self.assertEqual(sum(c.visits for c in root.children.values()), 60)

    def test_search_actually_descends(self):
        """
        关键回归测试：MCTS 必须真的往深层搜索，且深度随算力增长。

        早期版本有个隐蔽 bug：选择阶段的"未访问孩子"凭虚高的探索项
        总是胜出，导致搜索停在浅层横向扩散 —— 无论模拟多少次，
        深度都恒定为 8 层。这不会崩溃，只是让引擎静默地变弱。
        """
        b = Board(9)

        def depth(node):
            if not node.children:
                return 1
            return 1 + max(depth(c) for c in node.children.values())

        d_small = depth(MCTSEngine(simulations=80, seed=2).search(b)[1])
        d_large = depth(MCTSEngine(simulations=400, seed=2).search(b)[1])

        self.assertGreater(d_small, 5, f"搜索深度只有 {d_small} 层")
        self.assertGreater(
            d_large, d_small,
            f"深度未随算力增长（{d_small} -> {d_large}），说明下降过程被截断",
        )

    def test_search_concentrates_computation(self):
        """
        MCTS 的核心特征：算力应高度集中在少数分支，而不是平摊。

        这也是网站"搜索算力分布"板块要展示的现象。
        """
        b = Board(9)
        engine = MCTSEngine(simulations=200, seed=5)
        _, root = engine.search(b)

        visited = [c.visits for c in root.children.values() if c.visits > 0]
        self.assertLess(
            len(visited), len(root.children) / 2,
            "算力几乎平摊到所有分支，不是 MCTS 的行为",
        )
        self.assertGreater(max(visited), sum(visited) / len(root.children),
                           "最大分支的访问次数未显著高于均值")

    def test_most_visited_child_has_max_visits(self):
        b = Board(9)
        engine = MCTSEngine(simulations=50, seed=3)
        _, root = engine.search(b)
        best = root.most_visited_child()
        self.assertEqual(best.visits, max(c.visits for c in root.children.values()))

    def test_value_sign_consistency(self):
        """
        回传的符号一致性。

        精确的不变量：**节点 value_sum 的含义固定为"从该节点行棋方视角的价值"**。

        验证方式：找一对父子节点，如果父节点的访问次数与子节点相同
        （说明父节点的所有模拟都穿过了这个孩子），那么父节点价值必须
        严格等于子节点价值的相反数 —— 因为父节点行棋方是子节点行棋方的对手。

        用"访问次数相同"作为筛选条件，比"父节点只有一个孩子"更贴合实际。
        """
        b = Board(9)
        engine = MCTSEngine(simulations=80, seed=4)
        _, root = engine.search(b)

        checked = 0

        def check(node):
            nonlocal checked
            for child in node.children.values():
                if node.visits == child.visits and node.visits > 0:
                    parent_q = node.value_sum / node.visits
                    child_q = child.value_sum / child.visits
                    self.assertAlmostEqual(
                        parent_q, -child_q, places=6,
                        msg="父子节点价值未严格反号，回传的符号逻辑有误",
                    )
                    checked += 1
                check(child)

        check(root)
        self.assertGreater(checked, 0, "没有可校验的父子对，测试无效")

    def test_better_position_scores_higher(self):
        """
        同一方视角下，棋盘上自己的子更多 -> 评估值应更高。
        这直接检验 evaluate() 的领地统计方向是否正确。
        """
        b1 = Board(9)
        b1.cells[b1.idx(4, 4)] = BLACK
        b1.to_play = BLACK
        v1 = evaluate(b1)

        b2 = Board(9)
        for p in [(4, 4), (4, 5), (5, 4), (5, 5), (3, 4), (4, 3)]:
            b2.cells[b2.idx(*p)] = BLACK
        b2.to_play = BLACK
        v2 = evaluate(b2)

        self.assertGreater(v2, v1, "己方棋子更多时评估值应更高")

    def test_opponent_advantage_lowers_score(self):
        """对方棋子多时，我的评估值应下降。"""
        b1 = Board(9)
        b1.to_play = BLACK
        v1 = evaluate(b1)

        b2 = Board(9)
        for p in [(4, 4), (4, 5), (5, 4), (5, 5)]:
            b2.cells[b2.idx(*p)] = WHITE
        b2.to_play = BLACK
        v2 = evaluate(b2)

        self.assertLess(v2, v1, "对方棋子更多时我的评估值应更低")


if __name__ == "__main__":
    unittest.main(verbosity=2)
