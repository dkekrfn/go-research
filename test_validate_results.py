"""Focused tests for result-validation denominator semantics."""

import unittest

from validate_results import completed_count, result_token


class CompletedGameReportTests(unittest.TestCase):
    def test_legacy_result_uses_games_as_fallback(self):
        row = {"games": 12, "mcts_wins": 9}
        self.assertEqual(completed_count(row), 12)
        self.assertEqual(result_token(row, "mcts_wins"), "9/12")

    def test_new_result_uses_only_completed_games(self):
        row = {
            "games": 12,
            "completed_games": 9,
            "incomplete_games": 3,
            "mcts_wins": 7,
        }
        self.assertEqual(completed_count(row), 9)
        self.assertEqual(result_token(row, "mcts_wins"), "7/9")


if __name__ == "__main__":
    unittest.main()
