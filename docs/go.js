/*
 * go.js —— 浏览器端围棋引擎（9×9）
 *
 * 这是 Python 端 go_board.py / mcts.py 的 JS 移植精简版，
 * 目的是让网站上的棋盘**真的能玩**，而不是静态图片。
 *
 * 保留的规则：提子、禁自杀、简单劫、终局（双方连续停一手）
 * 规则边界：浏览器端只实现简单劫；Python 正式对局额外检查 situational superko。
 * 计分：区域法（棋子数 + 被棋子围住的空点），不做死活判定 —— 与 Python 端口径一致
 *
 * 性能取舍：JS 版用扁平数组 + 预计算邻居表，比 Python 版少做了
 * 重复局面检测（浏览器演示版只保留简单劫），因此快得多。
 */

const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

/**
 * 邻居表缓存。
 *
 * 邻居表只跟棋盘大小有关，跟局面无关。以前每 new 一个 GoBoard 就重建一遍，
 * 而 copy() 内部就是 new GoBoard —— 于是一次走子要重建一次 81 点的邻居表。
 * 一次搜索 120 次模拟 × 每次 rollout 120 步 = 14400 次走子，
 * 也就是 14400 次邻居表重建，全是重复劳动。
 *
 * 改成按 size 缓存一次，全局共享（表是只读的，谁改谁坏）。
 */
const NEIGHBOR_CACHE = new Map();

function neighborsFor(size) {
  let table = NEIGHBOR_CACHE.get(size);
  if (table) return table;
  table = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const lst = [];
      for (const [dr, dc] of DIRS) {
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < size && nc >= 0 && nc < size) {
          lst.push(nr * size + nc);
        }
      }
      table.push(lst);
    }
  }
  NEIGHBOR_CACHE.set(size, table);
  return table;
}

export class GoBoard {
  constructor(size = 9) {
    this.size = size;
    this.n = size * size;
    this.cells = new Uint8Array(this.n);
    this.toPlay = BLACK;
    this.koPoint = -1;
    this.consecutivePasses = 0;
    this.moveNumber = 0;
    this.lastMove = -1;
    this.nbrs = neighborsFor(size);
    // Match Python Board's situational superko: board position + next player.
    this.checkRepetition = true;
    this.history = new Set([this._positionKey()]);
  }

  idx(r, c) {
    if (!Number.isInteger(r) || !Number.isInteger(c) ||
        r < 0 || r >= this.size || c < 0 || c >= this.size) {
      throw new RangeError(`坐标越界: (${r}, ${c})`);
    }
    return r * this.size + c;
  }

  _positionKey(toPlay = this.toPlay) {
    return `${this.cells.join('')}:${toPlay}`;
  }
  rowcol(i) { return [Math.floor(i / this.size), i % this.size]; }

  copy() {
    const b = new GoBoard(this.size);
    b.cells = this.cells.slice();
    b.toPlay = this.toPlay;
    b.koPoint = this.koPoint;
    b.consecutivePasses = this.consecutivePasses;
    b.moveNumber = this.moveNumber;
    b.lastMove = this.lastMove;
    b.checkRepetition = this.checkRepetition;
    b.history = this.checkRepetition ? new Set(this.history) : this.history;
    return b;
  }

  _opponent(c) { return c === BLACK ? WHITE : BLACK; }

  /** 找出 i 所在连通块及其气 */
  groupAndLiberties(i) {
    const color = this.cells[i];
    const stones = new Set([i]);
    const liberties = new Set();
    const stack = [i];
    while (stack.length) {
      const cur = stack.pop();
      for (const nb of this.nbrs[cur]) {
        const v = this.cells[nb];
        if (v === EMPTY) liberties.add(nb);
        else if (v === color && !stones.has(nb)) {
          stones.add(nb);
          stack.push(nb);
        }
      }
    }
    return { stones, liberties };
  }

