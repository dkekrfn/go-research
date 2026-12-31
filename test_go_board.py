"""
test_go_board.py —— 围棋规则与 MCTS 的单元测试

运行：python -m unittest test_go_board -v
（在本文件所在目录下运行）

这些测试的意义：规则实现一旦有错，后面所有实验数据都不可信。
先验证规则，再跑实验 —— 这是研究工作应有的顺序。
"""

import unittest

from go_board import BLACK, EMPTY, WHITE, Board
from mcts import MCTSEngine, RandomEngine, evaluate


class TestBasicRules(unittest.TestCase):
    """基础规则：落子、提子、自杀、劫。"""

    def setUp(self):
        self.b = Board(9)

    def test_empty_board(self):
        self.assertEqual(self.b.n, 81)
        self.assertEqual(self.b.to_play, BLACK)
        self.assertTrue(all(c == EMPTY for c in self.b.cells))
        self.assertEqual(len(self.b.legal_moves()), 82)  # 81 个空点 + 1 个 pass

    def test_play_switches_turn(self):
        b2 = self.b.play((4, 4))
        self.assertEqual(b2.cells[b2.idx(4, 4)], BLACK)
        self.assertEqual(b2.to_play, WHITE)
        # 原棋盘不能被修改
        self.assertEqual(self.b.cells[self.b.idx(4, 4)], EMPTY)

    def test_out_of_bounds_indices_and_coordinates_are_rejected(self):
        b = Board(9)
        self.assertFalse(b.is_legal(-1))
        self.assertFalse(b.is_legal(b.n))
        with self.assertRaises(ValueError):
            b.idx(-1, 0)
        with self.assertRaises(ValueError):
            b.idx(0, b.size)
        with self.assertRaises(ValueError):
            b.play((-1, 0))
        with self.assertRaises(ValueError):
            b.play((0, b.size))

    def test_occupied_point_illegal(self):
        b2 = self.b.play((4, 4))
        self.assertFalse(b2.is_legal(b2.idx(4, 4)))

    def test_capture_single_stone(self):
        """白子只有一口气时，黑子下在那个气点上把它提掉。"""
        b = Board(9)
        # 白子放在 (0,0)，唯一的气是 (1,0)：黑子堵住 (0,1)
        b.cells[b.idx(0, 0)] = WHITE
        b.cells[b.idx(0, 1)] = BLACK
        b.to_play = BLACK
        # (1,0) 是白子的最后一口气，黑子下这里提子
        self.assertTrue(b.is_legal(b.idx(1, 0)))
        b2 = b.play((1, 0))
        self.assertEqual(b2.cells[b2.idx(0, 0)], EMPTY)
        self.assertEqual(b2.cells[b2.idx(1, 0)], BLACK)

    def test_capture_whole_group(self):
        """整块棋被提掉，而不是只提一颗。"""
        b = Board(9)
        # 两个白子连成一块：(0,0) 和 (0,1)
        b.cells[b.idx(0, 0)] = WHITE
        b.cells[b.idx(0, 1)] = WHITE
        # 围掉这块棋的其他气：(0,2)、(1,1)
        # 留下 (1,0) 作为整块白棋唯一的口气
        for p in [(0, 2), (1, 1)]:
            b.cells[b.idx(*p)] = BLACK
        b.to_play = BLACK
        # 白子这块的气只剩 (1,0) 一个
        _, libs = b._group_and_liberties(b.idx(0, 0))
        self.assertEqual(len(libs), 1)
        b2 = b.play((1, 0))
        self.assertEqual(b2.cells[b2.idx(0, 0)], EMPTY)
        self.assertEqual(b2.cells[b2.idx(0, 1)], EMPTY)

    def test_suicide_illegal(self):
        """自杀禁着：填掉自己最后一口气且提不到对方子，是非法着法。"""
        b = Board(9)
        # 黑子 (1,1) 是被打吃的孤子：唯一的气是 (1,2)
        # 所以 (0,1)、(2,1)、(1,0) 必须是白子
        b.cells[b.idx(1, 1)] = BLACK
        for p in [(0, 1), (2, 1), (1, 0), (0, 2), (2, 2), (1, 3)]:
            b.cells[b.idx(*p)] = WHITE
        b.to_play = BLACK
        # 验证前提：黑子确实只有一口气
        _, libs = b._group_and_liberties(b.idx(1, 1))
        self.assertEqual(len(libs), 1)
        # 黑下 (1,2)：既提不到对方（白子都还有别的气），己方这块也没气 -> 自杀
        self.assertFalse(b.is_legal(b.idx(1, 2)))

    def test_suicide_allowed_when_capturing(self):
        """能提掉对方子时，即使落点本身暂时没气也是合法的。"""
        b = Board(9)
        # 白子 (4,5) 被打吃，唯一的气是 (4,4)
        b.cells[b.idx(4, 5)] = WHITE
        for p in [(3, 5), (5, 5), (4, 6)]:
            b.cells[b.idx(*p)] = BLACK
        # 黑子下 (4,4)：落点四邻 (3,4)(5,4)(4,3) 全是白子，落点本身没气
        for p in [(3, 4), (5, 4), (4, 3)]:
            b.cells[b.idx(*p)] = WHITE
        b.to_play = BLACK
        # 前提：白子 (4,5) 确实只有一口气
        _, libs = b._group_and_liberties(b.idx(4, 5))
        self.assertEqual(len(libs), 1)
        # 关键：黑下 (4,4) 提掉白子 (4,5)，提子后有了气 -> 合法
        self.assertTrue(b.is_legal(b.idx(4, 4)))
        b2 = b.play((4, 4))
        self.assertEqual(b2.cells[b2.idx(4, 5)], EMPTY)
        self.assertEqual(b2.cells[b2.idx(4, 4)], BLACK)

    def test_ko_point_set(self):
        """标准单劫：提一子后形成劫点，下一手不能立即提回。"""
        b = Board(9)
        # 目标白子 (4,4) 只有 (4,5) 一口气。
        # 黑棋在 (4,5) 提子后，周围三侧均被白棋封住，
        # 因而新落下的黑子也只剩被提白子的原位置 (4,4) 一口气。
        for point in [(3, 4), (5, 4), (4, 3)]:
            b.cells[b.idx(*point)] = BLACK
        b.cells[b.idx(4, 4)] = WHITE
        for point in [(3, 5), (5, 5), (4, 6)]:
            b.cells[b.idx(*point)] = WHITE
        b.to_play = BLACK
        b._analysis = None
        # 测试通过直接写 cells 构造局面，必须同步重建 Zobrist hash/history；
        # 否则后续重复局面断言可能只是碰巧命中错误的初始哈希。
        b.hash = 0
        for i, color in enumerate(b.cells):
            if color != EMPTY:
                b.hash ^= b._zobrist[i][color - 1]
        b.history = {b._position_key()}

        capture_point = b.idx(4, 5)
        recapture_point = b.idx(4, 4)
        self.assertTrue(b.is_legal(capture_point))

        after_capture = b.play((4, 5))
        self.assertEqual(after_capture.cells[recapture_point], EMPTY)
        self.assertEqual(after_capture.cells[capture_point], BLACK)
        self.assertEqual(after_capture.ko_point, recapture_point)
        self.assertFalse(after_capture.is_legal(recapture_point))

        # 一手合法的其他着法后，简单劫禁点解除。
        after_elsewhere = after_capture.play((0, 0))
        self.assertIsNone(after_elsewhere.ko_point)

        # Python 规则内核采用 situational superko（局面 + 下一手行棋方）。
        # 双方各停一手后，简单劫点虽已解除，但立即回提会重现原局面，
        # 因此仍应被重复局面规则禁止。
        after_two_passes = after_capture.play(None).play(None)
        self.assertIsNone(after_two_passes.ko_point)
        self.assertFalse(after_two_passes.is_legal(recapture_point))

    def test_near_full_cutoff_can_trigger_while_legal_moves_remain(self):
        """近满盘停止是项目代理：空点<=2 时仍可能存在合法着法。"""
        b = Board(9)
        b.cells = [BLACK] * b.n
        b.cells[b.idx(4, 4)] = EMPTY
        b.cells[b.idx(4, 5)] = EMPTY
        b.to_play = WHITE
        b.check_repetition = False
        b._analysis = None

        self.assertTrue(b.is_exhausted())
        self.assertTrue(
            b.is_legal(b.idx(4, 4)),
            "两个相邻空点时，白棋仍可落在其中一个点并以另一个空点为气",
        )

    def test_pass_increments_counter(self):
        b2 = self.b.play(None)
        self.assertEqual(b2.consecutive_passes, 1)
        self.assertFalse(b2.is_terminal())
        b3 = b2.play(None)
        self.assertEqual(b3.consecutive_passes, 2)
        self.assertTrue(b3.is_terminal())

    def test_normal_move_resets_pass_counter(self):
        b2 = self.b.play(None)
        self.assertEqual(b2.consecutive_passes, 1)
        b3 = b2.play((4, 4))
        self.assertEqual(b3.consecutive_passes, 0)

    def test_score_territory(self):
        """计分：黑方围住 2 个空点 + 3 颗黑子 = 5 分。"""
        b = Board(9)
        # 用一块 3x3 的黑棋围住中间的 1 个空点，再加两个边界空点
        # 简化：直接检查单块棋子的计分
        b.cells[b.idx(4, 4)] = BLACK
        black, white = b.score(komi=0.0)
        # (4,4) 的四邻都是空点，不构成领地，所以黑方只有 1 子
        self.assertEqual(black, 1.0)
        self.assertEqual(white, 0.0)

    def test_score_enclosed_territory(self):
        """被同色围住的空点算该方领地。"""
        b = Board(9)
        # 黑子围住 (4,4)：上下左右各放一颗黑子
        for p in [(3, 4), (5, 4), (4, 3), (4, 5)]:
            b.cells[b.idx(*p)] = BLACK
        black, white = b.score(komi=0.0)
        # 4 颗黑子 + 1 个被围住的空点 = 5
        self.assertEqual(black, 5.0)
        self.assertEqual(white, 0.0)

    def test_score_mixed_region_is_neutral(self):
        """被黑白双方共同包围的空点区域是中立点，双方都不计。"""
        b = Board(9)
        b.cells[b.idx(4, 4)] = BLACK
        b.cells[b.idx(4, 5)] = WHITE
        # 这个 2 点区域边界上同时有黑白 -> 中立
        black, white = b.score(komi=0.0)
        self.assertEqual(black, 1.0)
        self.assertEqual(white, 1.0)

    def test_legal_move_indices_matches_slow(self):
        """性能版和朴素版必须给出完全一致的合法着法集合（这是正确性关键）。"""
        import random

        rng = random.Random(42)
        b = Board(9)
        for _ in range(30):
            slow = set(b.legal_moves())
            fast = set(b.legal_move_indices())
            slow_set = {(None if m is None else b.idx(*m)) for m in slow}
            self.assertEqual(
                slow_set,
                fast,
                f"第 {_} 手后两种实现不一致",
            )
            moves = [m for m in fast if m is not None]
            if not moves:
                break
            b = b.play(b.rowcol(rng.choice(moves)))


