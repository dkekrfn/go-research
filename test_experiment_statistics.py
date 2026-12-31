"""Tests for experiment statistics that must respect game-level clustering."""

import unittest

from experiment_feature_snr import cluster_bootstrap_snr


class ClusterBootstrapTests(unittest.TestCase):
    def test_cluster_bootstrap_reports_game_count(self):
        rows = [
            {"values": [0.1, 0.2]},
            {"values": [0.2, 0.3]},
            {"values": [0.8, 0.9]},
            {"values": [0.9, 1.0]},
        ]
        result = cluster_bootstrap_snr(
            rows, [0, 0, 1, 1], seed=7, n_bootstrap=200
        )
        self.assertEqual(result["independent_clusters"], 2)
        self.assertLessEqual(result["ci95_lower"], result["ci95_upper"])
        self.assertEqual(result["bootstrap_replicates"], 200)

    def test_cluster_bootstrap_rejects_mismatched_ids(self):
        with self.assertRaises(ValueError):
            cluster_bootstrap_snr([{"values": [1.0]}], [], n_bootstrap=200)

    def test_cluster_bootstrap_requires_multiple_games(self):
        with self.assertRaises(ValueError):
            cluster_bootstrap_snr(
                [{"values": [1.0]}, {"values": [2.0]}],
                [0, 0],
                n_bootstrap=200,
            )


if __name__ == "__main__":
    unittest.main()
