"""Focused tests for result-validation denominator semantics."""

import unittest

from validate_results import completed_count, metadata_errors, result_token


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


class RunMetadataValidationTests(unittest.TestCase):
    def test_complete_manifest_is_accepted(self):
        manifest = {
            "schema_version": 1,
            "created_at_utc": "2026-12-31T00:00:00Z",
            "python_version": "3.13.0",
            "python_implementation": "CPython",
            "platform": "test-platform",
            "seed_manifest": {"base_seed": 1},
            "parameters": {"games": 10},
        }
        self.assertEqual(metadata_errors(manifest), [])

    def test_missing_nested_manifest_fields_are_reported(self):
        self.assertEqual(
            metadata_errors({"schema_version": 1, "seed_manifest": {}}),
            [
                "missing required field: created_at_utc",
                "missing required field: python_version",
                "missing required field: python_implementation",
                "missing required field: platform",
                "missing required field: parameters",
            ],
        )

    def test_invalid_manifest_type_is_rejected(self):
        self.assertEqual(metadata_errors(None), ["run_metadata must be an object"])


if __name__ == "__main__":
    unittest.main()