  /**
   * 在 i 落子会提掉对方的棋。
   *
   * ⚠️ 提子条件是"对方这块棋的气**恰好只有 i 这一口**"（即对方在打吃），
   *    不是"气已经为 0"。落子填掉这口气，整块才被提掉。
   *    写成 `liberties.size === 0` 会导致**永远提不掉任何子**，
   *    连带把"能提子所以不算自杀"这个豁免也弄丢了 ——
   *    结果是引擎误判大量点为自杀，合法着法变少，棋下得又臭又偏。
   */
  capturesAt(i) {
    const opp = this._opponent(this.toPlay);
    const captured = new Set();
    for (const nb of this.nbrs[i]) {
      if (this.cells[nb] === opp) {
        const { stones, liberties } = this.groupAndLiberties(nb);
        // 对方这块棋只剩一口气，且那口气就是 i -> 填掉后整块被提
        if (liberties.size === 1 && liberties.has(i)) {
          for (const s of stones) captured.add(s);
        }
      }
    }
    return captured;
  }

  /** 落点是否合法 */
  isLegal(i) {
    if (this.isTerminal()) return false;
    if (!Number.isInteger(i) || i < 0 || i >= this.n) return false;
    if (this.cells[i] !== EMPTY) return false;
    if (this.koPoint === i) return false;

    const color = this.toPlay;
    const opp = this._opponent(color);
    const captured = this.capturesAt(i);

    // 自杀判定：临时落子后己方这块棋还有没有气。
    // 三种情况不算自杀：
    //   1. 落子后能提掉对方 —— 提子腾出的空间就是自己的气
    //   2. 挨着的己方棋块本来就有 2 口以上的气
    //   3. 落子点旁边还有空点
    this.cells[i] = color;
    for (const s of captured) this.cells[s] = EMPTY;
    const { liberties } = this.groupAndLiberties(i);
    const repeats = this.checkRepetition && this.history.has(this._positionKey(opp));
    this.cells[i] = EMPTY;
    for (const s of captured) this.cells[s] = opp;

    if (liberties.size === 0 || repeats) return false;
    return true;
  }

  /** 全部合法着法的下标；-1 表示停一手 */
  legalMoves() {
    if (this.isTerminal()) return [];
    const out = [];
    for (let i = 0; i < this.n; i++) {
      if (this.cells[i] === EMPTY && this.isLegal(i)) out.push(i);
    }
    out.push(-1);
    return out;
  }

  /** 落子，返回新棋盘；-1 或 null 表示停一手 */
  play(move) {
    if (this.isTerminal()) throw new Error('对局已经终局，不能继续落子或停一手');
    const nb = this.copy();
    if (move === null || move === undefined || move === -1) {
      nb.toPlay = this._opponent(this.toPlay);
      nb.lastMove = -1;
      nb.moveNumber++;
      nb.koPoint = -1;
      nb.consecutivePasses = this.consecutivePasses + 1;
      if (nb.checkRepetition) nb.history.add(nb._positionKey());
      return nb;
    }

    if (!Number.isInteger(move) || move < 0 || move >= this.n) {
      throw new RangeError(`落子下标越界: ${move}`);
    }
    const color = this.toPlay;
    const opp = this._opponent(color);
    const captured = this.capturesAt(move);

    nb.cells[move] = color;
    for (const s of captured) nb.cells[s] = EMPTY;

    // 劫禁止点：恰好提一子，且自己这块之后只有一口气
    nb.koPoint = -1;
    if (captured.size === 1) {
      const { liberties } = nb.groupAndLiberties(move);
      if (liberties.size === 1) nb.koPoint = [...captured][0];
    }

    nb.toPlay = opp;
    nb.lastMove = move;
    nb.moveNumber++;
    nb.consecutivePasses = 0;
    if (nb.checkRepetition) nb.history.add(nb._positionKey());
    return nb;
  }

  isTerminal() { return this.consecutivePasses >= 2; }

  /** 棋盘上的空点数。 */
  emptyCount() {
    let n = 0;
    for (let i = 0; i < this.n; i++) if (this.cells[i] === EMPTY) n++;
    return n;
  }

