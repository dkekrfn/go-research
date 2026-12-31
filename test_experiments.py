"""Regression tests for complete-vs-truncated experiment games."""

import unittest

from experiments import play_game


class AlwaysPassEngine:
    def search(self, board):
        return None, None


class GameTerminationTests(unittest.TestCase):
    def test_move_limit_is_not_a_completed_game(self):
        result = play_game(AlwaysPassEngine(), AlwaysPassEngine(), max_moves=1)
        self.assertFalse(result.completed)
        self.assertEqual(result.termination_reason, "move_limit")
        self.assertEqual(result.winner, "incomplete")
        self.assertEqual(result.moves, 1)

    def test_zero_move_limit_is_reported_as_incomplete(self):
        result = play_game(AlwaysPassEngine(), AlwaysPassEngine(), max_moves=0)
        self.assertFalse(result.completed)
        self.assertEqual(result.termination_reason, "move_limit")
        self.assertEqual(result.winner, "incomplete")
        self.assertEqual(result.moves, 0)


if __name__ == "__main__":
    unittest.main()
