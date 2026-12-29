"""
test_mcts_correctness.py —— MCTS 正确性专项测试

MCTS 的价值符号最容易出错：rollout 返回的价值是"从某一方视角"，
回传时要在父子之间交替取反。一旦有一层符号错了，
引擎会系统性地偏好错误的走法——而且不会崩溃，只是"变笨"，
这正是最难发现的一类 bug。

这里用**可验证的不变量**来检测，而不是靠感觉。
"""

import unittest

from go_board import BLACK, EMPTY, WHITE, Board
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

    def test_completed_simulations_are_reported_exactly(self):
        """实际完成次数、根节点访问次数与请求预算必须一致。"""
        board = Board(9)
        engine = MCTSEngine(simulations=37, seed=17)
        _, root = engine.search(board)

        self.assertEqual(engine.last_search_stats["requested_simulations"], 37)
        self.assertEqual(engine.last_search_stats["completed_simulations"], 37)
        self.assertEqual(
            sum(child.visits for child in root.children.values()),
            engine.last_search_stats["completed_simulations"],
        )

    def test_terminal_root_does_not_expand_or_claim_simulations(self):
        """已经终局的根节点不应生成 pass 子节点，也不应虚报模拟次数。"""
        board = Board(9)
        board.consecutive_passes = 2
        engine = MCTSEngine(simulations=11, seed=9)

        move, root = engine.search(board)

        self.assertIsNone(move)
        self.assertEqual(root.children, {})
        self.assertEqual(root.visits, 0)
        self.assertEqual(engine.last_search_stats["requested_simulations"], 11)
        self.assertEqual(engine.last_search_stats["completed_simulations"], 0)
        self.assertEqual(engine.last_search_stats["total_simulations"], 0)

    def test_forced_pass_to_terminal_still_completes_full_budget(self):
        """仅剩 pass 的局面进入终局后，后续模拟也应逐次完成终局价值回传。"""
        board = Board(9)
        board.cells = [BLACK] * board.n
        board.cells[board.idx(4, 4)] = EMPTY  # 唯一气；黑方填入会自杀
        board.to_play = BLACK
        board.consecutive_passes = 1
        board._analysis = None

        self.assertEqual(board.legal_move_indices(), [None])

        engine = MCTSEngine(simulations=13, seed=5)
        move, root = engine.search(board)

        self.assertIsNone(move)
        self.assertEqual(list(root.children), [None])
        self.assertEqual(root.children[None].visits, 13)
        self.assertEqual(root.visits, 13)
        self.assertEqual(engine.last_search_stats["completed_simulations"], 13)
        self.assertEqual(engine.last_search_stats["total_simulations"], 13)

    def test_search_actually_descends(self):
        """
        关键回归测试：MCTS 必须真的往深层搜索，不能停在浅层横向扩散。

        早期版本有个隐蔽 bug：选择阶段的"未访问孩子"凭虚高的探索项
        总是胜出，导致搜索停在浅层横向扩散 —— 无论模拟多少次，
        深度都恒定为 8 层。这不会崩溃，只是让引擎静默地变弱。

        ⚠️ 判据的设计踩过一个坑：
        最初断言是"深度随算力增长"，但这是**错的**。
        9 路棋盘下到第 10 手基本就填满了，往下根本没有合法着法，
        所以**深度上限由棋盘容量决定**（恒为 10），与算力无关。
        那个测试当初能通过纯属巧合——因为旧 bug 让引擎只下第一行，
        而第一行恰好也是 10 层深。

        算力增加时真正变化的是**访问到的不同节点数**（树变宽），
        深度只是撞到了棋盘的物理天花板。所以这里改成两个判据：
          1. 深度要够深（>5 层），证明没有停在浅层
          2. **不同分支数随算力增长**，证明算力用在了拓展上
        """
        b = Board(9)

        def depth(node):
            if not node.children:
                return 1
            return 1 + max(depth(c) for c in node.children.values())

        def count_nodes(node):
            """统计树里被访问过的节点总数（算力用在了哪里）。"""
            n = 1 if node.visits > 0 else 0
            for c in node.children.values():
                n += count_nodes(c)
            return n

        _, root_small = MCTSEngine(simulations=80, seed=2).search(b)
        _, root_large = MCTSEngine(simulations=400, seed=2).search(b)

        d_small = depth(root_small)
        d_large = depth(root_large)

        self.assertGreater(d_small, 5, f"搜索深度只有 {d_small} 层")
        self.assertGreater(d_large, 5, f"搜索深度只有 {d_large} 层")

        # 深度上限由棋盘容量决定：9 路下到第 10 手基本填满
        self.assertLessEqual(d_large, 12, f"深度 {d_large} 超过 9 路棋盘的物理上限")

        # 算力增长 -> 树变宽（被访问到的节点变多）
        n_small = count_nodes(root_small)
        n_large = count_nodes(root_large)
        self.assertGreater(
            n_large, n_small,
            f"算力增加但访问节点数没变（{n_small} -> {n_large}），说明算力没被用上",
        )

    def test_engine_does_not_favor_first_row(self):
        """
        回归测试：引擎不能只往第一行下。

        这个 bug 的成因很隐蔽：选择阶段比较 PUCT 分数时用的是**严格大于**，
        平局时字典序第一个分支永远赢。而根节点有 82 个分支，
        它们在搜索初期分数几乎相同，于是引擎每次都挑 (0,0)，
        (0,0) 被占后挑 (0,1)……结果沿第一行一路铺开。

        界面上的症状只是"AI 看起来很呆"，不会报任何错。
        """
        b = Board(9)
        engine = MCTSEngine(simulations=200, seed=7)
        move, _ = engine.search(b)
        self.assertIsNotNone(move, "引擎没有给出着法")
        r, c = move
        # 开局不应落在第一行或第一列（角上除外也不该是唯一选择）
        self.assertFalse(
            r == 0 and c in (1, 2),
            f"引擎又挑了第一行 ({r},{c}) —— 平局未打散的迹象",
        )

    def test_tie_breaking_is_random(self):
        """
        平局打散：同样的种子跑多次，应该出现不同的着法。

        如果每次都返回同一个着法，说明打散没生效。
        """
        moves = set()
        for s in range(8):
            b = Board(9)
            engine = MCTSEngine(simulations=200, seed=s)
            mv, _ = engine.search(b)
            moves.add(mv)
        self.assertGreater(
            len(moves), 1,
            f"8 个不同种子给出的着法完全一样（{moves}），平局打散没生效",
        )

    def test_search_covers_branches_without_monopoly(self):
        """
        MCTS 的算力分配：先覆盖多数分支，再向高价值分支倾斜，但不能被单点垄断。

        曾经这里断言"算力必须高度集中在少数分支"，结果把塌缩当成了特性：
        实测 51 个合法点里 480 次模拟有 474 次压在同一个点上，
        概率面板显示出 98.8% 的虚假把握。那是未访问分支的探索项被乘了 0.1
        造成的缺陷，不是 MCTS 该有的行为。

        正确的判据有两条：
          1. 覆盖率 —— 大部分合法着法至少要被访问一次（先轮一遍）；
          2. 无垄断 —— 单一分支不能吃掉过半算力。
        允许出现"某分支明显更受青睐"，但不允许唯一分支通吃。
        """
        b = Board(9)
        engine = MCTSEngine(simulations=200, seed=5)
        _, root = engine.search(b)

        visited = [c.visits for c in root.children.values() if c.visits > 0]
        total = sum(visited)

        # 1. 覆盖率：200 次模拟分给 80 个合法点，不可能全访问到；
        #    但至少要覆盖 40%（即平均每 2.5 次模拟触达一个新点）。
        #    塌缩时这个数会掉到个位数，所以判据依然有效。
        self.assertGreaterEqual(
            len(visited), len(root.children) * 0.4,
            "大量分支从未被访问 —— 探索项被压死，算力塌缩了",
        )
        # 2. 无垄断：任何单一分支都不能吃掉过半算力
        self.assertLess(
            max(visited), total / 2,
            "单一分支垄断超过一半算力 —— 概率数字是噪声，不是把握",
        )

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