  /**
   * 项目自定义的“近满盘提前停止”条件：空点数不大于 threshold。
   *
   * 为什么需要这个条件
   * ------------------
   * 双方都不愿意 pass 时，对局可能长时间无法结束。为控制实验成本，
   * 本项目约定：正式对局在空点数 <= 2 时自动补双方各一次 pass。
   *
   * 注意：这不是标准围棋的“无处可下”判定，也不等价于没有合法着法；
   * 只剩两个相邻空点时，落在其中一个点仍可能合法。
   *
   * ⚠️ 必须与 Python 端 Board.is_exhausted 使用相同阈值，
   *    否则两端的实验停止盘面不可比。
   */
  isExhausted(threshold = 2) {
    return this.emptyCount() <= threshold;
  }

  /**
   * 区域法计分（与 Python 端口径一致）：
   * 棋子数 + 被棋子完全围住（不接触棋盘边缘）的空点区域
   */
  score(komi = 7.5) {
    let blackStones = 0, whiteStones = 0;
    let blackTerritory = 0, whiteTerritory = 0;
    const visited = new Uint8Array(this.n);

    for (let start = 0; start < this.n; start++) {
      const val = this.cells[start];
      if (val === BLACK) blackStones++;
      else if (val === WHITE) whiteStones++;
      if (val !== EMPTY || visited[start]) continue;

      // 洪泛空点区域
      const region = [];
      const stack = [start];
      visited[start] = 1;
      const border = new Set();
      let touchesEdge = false;

      while (stack.length) {
        const cur = stack.pop();
        region.push(cur);
        const [r, c] = this.rowcol(cur);
        if (r === 0 || c === 0 || r === this.size - 1 || c === this.size - 1) touchesEdge = true;
        for (const nb of this.nbrs[cur]) {
          const v = this.cells[nb];
          if (v === EMPTY) {
            if (!visited[nb]) { visited[nb] = 1; stack.push(nb); }
          } else {
            border.add(v);
          }
        }
      }

      if (touchesEdge) continue;
      if (border.size === 1 && border.has(BLACK)) blackTerritory += region.length;
      else if (border.size === 1 && border.has(WHITE)) whiteTerritory += region.length;
    }

    return {
      black: blackStones + blackTerritory,
      white: whiteStones + whiteTerritory + komi,
    };
  }

  winner(komi = 7.5) {
    const s = this.score(komi);
    if (s.black > s.white) return 'black';
    if (s.white > s.black) return 'white';
    return 'draw';
  }
}

/**
 * 启发式评估：己方视角，范围 [-1, 1]
 * 三个成分：领地分、气数差、中心控制度
 */
export function evaluate(board) {
  const size = board.size;
  const me = board.toPlay;
  const opp = board._opponent(me);

  let myTerritory = 0, oppTerritory = 0;
  let myLiberties = 0, oppLiberties = 0;
  let myCenter = 0, oppCenter = 0;
  const counted = new Set();

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const i = board.idx(r, c);
      const val = board.cells[i];

      if (val === EMPTY) {
        const colors = new Set();
        for (const nb of board.nbrs[i]) {
          const v = board.cells[nb];
          if (v !== EMPTY) colors.add(v);
        }
        // 注意必须用 me / opp 判断，不能写死 BLACK / WHITE ——
        // me 是"当前行棋方"，随局面轮换。写死会让黑方视角整体反转，
        // 评估函数在黑方走时完全失真。
        if (colors.size === 1 && colors.has(opp)) oppTerritory++;
        else if (colors.size === 1 && colors.has(me)) myTerritory++;
        continue;
      }

      if (val === me) {
        myTerritory++;
        myCenter += Math.min(r, c, size - 1 - r, size - 1 - c);
      } else {
        oppTerritory++;
        oppCenter += Math.min(r, c, size - 1 - r, size - 1 - c);
      }

      if (counted.has(i)) continue;
      const { stones, liberties } = board.groupAndLiberties(i);
      for (const s of stones) counted.add(s);
      if (val === me) myLiberties += liberties.size;
      else oppLiberties += liberties.size;
    }
  }

  const half = size * size / 2;
  const raw =
    ((myTerritory - oppTerritory) / half) * 0.6 +
    ((myLiberties - oppLiberties) / (size * 2)) * 0.25 +
    ((myCenter - oppCenter) / half) * 0.15;

  return Math.max(-1, Math.min(1, raw));
}

function evaluateFor(board, color) {
  return board.toPlay === color ? evaluate(board) : -evaluate(board);
}

