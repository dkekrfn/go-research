"""
test_cnn.py —— 小型 CNN 的梯度检验与对称性测试

为什么必须有梯度数值检验
------------------------
反向传播写错时不会抛异常，只会让网络"能跑但学不到东西"——
这正是本项目《研究地图》反复出现的一类 bug（坑 1~9 全是这种）。
所以用中心差分直接核对解析梯度，让"训练是对的"成为可验证的事实。
"""

from __future__ import annotations

import math
import random
import unittest

from cnn import Conv2D, SmallCNN, encode_board
from experiment_policy import policy_target_from_visits
from go_board import BLACK, WHITE, Board


def _loss_conv(conv: Conv2D, x: list[list[float]], dy: list[list[float]]) -> float:
    y = conv.forward(x)
    return sum(y[c][i] * dy[c][i] for c in range(conv.cout) for i in range(81))


class TestConv2DGradients(unittest.TestCase):
    def test_3x3_conv_gradients(self):
        rng = random.Random(11)
        conv = Conv2D(3, 4, 3, rng)
        x = [[rng.uniform(-1, 1) for _ in range(81)] for _ in range(3)]
        dy = [[rng.uniform(-1, 1) for _ in range(81)] for _ in range(4)]
        dx, dw, db = conv.backward(x, dy)

        eps = 1e-6
        for name, params, grads in (("w", conv.w, dw), ("b", conv.b, db)):
            for j in range(len(params)):
                old = params[j]
                params[j] = old + eps
                lp = _loss_conv(conv, x, dy)
                params[j] = old - eps
                lm = _loss_conv(conv, x, dy)
                params[j] = old
                num = (lp - lm) / (2 * eps)
                self.assertAlmostEqual(grads[j], num, delta=2e-5, msg=f"{name}[{j}]")

        for ic in range(3):
            for i in range(81):
                old = x[ic][i]
                x[ic][i] = old + eps
                lp = _loss_conv(conv, x, dy)
                x[ic][i] = old - eps
                lm = _loss_conv(conv, x, dy)
                x[ic][i] = old
                num = (lp - lm) / (2 * eps)
                self.assertAlmostEqual(dx[ic][i], num, delta=2e-5, msg=f"x[{ic}][{i}]")

    def test_1x1_conv_gradients(self):
        rng = random.Random(12)
        conv = Conv2D(8, 1, 1, rng)
        x = [[rng.uniform(-1, 1) for _ in range(81)] for _ in range(8)]
        dy = [[rng.uniform(-1, 1) for _ in range(81)]]
        dx, dw, db = conv.backward(x, dy)
        eps = 1e-6
        for j in range(len(conv.w)):
            old = conv.w[j]
            conv.w[j] = old + eps
            lp = _loss_conv(conv, x, dy)
            conv.w[j] = old - eps
            lm = _loss_conv(conv, x, dy)
            conv.w[j] = old
            self.assertAlmostEqual(dw[j], (lp - lm) / (2 * eps), delta=2e-5)


class TestSmallCNN(unittest.TestCase):
    def test_color_symmetry(self):
        """整盘黑白互换 + 换手后，按 to_play 归一的输入逐位相同，输出必须严格相等。"""
        b = Board(9)
        rng = random.Random(7)
        for _ in range(12):
            mv = rng.choice(b.legal_moves())
            b = b.play(mv)
        swapped = Board(9)
        swapped.cells = [0 if v == 0 else (WHITE if v == BLACK else BLACK) for v in b.cells]
        swapped.to_play = WHITE if b.to_play == BLACK else BLACK
        self.assertEqual(encode_board(b), encode_board(swapped))

        net = SmallCNN("value", seed=3)
        self.assertAlmostEqual(net.value(b), net.value(swapped), places=12)
        self.assertEqual(net.logits(b), net.logits(swapped))

    def test_legal_priors_normalized(self):
        b = Board(9)
        net = SmallCNN("policy", seed=3)
        moves = b.legal_move_indices()
        priors = net.legal_priors(b, moves)
        self.assertAlmostEqual(sum(priors.values()), 1.0, places=10)
        self.assertLess(priors[None], 0.02)
        for m in moves:
            if m is not None:
                self.assertGreater(priors[m], 0.0)

    def test_train_step_reduces_value_loss(self):
        """能过拟合一个固定局面，说明前向/反传/更新整体闭环正确。"""
        b = Board(9)
        rng = random.Random(5)
        for _ in range(10):
            b = b.play(rng.choice(b.legal_moves()))
        net = SmallCNN("value", seed=9)
        losses = [net.train_step(b, 0.8) for _ in range(120)]
        self.assertLess(losses[-1], losses[0] * 0.2)

    def test_policy_target_normalizes_non_pass_visits(self):
        # CNN 只有 81 个落点输出；pass 访问次数不能进入标签分母。
        target = policy_target_from_visits({0: 3, 1: 1, None: 6})
        self.assertIsNotNone(target)
        self.assertAlmostEqual(sum(target), 1.0, places=12)
        self.assertAlmostEqual(target[0], 0.75, places=12)
        self.assertAlmostEqual(target[1], 0.25, places=12)
        self.assertEqual(sum(1 for value in target if value > 0), 2)
        self.assertIsNone(policy_target_from_visits({None: 10}))

    def test_train_step_reduces_policy_loss(self):
        b = Board(9)
        net = SmallCNN("policy", seed=9)
        moves = b.legal_move_indices()
        legal = [m for m in moves if m is not None]
        target = [0.0] * 81
        for m in legal:
            target[m] = 1.0 / len(legal)
        losses = [net.train_step(b, target) for _ in range(40)]
        self.assertLess(losses[-1], losses[0])


if __name__ == "__main__":
    unittest.main()
