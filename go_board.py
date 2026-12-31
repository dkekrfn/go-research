"""
go_board.py —— 9x9 围棋棋盘与规则实现（纯标准库，无第三方依赖）

设计目标
--------
1. 规则正确：提子、禁自杀、简单劫（ko）、终局判定。
2. 可读可讲：每个关键规则都写清"为什么"，方便写进研究网站的"原理讲解"板块。
3. 够快：MCTS 一次决策要跑几万次落子，因此——
     * 棋盘用**扁平列表 + 预计算邻居表**，比二维列表快 3-5 倍
     * 合法性检测用**一次性局面分析 + O(1) 查表**，而不是每个点重算连通块
     * 重复局面检测用 **Zobrist 哈希**，落子时增量更新，不用每次重建整个棋盘

坐标约定
--------
内部用一维扁平列表 cells[r * size + c] 存储，取值：
    EMPTY(0) 空点 / BLACK(1) 黑子 / WHITE(2) 白子
对外的动作 (action) 用 (row, col) 元组表示；停一手用 None。

计分约定
--------
采用**区域法计分**（area scoring）：
    对每个连通的空点区域，若其边界上的棋子只有一种颜色，该区域归该方。
    黑方得分 = 黑子数 + 黑方围住的空点
    白方得分 = 白子数 + 白方围住的空点 + komi
注意：真实规则需要死活判定，本实现**不做死活分析**，
因此这是教学近似 —— 评估时必须如实说明口径，这正是本课程作业的评估重点之一。
"""

from __future__ import annotations

import random

EMPTY = 0
BLACK = 1
WHITE = 2

# 正交方向：上下左右。围棋的"气"只按正交相邻计算，斜角不算。
DIRECTIONS = ((-1, 0), (1, 0), (0, -1), (0, 1))

# ---------------------------------------------------------------------------
# Zobrist 哈希表：为每个 (位置, 颜色) 分配一个随机 64 位数。
# 局面哈希 = 所有棋子上对应数值的异或。落子/提子只需异或变化的几个点。
# ---------------------------------------------------------------------------
_ZOBRIST_CACHE: dict[int, list[list[int]]] = {}


def _zobrist(size: int) -> list[list[int]]:
    """
    获取（或生成）指定棋盘大小的 Zobrist 表。用固定种子保证可复现。

    每个点有两个随机数：下标 0 对应黑子(EMPTY/BLACK 体系中用 color-1 索引)，
    下标 1 对应白子。即 _zobrist[i][color - 1]。
    """
    if size not in _ZOBRIST_CACHE:
        rng = random.Random(20260310 + size)
        _ZOBRIST_CACHE[size] = [
            [rng.getrandbits(64), rng.getrandbits(64)] for _ in range(size * size)
        ]
    return _ZOBRIST_CACHE[size]


