"""
pretrain.py —— 预训练能不能救回信号？（评估函数权重拟合的基础设施）

这个文件回答一个从 AlphaChip 引出的具体问题。

AlphaChip 的做法（Nature 2021 / 2024）
-------------------------------------
1. 预训练：在 20 个历史 TPU 块上训练 48 小时，学到**跨配置通用**的布线特征
2. 微调：针对目标芯片块微调
3. 效果：新块上只需少量微调就能用

为什么预训练有用？因为它让网络学到的不是"某个具体配置的布线"，
而是"什么样的布局是好的"这种**能迁移的规律**。

本项目的对应物
--------------
我的评估函数是手工的（领地 0.6 + 气 0.25 + 中心 0.15）。
第 04 节实测：随机模拟长度从 10 增到 120 时，叶子值信噪比从 4.70 掉到 0.80（衰减 5.9 倍）。
机制是：**随机走子把局面搅乱，手工特征（尤其是"领地"，权重 0.6）
被彻底摧毁**，叶子值于是几乎不携带原局面的信息。

那么 AlphaChip 的解法搬过来管不管用？
- 预训练：让评估函数学会**哪些特征能扛住扰动**
- 微调：让它在"被扰动过的局面"上继续有效

具体做法
--------
特征固定为 extract_features() 的三个（领地/气数/中心），
**只有权重来源不同**，所以对照实验能把"特征"和"权重怎么来的"彻底分开：

  手工权重   (0.6, 0.25, 0.15)      —— 基线
  预训练权重 从大量对局局面拟合
  预训练+微调 在预训练权重基础上，用"扰动过的局面"继续拟合

标签从哪来
----------
用**对局终局比分**做标签：双方用 MCTS 下到终局，谁分高谁赢。

这是一个**弱标签**（很多局面其实胜负未定），但它有一个重要优点：
**不依赖任何人工设计的评估函数**，避免了循环论证。

⚠️ 弱标签的代价（v2 修的核心问题）
------------------------------------
v1 用"一局的终局比分"给中途快照当标签，相关性在样本量增加时乱跳：

    6 局 ->  36 样本   territory=-0.360  liberty=-0.189  center=-0.151
   12 局 ->  72 样本   territory=+0.076  liberty=+0.299  center=+0.038
   24 局 -> 138 样本   territory=+0.023  liberty=-0.059  center=+0.088
   40 局 -> 240 样本   territory=+0.240  liberty=+0.003  center=-0.072

两个原因叠加：
1. **样本不独立**：一局 6 个快照共用同一个终局比分，
   真实独立观测数只有 40 个而不是 240 个。
2. **单局比分噪声大**：实测同一局面重复续弈 6 次，
   终局比分差标准差高达 0.55~0.69（归一化范围才 [-1,1]）。

v2 的处理见 experiment_pretrain.py：
- 局面从 MCTS 自我对局采（结构真实，好坏局面价值差异大）
- 标签 = 从该局面出发**独立续弈 K 次取平均**
- 每个局面只采一个快照，样本真正独立

拟合方法
--------
纯标准库实现的**岭回归**（带 L2 正则的线性最小二乘）。
不引入 numpy，因为整个项目一直是零依赖的，而且 3 个特征的正规方程
用高斯消元直接解就够了。

留出验证
--------
训练集与测试集**局面不重叠**，且测试局面用不同的随机种子采样，
避免"在见过的局面上自测"。
"""

from __future__ import annotations

import random

from go_board import BLACK, WHITE, Board
from mcts import extract_features, rollout_board


# ============================================================================
# 一、采集训练数据
# ============================================================================


def collect_perturbed_positions(
    samples: list[tuple[Board, float]],
    n_rollouts: int = 3,
    max_rollout: int = 60,
    seed: int = 777,
) -> list[tuple[Board, float]]:
    """
    微调数据：把原局面**随机走若干步**得到扰动局面，
    标签仍然是**原局面**的价值。

    这是整个实验的关键一步。它在教评估函数一件事：
    "从这个被搅乱的局面上，你能不能还原出原来的优劣？"

    扰动长度在 [0, max_rollout] 之间随机采样，覆盖不同强度的破坏。
    """
    rng = random.Random(seed)
    out: list[tuple[Board, float]] = []

    for board, label in samples:
        for _ in range(n_rollouts):
            steps = rng.randint(0, max_rollout)
            if steps == 0:
                out.append((board.copy(), label))
                continue
            perturbed, color_at_start = rollout_board(board, rng, steps)
            # rollout_board 不改变 to_play（它模拟"从这手继续走"），
            # 所以 perturbed.to_play 就是原局面的行棋方，标签可直接沿用。
            out.append((perturbed, label))

    return out


# ============================================================================
# 二、岭回归（纯标准库）
# ============================================================================


