"""Regression tests for complete-vs-truncated experiment games."""

import unittest

from experiments import play_game
from experiment_value import collect_value_samples
from experiment_policy import _apply_project_stop
from go_board import BLACK, Board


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

    def test_policy_stop_matches_near_full_protocol(self):
        board = Board(9)
        board.cells = [BLACK] * 81
        stopped, reason = _apply_project_stop(board)
        self.assertEqual(reason, "exhausted")
        self.assertTrue(stopped.is_terminal())
        self.assertEqual(stopped.consecutive_passes, 2)

    def test_policy_stop_leaves_non_exhausted_position_unchanged(self):
        board = Board(9)
        stopped, reason = _apply_project_stop(board)
        self.assertIsNone(reason)
        self.assertEqual(stopped.move_number, board.move_number)
        self.assertFalse(stopped.is_terminal())

    def test_value_sampler_returns_completion_metadata(self):
        samples, stats = collect_value_samples(games=0)
        self.assertEqual(samples, [])
        self.assertEqual(stats["requested_games"], 0)
        self.assertEqual(stats["completed_games"], 0)
        self.assertEqual(stats["incomplete_games"], 0)


if __name__ == "__main__":
    unittest.main()