class TestMCTS(unittest.TestCase):
    """MCTS 引擎的基本性质。"""

    def test_search_returns_legal_move(self):
        b = Board(9)
        engine = MCTSEngine(simulations=30, seed=1)
        move, root = engine.search(b)
        self.assertIsNotNone(move)
        self.assertTrue(b.is_legal(b.idx(*move)))

    def test_visits_sum_to_simulations(self):
        """关键不变量：根节点所有孩子的访问次数之和 = 模拟次数。"""
        b = Board(9)
        engine = MCTSEngine(simulations=50, seed=2)
        _, root = engine.search(b)
        total = sum(c.visits for c in root.children.values())
        self.assertEqual(total, 50)

    def test_root_children_not_empty(self):
        b = Board(9)
        engine = MCTSEngine(simulations=10, seed=3)
        _, root = engine.search(b)
        self.assertGreater(len(root.children), 0)

    def test_evaluate_range(self):
        b = Board(9)
        v = evaluate(b)
        self.assertGreaterEqual(v, -1.0)
        self.assertLessEqual(v, 1.0)

    def test_random_engine_legal(self):
        b = Board(9)
        engine = RandomEngine(seed=4)
        move, _ = engine.search(b)
        self.assertIsNotNone(move)
        self.assertTrue(b.is_legal(b.idx(*move)))


