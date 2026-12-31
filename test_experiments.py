"""Regression tests for complete-vs-truncated experiment games."""

import unittest

from experiments import play_game
from experiment_value import collect_value_samples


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

    def test_value_sampler_returns_completion_metadata(self):
        samples, stats = collect_value_samples(games=0)
        self.assertEqual(samples, [])
        self.assertEqual(stats["requested_games"], 0)
        self.assertEqual(stats["completed_games"], 0)
        self.assertEqual(stats["incomplete_games"], 0)


if __name__ == "__main__":
    unittest.main()