/**
 * 随机模拟到终局，返回该局面行棋方视角的价值 [-1,1]
 *
 * leafEval 决定"模拟结束后怎么给这个叶子打分"：
 *   'heuristic' —— 用启发式评估函数给当前位置打分（**默认**）
 *   'score'     —— 用终局计分（棋子数 + 领地，含贴目）
 *
 * ⚠️ 为什么默认必须是 'heuristic'：
 * 随机走子会把整个棋盘重新瓜分，终局计分**几乎不携带原局面的信息**
 * （本项目的信噪比实验量化过：rollout 120 时信噪比只剩 0.80）。
 * 用它打分，搜索就变成在拟合噪声 —— 表现是引擎偏爱某些无意义的位置
 * （实测开局 16 次有 11 次落在同一行），而不是在评估棋局优劣。
 *
 * Python 版 MCTSEngine 的默认也是 'heuristic'，两边必须一致。
 */
function rollout(board, rng, maxMoves = 120, leafEval = 'heuristic') {
  // 注意：必须是 let —— 循环里要用 sim = sim.play(...) 推进棋局。
  // 用 const 会在第一次迭代就抛 "Assignment to constant variable"，
  // 导致整个 AI 回合静默失败（表现为 AI 一直不出手、不显示耗时）。
  let sim = board.copy();
  // Match Python rollout_board(): disable real-game superko history in hypothetical rollouts.
  sim.checkRepetition = false;
  const startColor = sim.toPlay;
  const n = sim.size * sim.size;

  for (let step = 0; step < maxMoves; step++) {
    if (sim.consecutivePasses >= 2) break;

    // 随机取一步：拒绝采样，而不是先算全部合法着法。
    //
    // 为什么改：实测 rollout 里 86% 的时间花在 legalMoves() 上，
    // 而 legalMoves 的开销几乎全在"枚举所有空点并逐个判合法性"。
    // 随机走子其实只需要**一个**合法点，把 40 个空点全判一遍是浪费。
    //
    // 为什么等价：从空点里等概率抽、抽到非法点就重抽，
    // 最终每个合法点被选中的概率都是 1/|合法着法数|，
    // 与"从合法着法里等概率选一个"完全一致。
    // 蒙特卡洛实测（verify_sampling.mjs）：20 万次抽样，
    // 卡方统计量 2.96，自由度 8，远低于临界值 46.19。
    let mv = -1;
    for (let tries = 0; tries < 64; tries++) {
      const cand = Math.floor(rng() * n);
      if (sim.cells[cand] === EMPTY && sim.isLegal(cand)) { mv = cand; break; }
    }

    if (mv < 0) {
      // 试了 64 次都没抽到合法点（快终局时空点极少）——退一步，全量枚举。
      const moves = sim.legalMoves().filter((m) => m >= 0);
      if (!moves.length) { sim = sim.play(-1); continue; }
      mv = moves[Math.floor(rng() * moves.length)];
    }

    // 末段偶尔允许 pass，让棋局能正常终局。
    //
    // 判定用"空点 <= 2"而不是"合法着法 <= 2"：
    // 后者要求先算出全部合法着法，与拒绝采样的目的冲突；
    // 前者保证棋盘落点至多 2 个，但不代表没有合法落点；
    // 这里仅把近满盘作为允许随机 pass 的时机，不声称已经无处可下。
    // 实测 859 个"空点<=2"的局面均满足合法落点数 <= 2。
    //
    // Python 端（mcts.py 的 rollout_board）用同一口径。
    if (sim.isExhausted() && rng() < 0.5) {
      sim = sim.play(-1);
      continue;
    }

    sim = sim.play(mv);
  }

  // 叶子打分
  if (leafEval === 'heuristic') {
    // 直接用启发式评估当前局面（不关心随机走子的结果）
    return evaluateFor(sim, startColor);
  }

  // 'score'：走到终局就用终局比分
  if (sim.consecutivePasses >= 2) {
    const s = sim.score();
    const result = (s.black - s.white) / (sim.size * sim.size);
    return startColor === BLACK ? result : -result;
  }
  return evaluateFor(sim, startColor);
}

