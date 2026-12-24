"""
mcts.py —— 蒙特卡洛树搜索（MCTS）围棋引擎

这个文件是整个大作业的核心，用来回答一个问题：
**AlphaGo 到底做了什么？去掉深度学习后还剩下什么？**

答案是：剩下 MCTS —— 一棵"用模拟结果反哺统计"的搜索树。
本模块实现的是**不带神经网络的纯 MCTS**（也叫 flat MCTS / vanilla MCTS），
它的评估函数用一个简单的局面打分启发式。

这正是研究价值所在：
  - AlphaGo = 策略网络(缩小搜索) + 价值网络(评估局面) + MCTS(搜索框架)
  - 本项目 = MCTS + 手工启发式评估
  - 对照这两者，就能亲手验证"深度学习到底带来了什么"

MCTS 四个步骤
-------------
1. 选择 Selection：沿树向下，用 PUCT 公式挑最有希望的子节点
2. 扩展 Expansion：到达叶节点，把它的孩子展开出来
3. 模拟 Simulation：从叶节点随机下到终局，得到胜负
4. 回传 Backpropagation：把胜负沿路径反向传播，更新每个节点的统计量

PUCT 公式（AlphaGo 论文的核心）
--------------------------------
    score(a) = Q(a) + U(a)
    Q(a) = W(a) / N(a)              子节点的平均价值（利用 exploit）
    U(a) = c_puct * P(a) * sqrt(N) / (1 + N(a))   探索项（探索 explore）
    N   = 父节点访问次数

  - Q 越大越好：这条分支历史胜率越高
  - U 越大越好：这条分支被访问得越少，越"不确定"，越值得多看
  - P(a) 是先验概率。这里没有神经网络，给所有合法着法均匀先验 P = 1/N_moves。
    （AlphaGo 用策略网络输出非均匀先验，这是它比本实现强的一个关键原因。）

评估函数
--------
本实现用"简单领地+气"启发式评估局面，没有神经网络。
评估值从"当前行棋方"视角给出，范围归一化到 [-1, 1]。
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass, field

from go_board import BLACK, EMPTY, WHITE, Board

INF = float("inf")


# ============================================================================
# 节点定义
# ============================================================================


@dataclass
class Node:
    """MCTS 搜索树的一个节点。"""

    move: tuple[int, int] | None       # 从父节点走到本节点所下的棋
    board: Board                        # 本节点对应的局面
    parent: "Node | None" = None
    children: dict[tuple[int, int] | None, "Node"] = field(default_factory=dict)

    # 统计量：这是 MCTS 的记忆所在
    visits: int = 0        # N：被访问次数
    value_sum: float = 0.0 # W：累计价值（从"轮到谁下"视角记）
    prior: float = 0.0     # P：先验概率（无神经网络时为均匀分布）

    def best_child(self, c_puct: float = 1.5, rng: random.Random | None = None) -> "Node":
        """
        按 PUCT 公式选择最值得继续深入的子节点。

        这是"选择"步骤的核心。直觉：
          - 胜率高的分支（Q 大）优先深入
          - 访问少的分支（U 大）给机会探索

        rng 用于**平局时随机打散**。没有它，严格的"大于"比较会让
        字典序第一个分支永远赢，引擎就只往第一行下。
        """
        if not self.children:
            raise ValueError("叶子节点没有子节点")

        parent_visits = self.visits
        sqrt_n = math.sqrt(parent_visits) if parent_visits > 0 else 1.0

        best = None
        best_score = -INF
        fallback = None  # 全部孩子都访问过时，用它兜底

        for child in self.children.values():
            if child.visits == 0:
                # 未访问分支：标准 PUCT 里它的 U 最大，保证每个分支先轮一遍。
                # 同时记为兜底候选，万一所有分支分数都非正也能选出一个。
                #
                # 这里曾经乘过 0.1，想让搜索早点往下钻（修"只下第一行"）。
                # 代价是探索被压死：实测 51 个合法点里，480 次模拟有 474 次
                # 全压在同一个点上，20 个局面里 11 个塌缩，最极端 100%。
                # 去掉折扣后塌缩 0/20，首手分布也更分散（第 5/7/8 行都有）。
                if fallback is None:
                    fallback = child
                u = c_puct * child.prior * sqrt_n / (1 + child.visits)
                score = 0.0 + u
            else:
                # 子节点的价值是从"子节点行棋方"视角记的，
                # 父节点行棋方是对手，所以要取反。
                q = -child.value_sum / child.visits
                u = c_puct * child.prior * sqrt_n / (1 + child.visits)
                score = q + u
            if score > best_score + 1e-12:
                best_score = score
                best = child
            elif (
                abs(score - best_score) <= 1e-12
                and rng is not None
                and child.visits == best.visits
                and rng.random() < 0.5
            ):
                # 平局随机打散。
                # 严格大于会让"字典序第一个"永远赢，结果引擎只下第一行
                # （横向铺开而不是往下搜）—— 这是个很难从界面上看出来的 bug。
                #
                # 关键：只在**访问次数也相同**的分支之间打散。
                # 未访问分支之间打散会破坏搜索的推进顺序，
                # 导致搜索深度不再随算力增长（实测 80 次与 300 次模拟都是 10 层）。
                best = child

        # 如果所有孩子都访问过，fallback 为空，直接用 best
        return best if best is not None else fallback

    def most_visited_child(self, rng: random.Random | None = None) -> "Node":
        """最终选子策略：选访问次数最多的孩子（最稳健，不受单次运气影响）。"""
        if not self.children:
            raise ValueError("叶子节点没有子节点")
        best = None
        best_visits = -1
        for child in self.children.values():
            if child.visits > best_visits:
                best_visits = child.visits
                best = child
            elif (
                child.visits == best_visits
                and rng is not None
                and rng.random() < 0.5
            ):
                # 访问次数相同也算平局，随机打散
                #
                # ⚠️ rng 必须由调用方传入，不能用全局 random.random()。
                #    用全局 RNG 有两个问题：
                #    1. 破坏可复现性 —— 同样的引擎种子，跑两次结果可能不同；
                #    2. 污染全局随机状态 —— 别的模块（数据采样等）会跟着变。
                best = child
        return best


# ============================================================================
# 评估函数
# ============================================================================

# 手工评估函数的权重：[领地(含子数), 气数, 中心] = [0.6, 0.25, 0.15]
# 这是"人写给机器的棋感"，也是本项目的基线。
# 预训练实验里会学习一组新权重来替换它 —— 特征完全相同，只有权重来源不同，
# 这样对照实验才能把"特征"和"权重怎么来的"这两件事彻底分开。
HAND_WEIGHTS = (0.6, 0.25, 0.15)
# 特征顺序：territory(含子数的领地分), liberty(气数差), center(中心差)
#
# ⚠️ 这里的特征定义必须与 v1.2 的启发式评估**逐位一致**——
#    之前所有实验数据都是在旧实现上跑出来的，改动会让新旧不可比。


def extract_features(board: Board) -> tuple[float, float, float]:
    """
    提取局面的三个**相对量特征**（全部从 to_play 视角给出）。

    为什么必须是相对量：黑白互换后这些特征整体取反，评估值也随之取反，
    这样才能保持黑白对称性。之前踩过的坑 2 就是把颜色写死导致对称性被破坏。

    三个特征都归一化到大致 [-1, 1]：
      territory (领地分) —— 己方围住的空点 + 己方棋子数 - 对方对应值
      liberty   (气数差) —— 己方总气 - 对方总气
      center    (中心差) —— 靠中心的棋子数之差
    """
    size = board.size
    me = board.to_play
    opp = BLACK if me == WHITE else WHITE

    my_territory = opp_territory = 0
    my_liberties = opp_liberties = 0
    my_center = opp_center = 0
    counted_groups: set[int] = set()

    for r in range(size):
        for c in range(size):
            i = board.idx(r, c)
            val = board.cells[i]

            if val == EMPTY:
                # 领地：空点的正交邻居若只有一种颜色，则算该方领地。
                # 注意必须用 me / opp 判断，不能写死 BLACK / WHITE ——
                # 因为 me 是"当前行棋方"，随局面轮换。写死会让黑方视角整体反转。
                colors = set()
                for nb in board._neighbors[i]:
                    v = board.cells[nb]
                    if v != EMPTY:
                        colors.add(v)
                if colors == {opp}:
                    opp_territory += 1
                elif colors == {me}:
                    my_territory += 1
                continue

            # 中心度：到棋盘边缘的最小距离，越大越靠中心。
            # 关键：中心分必须**按 me / opp 归一**后相减，
            # 不能直接比较"谁的绝对中心分更高"。
            # 直接比较会破坏黑白对称性 —— 黑白互换后棋子位置没变，
            # 绝对中心分也不变，于是这一项不会翻转符号，
            # 导致黑方视角的评估被系统性地算错。
            edge_dist = min(r, c, size - 1 - r, size - 1 - c)
            if val == me:
                my_territory += 1
                my_center += edge_dist
            else:
                opp_territory += 1
                opp_center += edge_dist

            # 气：统计每块棋的气（同一块只算一次）
            if i in counted_groups:
                continue
            stones, liberties = board._group_and_liberties(i)
            counted_groups |= stones
            if val == me:
                my_liberties += len(liberties)
            else:
                opp_liberties += len(liberties)

    half = size * size / 2.0
    return (
        (my_territory - opp_territory) / half,
        (my_liberties - opp_liberties) / (size * 2.0),
        (my_center - opp_center) / half,
    )


def evaluate(board: Board, weights: tuple[float, ...] | None = None) -> float:
    """
    局面评估，返回值范围 [-1, 1]，**从 board.to_play 的视角**给出。

    默认用手工权重（领地 0.6 + 气数 0.25 + 中心 0.15）。
    这些权重是"人写给机器的棋感"——没有神经网络时，评估质量有限，
    但这恰恰是要研究的问题："手工评估函数能撑起多强的 AI？"

    weights 参数让预训练实验能把学出来的权重替换进来。
    特征完全相同、只有权重来源不同 —— 这样对照才是干净的。
    """
    w = weights if weights is not None else HAND_WEIGHTS
    f = extract_features(board)
    raw = sum(wi * fi for wi, fi in zip(w, f))
    return max(-1.0, min(1.0, raw))


def evaluate_for(
    board: Board,
    color: int,
    weights: tuple[float, ...] | None = None,
) -> float:
    """从指定颜色视角评估（value 网络的简化替代）。"""
    if board.to_play == color:
        return evaluate(board, weights)
    return -evaluate(board, weights)


# ============================================================================
# 模拟（rollout）
# ============================================================================


def rollout_board(
    board: Board,
    rng: random.Random,
    max_moves: int = 200,
) -> tuple[Board, int]:
    """
    随机走子，返回 (终局局面, 起始行棋方)。

    这是"模拟"步骤的骨架，被 rollout() 和叶子信息实验共用。
    抽出来单独成一个函数，是为了能对**同一条随机轨迹**用不同的方法打分，
    从而把"随机走子"这个变量完全控制住。
    """
    sim_board = board.copy()
    # 搜索内部关闭重复局面检测（超级劫）。
    # 原因有二：
    #   1. 性能：开启时每落一子都要复制一份历史局面集合，rollout 要走上百步，
    #      这份复制开销会把搜索拖慢一个数量级。
    #   2. 语义：超级劫是针对**真实对局历史**的规则；搜索树里的假设分支
    #      并没有真的下过，不应该受真实历史的约束。
    sim_board.check_repetition = False
    color_at_start = sim_board.to_play
    n = sim_board.size * sim_board.size

    for _ in range(max_moves):
        if sim_board.consecutive_passes >= 2:
            break

        # 随机取一步：拒绝采样，而不是先算全部合法着法。
        #
        # 为什么改：全量枚举要把所有空点判一遍合法性，
        # 而随机走子其实只需要**一个**合法点。
        #
        # 为什么等价：从空点里等概率抽、抽到非法点就重抽，
        # 最终每个合法点被选中的概率都是 1/|合法着法数|，
        # 与"从合法着法里等概率选一个"完全一致。
        # JS 端（site/go.js）已用同样方式实现并做过蒙特卡洛验证。
        mv = _random_legal_move(sim_board, rng)

        if mv is None:
            # 试了很多次都没抽到合法点（快终局时空点极少）——退一步，全量枚举。
            real_moves = [m for m in sim_board.legal_move_indices() if m is not None]
            if not real_moves:
                sim_board = sim_board.play(None)
                continue
            mv = real_moves[rng.randrange(len(real_moves))]

        # 末段偶尔允许 pass，让棋局能正常终局。
        #
        # 判定用"空点 <= 2"而不是原来的"合法着法 <= 2"：
        # 后者要求先算出全部合法着法，与拒绝采样的目的冲突；
        # 前者是前者的**充分条件**（空点 <= 2 则合法着法必然 <= 2），
        # 实测 859 个"空点<=2"的局面全部满足，零反例。
        if sim_board.is_exhausted() and rng.random() < 0.5:
            sim_board = sim_board.play(None)
            continue

        sim_board = sim_board.play(sim_board.rowcol(mv))

    return sim_board, color_at_start


def _random_legal_move(board: Board, rng: random.Random, max_tries: int = 64) -> int | None:
    """
    随机挑一个合法着法（返回棋盘下标），失败返回 None。

    做法：在空点中等概率抽，非法就重抽。
    统计上与"枚举全部合法着法再等概率选"等价。
    """
    n = board.size * board.size
    info = board._analyze()
    legal_no_rep = info["legal_no_rep"]
    ko = board.ko_point

    for _ in range(max_tries):
        i = rng.randrange(n)
        if board.cells[i] != EMPTY:
            continue
        if i == ko:
            continue
        if not legal_no_rep[i]:
            continue
        return i
    return None


def score_terminal(board: Board, color_at_start: int) -> float:
    """终局计分（白方贴目 7.5），返回从 color_at_start 视角的 [-1,1] 归一化值。"""
    b, w = board.score()
    result = (b - w) / (board.size * board.size)
    return result if color_at_start == BLACK else -result


def rollout(
    board: Board,
    rng: random.Random,
    max_moves: int = 200,
    leaf_eval: str = "score",
    value_fn=None,
) -> float:
    """
    从给定局面随机下到终局，返回终局局面价值（从 board.to_play 视角，[-1,1]）。

    这是 MCTS 的"模拟"步骤。在 AlphaGo 里这一步由策略网络+价值网络引导；
    这里纯随机，所以叫 flat MCTS。

    随机走子会下得很臭，但 MCTS 靠"多次模拟取平均"来对抗噪声——
    这正是蒙特卡洛方法的统计本质。

    leaf_eval 决定"模拟结束后怎么给这个叶子打分"，有两种策略：
      "score"    —— 用终局计分（黑白子数 + 领地）
                     问题：随机走子会重新分配棋盘，**这个值几乎不携带原局面的信息**，
                     所以 MCTS 学不到任何东西。这正是 flat MCTS 在围棋上很弱的原因。
      "heuristic"—— 用启发式评估函数直接给当前位置打分
                     问题：rollout 的随机走子被浪费了，但至少叶子值与局面相关。

    哪种更好，取决于"随机模拟能否带来有效信号"。这本身就是本项目要研究的
    一个问题 —— 见 experiments.py 中的叶子评估对照与叶子信息实验。
    """
    sim_board, color_at_start = rollout_board(board, rng, max_moves)

    # 叶子打分
    if leaf_eval == "heuristic":
        # 直接用启发式评估当前局面（不关心随机走子的结果）
        return evaluate_for(sim_board, color_at_start)

    if leaf_eval == "value":
        # 与 "heuristic" 严格对称：同一条随机轨迹、同一评估时点，
        # 唯一变量是把手工评估换成学习到的价值网络。
        if value_fn is None:
            raise ValueError('leaf_eval="value" 必须提供 value_fn(board, color)')
        return value_fn(sim_board, color_at_start)

    # 默认：用终局计分
    if sim_board.consecutive_passes >= 2:
        return score_terminal(sim_board, color_at_start)
    return evaluate_for(sim_board, color_at_start)


# ============================================================================
# MCTS 主循环
# ============================================================================


class MCTSEngine:
    """不带神经网络的 MCTS 围棋引擎。"""

    def __init__(
        self,
        c_puct: float = 1.5,
        simulations: int = 200,
        seed: int | None = None,
        max_rollout_moves: int = 120,
        leaf_eval: str = "heuristic",
        prior_fn=None,
        value_fn=None,
    ):
        self.c_puct = c_puct
        self.simulations = simulations
        self.max_rollout_moves = max_rollout_moves
        # leaf_eval: 'heuristic' 手工评估；'score' 随机终局计分；'value' 价值网络
        self.leaf_eval = leaf_eval
        # 可插拔的神经网络接口；默认 None 时与原来的纯 MCTS 逐位一致。
        # prior_fn(board, moves) -> dict[move, prior]
        # value_fn(board, color) -> float（从 color 视角的 [-1,1]）
        self.prior_fn = prior_fn
        self.value_fn = value_fn
        self.rng = random.Random(seed)
        # 统计信息，用于网站上的"搜索过程可视化"
        self.last_search_stats: dict = {}

    def _expand(self, node: Node) -> None:
        """展开节点：为所有合法着法建立子节点，先验概率取均匀分布。

        ⚠️ **pass 的先验必须压低**，这是一个实测踩出来的坑。
        pass（停一手）之后棋盘不变，所以它的子局面评估值恒定，
        Q 值不会随访问次数下降。配合 PUCT 的探索项，
        pass 分支会**吸走全部模拟次数**（实测 120 次模拟里 120 次都走 pass），
        引擎直接躺平不动。

        真实引擎（KataGo 等）也会限制 pass —— 开局不许 pass，
        终局才允许。这里用同样的思路：给 pass 一个很小的先验，
        让它只在别无选择时才被选中。
        """
        if node.children:
            return
        moves = node.board.legal_move_indices()
        n = len(moves)
        if n == 0:
            return
        if self.prior_fn is not None:
            priors = self.prior_fn(node.board, moves)
            # 先验漏掉任何合法着法都会让该分支的探索项变成 0，搜索直接塌缩。
            # 与"能跑但很笨"的静默 bug 同性质，必须显式拦住。
            if set(priors) != set(moves):
                raise ValueError("prior_fn 必须为每个合法着法（含 pass）提供先验")
        else:
            priors = {
                m: (1.0 / n) * (0.05 if m is None else 1.0)
                for m in moves
            }
        for move in moves:
            child_board = node.board.play(node.board.rowcol(move) if move is not None else None)
            # 未指定神经网络先验时，pass 的先验压到普通着法的 1/20
            move_prior = priors.get(move, 0.0)
            child = Node(
                move=move,
                board=child_board,
                parent=node,
                prior=move_prior,
            )
            node.children[move] = child

    def search(self, board: Board) -> tuple[tuple[int, int] | None, Node]:
        """
        对给定局面做 MCTS 搜索。

        返回 (最佳着法, 根节点)。根节点的 children 的 visits 就是
        "每个着法被评估了多少次"——这是展示 MCTS 搜索分布的关键数据。
        """
        root = Node(move=None, board=board.copy())
        self._expand(root)

        if not root.children:
            return None, root

        for _ in range(self.simulations):
            # --- 1. 选择 Selection ---
            # 用 PUCT 从根一路走到叶节点。
            # 关键点：这里的"未访问孩子"必须特殊处理 —— 它的 Q 未知，
            # 但探索项 u 会因为分母 (1 + N_child) = 1 而偏大，
            # 导致它在父节点还没积累足够统计量时就被反复选中，
            # 搜索就停在浅层横向扩散。所以未访问的孩子要放在最后考虑。
            node = root
            while True:
                child = node.best_child(self.c_puct, self.rng)
                if child is None:
                    break
                node = child
                # 走到一个尚未展开的节点就停下（它可能是刚选中的未访问分支）
                if not node.children:
                    break

            # --- 2. 扩展 Expansion ---
            if not node.children:
                self._expand(node)
                if not node.children:
                    # 死局（无处可下），无法展开，结束这次模拟
                    break
                # 展开后从孩子中选一个继续模拟。
                # 这里用 PUCT 选而不是随机选：先验均匀时二者等价，
                # 但一旦换成神经网络先验，PUCT 选择才是正确做法。
                node = node.best_child(self.c_puct, self.rng)

            # --- 3. 模拟 Simulation ---
            value = rollout(
                node.board, self.rng, self.max_rollout_moves, self.leaf_eval, self.value_fn
            )

            # --- 4. 回传 Backpropagation ---
            while node is not None:
                node.visits += 1
                # 价值从当前行棋方视角给，回传时逐层取反（父子行棋方相反）
                node.value_sum += value
                value = -value
                node = node.parent

        # 最终选子：访问次数最多的分支
        best = root.most_visited_child(self.rng)

        # 记录搜索统计供可视化使用
        self.last_search_stats = {
            "visits": {str(m): c.visits for m, c in root.children.items()},
            "total_simulations": self.simulations,
            "q_values": {
                str(m): (-c.value_sum / c.visits) if c.visits else 0.0
                for m, c in root.children.items()
            },
        }
        # 对外统一返回 (row, col) 元组；pass 返回 None
        best_move = best.move
        if best_move is not None:
            best_move = root.board.rowcol(best_move)
        return best_move, root


class RandomEngine:
    """随机引擎：均匀随机选合法着法。作为 MCTS 的对照基线。"""

    def __init__(self, seed: int | None = None):
        self.rng = random.Random(seed)
        self.last_search_stats: dict = {}

    def search(self, board: Board):
        moves = board.legal_move_indices()
        real = [m for m in moves if m is not None]
        if not real:
            return None, None
        return board.rowcol(self.rng.choice(real)), None