def _solve_linear_system(a: list[list[float]], b: list[float]) -> list[float]:
    """
    高斯消元解 Ax = b（A 是 n×n，对角 dominant，无需特殊处理）。
    带部分主元选取，减小数值误差。
    """
    n = len(b)
    # 增广矩阵
    m = [row[:] + [b[i]] for i, row in enumerate(a)]

    for col in range(n):
        # 选绝对值最大的主元行
        pivot = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-12:
            # 奇异矩阵：正则项保证不会发生，但保险起见
            raise ValueError("正规方程奇异，无法求解")
        if pivot != col:
            m[col], m[pivot] = m[pivot], m[col]

        # 消元
        for r in range(col + 1, n):
            factor = m[r][col] / m[col][col]
            if factor == 0.0:
                continue
            for c in range(col, n + 1):
                m[r][c] -= factor * m[col][c]

    # 回代
    x = [0.0] * n
    for r in range(n - 1, -1, -1):
        s = m[r][n]
        for c in range(r + 1, n):
            s -= m[r][c] * x[c]
        x[r] = s / m[r][r]
    return x


def ridge_regression(
    x: list[list[float]],
    y: list[float],
    alpha: float = 1e-3,
) -> list[float]:
    """
    岭回归：min ||Xw - y||² + alpha ||w||²

    解正规方程 (XᵀX + alpha·I) w = Xᵀy。
    特征只有 3 个，直接高斯消元即可，不需要 numpy。

    alpha 不能为 0：特征之间可能相关（领地与中心度高度相关），
    没有正则项正规方程会奇异或数值不稳。

    alpha 的作用在这个项目里特别重要：标签噪声大，
    正则项相当于往 0 收缩，避免拟合出一组纯噪声权重。
    """
    n_samples = len(x)
    n_features = len(x[0])

    # XᵀX 和 Xᵀy
    xtx = [[0.0] * n_features for _ in range(n_features)]
    xty = [0.0] * n_features

    for i in range(n_samples):
        row = x[i]
        for a in range(n_features):
            xty[a] += row[a] * y[i]
            for b in range(n_features):
                xtx[a][b] += row[a] * row[b]

    # 加正则项
    for a in range(n_features):
        xtx[a][a] += alpha * n_samples

    return _solve_linear_system(xtx, xty)


def fit_weights(
    samples: list[tuple[Board, float]],
    alpha: float = 1e-3,
) -> tuple[float, ...]:
    """从 (局面, 标签) 样本拟合评估函数权重。"""
    x = [list(extract_features(board)) for board, _ in samples]
    y = [label for _, label in samples]
    if len(x) < 10:
        raise ValueError(f"样本太少（{len(x)}），无法拟合")
    return tuple(ridge_regression(x, y, alpha))


# ============================================================================
# 三、信噪比测量（与 experiments.py 里的 leaf_info 同一套定义）
# ============================================================================


def _snr_from_values(per_pos: list[dict]) -> dict:
    """
    从叶子值样本算 SNR。

    SNR = σ_μ / σ_p
      σ_μ：不同原局面之间，叶子值均值的标准差（信号 —— 能区分局面）
      σ_p：同一局面内，不同随机轨迹叶子值的标准差（噪声 —— 被扰动多大）

    拆成独立函数是为了让"重复测量 SNR"和"测一次 SNR"共用同一套公式，
    避免两处实现走样导致数字对不上。
    """
    means = [sum(p["values"]) / len(p["values"]) for p in per_pos]
    m = sum(means) / len(means)
    sigma_mu = (sum((x - m) ** 2 for x in means) / len(means)) ** 0.5

    within = []
    for p in per_pos:
        lst = p["values"]
        mm = sum(lst) / len(lst)
        within.append((sum((x - mm) ** 2 for x in lst) / len(lst)) ** 0.5)
    sigma_p = sum(within) / len(within)

    return {
        "sigma_mu": round(sigma_mu, 4),
        "sigma_within": round(sigma_p, 4),
        "snr": round(sigma_mu / sigma_p, 4) if sigma_p > 0 else 0.0,
    }


def measure_snr(
    weights: tuple[float, ...],
    positions: list[Board],
    rollout_len: int,
    rollouts_per: int = 8,
    seed: int = 555,
) -> dict:
    """
    测量某个评估函数在给定 rollout 长度下的**叶子值信噪比**。

    与 experiments.py 的 leaf_info 实验**完全同一个定义**，
    这样两组数据可以直接对比。
    """
    from mcts import evaluate_for

    rng = random.Random(seed)
    per_pos: list[dict] = []

    for board in positions:
        color = board.to_play
        vals: list[float] = []
        for _ in range(rollouts_per):
            final_board, color_at_start = rollout_board(board, rng, rollout_len)
            vals.append(evaluate_for(final_board, color_at_start, weights))
        per_pos.append({"values": vals})

    return _snr_from_values(per_pos)