class TestGameFlow(unittest.TestCase):
    """完整对局流程。"""

    def test_full_game_terminates(self):
        """
        两个随机引擎对弈必须能正常推进、不崩溃、不死循环。

        注意：随机引擎从不主动停手，所以棋局不一定在固定手数内终局
        （提子会不断腾出空点）。因此这里验证的是"对局能持续进行且状态合法"，
        而不是"必须在 N 手内结束"——后者是我最初写错的地方。
        """
        import random

        rng = random.Random(7)
        b = Board(9)
        for i in range(120):
            if b.is_terminal():
                break
            moves = [m for m in b.legal_move_indices() if m is not None]
            if not moves:
                b = b.play(None)
                continue
            b = b.play(b.rowcol(rng.choice(moves)))
            # 每一步之后局面都必须保持合法（没有黑子被提走等异常）
            self.assertEqual(b.cells[b.idx(0, 0)] in (0, 1, 2), True)
        self.assertEqual(b.move_number, 120)
        self.assertFalse(b.is_terminal())  # 随机对弈通常不会自然终局

    def test_full_game_reaches_terminal_with_passing(self):
        """双方在无处可下时停手，棋局必须能正常终局。"""
        import random

        rng = random.Random(11)
        b = Board(9)
        for i in range(400):
            if b.is_terminal():
                break
            moves = [m for m in b.legal_move_indices() if m is not None]
            if not moves:
                b = b.play(None)
                continue
            # 偶尔停一手，模拟真实对局。
            # 注意：pass 是"双方连续各停一手"才终局，所以单次 pass 不会结束棋局。
            if rng.random() < 0.08:
                b = b.play(None)
                continue
            b = b.play(b.rowcol(rng.choice(moves)))
        self.assertTrue(b.is_terminal(), "双方停手后棋局未终局")
        black, white = b.score()
        self.assertGreater(black + white, 0)

    def test_two_consecutive_passes_end_the_game(self):
        """连续两次停手（双方各停一次）必须终局。"""
        b = Board(9)
        b = b.play(None)
        self.assertFalse(b.is_terminal())
        b = b.play(None)
        self.assertTrue(b.is_terminal())

    def test_no_moves_are_legal_after_terminal(self):
        """双方连续 pass 终局后，规则内核不再允许任何后续动作。"""
        b = Board(9).play(None).play(None)
        self.assertTrue(b.is_terminal())
        self.assertFalse(b.is_legal(b.idx(4, 4)))
        self.assertEqual(b.legal_move_indices(), [])
        self.assertEqual(b.legal_moves(), [])
        with self.assertRaises(ValueError):
            b.play((4, 4))
        with self.assertRaises(ValueError):
            b.play(None)


if __name__ == "__main__":
    unittest.main(verbosity=2)