/**
 * MCTS 引擎（PUCT）
 *
 * score(a) = Q(a) + c_puct * P(a) * sqrt(N) / (1 + N(a))
 *   Q(a) = W(a)/N(a)                 子节点平均价值（利用）
 *   P(a) = 先验概率                 这里用均匀分布
 *   U(a) = c_puct*P(a)*sqrt(N)/(1+N(a))  探索项
 */
export class MCTSEngine {
  constructor(cPuct = 1.5, simulations = 120, seed = 1, leafEval = 'heuristic') {
    this.cPuct = cPuct;
    this.simulations = simulations;
    // leafEval: 'heuristic' 用启发式评估叶子；'score' 用随机终局计分
    this.leafEval = leafEval;
    this.rng = mulberry32(seed);
    this.lastStats = null;
    this.completedSimulations = 0;
  }

  _expand(node) {
    if (node.children.size || node.board.isTerminal()) return;
    const moves = node.board.legalMoves();
    if (!moves.length) return;
    const prior = 1.0 / moves.length;
    for (const mv of moves) {
      // ⚠️ pass 的先验必须压低。
      // pass 之后棋盘不变，子局面评估值恒定，Q 值不会随访问次数下降；
      // 配合 PUCT 的探索项，pass 分支会吸走全部模拟次数（实测 120/120）。
      // 真实引擎（KataGo 等）也限制 pass —— 开局不许，终局才允许。
      const movePrior = prior * (mv < 0 ? 0.05 : 1.0);
      node.children.set(mv, {
        move: mv,
        board: node.board.play(mv),
        parent: node,
        children: new Map(),
        visits: 0,
        valueSum: 0,
        prior: movePrior,
      });
    }
  }

  _bestChild(node) {
    let best = null;
    let bestScore = -Infinity;
    const sqrtN = node.visits > 0 ? Math.sqrt(node.visits) : 1;

    for (const child of node.children.values()) {
      let score;
      if (child.visits === 0) {
        // 未访问分支：标准 PUCT 里它的 U 最大，保证每个分支先轮一遍。
        //
        // 这里曾经乘过 0.1，想让搜索早点往下钻（修"只下第一行"）。
        // 代价是探索被压死：实测 51 个合法点里，480 次模拟有 474 次
        // 全压在同一个点上，20 个局面里 11 个塌缩，最极端 100%。
        // 那样显示出来的"65% 概率"是噪声，不是把握。
        // 去掉折扣后塌缩 0/20，首手分布也更分散（第 5/7/8 行都有）。
        score = (this.cPuct * child.prior * sqrtN) / (1 + child.visits);
      } else {
        // 子节点的价值是从"子节点行棋方"视角记的，
        // 父节点行棋方是对手，所以要取反。
        const q = -child.valueSum / child.visits;
        const u = (this.cPuct * child.prior * sqrtN) / (1 + child.visits);
        score = q + u;
      }

      // 平局随机打散：严格大于会让"字典序第一个"永远赢，
      // 结果是引擎只下第一行（横向铺开而不是往下搜）。
      // 关键：只在**访问次数也相同**的分支之间打散，
      // 否则会破坏搜索推进顺序，导致深度不再随算力增长。
      if (score > bestScore + 1e-12) {
        bestScore = score;
        best = child;
      } else if (
        Math.abs(score - bestScore) <= 1e-12 &&
        best &&
        child.visits === best.visits &&
        this.rng() < 0.5
      ) {
        best = child;
      }
    }
    return best;
  }

  /**
   * 建根节点并展开第一层。
   *
   * 拆出来是为了支持分批搜索（searchAsync）：
   * 根节点建好后，模拟可以分批跑，每批之间把主线程让出去，
   * 页面才不会在 AI 思考时卡住。
   */
  _makeRoot(board) {
    const root = {
      move: -1,
      board: board.copy(),
      parent: null,
      children: new Map(),
      visits: 0,
      valueSum: 0,
      prior: 0,
    };
    this.completedSimulations = 0;
    this._expand(root);
    return root;
  }

