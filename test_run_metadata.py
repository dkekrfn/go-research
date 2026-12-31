"""Tests for experiment provenance metadata."""

import unittest

from run_metadata import build_run_metadata


class RunMetadataTests(unittest.TestCase):
    def test_records_seed_manifest_and_parameters(self):
        metadata = build_run_metadata(
            seed_manifest={"self_play": 123, "train": 42},
            parameters={"games": 8},
        )
        self.assertEqual(metadata["schema_version"], 1)
        self.assertEqual(metadata["seed_manifest"], {"self_play": 123, "train": 42})
        self.assertEqual(metadata["parameters"], {"games": 8})
        self.assertTrue(metadata["created_at_utc"].endswith("+00:00"))
        self.assertTrue(metadata["python_version"])
        self.assertTrue(metadata["python_implementation"])
        self.assertTrue(metadata["platform"])
        self.assertIn("git_commit", metadata)

    def test_empty_parameters_default_to_object(self):
        metadata = build_run_metadata(seed_manifest={})
        self.assertEqual(metadata["parameters"], {})


if __name__ == "__main__":
    unittest.main()
