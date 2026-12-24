"""
cnn.py —— 零依赖小型 CNN（第 2、3 周神经网络实验共享底座）

为什么不用 PyTorch / numpy
--------------------------
整个项目从第一行代码起就是**纯标准库零依赖**（见 pretrain.py 的说明），
CI 在干净的 Python 3.11 环境里直接 `python -m unittest` 就能跑。
引入深度学习框架会破坏这条约束，也会让"亲手实现骨架"这件事失去意义——
所以这里把卷积、反向传播、Adam 全部用标准库写清楚，
并用**梯度数值检验**保证反向传播不是"能跑但算错"。

网络结构（刻意小，适配纯 Python 的算力预算）
-------------------------------------------
输入：9×9×3 的棋盘编码（按当前行棋方归一，天然满足黑白对称）
  ch0 = 当前行棋方的棋子
  ch1 = 对手的棋子
  ch2 = 全 1 常量平面

  conv 3 -> 8, 3×3, padding=1, tanh      （提取局部棋形）
  1×1 conv 8 -> 1                         （逐点输出头）

  policy 头：81 个 logits，非法着法 mask 掉后 softmax
  value  头：81 个格子的标量做全局平均池化，再 tanh 到 [-1, 1]

两个头共用同一段特征提取代码，但权重各自独立（第 2、3 周分开训练）。
"""

from __future__ import annotations

import math
import random

from go_board import BLACK, EMPTY, WHITE, Board

BOARD_SIZE = 9
IN_CHANNELS = 3
HIDDEN_CHANNELS = 8


# ============================================================================
# 棋盘编码：按 to_play 归一，天然黑白对称
# ============================================================================


def encode_board(board: Board) -> list[list[float]]:
    """
    把局面编码成 [3][81] 的浮点特征平面。

    按 board.to_play 归一（我方 / 对方），而不是写死 BLACK / WHITE。
    这样黑白互换后输入完全相同，评估/先验也随之对称——
    对应《研究地图》坑 2 的教训。
    """
    me = board.to_play
    opp = BLACK if me == WHITE else WHITE
    my_plane = [0.0] * 81
    opp_plane = [0.0] * 81
    for i, v in enumerate(board.cells):
        if v == me:
            my_plane[i] = 1.0
        elif v == opp:
            opp_plane[i] = 1.0
    return [my_plane, opp_plane, [1.0] * 81]


# ============================================================================
# 基础层：3×3 卷积与 1×1 卷积（含反向传播）
# ============================================================================


class Conv2D:
    """带 padding 的二维卷积；k=3 或 k=1，输入/输出为 [channel][81]。"""

    def __init__(
        self,
        cin: int,
        cout: int,
        k: int,
        rng: random.Random,
        scale: float | None = None,
    ):
        if k not in (1, 3):
            raise ValueError("只支持 1×1 与 3×3 卷积")
        self.cin = cin
        self.cout = cout
        self.k = k
        self.pad = (k - 1) // 2
        # Xavier 初始化：tanh 用 sqrt(2/(fan_in+fan_out))
        fan_in = cin * k * k
        fan_out = cout * k * k
        s = scale if scale is not None else math.sqrt(2.0 / (fan_in + fan_out))
        self.w = [rng.gauss(0.0, s) for _ in range(cout * fan_in)]
        self.b = [0.0] * cout
        # 预计算每个输出位置对应的合法输入偏移，避免内层反复做边界判断
        self._offsets: list[list[tuple[int, int]]] = []
        for r in range(BOARD_SIZE):
            for c in range(BOARD_SIZE):
                offs = []
                for kr in range(k):
                    ir = r + kr - self.pad
                    if not (0 <= ir < BOARD_SIZE):
                        continue
                    for kc in range(k):
                        ic = c + kc - self.pad
                        if 0 <= ic < BOARD_SIZE:
                            offs.append((ir * BOARD_SIZE + ic, kr * k + kc))
                self._offsets.append(offs)

    def forward(self, x: list[list[float]]) -> list[list[float]]:
        """输出 [cout][81]。"""
        kk = self.k * self.k
        w = self.w
        b = self.b
        out = []
        for oc in range(self.cout):
            base = oc * self.cin * kk
            row = [0.0] * 81
            for pos, offs in enumerate(self._offsets):
                acc = b[oc]
                for src, d in offs:
                    for ic in range(self.cin):
                        acc += w[base + ic * kk + d] * x[ic][src]
                row[pos] = acc
            out.append(row)
        return out

    def backward(
        self, x: list[list[float]], dy: list[list[float]]
    ) -> tuple[list[list[float]], list[float], list[float]]:
        """返回 (dx, dw, db)。"""
        kk = self.k * self.k
        cin, cout = self.cin, self.cout
        w, b = self.w, self.b
        dx = [[0.0] * 81 for _ in range(cin)]
        dw = [0.0] * (cout * cin * kk)
        db = [0.0] * cout

        for oc in range(cout):
            base = oc * cin * kk
            dy_c = dy[oc]
            db[oc] = sum(dy_c)
            for pos, offs in enumerate(self._offsets):
                g = dy_c[pos]
                if g == 0.0:
                    continue
                for src, d in offs:
                    for ic in range(cin):
                        wi = base + ic * kk + d
                        dw[wi] += g * x[ic][src]
                        dx[ic][src] += g * w[wi]
        return dx, dw, db


# ============================================================================
# 优化器：Adam（纯标准库）
# ============================================================================