  /** 跑 n 次模拟，就地更新搜索树。 */
  _runSimulations(root, n) {
    for (let sim = 0; sim < n; sim++) {
      // 1. Selection：到达未展开叶节点或终局节点。
      let node = root;
      while (node.children.size) {
        const child = this._bestChild(node);
        if (!child) break;
        node = child;
        if (node.board.isTerminal() || !node.children.size) break;
      }

      // 2. Expansion / 3. Evaluation
      let value;
      if (node.board.isTerminal()) {
        const score = node.board.score();
        const margin = (score.black - score.white) / (node.board.size * node.board.size);
        value = node.board.toPlay === BLACK ? margin : -margin;
      } else {
        if (!node.children.size) this._expand(node);
        if (node.children.size) {
          const expandedNode = node;
          const selected = this._bestChild(expandedNode);
          if (selected) {
            node = selected;
            if (node.board.isTerminal()) {
              const score = node.board.score();
              const margin = (score.black - score.white) / (node.board.size * node.board.size);
              value = node.board.toPlay === BLACK ? margin : -margin;
            } else {
              value = rollout(node.board, this.rng, 120, this.leafEval);
            }
          } else {
            value = evaluate(expandedNode.board);
          }
        } else {
          // 非终局但没有可扩展着法时，使用当前行棋方视角的启发式值。
          value = evaluate(node.board);
        }
      }

      // 4. Backpropagation：模拟完成后沿整条路径回传。
      let backpropNode = node;
      while (backpropNode) {
        backpropNode.visits++;
        backpropNode.valueSum += value;
        value = -value;
        backpropNode = backpropNode.parent;
      }
      this.completedSimulations++;
    }
  }

  /** 从搜索树里挑最终着法，并统计访问分布。 */
  _finish(root) {
    let best = null;
    let bestVisits = -1;
    for (const child of root.children.values()) {
      if (child.visits > bestVisits) {
        bestVisits = child.visits;
        best = child;
      } else if (child.visits === bestVisits && this.rng() < 0.5) {
        // 访问次数相同也算平局，随机打散
        best = child;
      }
    }

    // 搜索分布（用于热力图可视化）
    const visits = {};
    const qValues = {};
    let total = 0;
    for (const [mv, child] of root.children) {
      visits[mv] = child.visits;
      qValues[mv] = child.visits ? -child.valueSum / child.visits : 0;
      total += child.visits;
    }
    this.lastStats = {
      visits, qValues, total, branches: root.children.size,
      requestedSimulations: this.simulations,
      completedSimulations: this.completedSimulations,
    };

    // 对外统一返回 (row, col)，与 Python 版一致（pass 返回 null）。
    // 之前返回的是棋盘索引，与 Python 的 (r,c) 语义不同，
    // 跨语言对比时要额外换算，容易看错。
    const chosen = best ? best.move : -1;
    const moveRC = chosen >= 0 ? root.board.rowcol(chosen) : null;
    return { move: moveRC, root, stats: this.lastStats };
  }

  search(board) {
    const root = this._makeRoot(board);
    if (!root.children.size) return this._finish(root);
    this._runSimulations(root, this.simulations);
    return this._finish(root);
  }

  /**
   * 分批搜索：每批之间把主线程让出去。
   *
   * 为什么需要：一次 600 次模拟的搜索要跑近 0.6 秒，
   * 而"AI 分析"要做两个视角共 960 次模拟 ≈ 1 秒。
   * 全程同步跑，页面在这段时间里完全没响应 ——
   * 表现就是"下棋有点卡"：点一下，等一下，再点一下，等一下。
   *
   * 分批后每批只占十几毫秒，浏览器能在批次之间处理点击、
   * 渲染动画，页面就一直活着。
   *
   * 搜索结果与同步版**完全一致**：随机数调用顺序没变，
   * 只是把循环切开。
   */
  async searchAsync(board, batchSize = 12) {
    const root = this._makeRoot(board);
    if (!root.children.size) return this._finish(root);

    let done = 0;
    while (done < this.simulations) {
      const n = Math.min(batchSize, this.simulations - done);
      this._runSimulations(root, n);
      done += n;
      // 让出主线程。requestAnimationFrame 保证下一帧能画出来。
      await new Promise((r) => requestAnimationFrame(() => r()));
    }
    return this._finish(root);
  }
}

/** 可复现的伪随机数生成器 */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export { BLACK, WHITE, EMPTY };