class Board:
    """一局围棋的棋盘状态。"""

    def __init__(self, size: int = 9):
        self.size = size
        self.n = size * size
        self.cells = [EMPTY] * self.n
        self.to_play = BLACK
        self.ko_point: int | None = None
        self.move_number = 0
        self.last_move: tuple[int, int] | None = None
        # 连续停一手次数：双方各停一次即终局
        self.consecutive_passes = 0
        self._neighbors = self._build_neighbors()
        self._zobrist = _zobrist(size)
        # 局面哈希（Zobrist）与已出现局面的集合
        self.hash = 0
        self.history: set[int] = {self._position_key()}
        # 是否检查重复局面。搜索内部的随机模拟关闭它以提速；
        # 正式对局保持开启，防止棋局出现循环。
        self.check_repetition = True
        # 局面分析缓存（由 _analyze 填充）
        self._analysis: dict | None = None

    # ---------- 基础结构 ----------

    def _build_neighbors(self) -> list[list[int]]:
        """预计算每个点的正交邻居下标。一次性算好，之后反复复用。"""
        nbrs = []
        for r in range(self.size):
            for c in range(self.size):
                lst = []
                for dr, dc in DIRECTIONS:
                    nr, nc = r + dr, c + dc
                    if 0 <= nr < self.size and 0 <= nc < self.size:
                        lst.append(nr * self.size + nc)
                nbrs.append(lst)
        return nbrs

    def idx(self, r: int, c: int) -> int:
        if not (0 <= r < self.size and 0 <= c < self.size):
            raise ValueError(f"坐标越界: {(r, c)}")
        return r * self.size + c

    def rowcol(self, i: int) -> tuple[int, int]:
        return divmod(i, self.size)

    def copy(self) -> "Board":
        """深拷贝一份棋盘。MCTS 展开子节点时用。"""
        b = Board.__new__(Board)
        b.size = self.size
        b.n = self.n
        b.cells = self.cells[:]
        b.to_play = self.to_play
        b.ko_point = self.ko_point
        b.move_number = self.move_number
        b.last_move = self.last_move
        b.consecutive_passes = self.consecutive_passes
        b._neighbors = self._neighbors
        b._zobrist = self._zobrist
        b.hash = self.hash
        # history 用「写时复制」：子局面另建集合，父局面的集合保持不变。
        # 关闭重复检测时（搜索内部的随机模拟）直接共享集合，省掉大数组拷贝。
        b.history = set(self.history) if self.check_repetition else self.history
        b.check_repetition = self.check_repetition
        b._analysis = None
        return b

    @staticmethod
    def _opponent(color: int) -> int:
        return WHITE if color == BLACK else BLACK

    # ---------- 局面分析（核心优化） ----------

    def _analyze(self) -> dict:
        """
        一次性分析当前局面，产出后续合法性判断所需的全部信息。

        返回字典包含：
          own_groups / opp_groups : [(棋子集合, 气集合), ...]
          adj_own[i]   : 己方棋块中，以 i 为气的那些棋块的编号
          adj_opp[i]   : 对方棋块中，以 i 为气的那些棋块的编号
          empty_nbr[i] : 空点 i 的正交邻居里，空点的个数

        为什么这样能大幅提速：
          合法性判定本质上只关心三件事 ——
            1. 我在 i 落子能不能提掉对方？(看 adj_opp[i] 里有没有"只剩一口气"的棋块)
            2. 我在 i 落子会不会自杀？(看 empty_nbr[i] 和 adj_own[i])
            3. 这个点是不是被禁着？(ko_point)
          这些都能从一次性的分析里 O(1) 查表得到，
          不用为每个候选点重新做连通块搜索。
        """
        if self._analysis is not None:
            return self._analysis

        cells = self.cells
        nbrs = self._neighbors
        n = self.n
        color = self.to_play
        opponent = self._opponent(color)

        own_groups: list[tuple[set[int], set[int]]] = []
        opp_groups: list[tuple[set[int], set[int]]] = []
        adj_own: list[list[int]] = [[] for _ in range(n)]
        adj_opp: list[list[int]] = [[] for _ in range(n)]
        empty_nbr = [0] * n

        visited = [False] * n

        # 先单独统计每个空点的空邻居个数。
        # 注意：空点不能和石头一起做洪泛，否则相邻空点会被当成"同一块"，
        # 导致后面的空点拿不到统计值（这会让自杀判定全线失效）。
        for i in range(n):
            if cells[i] == EMPTY:
                cnt = 0
                for nb in nbrs[i]:
                    if cells[nb] == EMPTY:
                        cnt += 1
                empty_nbr[i] = cnt

        # 再对棋子做连通块洪泛（石头和空点分开处理）
        for start in range(n):
            if visited[start] or cells[start] == EMPTY:
                continue
            visited[start] = True
            group_color = cells[start]
            stones = {start}
            liberties: set[int] = set()
            stack = [start]
            while stack:
                cur = stack.pop()
                for nb in nbrs[cur]:
                    v = cells[nb]
                    if v == EMPTY:
                        liberties.add(nb)
                    elif v == group_color and not visited[nb]:
                        visited[nb] = True
                        stones.add(nb)
                        stack.append(nb)

            if group_color == color:
                gi = len(own_groups)
                own_groups.append((stones, liberties))
                for lib in liberties:
                    adj_own[lib].append(gi)
            elif group_color == opponent:
                gi = len(opp_groups)
                opp_groups.append((stones, liberties))
                for lib in liberties:
                    adj_opp[lib].append(gi)

        # --- 预算「在每个点落子会提掉哪些子」 ---
        # 提子条件：对方某棋块的气恰好只有这个点。遍历棋块的气即可，
        # 总代价 = 全部棋块的气数之和，远小于逐点搜索。
        captures_at: list[set[int]] = [set() for _ in range(n)]
        for stones, liberties in opp_groups:
            if len(liberties) == 1:
                lib = next(iter(liberties))
                captures_at[lib] |= stones

        # --- 预算「每个点的合法性」（暂不考虑重复局面与劫） ---
        # 自杀判定的三种豁免情况（见 _is_suicide）：
        #   1. 邻有空点        -> 落子后自己有气
        #   2. 能提掉对方      -> 腾出的空间就是自己的气
        #   3. 相邻己方块有 >=2 口气 -> 填掉这个点它还有气
        legal_no_rep = [False] * n
        for i in range(n):
            if cells[i] != EMPTY:
                continue
            if empty_nbr[i] > 0 or captures_at[i]:
                legal_no_rep[i] = True
                continue
            for gi in adj_own[i]:
                if len(own_groups[gi][1]) >= 2:
                    legal_no_rep[i] = True
                    break

        self._analysis = {
            "own_groups": own_groups,
            "opp_groups": opp_groups,
            "adj_own": adj_own,
            "adj_opp": adj_opp,
            "empty_nbr": empty_nbr,
            "captures_at": captures_at,
            "legal_no_rep": legal_no_rep,
        }
        return self._analysis

    def _captures_at(self, i: int) -> set[int]:
        """
        在 i 落子会提掉对方哪些棋。

        提子条件：某个对方棋块的气**恰好只有 i**（即对方这块在打吃）。
        落子填掉这口气，整块就被提掉。
        """
        info = self._analyze()
        captured: set[int] = set()
        for gi in info["adj_opp"][i]:
            stones, liberties = info["opp_groups"][gi]
            if len(liberties) == 1:
                captured |= stones
        return captured

    def _is_suicide(self, i: int, captured: set[int]) -> bool:
        """
        判断在 i 落子是否属于自杀（落子后己方这块棋没气）。

        三种情况不会自杀：
          1. i 的邻居里有空点 —— 落子后自己有气
          2. 这次落子能提掉对方 —— 提子后腾出的空间就是自己的气
          3. 挨着 i 的某个己方棋块本来就有 2 口以上的气 —— 填掉 i 它还有气
        """
        info = self._analyze()
        if info["empty_nbr"][i] > 0:
            return False
        if captured:
            return False
        for gi in info["adj_own"][i]:
            _, liberties = info["own_groups"][gi]
            if len(liberties) >= 2:
                return False
        return True

    # ---------- 合法性 ----------

    def _position_key(self) -> int:
        """
        局面指纹：Zobrist 哈希 + 行棋方，压成一个整数。

        压位方式 (hash << 1) | (to_play - 1) 是单射的：
        不同的 (棋盘, 行棋方) 组合不会产生相同的键。
        """
        return (self.hash << 1) | (self.to_play - 1)

    def is_legal(self, i: int) -> bool:
        """
        判断在 i 落子是否合法。四条排除规则：
          1. 该点已有棋子
          2. 落子后自己这块棋没气（自杀禁着）
          3. 劫争禁止点（ko）
          4. 会形成重复局面（超级劫，防止棋局循环）

        性能说明：规则 1、2 已在 _analyze() 里预算成查表（legal_no_rep），
        这里只做剩余的两项判断，所以是 O(1)。
        """
        if self.is_terminal():
            return False
        if not isinstance(i, int) or not 0 <= i < self.n:
            return False
        if self.cells[i] != EMPTY:
            return False
        if self.ko_point is not None and i == self.ko_point:
            return False
        if not self._analyze()["legal_no_rep"][i]:
            return False

        if self.check_repetition:
            # 增量算落子后的局面哈希：加入新子、移除被提的子
            color = self.to_play
            opponent = self._opponent(color)
            captured = self._analyze()["captures_at"][i]
            new_hash = self.hash ^ self._zobrist[i][color - 1]
            for s in captured:
                new_hash ^= self._zobrist[s][opponent - 1]
            if ((new_hash << 1) | (opponent - 1)) in self.history:
                return False

        return True

    def legal_moves(self) -> list[tuple[int, int] | None]:
        """
        列出全部合法着法。列表中的 None 代表"停一手"(pass)。
        朴素但清晰的完整实现（用于测试与教学演示）。
        """
        if self.is_terminal():
            return []
        return [self.rowcol(i) for i in self.legal_move_indices() if i is not None] + [None]

    def legal_move_indices(self) -> list[int | None]:
        """
        合法着法（性能版）：返回下标列表，None 代表 pass。

        一次遍历搞定：合法性表在 _analyze() 里已经预算好，
        这里只补上「劫禁止点」和「重复局面」两条（后者只在真实对局开启）。
        """
        if self.is_terminal():
            return []
        info = self._analyze()
        legal_no_rep = info["legal_no_rep"]
        ko = self.ko_point
        if not self.check_repetition:
            moves = [i for i in range(self.n) if legal_no_rep[i] and i != ko]
            moves.append(None)
            return moves

        # 开启重复局面检测时，需要逐点算落子后的哈希
        color = self.to_play
        opponent = self._opponent(color)
        zob = self._zobrist
        base_hash = self.hash
        history = self.history
        captures_at = info["captures_at"]
        moves = []
        for i in range(self.n):
            if not legal_no_rep[i] or i == ko:
                continue
            new_hash = base_hash ^ zob[i][color - 1]
            for s in captures_at[i]:
                new_hash ^= zob[s][opponent - 1]
            if ((new_hash << 1) | (opponent - 1)) in history:
                continue
            moves.append(i)
        moves.append(None)
        return moves

    # ---------- 落子 ----------

    def play(self, action: tuple[int, int] | None) -> "Board":
        """
        落子并返回新棋盘（不修改原棋盘）。action 为 None 表示停一手。
        """
        if self.is_terminal():
            raise ValueError("对局已经终局，不能继续落子或停一手")
        if action is None:
            new = self.copy()
            new.to_play = self._opponent(self.to_play)
            new.last_move = None
            new.move_number += 1
            new.ko_point = None  # pass 之后劫禁止点失效
            new.consecutive_passes = self.consecutive_passes + 1
            if new.check_repetition:
                new.history.add(new._position_key())
            return new

        i = self.idx(*action)
        if not self.is_legal(i):
            raise ValueError(f"非法着法: {action}")

        new = self.copy()
        color = self.to_play
        opponent = self._opponent(color)

        # 在**落子前**的棋盘上算提子（self 的分析缓存此时是有效的）
        captured = self._analyze()["captures_at"][i]
        new.cells[i] = color
        for s in captured:
            new.cells[s] = EMPTY

        # 关键：棋盘内容已经变了，之前算好的局面分析必须作废，
        # 否则后续的合法性判断会用"落子前"的连通块信息，导致自杀/提子判定出错。
        new._analysis = None

        # 增量更新 Zobrist 哈希
        new.hash ^= new._zobrist[i][color - 1]
        for s in captured:
            new.hash ^= new._zobrist[s][opponent - 1]

        # 劫禁止点：恰好提掉对方一子，且自己这块棋之后只有一口气
        new.ko_point = None
        if len(captured) == 1:
            _, liberties = new._group_and_liberties(i)
            if len(liberties) == 1:
                new.ko_point = next(iter(captured))
        new.to_play = opponent
        new.last_move = action
        new.move_number += 1
        new.consecutive_passes = 0
        if new.check_repetition:
            new.history.add(new._position_key())
        return new

    # ---------- 终局与计分 ----------

    def is_terminal(self) -> bool:
        """终局判定：双方连续各停一手。"""
        return self.consecutive_passes >= 2

    def empty_count(self) -> int:
        """棋盘上的空点数。"""
        return sum(1 for c in self.cells if c == EMPTY)

    def is_exhausted(self, threshold: int = 2) -> bool:
        """
        项目自定义的“近满盘提前停止”条件：空点数不大于 threshold。

        为什么需要这个条件
        ------------------
        双方都不愿意 pass 时，对局可能长时间无法结束。为控制实验成本，
        本项目约定：空点数 <= 2 时，正式对局自动补双方各一次 pass。

        重要：这不是标准围棋的“无处可下”判定，也不等价于没有合法着法。
        例如只剩两个相邻空点时，落在其中一个点仍可能合法。该条件是
        本项目的实验停止代理，结果应按这一简化协议解释。

        ⚠️ Python 正式对局、训练采样与 JS 端必须使用相同阈值，
        否则不同实验的停止盘面不可比。
        """
        return self.empty_count() <= threshold

    def score(self, komi: float = 7.5) -> tuple[float, float]:
        """
        区域法计分（不做死活判定）。

        对每个**连通的空点区域**（用洪泛法找出），
        收集它边界上所有棋子的颜色：
          - 只有一种颜色  -> 该区域归这一方
          - 两种颜色都有  -> 中立点（双方都不计）
        再加上各自棋盘上的活子数。

        为什么加"不与边缘相接"这一条：
          如果只要求"边界棋子同色"，那么空盘上孤零零一颗黑子会宣称拥有整个棋盘
          （80 个空点全成它的领地），这显然荒谬。围棋里靠边界的空地必须由棋子
          真正围死才算领地。所以这里采用保守口径：**只统计被棋子完全围住的区域**。

        这是教学近似：真实规则还需要死活判定（棋盘上可能还留着没被提掉的死子），
        死子的归属会改变最终结果。评估时必须说明口径。
        """
        cells = self.cells
        n = self.n
        black_stones = white_stones = 0
        black_territory = white_territory = 0
        visited = [False] * n

        for start in range(n):
            val = cells[start]
            if val == BLACK:
                black_stones += 1
            elif val == WHITE:
                white_stones += 1
            if val != EMPTY or visited[start]:
                continue

            # 洪泛出一个空点区域
            region = {start}
            visited[start] = True
            stack = [start]
            border_colors: set[int] = set()
            touches_edge = False
            while stack:
                cur = stack.pop()
                r, c = divmod(cur, self.size)
                if r == 0 or c == 0 or r == self.size - 1 or c == self.size - 1:
                    touches_edge = True
                for nb in self._neighbors[cur]:
                    v = cells[nb]
                    if v == EMPTY:
                        if not visited[nb]:
                            visited[nb] = True
                            region.add(nb)
                            stack.append(nb)
                    else:
                        border_colors.add(v)

            if touches_edge:
                continue  # 靠边界的区域：归属不明，保守不计
            if border_colors == {BLACK}:
                black_territory += len(region)
            elif border_colors == {WHITE}:
                white_territory += len(region)
            # 两种颜色都有 -> 中立，双方都不计

        return (
            float(black_stones + black_territory),
            float(white_stones + white_territory + komi),
        )

    def winner(self, komi: float = 7.5) -> str:
        """返回 'black' / 'white' / 'draw'。"""
        b, w = self.score(komi)
        if b > w:
            return "black"
        if w > b:
            return "white"
        return "draw"

    def _group_and_liberties(self, i: int) -> tuple[set[int], set[int]]:
        """
        找出下标 i 所在的整块棋（连通子）及其气。

        返回 (stones, liberties)：
          stones    -> 该连通块的下标集合
          liberties -> 该连通块的气（相邻空点）下标集合

        为什么整块看：围棋是"气"的规则，不是"单子"的规则。
        一块棋被提掉的条件是**整块都没气**，而不是某颗子没气。
        """
        color = self.cells[i]
        stones = {i}
        liberties: set[int] = set()
        stack = [i]
        nbrs = self._neighbors
        cells = self.cells
        while stack:
            cur = stack.pop()
            for nb in nbrs[cur]:
                v = cells[nb]
                if v == EMPTY:
                    liberties.add(nb)
                elif v == color and nb not in stones:
                    stones.add(nb)
                    stack.append(nb)
        return stones, liberties

    def to_ascii(self) -> str:
        """把棋盘打印成文本，方便调试与讲义插图。"""
        chars = {EMPTY: ".", BLACK: "X", WHITE: "O"}
        lines = []
        for r in range(self.size):
            lines.append(" ".join(chars[self.cells[r * self.size + c]] for c in range(self.size)))
        return "\n".join(lines)