class Adam:
    def __init__(self, params: list[list[float]], lr: float = 0.02, beta1: float = 0.9, beta2: float = 0.999):
        self.params = params
        self.lr = lr
        self.beta1 = beta1
        self.beta2 = beta2
        self.m = [[0.0] * len(p) for p in params]
        self.v = [[0.0] * len(p) for p in params]
        self.t = 0

    def step(self, grads: list[list[float]]) -> None:
        self.t += 1
        bc1 = 1.0 - self.beta1 ** self.t
        bc2 = 1.0 - self.beta2 ** self.t
        for i, p in enumerate(self.params):
            g = grads[i]
            m, v = self.m[i], self.v[i]
            for j in range(len(p)):
                gj = g[j]
                m[j] = self.beta1 * m[j] + (1.0 - self.beta1) * gj
                v[j] = self.beta2 * v[j] + (1.0 - self.beta2) * gj * gj
                p[j] -= self.lr * (m[j] / bc1) / (math.sqrt(v[j] / bc2) + 1e-8)


# ============================================================================
# 两个网络：策略头 / 价值头
# ============================================================================


class SmallCNN:
    """
    小型 CNN，head 决定输出语义：
      'policy' -> forward(board) 返回 81 个 logits（未 mask）
      'value'  -> forward(board) 返回 [-1,1] 的标量（当前行棋方视角）
    """

    def __init__(self, head: str, seed: int = 42, hidden: int = HIDDEN_CHANNELS):
        if head not in ("policy", "value"):
            raise ValueError("head 只能是 policy 或 value")
        self.head = head
        rng = random.Random(seed)
        self.conv1 = Conv2D(IN_CHANNELS, hidden, 3, rng)
        self.conv2 = Conv2D(hidden, 1, 1, rng, scale=0.1)
        self.opt = Adam([self.conv1.w, self.conv1.b, self.conv2.w, self.conv2.b])

    def _features(self, x: list[list[float]]) -> list[list[float]]:
        h = self.conv1.forward(x)
        return [[math.tanh(v) for v in row] for row in h]

    def logits(self, board: Board) -> list[float]:
        """81 个落点 logits（调用方负责 mask 非法着法）。"""
        return self.conv2.forward(self._features(encode_board(board)))[0]

    def value(self, board: Board) -> float:
        """从 board.to_play 视角给出 [-1,1] 的局面价值。"""
        raw = self.conv2.forward(self._features(encode_board(board)))[0]
        return math.tanh(sum(raw) / 81.0)

    def forward(self, board: Board):
        return self.logits(board) if self.head == "policy" else self.value(board)

    def train_step(
        self,
        board: Board,
        target,
        legal_mask: list[bool] | None = None,
    ) -> float:
        """
        单个样本的反传 + 参数更新，返回损失值。

        policy: target 是长度 81 的概率分布（只在合法点上非零），
                loss = 交叉熵；legal_mask 屏蔽非法着法。
        value:  target 是 [-1,1] 的标量，loss = 0.5*(v-y)^2。
        """
        x = encode_board(board)
        h = self._features(x)
        raw = self.conv2.forward(h)[0]

        if self.head == "policy":
            if legal_mask is None:
                legal_mask = [board.is_legal(i) for i in range(81)]
            # 数值稳定：先减最大值
            mx = max((raw[i] for i in range(81) if legal_mask[i]), default=0.0)
            exps = [math.exp(raw[i] - mx) if legal_mask[i] else 0.0 for i in range(81)]
            z = sum(exps) or 1.0
            probs = [e / z for e in exps]
            loss = 0.0
            for i in range(81):
                if target[i] > 0.0:
                    loss -= target[i] * math.log(max(probs[i], 1e-12))
            dy2 = [[probs[i] - target[i] for i in range(81)]]

        else:
            v = math.tanh(sum(raw) / 81.0)
            loss = 0.5 * (v - target) ** 2
            g = (v - target) * (1.0 - v * v) / 81.0
            dy2 = [[g] * 81]

        dx2, dw2, db2 = self.conv2.backward(h, dy2)
        dy1 = [[dx2[c][i] * (1.0 - h[c][i] ** 2) for i in range(81)] for c in range(len(h))]
        dx1, dw1, db1 = self.conv1.backward(x, dy1)
        self.opt.step([dw1, db1, dw2, db2])
        return loss

    def legal_priors(self, board: Board, moves: list[int | None], pass_discount: float = 0.05) -> dict[int | None, float]:
        """
        把网络输出转成 PUCT 先验 P(a)，口径与 mcts.py 的 _expand 对齐：
        合法着法按 softmax 分配，pass 的先验压到普通着法的 1/20。
        返回 dict[move_index_or_None, prior]；若没有合法着法返回空 dict。
        """
        logits = self.logits(board)
        legal = [m for m in moves if m is not None]
        if not legal and None not in moves:
            return {}
        mx = max((logits[i] for i in legal), default=0.0)
        exps = {m: math.exp(logits[m] - mx) for m in legal}
        z = sum(exps.values())
        # 与 mcts.py 的 pass 折扣同口径：pass 权重相当于普通着法均值的 1/20，
        # 再整体归一化令 ∑P=1，避免 pass 分支吸走全部模拟。
        p_pass = (pass_discount / (len(legal) + pass_discount)) if None in moves else 0.0
        priors = {m: (exps[m] / z) * (1.0 - p_pass) for m in legal}
        if None in moves:
            priors[None] = p_pass
        return priors
