/*
 * app.js —— 网站交互逻辑
 *
 * 三部分：
 * 1. 可玩棋盘：人机对弈 + 搜索算力热力图
 * 2. 实验数据图表：读取 data.json 绘制
 * 3. MCTS 流程图：静态 SVG（内联生成，保证样式统一）
 */

import { GoBoard, MCTSEngine, BLACK, WHITE, EMPTY } from './go.js';

const SIZE = 9;

/* ============================================================
   一、棋盘渲染
   ============================================================ */

// 棋盘列标：围棋传统坐标跳过字母 I（避免与 1 混淆）
const COL_LETTERS = 'ABCDEFGHJKLMNOPQRST';

/**
 * 画出 9×9 棋盘（SVG），返回 { svg, hitTargets }。
 *
 * 视觉参考真实棋盘：木纹底、四边坐标、星位、带立体感的棋子。
 * 所有元素都在 SVG 内用 viewBox 坐标绘制，随容器等比缩放，不会失真。
 */
function renderBoard(container, board, opts = {}) {
  const {
    size = SIZE,
    interactive = true,
    heat = null,
    lastMove = -1,
    coords = true,
    moveNumbers = null,
    probs = null,
    probsAi = null,
    forecast = null,
    focusMove = -1,
  } = opts;

  // 每块棋盘的渐变 id 必须唯一，否则同页两块棋盘会互相串色。
  // 必须在这里（使用点之前）定义。
  const uid = `b${Math.random().toString(36).slice(2, 8)}`;

  // 网格起点与边距：有坐标时留出标签空间
  // 边距必须大于棋子半径（0.42），否则边缘的棋子会被棋盘裁掉
  const margin = coords ? 1.15 : 0.55;
  const gridStart = margin;
  const gridSpan = size - 1;
  const vb = gridSpan + margin * 2;
  const step = 1;
  const stoneR = 0.42;

  // --- 木纹底 ---
  let grain = '';
  // 若干条低透明度的横向纹理线，模拟木纹
  const grainYs = [0.9, 2.4, 3.6, 5.2, 6.5, 8.0, 9.1];
  grainYs.forEach((gy, k) => {
    const amp = 0.16 + (k % 3) * 0.07;
    const phase = k * 1.7;
    grain +=
      `<path class="wood-grain" d="M0 ${gy} ` +
      `C ${vb * 0.25} ${gy + Math.sin(phase) * amp}, ` +
      `${vb * 0.6} ${gy - amp}, ` +
      `${vb} ${gy + Math.cos(phase) * amp * 0.6}" />`;
  });

  // --- 网格线 ---
  let lines = '';
  for (let i = 0; i < size; i++) {
    const edge = i === 0 || i === size - 1;
    const cls = edge ? 'grid-line grid-line--edge' : 'grid-line';
    const y = gridStart + i * step;
    const x = gridStart + i * step;
    lines += `<line class="${cls}" x1="${gridStart}" y1="${y}" x2="${gridStart + gridSpan}" y2="${y}"/>`;
    lines += `<line class="${cls}" x1="${x}" y1="${gridStart}" x2="${x}" y2="${gridStart + gridSpan}"/>`;
  }

  // --- 星位 ---
  let stars = '';
  const starPos = size === 9 ? [2, 4, 6] : size === 13 ? [3, 6, 9] : [];
  for (const s of starPos) {
    for (const t of starPos) {
      stars += `<circle class="star-point" cx="${gridStart + t}" cy="${gridStart + s}" r="0.075"/>`;
    }
  }

  // --- 坐标标签 ---
  let coordLabels = '';
  if (coords) {
    for (let i = 0; i < size; i++) {
      const x = gridStart + i * step;
      const y = gridStart + i * step;
      const letter = COL_LETTERS[i];
      coordLabels += `<text class="coord" x="${x}" y="${margin * 0.42}" text-anchor="middle" dominant-baseline="middle">${letter}</text>`;
      coordLabels += `<text class="coord" x="${x}" y="${vb - margin * 0.42}" text-anchor="middle" dominant-baseline="middle">${letter}</text>`;
      coordLabels += `<text class="coord" x="${margin * 0.42}" y="${y}" text-anchor="middle" dominant-baseline="middle">${i + 1}</text>`;
      coordLabels += `<text class="coord" x="${vb - margin * 0.42}" y="${y}" text-anchor="middle" dominant-baseline="middle">${i + 1}</text>`;
    }
  }

  // --- 落子预测标注（往后推演 N 手，每手标最佳点）---
  // 参考野狐的 AI 分析：把引擎的预测走法标在棋盘上。
  // 每一手用不同颜色 + 序号（1/2/3）区分，序号就是推演的先后顺序。
  // 黑棋用暖金、白棋用红粉，和文字面板的"黑/白"标签对应。
  let probMarks = '';
  let probRings = '';

  const FORECAST_PALETTE = {
    black: ['#c9a227', '#a8842a', '#8b6f1e'],
    white: ['#ff8b98', '#d97a86', '#b56b74'],
  };

  if (forecast && forecast.length) {
    // 棋盘上只画"手数序号"，不画百分比。
    // 原因有二：一是三个圈的百分比挤在木纹底上又乱又容易叠字
    // （实测出现过 "14.7525.00%" 糊成一团）；二是圈上的数字和右侧面板
    // 并排时容易被误读成两个不同的量。百分比统一到面板里看，
    // 那里有一手的前三名完整排名。
    const FORECAST_PALETTE2 = {
      black: ['#e8c25a', '#c9a227', '#a8842a'],
      white: ['#ffa7b1', '#ff8b98', '#d97a86'],
    };
    forecast.forEach((f, i) => {
      const best = f.moves[0];
      if (!best) return;
      const r = Math.floor(best.idx / size);
      const c = best.idx % size;
      const cx = gridStart + c;
      const cy = gridStart + r;
      const isBlack = f.color === BLACK;
      // 越靠后的手，圆环画得越小，避免几手叠在同一点时互相盖住
      const scale = 0.95 - i * 0.13;
      const color = (isBlack ? FORECAST_PALETTE2.black : FORECAST_PALETTE2.white)[i] ||
                    (isBlack ? FORECAST_PALETTE2.black : FORECAST_PALETTE2.white)[0];
      const cls = isBlack ? 'you' : 'ai';

      probRings +=
        `<circle class="prob-ring prob-ring--${cls}" cx="${cx}" cy="${cy}" ` +
        `r="${stoneR * scale}" stroke="${color}" stroke-width="0.055" fill="none" ` +
        `data-ply="${f.ply}" data-idx="${best.idx}"/>`;
      // 圈里只写手数序号
      probMarks +=
        `<text class="prob-label prob-label--${cls}" x="${cx}" ` +
        `y="${cy - stoneR * 0.05}" text-anchor="middle" dominant-baseline="middle" ` +
        `fill="${color}" style="font-weight:700">${f.ply}</text>`;
    });
  } else if (probs && probs.size) {
    // 兜底：万一推演还没跑出来，退回旧版"当前局面前三"
    const ranked = [...probs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    ranked.forEach(([idx, p], k) => {
      const r = Math.floor(idx / size);
      const c = idx % size;
      const cx = gridStart + c;
      const cy = gridStart + r;
      const color = FORECAST_PALETTE.black[k];
      probRings +=
        `<circle class="prob-ring prob-ring--you" cx="${cx}" cy="${cy}" ` +
        `r="${stoneR * 0.92}" stroke="${color}" stroke-width="0.05" fill="none"/>`;
      probMarks +=
        `<text class="prob-label prob-label--you" x="${cx}" ` +
        `y="${cy + stoneR * 1.35}" text-anchor="middle" ` +
        `dominant-baseline="middle" fill="${color}">${(p * 100).toFixed(2)}%</text>`;
    });
  }

  // --- 棋子与交互层 ---
  let stones = '';
  let targets = '';
  let heatCells = '';
  let focusMark = '';
  let numbers = '';

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const i = board.idx(r, c);
      const cx = gridStart + c;
      const cy = gridStart + r;
      const val = board.cells[i];

      if (val === BLACK) {
        stones += `<circle class="stone stone-black" cx="${cx}" cy="${cy}" r="${stoneR}" fill="url(#blk-${uid})" filter="url(#shadow-${uid})"/>`;
      } else if (val === WHITE) {
        stones += `<circle class="stone stone-white" cx="${cx}" cy="${cy}" r="${stoneR}" fill="url(#wht-${uid})" stroke="#a89878" stroke-width="0.022" filter="url(#shadow-${uid})"/>`;
      }

      // 最后一手标记
      if (i === lastMove) {
        stones += `<circle class="stone-last" cx="${cx}" cy="${cy}" r="${stoneR * 0.55}"/>`;
      }

      // 手数编号（叠在棋子上）
      if (moveNumbers && moveNumbers.has(i)) {
        const n = moveNumbers.get(i);
        const dark = val === BLACK;
        numbers +=
          `<text class="move-num${dark ? ' move-num--light' : ''}" x="${cx}" y="${cy}" ` +
          `text-anchor="middle" dominant-baseline="central">${n}</text>`;
      }

      // 搜索热力图：越深表示该点被访问越多
      if (heat && heat[i] > 0) {
        const maxV = heat.max || 1;
        const alpha = Math.min(0.72, 0.12 + (heat[i] / maxV) * 0.6);
        heatCells += `<circle class="heat-cell" cx="${cx}" cy="${cy}" r="${stoneR}" fill="rgba(127,227,208,${(alpha * 0.85).toFixed(3)})"/>`;
      }

      if (interactive && val === EMPTY) {
        const hit = `<circle class="hit-target" data-i="${i}" cx="${cx}" cy="${cy}" r="0.47"/>`;
        // 白色十字光标：横竖各一段，留出中心空隙
        const g = stoneR * 0.62;
        const gap = stoneR * 0.22;
        const mark =
          `<g class="hover-mark" data-x="${r}-${c}">` +
          `<line x1="${cx - g}" y1="${cy}" x2="${cx - gap}" y2="${cy}"/>` +
          `<line x1="${cx + gap}" y1="${cy}" x2="${cx + g}" y2="${cy}"/>` +
          `<line x1="${cx}" y1="${cy - g}" x2="${cx}" y2="${cy - gap}"/>` +
          `<line x1="${cx}" y1="${cy + gap}" x2="${cx}" y2="${cy + g}"/>` +
          `</g>`;
        targets += hit + mark;
      }
    }
  }

  if (Number.isInteger(focusMove) && focusMove >= 0 && focusMove < size * size) {
    const fr = Math.floor(focusMove / size);
    const fc = focusMove % size;
    focusMark = `<circle class="heat-focus-ring" cx="${gridStart + fc}" cy="${gridStart + fr}" r="${stoneR * 0.78}"/>`;
  }

  container.innerHTML = `
    <svg class="board-svg" viewBox="0 0 ${vb} ${vb}" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="wood-${uid}" x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0%" stop-color="#c9a96f"/>
          <stop offset="45%" stop-color="#bf9d62"/>
          <stop offset="100%" stop-color="#b08f58"/>
        </linearGradient>
        <radialGradient id="vignette-${uid}" cx="0.5" cy="0.42" r="0.78">
          <stop offset="55%" stop-color="rgba(255,255,255,0.10)"/>
          <stop offset="100%" stop-color="rgba(120,80,20,0.16)"/>
        </radialGradient>
        <radialGradient id="blk-${uid}" cx="0.34" cy="0.30" r="0.78">
          <stop offset="0%" stop-color="#6a6a6a"/>
          <stop offset="32%" stop-color="#2e2e2e"/>
          <stop offset="78%" stop-color="#080808"/>
          <stop offset="100%" stop-color="#000000"/>
        </radialGradient>
        <radialGradient id="wht-${uid}" cx="0.34" cy="0.28" r="0.82">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="55%" stop-color="#fdfbf6"/>
          <stop offset="88%" stop-color="#e2dccc"/>
          <stop offset="100%" stop-color="#cfc7b4"/>
        </radialGradient>
        <filter id="shadow-${uid}" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0.02" dy="0.035" stdDeviation="0.035" flood-color="#5a3c10" flood-opacity="0.5"/>
        </filter>
      </defs>

      <rect class="wood-base" x="0" y="0" width="${vb}" height="${vb}" fill="url(#wood-${uid})"/>
      <g class="grain-layer">${grain}</g>
      ${coords ? coordLabels : ''}
      ${lines}${stars}${heatCells}${focusMark}${probRings}${stones}${numbers}${probMarks}${targets}
      <rect class="vignette" x="0" y="0" width="${vb}" height="${vb}" fill="url(#vignette-${uid})" pointer-events="none"/>
    </svg>`;

  return container.querySelector('svg');
}

/* ============================================================
   二、可玩棋盘
   ============================================================ */

class GameController {
  constructor() {
    this.board = new GoBoard(SIZE);
    this.history = [];
    // 手数编号：棋盘索引 -> 手数（用于在棋子上显示数字）
    this.moveNumbers = new Map();
    // 落子概率：棋盘索引 -> 概率（引擎搜索结果归一化）
    // probs = "你"的视角，probsAi = "AI"的视角
    this.probs = new Map();
    this.probsAi = new Map();
    this.forecast = [];
    this.searchLog = [];
    this._gameEpoch = 0;
    this._analysisId = 0;
    this.engine = null;
    this.busy = false;
    this.humanColor = BLACK;

    this.el = {
      board: document.getElementById('board'),
      heatBoard: document.getElementById('heat-board'),
      overlay: document.getElementById('overlay'),
      overlayTitle: document.getElementById('overlay-title'),
      overlayText: document.getElementById('overlay-text'),
      turnDot: document.getElementById('turn-dot'),
      turnText: document.getElementById('turn-text'),
      infoMoves: document.getElementById('info-moves'),
      infoSims: document.getElementById('info-sims'),
      infoTime: document.getElementById('info-time'),
      infoEval: document.getElementById('info-eval'),
      slider: document.getElementById('sim-slider'),
      simOutput: document.getElementById('sim-output'),
      hint: document.getElementById('board-hint'),
      heatNote: document.getElementById('heat-note'),
      probNote: document.getElementById('prob-note'),
    };

    this.simulations = parseInt(this.el.slider.value, 10);
    this._bind();
    this.reset();
  }

  _bind() {
    this.el.board.addEventListener('click', (e) => {
      const target = e.target.closest('.hit-target');
      if (!target || this.busy || this.experimentBusy) return;
      if (this.board.toPlay !== this.humanColor) return;
      const i = parseInt(target.dataset.i, 10);
      this.humanMove(i);
    });

    // 悬停预览：在落点显示白色十字光标
    //
    // 直接控制 mark 元素的显隐，而不是给 hit-target 加 class 再靠
    // 相邻兄弟选择器（+）去联动 —— 后者依赖 DOM 顺序，
    // 一旦渲染顺序变了光标就会失灵。
    this.el.board.addEventListener('mouseover', (e) => {
      const t = e.target.closest('.hit-target');
      if (!t) return;
      const i = parseInt(t.dataset.i, 10);
      const r = Math.floor(i / SIZE), c = i % SIZE;
      const svg = this.el.board.querySelector('svg');
      const mark = svg.querySelector(`.hover-mark[data-x="${r}-${c}"]`);
      if (mark) mark.classList.add('is-visible');
    });

    this.el.board.addEventListener('mouseout', (e) => {
      const t = e.target.closest('.hit-target');
      if (!t) return;
      const i = parseInt(t.dataset.i, 10);
      const r = Math.floor(i / SIZE), c = i % SIZE;
      const svg = this.el.board.querySelector('svg');
      const mark = svg.querySelector(`.hover-mark[data-x="${r}-${c}"]`);
      if (mark) mark.classList.remove('is-visible');
    });

    document.getElementById('btn-new').addEventListener('click', () => this.reset());
    document.getElementById('btn-pass').addEventListener('click', () => this.pass());
    document.getElementById('btn-undo').addEventListener('click', () => this.undo());

    const decisionHost = document.getElementById('decision-candidates');
    if (decisionHost) {
      decisionHost.addEventListener('click', (event) => {
        const candidate = event.target.closest('[data-move]');
        if (!candidate || !this.lastSearchStats) return;
        const move = Number(candidate.dataset.move);
        if (!Number.isInteger(move)) return;
        this.selectedDecisionMove = move;
        decisionHost.querySelectorAll('[data-move]').forEach((item) => {
          item.setAttribute('aria-pressed', String(Number(item.dataset.move) === move));
        });
        this.renderHeat(this.lastSearchStats, move);
      });
    }

    this.el.slider.addEventListener(this.el.slider.tagName === 'SELECT' ? 'change' : 'input', () => {
      this.simulations = parseInt(this.el.slider.value, 10);
      this.el.simOutput.textContent = this.simulations;
      this.el.infoSims.textContent = this.simulations;
    });

    const experimentButton = document.getElementById('btn-budget-experiment');
    if (experimentButton) {
      experimentButton.addEventListener('click', () => this.runBudgetExperiment());
    }
  }

  reset() {
    this._gameEpoch++;
    this._analysisId++;
    this.busy = false;
    this.el.board.dataset.aiBusy = 'false';
    this.board = new GoBoard(SIZE);
    this.history = [];
    this.moveNumbers = new Map();
    this.probs = new Map();
    this.probsAi = new Map();
    this.forecast = [];
    this.searchLog = [];
    this.lastSearchStats = null;
    this.selectedDecisionMove = null;
    this.updateSessionLedger();
    this.engine = new MCTSEngine(1.5, this.simulations, Math.floor(Math.random() * 1e9));
    this.el.overlay.hidden = true;
    this.el.heatNote.textContent = '等待 AI 落子后显示。';
    const decisionList = document.getElementById('decision-candidates');
    if (decisionList) decisionList.innerHTML = '<p class="decision-empty">等待 AI 完成一次正式搜索…</p>';
    this.el.infoEval.textContent = '—';
    this.el.infoTime.textContent = '—';
    this.render();
    this.aiMove();
  }

  render() {
    renderBoard(this.el.board, this.board, {
      lastMove: this.board.lastMove,
      moveNumbers: this.moveNumbers,
      probs: this.probs,
      probsAi: this.probsAi,
      forecast: this.forecast,
    });
    const black = this.board.toPlay === BLACK;
    this.el.turnDot.classList.toggle('is-white', !black);
    this.el.turnText.textContent = black ? '轮到黑棋（你）' : '轮到白棋（AI）';
    this.el.infoMoves.textContent = this.board.moveNumber;
    this.el.infoSims.textContent = this.simulations;
  }

  saveHistory() {
    this.history.push({ board: this.board, moveNumbers: new Map(this.moveNumbers) });
  }

  humanMove(i) {
    if (!this.board.isLegal(i)) {
      this.el.hint.textContent = '这里不能下：请注意禁自杀点与劫争禁止点。';
      return;
    }
    this.el.hint.textContent = '点击交叉点落子。';
    this.lastSearchStats = null;
    this.selectedDecisionMove = null;
    const decisionList = document.getElementById('decision-candidates');
    if (decisionList) decisionList.innerHTML = '<p class="decision-empty">局面已变化，等待 AI 完成新的正式搜索…</p>';
    this.el.heatNote.textContent = '局面已变化，等待重新搜索。';
    this.saveHistory();
    this.board = this.board.play(i);
    this.moveNumbers.set(i, this.board.moveNumber);
    // 局面变了，旧的推演立刻作废，别留在棋盘上误导
    this.forecast = [];
    this.probs = new Map();
    this.el.probNote.innerHTML = '<span class="prob-note-foot">AI 正在重新推演…</span>';
    this.render();
    this.aiMove();
  }

  pass() {
    if (this.board.toPlay !== this.humanColor || this.busy || this.experimentBusy) return;
    this.lastSearchStats = null;
    this.selectedDecisionMove = null;
    const decisionList = document.getElementById('decision-candidates');
    if (decisionList) decisionList.innerHTML = '<p class="decision-empty">局面已变化，等待 AI 完成新的正式搜索…</p>';
    this.el.heatNote.textContent = '局面已变化，等待重新搜索。';
    this.saveHistory();
    this.board = this.board.play(-1);
    this.render();
    this.aiMove();
  }

  undo() {
    if (!this.history.length) return;
    const wasBusy = this.busy;
    this._gameEpoch++;
    this._analysisId++;
    this.busy = false;
    this.el.board.dataset.aiBusy = 'false';
    // 悔棋按完整一轮处理：撤回玩家落子与 AI 应手；若 AI 仍在思考，
    // 同样撤回玩家刚下的一手，并让旧搜索结果失效。
    const steps = Math.min(this.history.length, wasBusy ? 1 : (this.history.length > 1 ? 2 : 1));
    for (let n = 0; n < steps; n++) {
      const snapshot = this.history.pop();
      this.board = snapshot.board;
      this.moveNumbers = new Map(snapshot.moveNumbers);
    }
    if (!wasBusy && this.searchLog.length) this.searchLog.pop();
    this.forecast = [];
    this.probs = new Map();
    this.probsAi = new Map();
    this.lastSearchStats = null;
    this.selectedDecisionMove = null;
    this.el.probNote.textContent = '局面已回退，等待重新分析。';
    this.el.overlay.hidden = true;
    this.el.heatNote.textContent = '等待 AI 落子后显示。';
    const decisionList = document.getElementById('decision-candidates');
    if (decisionList) decisionList.innerHTML = '<p class="decision-empty">等待 AI 完成一次正式搜索…</p>';
    this.updateSessionLedger();
    this.el.infoEval.textContent = '—';
    this.el.infoTime.textContent = '—';
    this.el.hint.textContent = '已悔回上一轮，可以继续落子。';
    this.render();
  }

  async aiMove() {
    if (this.board.toPlay === this.humanColor) return;
    if (this.board.isTerminal()) { this.showResult(); return; }

    const gameEpoch = this._gameEpoch;
    const boardAtStart = this.board;
    this.busy = true;
    this.el.board.dataset.aiBusy = 'true';
    this.el.hint.textContent = 'AI 正在搜索…';

    // 分批搜索：每批之间把主线程让出去，页面在 AI 思考时照样能响应。
    //
    // 之前是同步 search()，一次 600 次模拟要跑近 0.6 秒，
    // 期间整个页面没反应 —— 这就是"下棋有点卡"的手感来源。
    // searchAsync 把模拟切成小批，批与批之间用 requestAnimationFrame 让出主线程。
    this.engine = new MCTSEngine(1.5, this.simulations, Math.floor(Math.random() * 1e9));
    const t0 = performance.now();
    const { move, stats } = await this.engine.searchAsync(boardAtStart);
    if (gameEpoch !== this._gameEpoch || boardAtStart !== this.board) return;
    const elapsed = performance.now() - t0;

    this.el.infoTime.textContent = `${(elapsed / 1000).toFixed(2)} 秒`;

    // search() 现在返回 (row, col)，落子前转回棋盘索引
    const idx = move ? this.board.idx(move[0], move[1]) : -1;

    if (stats) {
      const best = stats.visits[idx] || 0;
      const rate = best > 0 ? (best / stats.total) * 100 : 0;
      this.el.infoEval.textContent = `${rate.toFixed(0)}%`;
      // renderDecision 会负责绘制热力图；正式搜索账本只在这里记录一次。
      this.renderDecision(stats);
      const total = Number(stats.total) || 0;
      const branchCount = Object.entries(stats.visits || {})
        .filter(([key, value]) => Number(key) >= 0 && Number(value) > 0).length;
      const rankedVisits = Object.entries(stats.visits || {})
        .filter(([key]) => Number(key) >= 0)
        .sort((a, b) => b[1] - a[1]);
      const topShare = total > 0 && rankedVisits.length
        ? Number(rankedVisits[0][1]) / total : 0;
      this.searchLog.push({ total, branchCount, topShare });
      this.updateSessionLedger();
      window.dispatchEvent(new CustomEvent('go:mcts-stats', {
        detail: { visits: stats.visits, total: stats.total, topShare, branchCount, turn: this.searchLog.length },
      }));
    }

    this.saveHistory();
    this.board = this.board.play(idx);
    if (idx >= 0) this.moveNumbers.set(idx, this.board.moveNumber);
    this.busy = false;
    this.el.board.dataset.aiBusy = 'false';
    this.render();

    if (this.board.isTerminal()) {
      this.showResult();
    } else if (this.board.toPlay === this.humanColor) {
      this.el.hint.textContent = '点击交叉点落子。';
      // 轮到玩家了：实时给出落子概率（野狐式 AI 分析，双视角）
      this.analyzeProbs().then(() => this.render());
    }
  }

  /**
   * 落子预测（参考野狐的 AI 分析视图）。
   *
   * 和旧版的区别：旧版只给"当前局面，你/AI 各自的前三候选"，是一张静态快照。
   * 新版往前推演 3 手——每走一步都沿当时的最佳着法推进棋盘，
   * 再对下一个局面重新搜索，给出那一手的前三候选。
   *
   * 这样看到的是"AI 认为接下来会怎么走"，而不是"眼下大家想下哪"。
   *
   * 注意：推演的落子是**假设**，不会真的落到 this.board 上。
   * 推演用的临时棋盘是 simBoard，玩家的棋局完全不受影响。
   *
   * ⚠️ 用独立引擎实例，避免随机数状态干扰 AI 对局。
   *
   * 同时给出**两个视角**：
   *   · "你"  —— 引擎站在当前行棋方（玩家）的角度，认为**你会**下在哪
   *   · "AI"  —— 引擎站在 AI 的角度，认为**它自己**会下在哪
   *
   * 两个视角的意义不同：
   *   "你" 的分布告诉你 AI 怎么应对你的选择；
   *   "AI" 的分布告诉你 AI 心里在想哪 —— 它俩不一样，
   *   说明 AI 认为双方的最佳着法不同，这正是有价值的信号。
   *
   * 为什么用访问次数而不是 Q 值：
   * 访问次数是"搜索把多少算力分给了这个点"，本质上就是策略网络的输出；
   * Q 值是这个点的胜率估计，两者含义不同。野狐展示的也是前者。
   *
   * ⚠️ 用**独立的引擎实例**做分析，不复用 AI 对局的那个 ——
   *    否则随机数状态会互相干扰，AI 的着法会被分析过程带偏。
   */
  async analyzeProbs() {
    if (this.busy) return;
    if (this.board.isTerminal()) return;

    // 版本号守卫：推演要跑 3 次搜索（每次分批让出主线程），整个过程数秒。
    // 这期间玩家可能又落了一手或点了"新局"，旧的推演结果就对不上了，直接丢弃。
    this._analysisId = (this._analysisId || 0) + 1;
    const myId = this._analysisId;
    const boardAtStart = this.board;

    // 预测面板使用独立、封顶的分析预算，避免高难度档把 3 层预测放大成数万次模拟。
    // 正式 AI 落子仍严格使用上方选择的 200 / 600 / 2000 次。
    const sims = Math.min(800, Math.max(400, this.simulations));
    const PLY = 3;

    const t0 = performance.now();
    const forecast = [];

    // 临时棋盘：推演只在这上面走，绝不碰 this.board
    let simBoard = this.board.copy();

    for (let ply = 0; ply < PLY; ply++) {
      if (simBoard.isTerminal() || simBoard.is_exhausted?.()) break;

      const color = simBoard.toPlay;
      const engine = new MCTSEngine(1.5, sims, Math.floor(Math.random() * 1e9));
      const { stats } = await engine.searchAsync(simBoard);

      // 局面在推演期间被玩家改动 → 整体作废
      if (myId !== this._analysisId || this.board !== boardAtStart) return;

      if (!stats || stats.total <= 0) break;

      // 收集前三候选（排除 pass），概率 = 该分支获得的模拟次数占比
      const ranked = Object.keys(stats.visits)
        .map((k) => parseInt(k, 10))
        .filter((idx) => idx >= 0)
        .sort((a, b) => stats.visits[b] - stats.visits[a])
        .slice(0, 3)
        .map((idx) => ({ idx, p: stats.visits[idx] / stats.total }));

      if (!ranked.length) break;
      forecast.push({ ply: ply + 1, color, moves: ranked });

      // 沿最佳着法推进临时棋盘，进入下一手
      simBoard = simBoard.play(ranked[0].idx);
    }

    const elapsed = performance.now() - t0;

    this.forecast = forecast;
    // 兼容旧字段：棋盘渲染还读 probs / probsAi，这里从第一手推导出来
    this.probs = new Map((forecast[0]?.moves || []).map((m) => [m.idx, m.p]));
    this.probsAi = new Map();

    if (this.el.probNote) {
      const RANK_MARKS = ['①', '②', '③'];
      const lines = forecast.map((f) => {
        const side = f.color === BLACK
          ? '<span class="prob-tag prob-tag--you">黑</span>'
          : '<span class="prob-tag prob-tag--ai">白</span>';
        const who = f.ply === 1 ? '下一手' : `第 ${f.ply} 手`;
        // 每一手单独一行，候选点用 ①②③ 标出排名。
        // 之前三个点平铺在一行，很容易被看成"三手"，
        // 或者拿这一手的第三名去跟棋盘上另一手的最佳点比。
        const cands = f.moves.map((m, i) => {
          const r = Math.floor(m.idx / SIZE), c = m.idx % SIZE;
          return `<span class="prob-cand">` +
            `<i class="prob-rank">${RANK_MARKS[i] || i + 1}</i>` +
            `(${r + 1},${c + 1}) <b>${(m.p * 100).toFixed(2)}%</b></span>`;
        }).join('');
        // 塌缩警告：单一分支超过 60% 时如实标注（修复后极少出现，但保留兜底）
        const warn = f.moves[0].p > 0.6
          ? ' <span class="prob-warn">（算力过度集中，仅供参考）</span>' : '';
        return `<span class="prob-hand">` +
          `<span class="prob-hand-title">${who} ${side}</span>` +
          `<span class="prob-cands">${cands}</span>${warn}</span>`;
      }).join('');

      this.el.probNote.innerHTML = lines +
        `<span class="prob-note-foot">` +
        `每手用 ${sims} 次模拟，沿 AI 的最佳着法往后推演 ${forecast.length} 手，` +
        `耗时 ${(elapsed / 1000).toFixed(2)} 秒。<br>` +
        `<strong>棋盘上标着 1 / 2 / 3 的圈，是 AI 预测接下来三手会下在哪</strong>（金色黑棋、红色白棋）；` +
        `百分比在这里看。<strong>每一行是那一手搜索内部的前三名候选</strong>（①②③ 是排名），` +
        `行与行之间不能横向比较。灰色数字是 AI 认为的接下来走法，不会替你落子。` +
        `概率 = 该点获得的模拟次数占比。` +
        `</span>`;
    }
  }

  renderHeat(stats, focusMove = -1) {
    const heat = { max: 0 };
    for (const key in stats.visits) {
      const i = parseInt(key, 10);
      // pass（-1）不是一个交叉点，不能画在棋盘上，也不能参与"最热的点"统计
      if (i < 0) continue;
      heat[i] = stats.visits[i];
      if (stats.visits[i] > heat.max) heat.max = stats.visits[i];
    }
    // 热力图棋盘：同样用木纹底，但不要坐标标签（小图上会挤）
    renderBoard(this.el.heatBoard, this.board, { interactive: false, heat, coords: false, focusMove });

    const top = Object.entries(stats.visits)
      .filter(([k]) => parseInt(k, 10) >= 0)   // 排除 pass
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const desc = top.map(([k, v]) => {
      const i = parseInt(k, 10);
      const r = Math.floor(i / SIZE), c = i % SIZE;
      return `(${r + 1},${c + 1}) ${((v / stats.total) * 100).toFixed(2)}%`;
    }).join('　');
    this.el.heatNote.textContent = `AI 把算力集中在：${desc}`;

  }

  async runBudgetExperiment() {
    const button = document.getElementById('btn-budget-experiment');
    const host = document.getElementById('budget-experiment-results');
    if (!button || !host || this.busy || this.experimentBusy) return;

    const position = this.board;
    const gameEpoch = this._gameEpoch;
    const budgets = [200, 600, 2000];
    const results = [];
    this.experimentBusy = true;
    button.disabled = true;
    button.textContent = '实验运行中…';
    host.innerHTML = '<p class="budget-experiment-status">正在对同一局面运行三组独立搜索，请稍候。</p>';

    try {
      for (const budget of budgets) {
        if (gameEpoch !== this._gameEpoch || position !== this.board) {
          host.innerHTML = '<p class="budget-experiment-status">棋局已变化，本次实验已取消。请在当前局面重新运行。</p>';
          return;
        }

        // 每档使用独立引擎和相同随机种子；只读同一份局面快照，不影响正式对局。
        const engine = new MCTSEngine(1.5, budget, 20261226);
        const started = performance.now();
        const { move, stats } = await engine.searchAsync(position);
        if (gameEpoch !== this._gameEpoch || position !== this.board) {
          host.innerHTML = '<p class="budget-experiment-status">棋局已变化，本次实验已取消。请在当前局面重新运行。</p>';
          return;
        }

        const elapsed = performance.now() - started;
        const ranked = Object.entries(stats?.visits || {})
          .filter(([key, visits]) => Number(key) >= 0 && Number(visits) > 0)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3);
        const bestMove = move
          ? COL_LETTERS[move[1]] + (SIZE - move[0])
          : 'PASS';
        const candidates = ranked.map(([key, visits]) => {
          const index = Number(key);
          const row = Math.floor(index / SIZE);
          const col = index % SIZE;
          return {
            move: COL_LETTERS[col] + (SIZE - row),
            share: stats.total ? visits / stats.total * 100 : 0,
          };
        });
        results.push({ budget, bestMove, candidates, elapsed, total: stats?.total || 0 });
        host.innerHTML = this.renderBudgetExperimentResults(results, budgets.length);
      }
    } catch (error) {
      host.innerHTML = '<p class="budget-experiment-status">实验运行失败，请稍后重试。</p>';
      console.error('Budget experiment failed:', error);
    } finally {
      this.experimentBusy = false;
      button.disabled = false;
      button.textContent = '在当前局面开始对比';
    }
  }

  renderBudgetExperimentResults(results, expectedCount) {
    const cards = results.map((result) => {
      const candidates = result.candidates.map((candidate, index) =>
        '<span class="budget-candidate"><b>' + (index + 1) + '. ' + candidate.move +
        '</b><i>' + candidate.share.toFixed(1) + '%</i></span>'
      ).join('');
      return '<article class="budget-result">' +
        '<div class="budget-result-head"><span>' + result.budget.toLocaleString('zh-CN') +
        ' 次模拟</span><strong>' + result.bestMove + '</strong></div>' +
        '<p>首选落点 · ' + result.elapsed.toFixed(0) + ' ms · ' +
        result.total.toLocaleString('zh-CN') + ' 次实际模拟</p>' +
        '<div class="budget-candidates">' + (candidates || '<span>暂无候选点</span>') + '</div>' +
        '</article>';
    }).join('');
    if (results.length < expectedCount) {
      return '<div class="budget-result-grid">' + cards + '</div>' +
        '<p class="budget-experiment-status">已完成 ' + results.length + '/' + expectedCount + ' 组搜索…</p>';
    }
    const unique = new Set(results.map((item) => item.bestMove));
    const verdict = unique.size === 1
      ? '三个预算的首选落点一致（' + results[0].bestMove + '）。'
      : '三个预算的首选落点出现变化：' + results.map((item) => item.bestMove).join(' → ') + '。';
    return '<div class="budget-result-grid">' + cards + '</div>' +
      '<p class="budget-experiment-verdict">' + verdict + '</p>' +
      '<p class="budget-experiment-status">同一局面 · 独立引擎 · 相同随机种子。访问占比表示搜索资源分配，不是胜率或落子概率；本实验不改变当前棋局。</p>';
  }

  updateSessionLedger() {
    const host = document.getElementById('session-ledger');
    if (!host) return;
    const turns = this.searchLog.length;
    const simulations = this.searchLog.reduce((sum, row) => sum + row.total, 0);
    const avgTop = turns ? this.searchLog.reduce((sum, row) => sum + row.topShare, 0) / turns : 0;
    const avgBranches = turns ? this.searchLog.reduce((sum, row) => sum + row.branchCount, 0) / turns : 0;
    const peak = turns ? Math.max(...this.searchLog.map(row => row.topShare)) : 0;
    const put = (id, value) => { const el = host.querySelector('#' + id); if (el) el.textContent = value; };
    put('session-turns', String(turns));
    put('session-sims', simulations.toLocaleString('zh-TW'));
    put('session-top-share', turns ? (avgTop * 100).toFixed(1) + '%' : '—');
    put('session-branches', turns ? avgBranches.toFixed(1) : '—');
    put('session-peak', turns ? (peak * 100).toFixed(1) + '%' : '—');
    host.classList.toggle('has-data', turns > 0);
  }

  renderDecision(stats) {
    const host = document.getElementById('decision-candidates');
    if (!host || !stats || !stats.visits) return;

    const ranked = Object.entries(stats.visits)
      .filter(([move]) => Number(move) >= 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);

    if (!ranked.length || !stats.total) {
      host.innerHTML = '<p class="decision-empty">本次搜索没有可展示的候选点。</p>';
      return;
    }

    this.lastSearchStats = stats;
    this.selectedDecisionMove = Number(ranked[0][0]);
    this.renderHeat(stats, this.selectedDecisionMove);

    const rankLabels = ['01', '02', '03'];
    host.innerHTML = ranked.map(([move, visits], index) => {
      const idx = Number(move);
      const row = Math.floor(idx / SIZE) + 1;
      const col = idx % SIZE + 1;
      const share = visits / stats.total * 100;
      const q = Number(stats.qValues?.[move] || 0);
      const qText = `${q >= 0 ? '+' : ''}${q.toFixed(3)}`;
      const coordinate = `${COL_LETTERS[col - 1]}${SIZE - row + 1}`;
      const selected = idx === this.selectedDecisionMove;
      return `<button type="button" class="decision-candidate" data-move="${idx}" aria-pressed="${selected}">
        <span class="decision-rank">${rankLabels[index]}</span>
        <span class="decision-move"><strong>${coordinate}</strong><span>第 ${row} 行 · 第 ${col} 列 · ${visits} 次访问</span></span>
        <div class="decision-metrics">
          <span class="decision-share">${share.toFixed(1)}<small>%</small></span>
          <span class="decision-q">Q ${qText}</span>
        </div>
        <span class="decision-bar"><i style="width:${Math.max(0, Math.min(100, share)).toFixed(2)}%"></i></span>
      </button>`;
    }).join('');
  }

  showResult() {
    const s = this.board.score(7.5);
    const w = this.board.winner(7.5);
    const humanWon = (this.humanColor === BLACK && w === 'black') ||
                     (this.humanColor === WHITE && w === 'white');
    this.el.overlayTitle.textContent = w === 'draw' ? '和棋' : (humanWon ? '你赢了' : 'AI 获胜');
    this.el.overlayText.textContent =
      `最终比分 黑 ${s.black.toFixed(1)} : 白 ${s.white.toFixed(1)}（白方含 7.5 贴目）· 共 ${this.board.moveNumber} 手`;
    this.el.overlay.hidden = false;
  }
}

/* ============================================================
   三、MCTS 流程图
   ============================================================ */

function renderMCTSDiagram() {
  const host = document.getElementById('mcts-diagram');
  const steps = [
    {
      n: 'STEP 1',
      t: '选择 Selection',
      d: '沿树向下，用 PUCT 公式挑最有希望的分支',
      diff: 'AlphaGo 用策略网络给 P(a)',
    },
    {
      n: 'STEP 2',
      t: '扩展 Expansion',
      d: '到达叶节点，把它展开成候选着法',
    },
    {
      n: 'STEP 3',
      t: '模拟 Simulation',
      d: '从叶节点往下推演一段，用评估函数给终局局面打分',
      diff: 'AlphaGo 用价值网络打分',
    },
    {
      n: 'STEP 4',
      t: '回传 Backpropagation',
      d: '把胜负沿路径反向更新各节点统计量',
    },
  ];

  host.innerHTML = `
    <div class="mcts-steps">
      ${steps.map((s) => `
        <div class="mcts-step${s.diff ? ' mcts-step--diff' : ''}">
          <div class="mcts-step-num">${s.n}</div>
          <h4>${s.t}</h4>
          <p>${s.d}</p>
          ${s.diff ? `<p class="mcts-step-diff">${s.diff}</p>` : ''}
        </div>`).join('')}
    </div>
    <div class="mcts-formula">
      <div class="f-row f-row--main">
        <span class="f-name">score(a)</span>
        <span class="f-op">=</span>
        <span class="f-term">Q(a)</span>
        <span class="f-op">+</span>
        <span class="f-term">U(a)</span>
      </div>
      <div class="f-row">
        <span class="f-name">Q(a)</span>
        <span class="f-op">=</span>
        <span class="f-term"><span class="frac"><span class="num">W(a)</span><span class="den">N(a)</span></span></span>
        <span class="f-note-inline">利用：这个分支的历史胜率越高，越值得继续深入</span>
      </div>
      <div class="f-row">
        <span class="f-name">U(a)</span>
        <span class="f-op">=</span>
        <span class="f-term"><span class="frac"><span class="num">c<sub>puct</sub> · P(a) · <span class="sqrt"><span class="sqrt-sign">√</span><span class="sqrt-body">N</span></span></span><span class="den">1 + N(a)</span></span></span>
        <span class="f-note-inline">探索：访问越少越不确定，越值得多看</span>
      </div>
      <p class="f-note">
        <strong>P(a)</strong> 是先验概率：AlphaGo 用策略网络给出非均匀的分布，
        本项目用均匀分布 P(a) = 1/合法着法数。这个差异正是后续要量化的对象。
      </p>
    </div>`;
}

/* ============================================================
   四、实验数据图表
   ============================================================ */

const CHART_COLORS = {
  ink: '#e8ecf2',
  soft: '#a8b1c0',
  faint: '#7d8797',
  rule: 'rgba(255, 255, 255, 0.09)',
  accent: '#7fe3d0',
  wood: '#e8c98a',
  paper: '#12161d',
};

/**
 * 读取实验数据。
 *
 * 优先 fetch('data.json') —— 部署到服务器时走这条。
 * 失败则退回页面里内联的 <script id="data-inline" type="application/json">，
 * 这样**直接双击 index.html 打开也能正常工作**
 * （file:// 下 fetch 会被浏览器的跨域策略拦掉）。
 */
function loadData() {
  // Pages 上的相对路径可能受项目子路径、缓存或网络状态影响。
  // 页面内联数据由同一份发布构建生成，优先读取它，避免卡片长期停留在“等待实验数据”。
  const inline = document.getElementById('data-inline');
  if (inline && inline.textContent.trim()) {
    try {
      const data = JSON.parse(inline.textContent);
      if (data && typeof data === 'object') return Promise.resolve(data);
    } catch (e) {
      console.warn('[research-site] 内联实验数据解析失败，尝试 data.json：', e);
    }
  }
  return fetch(new URL('./data.json', document.currentScript?.src || location.href))
    .then((r) => {
      if (!r.ok) throw new Error(`data.json 加载失败（HTTP ${r.status}）`);
      return r.json();
    })
    .catch((err) => {
      console.error('[research-site] 实验数据不可用：', err.message);
      return null;
    });
}

function makeCharts(data) {
  if (!data || typeof Chart === 'undefined') return;

  const readVar = (name) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    probe.style.display = 'none';
    document.body.appendChild(probe);
    const v = getComputedStyle(probe).color;
    probe.remove();
    return v;
  };

  Chart.defaults.font.family = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  Chart.defaults.font.size = 12;
  Chart.defaults.color = CHART_COLORS.soft;

  /* --- 算力阶梯：强算力 vs 弱算力 --- */
  const ladder = data.ladder?.points || [];
  if (ladder.length) {
    const ctx = document.getElementById('chart-ladder');
    if (ctx) {
      new Chart(ctx, {
        type: 'bar',
        data: {
          labels: ladder.map((p) => `${p.strong} 次 vs ${p.weak} 次`),
          datasets: [
            {
              label: '强方胜率',
              data: ladder.map((p) => Math.round(p.win_rate * 100)),
              backgroundColor: CHART_COLORS.wood,
              borderColor: CHART_COLORS.accent,
              borderWidth: 1,
              borderRadius: 2,
            },
            {
              label: '平手线（50%）',
              data: ladder.map(() => 50),
              type: 'line',
              borderColor: 'rgba(255, 139, 152, 0.5)',
              borderWidth: 1,
              borderDash: [5, 4],
              pointRadius: 0,
              fill: false,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: true,
              position: 'bottom',
              labels: { boxWidth: 12, boxHeight: 12, padding: 16, color: CHART_COLORS.soft },
            },
          },
          scales: {
            y: {
              min: 0,
              max: 100,
              ticks: { callback: (v) => `${v}%` },
              grid: { color: CHART_COLORS.rule },
            },
            x: { ticks: { autoSkip: false }, grid: { display: false } },
          },
        },
      });

      const note = document.getElementById('note-ladder');
      if (note) {
        const games = ladder[0].games;
        const avg = ladder.reduce((a, b) => a + b.win_rate, 0) / ladder.length;
        note.innerHTML =
          `这是"算力换棋力"最干净的测量：<strong>同一个引擎、同一个评估函数</strong>，` +
          `唯一变量是每次决策的模拟次数。强方平均胜率 <strong>${Math.round(avg * 100)}%</strong>，` +
          `全部高于 50% 的平手线，说明多花的模拟次数确实换来了棋力。` +
          `每档 ${games} 局，样本量小，属点估计。`;
      }
    }
  }

  const scaling = data.scaling?.points || [];

  /* --- 第四幕：简洁的数据证据卡，复用同一份真实 scaling 数据 --- */
  const takeawayCanvas = document.getElementById('chart-takeaway-scaling');
  if (takeawayCanvas && scaling.length) {
    const ci = (wins, games) => {
      const n = Math.max(1, Number(games) || 1), p = Math.max(0, Math.min(1, Number(wins) / n)), z = 1.96;
      const den = 1 + z*z/n, center = (p + z*z/(2*n))/den;
      const half = z*Math.sqrt((p*(1-p)/n)+(z*z/(4*n*n)))/den;
      return {low:Math.max(0,(center-half)*100), high:Math.min(100,(center+half)*100)};
    };
    new Chart(takeawayCanvas, {
      type:'line',
      data:{labels:scaling.map(p=>String(p.simulations)),datasets:[{
        label:'对贪心基线胜率',data:scaling.map(p=>Math.round(p.win_rate*100)),
        borderColor:CHART_COLORS.accent,backgroundColor:'rgba(127,227,208,.12)',
        borderWidth:3,pointRadius:5,pointHoverRadius:7,fill:true,tension:.28,
        segment:{borderColor:ctx=>ctx.p1.parsed.y>=ctx.p0.parsed.y?CHART_COLORS.accent:CHART_COLORS.wood}
      }]},
      options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false},
        tooltip:{callbacks:{label:ctx=>{const p=scaling[ctx.dataIndex], b=ci(p.wins,p.games);return ` ${p.win_rate*100}%（${p.wins}/${p.games} 局；95% CI ${b.low.toFixed(1)}–${b.high.toFixed(1)}%）`;}}}},
        scales:{y:{min:0,max:100,ticks:{callback:v=>v+'%'},grid:{color:CHART_COLORS.rule}},
        x:{title:{display:true,text:'每步模拟次数'},grid:{display:false}}}}
    });
    const note=document.getElementById('takeaway-data-note');
    if(note) note.textContent=`40 / 100 / 200 / 400 次模拟；每档 ${scaling[0].games} 局。胜率为 ${scaling.map(p=>Math.round(p.win_rate*100)+'%').join(' → ')}。小样本结果，仅代表当前 9 路实验设置。`;
  }

  /* --- 算力-胜率曲线 --- */
  // 这组数据一直在采，但一直没画出来。补上：它是 AlphaGo 论文里
  // "更多计算带来更强棋力"这一核心主张的最小复现版本。
  if (scaling.length) {
    const ctx = document.getElementById('chart-scaling');
    if (ctx) {
      const wilson95 = (wins, games) => {
        const n = Math.max(1, Number(games) || 1);
        const p = Math.max(0, Math.min(1, Number(wins) / n));
        const z = 1.96;
        const den = 1 + z * z / n;
        const center = (p + z * z / (2 * n)) / den;
        const half = z * Math.sqrt((p * (1 - p) / n) + (z * z / (4 * n * n))) / den;
        return { low: Math.max(0, (center - half) * 100), high: Math.min(100, (center + half) * 100) };
      };
      const scalingCI = scaling.map((p) => wilson95(p.wins, p.games));
      new Chart(ctx, {
        type: 'line',
        data: {
          labels: scaling.map((p) => `${p.simulations} 次`),
          datasets: [
            {
              label: '对贪心基线胜率',
              data: scaling.map((p) => Math.round(p.win_rate * 100)),
              borderColor: CHART_COLORS.accent,
              backgroundColor: 'rgba(127, 227, 208, 0.10)',
              borderWidth: 2,
              pointRadius: 5,
              pointHoverRadius: 7,
              pointBackgroundColor: CHART_COLORS.accent,
              pointBorderColor: CHART_COLORS.paper,
              pointBorderWidth: 1.5,
              tension: 0,
              fill: true,
            },
            {
              label: '平手线（50%）',
              data: scaling.map(() => 50),
              borderColor: 'rgba(255, 139, 152, 0.5)',
              borderWidth: 1,
              borderDash: [5, 4],
              pointRadius: 0,
              fill: false,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: true,
              position: 'bottom',
              labels: { boxWidth: 12, boxHeight: 12, padding: 16, color: CHART_COLORS.soft },
            },
            tooltip: {
              callbacks: {
                afterLabel: (item) => {
                  const ci = scalingCI[item.dataIndex];
                  const row = scaling[item.dataIndex];
                  return `战绩 ${row.wins}/${row.games} · Wilson 95% CI ${ci.low.toFixed(1)}%–${ci.high.toFixed(1)}%`;
                },
              },
            },
          },
          scales: {
            y: {
              min: 0,
              max: 100,
              ticks: { callback: (v) => `${v}%` },
              grid: { color: CHART_COLORS.rule },
            },
            x: { ticks: { autoSkip: false }, grid: { display: false } },
          },
        },
        plugins: [{
          id: 'scalingEvidence',
          afterDatasetsDraw(chart) {
            const meta = chart.getDatasetMeta(0);
            if (!meta || meta.hidden) return;
            const { ctx: draw, scales } = chart;
            draw.save();
            draw.strokeStyle = CHART_COLORS.accent;
            draw.fillStyle = CHART_COLORS.soft;
            draw.lineWidth = 1.25;
            meta.data.forEach((point, i) => {
              const ci = scalingCI[i];
              if (!ci) return;
              const x = point.x;
              const top = scales.y.getPixelForValue(ci.high);
              const bottom = scales.y.getPixelForValue(ci.low);
              draw.beginPath();
              draw.moveTo(x, top); draw.lineTo(x, bottom);
              draw.moveTo(x - 4, top); draw.lineTo(x + 4, top);
              draw.moveTo(x - 4, bottom); draw.lineTo(x + 4, bottom);
              draw.stroke();
              draw.font = '10px sans-serif';
              draw.textAlign = 'center';
              draw.fillText(`${scaling[i].wins}/${scaling[i].games}`, x, point.y - 13);
            });
            draw.restore();
          },
        }],
      });

      const note = document.getElementById('note-scaling');
      if (note) {
        const games = scaling[0].games;
        const first = scaling[0];
        const last = scaling[scaling.length - 1];
        const best = scaling.reduce((a, b) => (b.win_rate > a.win_rate ? b : a));
        // 胜率的标准误估计：p=0.5 时最坏情况的 sqrt(0.25/n)
        const se = Math.round(Math.sqrt(0.25 / games) * 100);
        const monotone = scaling.every((p, i) => i === 0 || p.win_rate >= scaling[i - 1].win_rate);
        const rising = last.win_rate > first.win_rate;

        let verdict;
        if (monotone) {
          verdict = `在这组 9×9 配置下，胜率从 ${Math.round(first.win_rate * 100)}% 升到 ${Math.round(last.win_rate * 100)}%，` +
            `整体随模拟次数增加而上升；但最高两档已经持平，不能据此断言收益会一直线性增长。` +
            `这支持“更多搜索在当前配置下有帮助”，不等于复现了 AlphaGo 的完整棋力曲线。`;
        } else if (rising) {
          verdict = `整体方向成立：模拟次数从 ${first.simulations} 涨到 ${last.simulations}，` +
            `胜率从 ${Math.round(first.win_rate * 100)}% 升到 ${Math.round(last.win_rate * 100)}%。` +
            `中间档有起伏——每档只有 ${games} 局，胜率的标准误约 ±${se}%，` +
            `所以相邻档之间的差别要大于这个数才算数。`;
        } else {
          verdict = `这里出现了一个<strong>反直觉的结果</strong>：算力翻了几倍，胜率却没有跟着涨。` +
            `这不是搜索框架不行，而是<strong>叶子评估太弱</strong>——` +
            `多出来的模拟次数都拿去重复同一套粗糙的启发式评分，` +
            `精度提升追不上噪声。`;
        }

        note.innerHTML = verdict +
          `<span class="chart-foot">（每档 ${games} 局 · 最优档为 ${best.simulations} 次模拟 · ` +
          `胜率标准误约 ±${se}% · 9×9 棋盘 · 对手是单步贪心基线）</span>`;
      }
    }
  }

  /* --- 叶子值的信噪比 --- */
  const infoPoints = data.leaf_info?.points || [];
  if (infoPoints.length) {
    const ctx = document.getElementById('chart-snr');
    if (ctx) {
      new Chart(ctx, {
        type: 'bar',
        data: {
          labels: infoPoints.map((p) => `rollout ${p.rollout}`),
          datasets: [
            {
              label: '启发式评估',
              data: infoPoints.map((p) => Number(p.heuristic.snr.toFixed(2))),
              backgroundColor: CHART_COLORS.wood,
              borderColor: CHART_COLORS.accent,
              borderWidth: 1,
              borderRadius: 2,
            },
            {
              label: '随机终局计分',
              data: infoPoints.map((p) => Number(p.score.snr.toFixed(2))),
              backgroundColor: 'rgba(255, 139, 152, 0.5)',
              borderColor: 'rgba(255, 139, 152, 0.85)',
              borderWidth: 1,
              borderRadius: 2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: true,
              position: 'bottom',
              labels: { boxWidth: 12, boxHeight: 12, padding: 16, color: CHART_COLORS.soft },
            },
          },
          scales: {
            y: {
              beginAtZero: true,
              ticks: { callback: (v) => v.toFixed(1) },
              grid: { color: CHART_COLORS.rule },
            },
            x: { ticks: { autoSkip: false }, grid: { display: false } },
          },
        },
      });

      const note = document.getElementById('note-snr');
      if (note) {
        const first = infoPoints[0];
        const last = infoPoints[infoPoints.length - 1];
        const drop = first.heuristic.snr / Math.max(last.heuristic.snr, 0.0001);
        note.innerHTML =
          `信噪比从 rollout ${first.rollout} 的 <strong>${first.heuristic.snr.toFixed(2)}</strong> ` +
          `掉到 rollout ${last.rollout} 的 <strong>${last.heuristic.snr.toFixed(2)}</strong>，` +
          `<strong>衰减 ${drop.toFixed(1)} 倍</strong>。` +
          `落到 1 附近时，叶子值已经分不清局面与噪声的区别了——` +
          `这就是"随机模拟每多走一步，棋力反而更差"的机制。` +
          `<span class="chart-foot">（${data.leaf_info.n_positions} 个采样局面 × ` +
          `${data.leaf_info.rollouts_per} 条随机轨迹 · rollout ${last.rollout} 时只有 ` +
          `${Math.round(last.terminal_rate * 100)}% 的轨迹真正走到了终局）</span>`;
      }
    }
  }

  /* --- 特征级信噪比分解 ---
     把组合评估值拆成三个特征分别测，回答"SNR 为什么崩塌"。
     每条曲线都带误差棒 —— SNR 本身是有限样本估计出来的统计量，
     不带误差棒的话很容易把测量噪声当成规律。 */
  const featPoints = data.feature_snr?.points || [];
  if (featPoints.length) {
    const ctx = document.getElementById('chart-feature-snr');
    if (ctx) {
      const featColors = {
        territory: CHART_COLORS.wood,
        liberty: 'rgba(74, 70, 62, 0.55)',
        center: CHART_COLORS.accent,
      };
      const featLabels = {
        territory: '领地（权重 0.6）',
        liberty: '气数（权重 0.25）',
        center: '中心（权重 0.15）',
      };

      const datasets = ['territory', 'liberty', 'center'].map((key) => ({
        label: featLabels[key],
        // Chart.js 的柱状图只认数字数组，误差棒另行保存，
        // 由下面的 plugin 画（Chart.js 4 没有内置 errorBar 插件）
        data: featPoints.map((p) => Number(p.features[key].snr.toFixed(3))),
        _err: featPoints.map((p) => ({
          yMin: Number((p.features[key].snr - p.features[key].snr_sd).toFixed(3)),
          yMax: Number((p.features[key].snr + p.features[key].snr_sd).toFixed(3)),
        })),
        backgroundColor: featColors[key],
        borderColor: featColors[key],
        borderWidth: 1,
        borderRadius: 2,
      }));

      new Chart(ctx, {
        type: 'bar',
        data: {
          labels: featPoints.map((p) => `rollout ${p.rollout}`),
          datasets,
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: true,
              position: 'bottom',
              labels: { boxWidth: 12, boxHeight: 12, padding: 16, color: CHART_COLORS.soft },
            },
          },
          scales: {
            y: {
              beginAtZero: true,
              ticks: { callback: (v) => v.toFixed(1) },
              grid: { color: CHART_COLORS.rule },
            },
            x: { ticks: { autoSkip: false }, grid: { display: false } },
          },
        },
        plugins: [{
          id: 'featureErrorBar',
          afterDatasetsDraw(chart) {
            const { ctx, scales } = chart;
            ctx.save();
            ctx.strokeStyle = CHART_COLORS.ink;
            ctx.lineWidth = 1;
            chart.data.datasets.forEach((ds, di) => {
              const meta = chart.getDatasetMeta(di);
              if (meta.hidden || !ds._err) return;
              meta.data.forEach((el, i) => {
                const d = ds._err[i];
                if (!d) return;
                const yTop = scales.y.getPixelForValue(d.yMax);
                const yBot = scales.y.getPixelForValue(d.yMin);
                const x = el.x;
                ctx.beginPath();
                ctx.moveTo(x, yTop);
                ctx.lineTo(x, yBot);
                ctx.moveTo(x - 3, yTop);
                ctx.lineTo(x + 3, yTop);
                ctx.moveTo(x - 3, yBot);
                ctx.lineTo(x + 3, yBot);
                ctx.stroke();
              });
            });
            ctx.restore();
          },
        }],
      });

      const note = document.getElementById('note-feature-snr');
      if (note) {
        const first = featPoints[0];
        const last = featPoints[featPoints.length - 1];
        const lib = last.features.liberty;
        const ter = last.features.territory;
        const growth = data.feature_snr.noise_growth || {};
        note.innerHTML =
          `把三个特征拆开单独测，衰减的来源就清楚了：` +
          `<strong>领地</strong>和<strong>中心</strong>的噪声在 rollout ${first.rollout} → ` +
          `${last.rollout} 之间分别涨了 <strong>${(growth.territory || 0).toFixed(1)} 倍</strong>和` +
          `<strong>${(growth.center || 0).toFixed(1)} 倍</strong>，` +
          `信噪比一起崩掉（${first.features.territory.snr.toFixed(2)} → ${ter.snr.toFixed(2)}，` +
          `${first.features.center.snr.toFixed(2)} → ${last.features.center.snr.toFixed(2)}）。` +
          `只有<strong>气数</strong>扛住了扰动（噪声只涨 ${(growth.liberty || 0).toFixed(1)} 倍），` +
          `但它本来的信噪比就低。` +
          `<span class="chart-foot">（${data.feature_snr.config.n_positions} 个局面 × ` +
          `${data.feature_snr.config.rollouts_per} 条轨迹 × ${data.feature_snr.config.n_repeat} 次重复，` +
          `误差棒是重复测量的标准差）</span>`;
      }
    }
  }

  /* --- 深搜索标签：手工权重本身站不站得住 --- */
  // 上一段实验说"权重最大的特征最经不起扰动"。这里换个角度再验一次：
  // 拿 MCTS 自己的搜索结果当标准答案（深搜索标签），学一组权重出来，
  // 再看它在"没见过的局面"上解释不解释得动。
  const deep = data.deep_label_stability;
  if (deep) {
    const body = document.getElementById('deep-stability-body');
    if (body) {
      const sign = deep.sign_positive_rate || {};
      const pc = (v) => `${Math.round((v || 0) * 100)}%`;
      body.innerHTML =
        `<p>上一段实验说"权重最大的那个特征最经不起扰动"。这里换个角度再验一次：` +
        `拿 MCTS 自己的搜索结果当<strong>标准答案</strong>（深搜索标签），` +
        `学一组权重出来，再看它在<strong>没见过的局面</strong>上解释不解释得动。</p>` +

        `<p>学出来的权重，交叉验证 R² = <strong>${deep.cv_r2_fit_mean.toFixed(3)}</strong>` +
        ` ± ${deep.cv_r2_fit_sd.toFixed(3)}；` +
        `手工权重（0.6 / 0.25 / 0.15）的 R² = ` +
        `<strong>${deep.cv_r2_hand_mean.toFixed(3)}</strong> ± ${deep.cv_r2_hand_sd.toFixed(3)}。` +
        `<strong>手工权重这个数是负的</strong>——意味着它在没见过的局面上，` +
        `比"什么都不看、直接取平均"还差。</p>` +

        `<p>再看每个特征到底该给多少权重（${deep.config.n_sign} 次对半抽样里，` +
        `权重为正的比例）：<strong>中心 ${pc(sign.center)}</strong>、` +
        `<strong>气数 ${pc(sign.liberty)}</strong>，` +
        `而<strong>领地只有 ${pc(sign.territory)}</strong>。` +
        `手工权重给中心 0.15、给领地 0.6——` +
        `<strong>权重最大的那个，恰恰是最不稳定的那个</strong>。` +
        `两条完全不同的路径（扰动稳定性、泛化稳定性）指向了同一个结论。</p>` +

        `<p>这才是"评估函数该学、不该手写"的真正理由：` +
        `不是手写的精度不够，而是<strong>手写的人根本不知道自己写对了没有</strong>——` +
        `写完之后没有任何办法回头检验它。</p>` +
        `<p class="chart-foot">（${deep.config.n_positions} 个局面，` +
        `每个局面的标签由 ${deep.config.search_sims} 次模拟的深搜索给出；` +
        `交叉验证 ${deep.config.n_cv} 次随机对半抽样，测的是没参与拟合的那一半）</p>`;

      // 出路 A：标签来源完全不同的第二条路径，作为独立佐证
      const base = data.baseline_labels;
      if (base && base.label_quality) {
        const q = base.label_quality;
        body.insertAdjacentHTML(
          'beforeend',
          `<p>还有一条<strong>标签来源完全不同</strong>的路径，结论一样：` +
          `把"强基准引擎的胜负"直接当标签（出路 A：${base.config.n_positions} 个局面，` +
          `每局局面方 ${base.config.side_sims} 次模拟对基准 ${base.config.base_sims} 次模拟，` +
          `重复 ${base.config.k_repeat} 局），手工权重的交叉验证 R² = ` +
          `<strong>${base.cv_r2_hand_mean.toFixed(2)}</strong>，` +
          `拟合权重 ${base.cv_r2_fit_mean.toFixed(2)}，<strong>两个都是负的</strong>。` +
          `三个特征与胜负的相关性也全是负的（领地 ${q.territory.r.toFixed(2)}、` +
          `中心 ${q.center.r.toFixed(2)}，只有气数 ${q.liberty.r.toFixed(2)} 是正的），` +
          `跟手工权重给的符号正好相反。</p>` +
          `<p>两个实验，一个拿 MCTS 自己的搜索结果当标签，一个拿真实胜负当标签，` +
          `<strong>都得出"这套手工权重在没见过的局面上不可用"</strong>——` +
          `两个独立证据指向同一件事，比任何单个实验的结论都更值得信。</p>` +
          `<p class="chart-foot">（出路 A 的局面方胜率 ${Math.round(base.side_win_rate * 100)}%，` +
          `因为对手用的是更多模拟次数的基准引擎）</p>`,
        );
      }
    }
  }

  /* --- 叶子评估策略对照 --- */
  const leafData = data.leaf_eval?.points || [];
  if (leafData.length) {
    const ctx = document.getElementById('chart-leaf');
    if (ctx) {
      // 数据有三个维度：叶子策略 × 模拟次数 × rollout 长度。
      // 图表横轴用 (rollout, 模拟次数) 的组合，两根柱分别是两种叶子策略。
      const combos = [];
      leafData.forEach((p) => {
        if (!combos.some((c) => c.rollout === p.rollout && c.simulations === p.simulations)) {
          combos.push({ rollout: p.rollout, simulations: p.simulations });
        }
      });
      combos.sort((a, b) => a.rollout - b.rollout || a.simulations - b.simulations);

      const pick = (leaf) => combos.map((c) => {
        const hit = leafData.find(
          (p) => p.leaf_eval === leaf && p.rollout === c.rollout && p.simulations === c.simulations,
        );
        return hit ? Math.round(hit.win_rate * 100) : null;
      });

      new Chart(ctx, {
        type: 'bar',
        data: {
          labels: combos.map((c) => [`rollout ${c.rollout}`, `${c.simulations} 次模拟`]),
          datasets: [
            {
              label: '启发式评估',
              data: pick('heuristic'),
              backgroundColor: CHART_COLORS.wood,
              borderColor: CHART_COLORS.accent,
              borderWidth: 1,
              borderRadius: 2,
            },
            {
              label: '随机终局计分',
              data: pick('score'),
              backgroundColor: 'rgba(255, 139, 152, 0.5)',
              borderColor: 'rgba(255, 139, 152, 0.85)',
              borderWidth: 1,
              borderRadius: 2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: true,
              position: 'bottom',
              labels: { boxWidth: 12, boxHeight: 12, padding: 16, color: CHART_COLORS.soft },
            },
          },
          scales: {
            y: {
              min: 0,
              max: 100,
              ticks: { callback: (v) => `${v}%` },
              grid: { color: CHART_COLORS.rule },
            },
            x: { ticks: { autoSkip: false }, grid: { display: false } },
          },
        },
      });

      // 顶部对比数字：在**同一组设置**下比较两种叶子策略。
      // 优先用统计功效更高的聚焦实验（leaf_focus，10 局/档），
      // 没有则回退到完整矩阵（leaf_eval，2 局/格）。
      const focusRows = data.leaf_focus?.points?.length
        ? data.leaf_focus.points
        : leafData;
      let focus = null;
      focusRows
        .filter((p) => p.leaf_eval === 'score')
        .forEach((p) => {
          if (!focus || p.win_rate > focus.win_rate) focus = p;
        });
      const at = (leaf) =>
        focusRows.find(
          (p) =>
            p.leaf_eval === leaf &&
            focus &&
            p.rollout === focus.rollout &&
            p.simulations === focus.simulations,
        );

      const hRow = at('heuristic');
      const sRow = at('score');
      const rh = document.getElementById('result-heuristic');
      const rs = document.getElementById('result-score');
      if (rh && hRow) {
        rh.textContent = `${hRow.wins}/${hRow.games} 局 · ${Math.round(hRow.win_rate * 100)}%`;
      }
      if (rs && sRow) {
        rs.textContent = `${sRow.wins}/${sRow.games} 局 · ${Math.round(sRow.win_rate * 100)}%`;
      }

      const note = document.getElementById('note-leaf');
      if (note && hRow && sRow) {
        const se = Math.round(Math.sqrt(0.25 / hRow.games + 0.25 / sRow.games) * 100);
        const gap = Math.abs(Math.round((hRow.win_rate - sRow.win_rate) * 100));
        note.innerHTML = `同样的引擎、同样的基线、同样的算力，<strong>只换叶子评估方式</strong>：` +
          `启发式评估 <strong>${hRow.wins}/${hRow.games}</strong> 局，` +
          `随机终局计分 <strong>${sRow.wins}/${sRow.games}</strong> 局。` +
          `机制上说得通：随机 rollout 结束时棋盘已被重新瓜分，` +
          `终局比分不再反映原局面的优劣，MCTS 拿到的学习信号更弱。` +
          `但这一格差 ${gap} 个百分点，而两档合起来的标准误就有 ±${se}%——` +
          `<strong>差得不够多，读不出谁更好</strong>。` +
          `合并同口径样本后的量化对比见上面 Q2。` +
          `<span class="chart-foot">（rollout ${hRow.rollout} 步 · ${hRow.simulations} 次模拟 · 每档 ${hRow.games} 局）</span>`;
      }
    }
  }

  /* --- rollout 长度扫描 --- */
  const sweep = data.rollout_sweep?.points || [];
  if (sweep.length) {
    const ctx = document.getElementById('chart-rollout');
    if (ctx) {
      new Chart(ctx, {
        type: 'bar',
        data: {
          labels: sweep.map((p) => `rollout ${p.rollout}`),
          datasets: [{
            label: '对贪心基线胜率',
            data: sweep.map((p) => Math.round(p.win_rate * 100)),
            backgroundColor: CHART_COLORS.wood,
            borderColor: CHART_COLORS.accent,
            borderWidth: 1,
            borderRadius: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            y: {
              min: 0,
              max: 100,
              ticks: { callback: (v) => `${v}%` },
              grid: { color: CHART_COLORS.rule },
            },
            x: { ticks: { autoSkip: false }, grid: { display: false } },
          },
        },
      });

      const note = document.getElementById('note-rollout');
      if (note) {
        const first = sweep[0];
        const last = sweep[sweep.length - 1];
        const best = sweep.reduce((a, b) => (b.win_rate > a.win_rate ? b : a));
        const worst = sweep.reduce((a, b) => (b.win_rate < a.win_rate ? b : a));
        const timeRatio = (last.seconds / Math.max(first.seconds, 0.1)).toFixed(1);
        const se = Math.round(Math.sqrt(0.25 / first.games) * 100);
        const spread = Math.round((best.win_rate - worst.win_rate) * 100);
        note.innerHTML =
          `四个档位的胜率落在 ${Math.round(worst.win_rate * 100)}% ~ ` +
          `${Math.round(best.win_rate * 100)}% 之间，极差 ${spread} 个百分点，` +
          `而每档 ${first.games} 局的标准误就有 ±${se}%——` +
          `<strong>在这个样本量下，读不出 rollout 长度的系统性影响</strong>。` +
          `但耗时差得很远：rollout ${first.rollout} 一档要 ${Math.round(first.seconds)} 秒，` +
          `rollout ${last.rollout} 一档要 ${Math.round(last.seconds)} 秒，` +
          `<strong>${timeRatio} 倍</strong>。` +
          `所以这里能下的结论是<strong>工程上的</strong>：` +
          `把 rollout 拉长只会让每一手更慢，换不来可测量的棋力。` +
          `<span class="chart-foot">（每档 ${first.games} 局 · 200 次模拟 · ` +
          `第一版每档只打 4 局，曲线看着是单调下降，重跑之后趋势消失——那是噪声）</span>`;
      }
    }
  }

  /* --- 搜索算力分布 --- */
  const dist = data.distribution?.distribution || [];
  if (dist.length) {
    const ctx = document.getElementById('chart-dist');
    if (ctx) {
      new Chart(ctx, {
        type: 'bar',
        data: {
          labels: dist.map((d) => d.label),
          datasets: [{
            label: '模拟次数占比',
            data: dist.map((d) => Math.round(d.percent)),
            backgroundColor: CHART_COLORS.wood,
            borderColor: CHART_COLORS.accent,
            borderWidth: 1,
            borderRadius: 2,
          }],
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: {
              beginAtZero: true,
              max: Math.max(...dist.map((d) => Math.round(d.percent))) + 6,
              ticks: { callback: (v) => `${v}%` },
              grid: { color: CHART_COLORS.rule },
            },
            y: { ticks: { autoSkip: false }, grid: { display: false } },
          },
        },
      });

      const note = document.getElementById('note-dist');
      if (note) {
        const top = dist[0];
        const total = data.distribution.total_visits;
        const branches = data.distribution.total_branches;
        const top3 = dist.slice(0, 3).reduce((s, d) => s + d.percent, 0);
        const avg = 100 / Math.max(branches, 1);
        note.innerHTML = `在空盘上 ${total} 次模拟被分配到 ${branches} 个候选分支中，` +
          `最大分支 <strong>${top.label}</strong> 独占 <strong>${Math.round(top.percent)}%</strong>，` +
          `前三名合计 ${Math.round(top3)}%，而平均每个分支只有 ${avg.toFixed(1)}%。` +
          `算力<strong>集中在少数关键走法上</strong>，而不是均匀摊开——` +
          `这就是"用模拟经验指导搜索"的直接证据，` +
          `也是理解 AlphaGo 中策略网络（提供先验 P(a)）作用的前提。` +
          `<span class="chart-foot">（修 bug 之前这里曾出现 72% —— ` +
          `未访问分支的探索分被多乘了 0.1，算力会塌向单一分支）</span>`;
      }
    }
  }
}

/* ============================================================
   五、逐局明细表格 + 更新日志
   ============================================================ */

function fillGameTable(data) {
  const tbody = document.getElementById('game-rows');
  if (!tbody || !data) return;
  const detail = data.win_rate?.detail || [];
  if (!detail.length) return;

  tbody.innerHTML = detail.map((g) => {
    const mctsColor = g.mcts_color === 'black' ? '黑' : '白';
    const mctsWon = g.winner === g.mcts_color;
    const winnerText = g.winner === 'black' ? '黑胜' : (g.winner === 'white' ? '白胜' : '和棋');
    return `<tr>
      <td>第 ${g.game} 局</td>
      <td>${mctsColor}</td>
      <td class="${mctsWon ? 'tag-win' : 'tag-lose'}">${winnerText}</td>
      <td>${g.black_score.toFixed(1)} : ${g.white_score.toFixed(1)}</td>
      <td>${g.moves}</td>
      <td>${g.seconds.toFixed(1)} 秒</td>
    </tr>`;
  }).join('');
}

function fillNeuralResults(data) {
  const host = document.getElementById('nn-results');
  if (!host) return;
  const p = data?.policy_prior;
  const v = data?.value_net;
  if (!p && !v) return;

  const pct = (x) => x == null ? '—' : `${(x * 100).toFixed(1)}%`;
  const num = (x, d = 3) => x == null ? '—' : Number(x).toFixed(d);
  let html = `
    <div class="protocol" style="margin-top:38px">
      <h3>神经网络接入（第 2 / 3 周实测）</h3>
      <p>这两组实验只用规则与自我对弈产生数据，不引入任何人类棋谱或外部权重；
         网络为纯标准库实现的小型 CNN（3×9×9 → 3×3 卷积 8 通道 → 1×1 输出头），
         与 <code>experiments.py</code> 沿用同一评估口径（9 路、komi 7.5、rollout 30、40 次模拟）。</p>
    </div>`;

  if (p) {
    const m = p.match, e = p.efficiency || {}, h = p.train?.holdout || {};
    const ref = e.ref_top1_match_rate || {}, l1 = e.l1_distance_to_ref || {};
    html += `
      <div class="winrate-strip">
        <div class="ws-card">
          <span class="ws-label">Q4 · CNN 先验 vs 均匀先验</span>
          <span class="ws-value">${pct(m?.win_rate)}</span>
          <span class="ws-note">${m?.games || 0} 局黑白各半，固定 ${m?.simulations || 40} 次模拟；Clopper–Pearson 95% 置信区间下限 ${pct(m?.ci95_lower)}</span>
        </div>
        <div class="ws-card">
          <span class="ws-label">留出局 top1 一致率</span>
          <span class="ws-value">${pct(h.holdout_top1_agreement)}</span>
          <span class="ws-note">按整局留出，${h.test_positions || 0} 个未见局面；交叉熵 ${num(h.holdout_cross_entropy, 3)}</span>
        </div>
        <div class="ws-card">
          <span class="ws-label">搜索效率 · 与 200 模拟参考的 top1 吻合</span>
          <span class="ws-value">${pct(ref.uniform)} → ${pct(ref.cnn_prior)}</span>
          <span class="ws-note">同样 40 次模拟；与参考分布 L1 距离 ${num(l1.uniform, 3)} → ${num(l1.cnn_prior, 3)}</span>
        </div>
      </div>`;
  }

  if (p) {
    const train = p.train || {}, holdout = train.holdout || {};
    const initial = Number(train.initial_loss) || 0;
    const final = Number(train.final_loss) || 0;
    const uniformCE = Number(holdout.uniform_baseline_ce) || 0;
    const cnnCE = Number(holdout.holdout_cross_entropy) || 0;
    const maxCE = Math.max(uniformCE, cnnCE, 0.001);
    html += `
      <section class="nn-story nn-story--policy" aria-label="策略网络实验过程">
        <div class="nn-story-heading"><span class="nn-story-kicker">Q4 / POLICY PRIOR</span><h3>策略网络：从棋局样本到搜索先验</h3>
          <p>这条链路已经接通，但当前数据没有证明网络学到了稳定、可泛化的落子偏好。</p></div>
        <div class="nn-pipeline">
          <div class="nn-node"><span class="nn-node-index">01</span><strong>自我对弈棋局</strong><small>${train.samples || 0} 个局面快照</small></div>
          <span class="nn-pipeline-arrow">→</span>
          <div class="nn-node"><span class="nn-node-index">02</span><strong>小型 CNN</strong><small>3×9×9 · 8 通道</small></div>
          <span class="nn-pipeline-arrow">→</span>
          <div class="nn-node"><span class="nn-node-index">03</span><strong>策略先验 P(a)</strong><small>接入 PUCT 搜索</small></div>
        </div>
        <div class="nn-evidence-grid">
          <div class="nn-evidence">
            <span class="nn-evidence-label">训练交叉熵</span>
            <strong>${initial.toFixed(3)} <span>→</span> ${final.toFixed(3)}</strong>
            <small>${final > initial ? '训练损失略升，未呈现下降' : '训练损失下降'}；不应仅凭训练损失判断泛化</small>
          </div>
          <div class="nn-evidence">
            <span class="nn-evidence-label">整局留出交叉熵</span>
            <strong>${uniformCE.toFixed(3)} <span>→</span> ${cnnCE.toFixed(3)}</strong>
            <div class="nn-compare-bars">
              <div><small>均匀基线</small><i><b style="width:${(uniformCE/maxCE*100).toFixed(1)}%"></b></i></div>
              <div><small>CNN</small><i><b style="width:${(cnnCE/maxCE*100).toFixed(1)}%"></b></i></div>
            </div>
            <small>越低越好；仅 2 局留出、48 个局面</small>
          </div>
          <div class="nn-evidence">
            <span class="nn-evidence-label">留出局 Top-1 一致率</span>
            <strong>${pct(holdout.holdout_top1_agreement)}</strong>
            <small>48 个未见局面中，模型首选与参考首选一致的比例</small>
          </div>
        </div>
        <p class="nn-story-verdict"><b>读数：</b>留出交叉熵比均匀基线略低，但 Top-1 一致率只有 ${pct(holdout.holdout_top1_agreement)}；40 次模拟下的对局结果为 ${p.match?.cnn_wins || 0}/${p.match?.games || 0}，置信区间下限仍低。现阶段只能说“接入成功、证据混合”。</p>
      </section>`;
  }

  if (v) {
    const m = v.match, h = v.train?.holdout || {}, snr = v.snr?.points || {};
    const s30 = snr.rollout_30 || {}, s120 = snr.rollout_120 || {};
    html += `
      <div class="winrate-strip">
        <div class="ws-card">
          <span class="ws-label">Q5 · 价值网络 vs 手工评估</span>
          <span class="ws-value">${pct(m?.win_rate)}</span>
          <span class="ws-note">${m?.games || 0} 局黑白各半，固定 ${m?.simulations || 40} 次模拟；95% 置信区间下限 ${pct(m?.ci95_lower)}</span>
        </div>
        <div class="ws-card">
          <span class="ws-label">留出局 MSE（越小越好）</span>
          <span class="ws-value">${num(h.hand_eval_mse, 3)} → ${num(h.value_net_mse, 3)}</span>
          <span class="ws-note">手工评估 → 价值网络；与终局净胜目的相关系数 ${num(h.hand_eval_corr, 3)} → ${num(h.value_net_corr, 3)}</span>
        </div>
        <div class="ws-card">
          <span class="ws-label">叶子值信噪比 SNR · rollout 30 / 120</span>
          <span class="ws-value">${num(s30.hand_snr)} → ${num(s30.value_net_snr)}</span>
          <span class="ws-note">手工评估 vs 价值网络（rollout=30）；rollout=120 时为 ${num(s120.hand_snr)} → ${num(s120.value_net_snr)}</span>
        </div>
      </div>`;
  }

  if (v) {
    const holdout = v.train?.holdout || {};
    const snr = v.snr?.points || {};
    const s30 = snr.rollout_30 || {}, s120 = snr.rollout_120 || {};
    const rows = [
      { label: '留出 MSE（越低越好）', a: Number(holdout.hand_eval_mse)||0, b: Number(holdout.value_net_mse)||0, suffix: '', better: 'lower' },
      { label: '留出相关系数（越高越好）', a: Number(holdout.hand_eval_corr)||0, b: Number(holdout.value_net_corr)||0, suffix: '', better: 'higher' },
      { label: 'SNR · rollout 30', a: Number(s30.hand_snr)||0, b: Number(s30.value_net_snr)||0, suffix: '', better: 'higher' },
      { label: 'SNR · rollout 120', a: Number(s120.hand_snr)||0, b: Number(s120.value_net_snr)||0, suffix: '', better: 'higher' }
    ];
    html += `
      <section class="nn-story nn-story--value" aria-label="价值网络实验结果">
        <div class="nn-story-heading"><span class="nn-story-kicker">Q5 / VALUE ESTIMATION</span><h3>价值网络：它学会评估局面了吗？</h3>
          <p>把网络输出与手工评估放在同一组留出局面上比较，避免只看训练过程。</p></div>
        <div class="nn-value-comparison">
          ${rows.map((r) => {
            const max = Math.max(r.a, r.b, 0.001);
            const aWidth = Math.max(2, r.a/max*100), bWidth = Math.max(2, r.b/max*100);
            const win = r.better === 'lower' ? r.b < r.a : r.b > r.a;
            return `<div class="nn-metric-row">
              <div class="nn-metric-head"><strong>${r.label}</strong><span class="${win?'nn-better':'nn-weaker'}">${r.a.toFixed(3)} → ${r.b.toFixed(3)} · ${win?'CNN 较优':'手工评估较优'}</span></div>
              <div class="nn-bar-line"><small>手工</small><i><b style="width:${aWidth.toFixed(1)}%"></b></i></div>
              <div class="nn-bar-line"><small>CNN</small><i><b style="width:${bWidth.toFixed(1)}%"></b></i></div>
            </div>`;
          }).join('')}
        </div>
        <div class="nn-story-verdict"><b>读数：</b>rollout=30 时 CNN 的 SNR 较高，但留出 MSE 与相关系数略逊；rollout=120 时两者接近。${v.match?.games || 0} 局对局为 ${v.match?.value_net_wins || 0} 胜，样本不足以证明稳定优势。价值网络呈现的是局部指标改善，而不是全面胜出。</div>
      </section>`;
  }

  html += `
    <div class="protocol protocol--note">
      <h3>口径与边界</h3>
      <p>自对弈训练样本为 Q4 的 ${p?.train?.samples || 288} 个快照（12 局、留出 2 局，标签为 MCTS 访问分布）
         与 Q5 的 ${v?.train?.samples || 128} 个快照（8 局、留出 1 局，标签为终局净胜目）。
         Q5 同局快照共享同一个终局标签，Q4 同局快照来自同一局搜索轨迹，
         因此有效独立观测数是<strong>局数</strong>而不是快照数；训练与测试均按整局划分。
         两组胜率各基于 12 局黑白各半的点估计，
         已给出 Clopper–Pearson 95% 置信区间下限，不能解读为稳定棋力优势。
         这两组实验验证的是「先验接入与评估替换」这条链路能跑通并给出可测数据，
         不是大规模训练下的棋力结论。</p>
    </div>`;
  host.innerHTML = html;
}

function fillChangelog() {
  const list = document.getElementById('changelog-list');
  if (!list) return;
  const entries = [
    {
      date: '2026-12-10',
      body: '<strong>规则内核完成</strong> — 提子、禁自杀、简单劫、终局判定。20 条单元测试覆盖每一条规则，包括反例（提整块棋、提子时不算自杀）。',
    },
    {
      date: '2026-12-10',
      body: '<strong>MCTS 引擎完成</strong> — PUCT 选择公式、随机模拟、价值回传。13 条正确性测试，其中两条专门检查父子节点价值符号是否严格取反。',
    },
    {
      date: '2026-12-10',
      body: '<strong>修掉三个真 bug</strong> — ① 局面分析缓存在落子后未失效，导致引擎输出非法着法；② 搜索的选择阶段提前截断，深度恒为 8 层不随算力增长；③ 评估函数把黑白写死，黑方视角整体反转。都是单元测试抓出来的。',
    },
    {
      date: '2026-12-10',
      body: '<strong>核心对照实验</strong> — 叶子用"随机终局计分"时，rollout 短到走不到终局，这两种策略退化成同一件事。改用长 rollout 才测出真实差距：随机走子把棋盘重新瓜分，终局比分几乎不携带原局面信息。',
    },
    {
      date: '2026-12-10',
      body: '<strong>算力阶梯实验</strong> — 同一个引擎、同一套评估函数，只变模拟次数。第一版把单局截断在 120 手，得到自相矛盾的非单调结果；改回与其它实验一致的手数上限后，数据恢复单调。',
    },
    {
      date: '2026-12-10',
      body: '<strong>rollout 长度扫描</strong> — 0 / 10 / 30 / 120 四档对照。随机模拟走得越远，局面被搅得越乱，一局耗时成倍上升，胜率却没有相应提升。',
    },
    {
      date: '2026-12-10',
      body: '<strong>性能优化</strong> — 把合法性判断从"每个候选点重算一遍"改成"一次分析、查表使用"，搜索提速 3.2 倍，实验规模得以扩大。',
    },
    {
      date: '2026-12-10',
      body: '<strong>网站上线</strong> — 可玩棋盘（含搜索热力图）、搜索流程讲解、实验图表、技术脉络、局限声明、四周迭代计划。',
    },
    {
      date: '2026-12-17',
      body: '<strong>新增 AlphaChip 应用专章</strong> — 把围棋 AI 的方法论接到真实工业产线：形式化对照表（围棋 ↔ 芯片布局）、继承了什么与必须换掉什么、历代 TPU 的落地战绩，以及 2026 年 3 月 UCSD 独立基准提出的质疑与边界。',
    },
    {
      date: '2026-12-17',
      body: '<strong>接入 GitHub 版本管理</strong> — 仓库初始化（main 分支），新增构建脚本把实验数据、版本号、构建时间与提交号一并注入网页；页脚新增版本区块，网址保持不变、每周四迭代。',
    },
    {
      date: '2026-12-17',
      body: '<strong>修复两个静默失效的缺陷</strong> — ① 遮罩层的 <code>display:flex</code> 覆盖了 HTML 的 <code>hidden</code> 属性，导致它一直盖在棋盘上、吃掉全部点击（对局无法开始）；② 浏览器端引擎的 <code>rollout()</code> 用 <code>const</code> 声明了会被重新赋值的变量，AI 每次搜索都抛异常、从来不出手。新增 Playwright 浏览器端到端测试守护，并验证过：回滚修复后测试精确报出 7 项失败。',
    },
    {
      date: '2026-12-17',
      body: '<strong>下棋不再卡</strong> — 原来每落一子，"AI 分析"要在主线程同步跑 960 次模拟，页面整整卡住几秒。改成把模拟切批、批与批之间让出主线程，并给引擎做了两处优化（邻居表缓存、随机模拟改用拒绝采样）。实测主线程最长冻结从 3936 毫秒降到 64 毫秒。',
    },
    {
      date: '2026-12-17',
      body: '<strong>补上跨语言对拍的盲区</strong> — 原来的跨语言测试只测单步评估和合法着法数，测不出"整局走法不一样"。结果 Python 端引擎下 200 手不终局、浏览器端 12 手就终局，两边行为分叉却一直绿灯。现在加了逐格对拍：1925 步轨迹全部匹配。',
    },
    {
      date: '2026-12-17',
      body: '<strong>拆开组合信噪比，找到衰减的来源</strong> — 手工评估是三个特征的加权和，组合在衰减，必然是某几个特征在衰减。拆开分别测：<strong>权重最大的领地（0.6）恰恰最经不起扰动</strong>，噪声涨 4.4 倍，信噪比从 2.95 崩到 0.64。气数是唯一扛住的，但起点就低。这解释了为什么工业界要换掉整个评估函数。',
    },
    {
      date: '2026-12-17',
      body: '<strong>给每个数字加上误差棒</strong> — 发现 SNR 自身的测量噪声就有 ±0.07~0.21。顺手测的"关掉某个特征能否提高信噪比"，三个差值全落在噪声里，一个都不能算结论。现在所有数字都重复测 6 次，差异必须大于两倍噪声才算数。',
    },
    {
      date: '2026-12-17',
      body: '<strong>改版深色主题</strong> — 从纸墨浅色换成近黑底 + 薄荷青的科技风，网格背景、发光标题、卡片光扫、章节编号闪烁。顺带把正文行宽从 72~86 字压到 46 字，窄屏公式不再被拆散、表格不再撑破页面。',
    },
    {
      date: '2026-12-17',
      body: '<strong>重排网站结构</strong> — 把 MCTS 四步流程提到最前面（读者一进来就知道这台机器怎么运转），并标出与 AlphaGo 的两处差异；全文划成四个大部分，AlphaChip 独立成第四部分。',
    },
    {
      date: '2026-12-17',
      body: '<strong>修掉一个更深的引擎 bug，整批实验重跑</strong> — 之前给未访问分支的探索分打的 0.1 折扣，本身就是个错误：它把探索压死，51 个合法点里有 474 次模拟（480 次里）全压在同一个点上。去掉折扣后重测全部实验，塌缩率从 11/20 降到 0/20。<strong>旧数据不是噪声，是引擎行为失真</strong>——修复前 MCTS 对贪心基线只打出 4/8，修复后是 12/12；算力分布 top1 从 72.5% 降到 36.0%。',
    },
    {
      date: '2026-12-17',
      body: '<strong>数据口径的第二次修正：样本量</strong> — 原来每档只打 2 局，胜率只有 0/50/100 三档可选，噪声完全盖过信号（出现过 100% → 0% → 100% 的锯齿曲线）。现在各实验提到 5~12 局，胜率标准误从 ±35% 降到 ±17%，并在图注里标出标准误。',
    },
    {
      date: '2026-12-17',
      body: '<strong>新增「算力越多，棋力越强吗」曲线</strong> — 40/100/200/400 次模拟四档，每档 10 局，胜率 30% → 70% → 90% → 90% 单调上升。这是 AlphaGo「更多计算 = 更强棋力」这一核心主张的最小复现，也是本项目最干净的一张图。',
    },
    {
      date: '2026-12-17',
      body: '<strong>按新数据重写核心结论</strong> — 把三个杠杆的效应量一起算：加算力 +60 个百分点（z=1.9，勉强站得住）、缩短 rollout +40 点（z=1.3，不显著）、换叶子评估 −27 点（z=1.5，不显著）。原来"评估质量决定棋力"的断言被数据削弱了，如实改成<strong>"在这个 9 路尺度上，评估还没差到成为瓶颈"</strong>——MCTS 对贪心已 12/12 全胜，瓶颈压根还没到评估那一层。',
    },
    {
      date: '2026-12-17',
      body: '<strong>手工权重泛化失败——两条互相独立的证据</strong> — ① 拿 MCTS 自己的搜索结果当标签：拟合权重的交叉验证 R² = +0.27，手工权重 = <strong>−0.05</strong>（负数意味着比直接取平均还差）；② 拿强引擎的真实胜负当标签：手工权重 R² = <strong>−0.98</strong>。而符号稳定性显示，领地只有 13/30——<strong>手工权重给得最大的那个特征，恰恰是最不稳的那个</strong>。两个来源完全不同的标签得出同一件事，比任何单个实验都更值得信。',
    },
    {
      date: '2026-12-17',
      body: '<strong>推演面板重做</strong> — 原来的面板在棋盘正下方、要点滚动才看得到，而圈和百分比就画在棋盘上，一眼看去像数据丢了。现在移到右侧栏与棋盘同屏，改成"一手一块 + ①②③ 排名"；<strong>棋盘上只留手数序号，百分比一律到面板看</strong>，避免同一屏里出现两套数字。',
    },
    {
      date: '2026-12-17',
      body: '<strong>补上发布流程的两道防线</strong> — ① <code>json.dump</code> 会写出 <code>Infinity</code>（非合法 JSON），浏览器解析失败导致整页图表静默消失而 HTTP 仍是 200；新增独立校验脚本挂进发布流程。② 端到端测试新增"图表画布非空"和"面板与棋盘落点一一对应"两条断言——它们当场抓出了面板显示 11.25% 而棋盘显示 11.3% 的精度不一致。',
    },
    {
      date: '2026-12-24',
      body: '<strong>接入 CNN 策略先验（第 2 周 Q4）</strong> — 用纯标准库实现的小型 CNN（3×3 卷积 8 通道），以自对弈的 MCTS 访问分布为标签训练策略网络，把输出接进 PUCT 的 P(a)，与均匀先验做固定模拟次数的黑白各半对照；同时测「与 200 模拟参考分布的 top1 吻合率」作为搜索效率指标。新增 <code>cnn.py</code> 并用数值梯度检验守护反向传播。',
    },
    {
      date: '2026-12-24',
      body: '<strong>自对弈训练价值网络并替换手工评估（第 3 周 Q5）</strong> — 用当前 MCTS 自对弈产生棋谱与终局净胜目标签，训练 CNN 价值网络，经 <code>leaf_eval="value"</code> 接入搜索树的叶子评估；与手工评估做同口径胜率对照，并测叶子值信噪比 SNR，直接对照 Q2/Q8/Q9 的衰减主线。',
    },
    {
      date: '计划',
      body: '<strong>下一步（第 4 周）</strong> — 棋盘从 9 路扩到 13 路，重跑全部实验并整理结项报告（研究问题 Q6）。',
    },
  ];
  list.innerHTML = entries.map((e) => `
    <li class="cl-item">
      <span class="cl-date">${e.date}</span>
      <span class="cl-body">${e.body}</span>
    </li>`).join('');
}

/* ============================================================
   六、启动
   ============================================================ */


/** Populate the research index from the same published experiment dataset. */
function fillResearchOverview(data) {
  if (!data) return;
  const cards = [
    { key: 'random', row: data.win_rate_vs_random, rate: 'win_rate', wins: 'mcts_wins', label: '对纯随机' },
    { key: 'greedy', row: data.win_rate, rate: 'win_rate', wins: 'mcts_wins', label: '对贪心基线' },
    { key: 'policy', row: data.policy_prior?.match, rate: 'win_rate', wins: 'cnn_wins', label: 'CNN 策略先验' },
    { key: 'value', row: data.value_net?.match, rate: 'win_rate', wins: 'value_net_wins', label: 'CNN 价值网络' },
  ];
  cards.forEach(({ key, row, rate, wins, label }) => {
    if (!row || !Number.isFinite(row[rate])) return;
    const pct = Math.round(row[rate] * 100);
    const metric = document.getElementById('lab-' + key + '-rate');
    const bar = document.getElementById('lab-' + key + '-bar');
    const detail = document.getElementById('lab-' + key + '-detail');
    if (metric) metric.textContent = pct + '%';
    if (bar) bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
    if (detail) detail.textContent = (row[wins] ?? '—') + '/' + (row.games ?? '—') + ' 胜 · ' + label + ' · ' + (row.simulations ?? '—') + ' 次模拟';
  });
}

function fillHeroStats(data) {
  const el = document.getElementById('stat-winrate');
  if (el && data?.win_rate_vs_random) {
    el.textContent = `${Math.round(data.win_rate_vs_random.win_rate * 100)}%`;
  }
  // 叶子值信噪比：rollout 越长，信噪比越低
  const infoPoints = data?.leaf_info?.points || [];
  if (infoPoints.length) {
    const first = infoPoints[0];
    const last = infoPoints[infoPoints.length - 1];
    const el = document.getElementById('stat-snr');
    if (el) {
      el.textContent = `${first.heuristic.snr.toFixed(2)} → ${last.heuristic.snr.toFixed(2)}`;
    }
  }
  const br = document.getElementById('stat-branches');
  if (br && data?.distribution) {
    br.textContent = data.distribution.total_branches;
  }
  fillWinRateStrip(data);
}

/** 研究问题卡片的结论：全部由数据生成，避免文案与数字对不上 */
function fillThesisCards(data) {
  const put = (id, html) => {
    const node = document.getElementById(id);
    if (node) node.innerHTML = `<span class="q-label">结论</span>${html}`;
  };

  /* Q1：算力如何转化为棋力 */
  const rnd = data?.win_rate_vs_random;
  const greedy = data?.win_rate;
  const ladder = data?.ladder?.points || [];
  if (rnd && greedy) {
    const ladderTxt = ladder.length
      ? `自对弈阶梯（只变模拟次数）里，${ladder
          .map((p) => `${p.strong} 次对 ${p.weak} 次是 ${Math.round(p.win_rate * 100)}%`)
          .join('、')}。`
      : '';
    put(
      'q-answer-1',
      `对纯随机 <strong>${Math.round(rnd.win_rate * 100)}%</strong>（${rnd.mcts_wins}/${rnd.games} 局），` +
        `对"用同一个评估函数、但只走一步"的贪心基线是 ` +
        `<strong>${Math.round(greedy.win_rate * 100)}%</strong>（${greedy.mcts_wins}/${greedy.games} 局）。` +
        `${ladderTxt}` +
        `关键在于<strong>基线用的是同一套评估函数</strong>——` +
        `贪心不是"评估得差"，只是"不搜索"，它照样打不过 MCTS。` +
        `而阶梯实验里强算力稳定压制弱算力，说明这份增益随算力单调放大。` +
        `<strong>评估是天花板，搜索是在天花板之下把算力用满。</strong>`,
    );
  }

  /* Q2：三个杠杆各有多大影响 */
  const infoPoints = data?.leaf_info?.points || [];
  const evalRows = data?.leaf_eval?.points || [];
  const focusRows = data?.leaf_focus?.points || [];

  const pickRow = (rows, r, s, leaf) =>
    rows.find(
      (p) => p.rollout === r && p.simulations === s && p.leaf_eval === leaf,
    ) || null;

  // 主口径：rollout 30 步、200 次模拟这一格
  const heurAt = pickRow(evalRows, 30, 200, 'heuristic');
  const heurLow = pickRow(evalRows, 30, 60, 'heuristic');
  const heurLong = pickRow(evalRows, 120, 200, 'heuristic');

  // 叶子评估的对照：leaf_focus（10 局）和 leaf_eval（5 局）跑的是同一格，
  // 分两次跑的。合并成 15 局，既样本更大，也避免只挑好看的那次报。
  const mergeLeaf = (leaf) => {
    const rows = [...evalRows, ...focusRows].filter(
      (p) => p.leaf_eval === leaf && p.rollout === 120 && p.simulations === 200,
    );
    const wins = rows.reduce((s, p) => s + p.wins, 0);
    const games = rows.reduce((s, p) => s + p.games, 0);
    return games ? { wins, games, win_rate: wins / games } : null;
  };
  const hAgg = mergeLeaf('heuristic');
  const sAgg = mergeLeaf('score');

  // 两个胜率之差够不够大：两比例差的近似标准误，z > 1.96 才算 95% 显著
  const stat = (a, b) => {
    if (!a || !b) return null;
    const se = Math.sqrt(0.25 / a.games + 0.25 / b.games) * 100;
    const gap = (a.win_rate - b.win_rate) * 100;
    return { gap: Math.round(gap), se: Math.round(se), z: Math.abs(gap) / se };
  };

  if (infoPoints.length && heurAt) {
    const first = infoPoints[0];
    const last = infoPoints[infoPoints.length - 1];
    const drop = first.heuristic.snr / Math.max(last.heuristic.snr, 0.0001);

    const levers = [];
    const addLever = (label, detail, a, b) => {
      const s = stat(a, b);
      if (s) levers.push({ label, detail, ...s });
    };
    addLever('加算力', '60 → 200 次模拟', heurAt, heurLow);
    addLever('缩短 rollout', '120 → 30 步', heurAt, heurLong);
    addLever('换叶子评估', '终局计分 → 启发式', hAgg, sAgg);
    // 显著的排前面，其次按效应量
    levers.sort(
      (a, b) => (b.z >= 1.96) - (a.z >= 1.96) || b.z - a.z,
    );

    const leverTxt = levers
      .map((l, i) => {
        const sig = l.z >= 1.96 ? '站得住' : '不显著';
        const sign = l.gap > 0 ? '+' : '−';
        return `${'①②③'[i]} ${l.label}（${l.detail}）${sign}${Math.abs(l.gap)} 个百分点` +
          `，z=${l.z.toFixed(1)}，${sig}`;
      })
      .join('；');

    const greedyTxt = data?.win_rate
      ? `MCTS 对贪心基线已经打到 <strong>${data.win_rate.mcts_wins}/${data.win_rate.games}</strong>`
      : 'MCTS 对贪心基线已经接近全胜';

    put(
      'q-answer-2',
      `机制上站得住：叶子值的<strong>信噪比</strong>随随机模拟长度衰减，` +
        `rollout ${first.rollout} 时为 <strong>${first.heuristic.snr.toFixed(2)}</strong>，` +
        `rollout ${last.rollout} 时只剩 <strong>${last.heuristic.snr.toFixed(2)}</strong>` +
        `（衰减 ${drop.toFixed(1)} 倍）。落到 1 附近，叶子值已经分不清局面与噪声。<br><br>` +
        `但落到胜率上就没那么干脆了。三个杠杆的效应量：${leverTxt}。` +
        `<strong>只有排第一的那一项勉强站得住</strong>——` +
        `在 9 路棋盘这个尺度上，加算力最管用，"改进叶子评估"这一项测不出可靠差异` +
        `（同口径合并 15 局，胜率 ${hAgg ? `${hAgg.wins}/${hAgg.games}` : '—'} 对 ` +
        `${sAgg ? `${sAgg.wins}/${sAgg.games}` : '—'}，z=${levers.find((l) => l.label === '换叶子评估')?.z.toFixed(1) ?? '—'}）。<br><br>` +
        `两个原因：一是 <code>leaf_eval="score"</code> 在 rollout 走不到终局时会` +
        `<strong>退回启发式评估</strong>，两种策略很多时候在做同一件事；` +
        `二是 ${greedyTxt}，瓶颈压根还没到评估那一层。` +
        `要把评估质量的差别量出来，得换更强的对手、更大的棋盘——` +
        `这也是 Q4、Q5 接入神经网络时要检验的事。`,
    );
  } else if (heurAt && scoreAt) {
    put(
      'q-answer-2',
      `同样算力下，启发式叶子评估 <strong>${heurAt.wins}/${heurAt.games}</strong> 局，` +
        `随机终局计分 <strong>${scoreAt.wins}/${scoreAt.games}</strong> 局。` +
        `随机 rollout 会把棋盘重新瓜分，终局比分几乎不携带原局面信息。` +
        `<strong>决定棋力的是评估质量，不是搜索深度。</strong>`,
    );
  }

  /* Q3：算力分配 */
  const dist = data?.distribution;
  if (dist && dist.distribution?.length) {
    const top = dist.distribution[0];
    const avg = (100 / Math.max(dist.total_branches, 1)).toFixed(1);
    put(
      'q-answer-3',
      `${dist.total_branches} 个根分支里，最大的一支拿到 <strong>${top.percent}%</strong> 的模拟次数，` +
        `而平均每支只有 ${avg}%——算力明显向少数分支倾斜，而不是均匀摊开。` +
        `这是"用模拟经验指导搜索"的直接证据。`,
    );
  }

  /* Q4、Q5：第 2、3 周接入神经网络后的实测结论 */
  const pct = (x) => x == null ? '—' : `${(x * 100).toFixed(1)}%`;
  const num = (x, d = 2) => x == null ? '—' : Number(x).toFixed(d);

  const pp = data?.policy_prior;
  if (pp?.match && pp?.train?.holdout) {
    const m = pp.match, h = pp.train.holdout, eff = pp.efficiency?.effective_branches || {};
    put(
      'q-answer-4',
      `用 ${pp.config.train_games} 局自对弈的 MCTS 访问分布当标签，训练零依赖小型 CNN 策略网络，` +
        `把输出接进 PUCT 的先验项 P(a)。固定 ${m.simulations} 次模拟、黑白各半 ${m.games} 局：` +
        `CNN 先验 <strong>${m.cnn_wins}/${m.games} = ${pct(m.win_rate)}</strong>` +
        `（Clopper–Pearson 95% 置信区间下限 ${pct(m.ci95_lower)}）。` +
        `留出 ${h.test_games} 整局的交叉熵 ${num(h.holdout_cross_entropy, 3)}，` +
        `略优于均匀先验基线 ${num(h.uniform_baseline_ce, 3)}。<br><br>` +
        `机制上，根节点有效分支从 ${num(eff.uniform, 1)} 收敛到 ${num(eff.cnn_prior, 1)}，` +
        `先验确实让搜索更聚焦；但置信区间下限低于 50%，` +
        `只能记作<strong>本口径下可观测、未达统计显著的弱增益</strong>。`,
    );
  }

  const vn = data?.value_net;
  if (vn?.match && vn?.train?.holdout) {
    const m = vn.match, h = vn.train.holdout;
    const s30 = vn.snr?.points?.rollout_30 || {}, s120 = vn.snr?.points?.rollout_120 || {};
    put(
      'q-answer-5',
      `用 ${vn.config.train_games} 局自对弈的终局净胜目标签训练 CNN 价值网络，` +
        `经叶子评估接口替换手工评估。固定 ${m.simulations} 次模拟、黑白各半 ${m.games} 局：` +
        `价值网络 <strong>${m.value_net_wins}/${m.games} = ${pct(m.win_rate)}</strong>` +
        `（95% 置信区间下限 ${pct(m.ci95_lower)}）；` +
        `留出局均方误差 ${num(h.value_net_mse, 3)}，高于手工评估的 ${num(h.hand_eval_mse, 3)}。<br><br>` +
        `机制上，rollout=30 时叶子值信噪比从 ${num(s30.hand_snr, 3)} 提到 ` +
        `<strong>${num(s30.value_net_snr, 3)}</strong>，但 rollout=120 时两者都回落到 ` +
        `${num(s120.hand_snr, 3)} 与 ${num(s120.value_net_snr, 3)}——` +
        `<strong>随机扰动仍是瓶颈</strong>，与 Q2 / Q8 / Q9 指向一致。` +
        `胜率同样未达统计显著，不宣称稳定强于手工基线。`,
    );
  }
}

/** 胜率对比条：三组对照的核心数字，全部来自 data.json */
function fillWinRateStrip(data) {
  const set = (id, winRate, detail) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = winRate == null ? '—' : `${Math.round(winRate * 100)}%`;
    if (detail) node.dataset.detail = detail;
  };

  const rnd = data?.win_rate_vs_random;
  if (rnd) set('ws-random', rnd.win_rate, `${rnd.mcts_wins}/${rnd.games}`);

  const greedy = data?.win_rate;
  if (greedy) set('ws-greedy', greedy.win_rate, `${greedy.mcts_wins}/${greedy.games}`);

  const ladder = data?.ladder?.points || [];
  if (ladder.length) {
    const avg = ladder.reduce((a, b) => a + b.win_rate, 0) / ladder.length;
    set('ws-ladder', avg, `${ladder.length} 组对照`);
  }
}


/* Hero preview: isolated legal-play demo. It never starts MCTS or touches GameController. */
/* Desktop-only smooth scrolling. The RAF loop is visual/navigation-only and never touches MCTS. */

/**
 * 第三幕学习入口：预设局面探索。
 * 使用独立 GoBoard / MCTSEngine，不读写正式对局控制器、历史记录或搜索账本。
 */
function initLearningExplorer() {
  const guide = document.querySelector('#play .play-guide');
  if (!guide || document.getElementById('learning-explorer')) return;

  const markup = [
    '<section class="learning-explorer" id="learning-explorer" aria-labelledby="learning-explorer-title">',
    '<div class="learning-explorer-heading"><div>',
    '<span class="learning-explorer-kicker">INTERACTIVE LAB / 01</span>',
    '<h3 id="learning-explorer-title">先从一个局面开始：AI 会怎么选？</h3>',
    '<p>先观察棋形，在棋盘上猜一个 AI 可能选择的位置；再运行真实搜索，看看你的判断与搜索结果有什么不同。</p>',
    '</div><span class="learning-explorer-tag">独立学习实验</span></div>',
    '<div class="learning-explorer-controls">',
    '<label>选择局面<select id="learning-position"><option value="star">分散布局 · 开局候选</option><option value="contact">局部接触 · 邻近棋形</option></select></label>',
    '<label>搜索预算<select id="learning-budget"><option value="200">200 次模拟</option><option value="600" selected>600 次模拟</option><option value="2000">2000 次模拟</option></select></label>',
    '<button class="btn btn--primary" id="learning-run" type="button">开始分析</button><button class="btn btn--secondary" id="learning-compare" type="button" disabled>对比三档算力</button></div>',
    '<div class="learning-explorer-layout">',
    '<div class="learning-explorer-board-panel"><div class="learning-explorer-board" id="learning-board" aria-label="预设围棋局面"></div><p class="learning-explorer-caption" id="learning-caption"></p><p class="learning-guess-status" id="learning-guess-status" aria-live="polite">第 1 步：点击棋盘上的空位，猜猜 AI 会下在哪里。</p></div>',
    '<aside class="learning-explorer-analysis" aria-live="polite"><div class="learning-explorer-summary" id="learning-summary">选择局面并点击「开始分析」。</div>',
    '<div class="learning-explorer-candidates" id="learning-candidates"><p class="learning-explorer-empty">搜索完成后，这里会列出访问次数最多的候选位置。</p></div>',
    '<div class="learning-candidate-detail" id="learning-candidate-detail" aria-live="polite">点击候选位置，查看它获得的搜索资源。</div><div class="learning-budget-comparison" id="learning-budget-comparison" aria-live="polite"><p class="learning-explorer-empty">完成一次预测后，可以比较 200、600、2000 次模拟的结果。</p></div>',
    '<p class="learning-explorer-footnote">访问次数表示搜索过程中分配给某个落点的模拟次数；访问占比不是胜率，也不是落子正确率。</p></aside></div></section>'
  ].join('');
  guide.insertAdjacentHTML('afterend', markup);

  if (!document.getElementById('learning-explorer-style')) {
    const style = document.createElement('style');
    style.id = 'learning-explorer-style';
    style.textContent = [
      '.learning-explorer{margin:2.2rem 0 3rem;padding:clamp(1rem,2.5vw,2rem);border:1px solid rgba(127,227,208,.24);border-radius:22px;background:linear-gradient(145deg,rgba(24,35,34,.92),rgba(13,19,19,.96));box-shadow:0 18px 60px rgba(0,0,0,.18)}',
      '.learning-explorer-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;margin-bottom:1.35rem}',
      '.learning-explorer-kicker{display:block;margin-bottom:.55rem;color:#7fe3d0;font-size:.68rem;letter-spacing:.16em;font-weight:700}',
      '.learning-explorer-heading h3{margin:0 0 .55rem;font-size:clamp(1.25rem,2vw,1.75rem)}',
      '.learning-explorer-heading p{max-width:680px;margin:0;color:var(--muted,#a9b5b1);line-height:1.7}',
      '.learning-explorer-tag{flex:none;padding:.35rem .65rem;border:1px solid rgba(127,227,208,.28);border-radius:999px;color:#9de8d9;font-size:.72rem}',
      '.learning-explorer-controls{display:flex;align-items:end;gap:.8rem;flex-wrap:wrap;margin:1.3rem 0}',
      '.learning-explorer-controls label{display:grid;gap:.4rem;color:var(--muted,#a9b5b1);font-size:.8rem}',
      '.learning-explorer-controls select{min-width:175px;padding:.7rem .8rem;border:1px solid rgba(127,227,208,.2);border-radius:10px;background:#111b1a;color:inherit}',
      '.learning-explorer-controls button{min-height:42px}.learning-explorer-controls .btn--secondary{border:1px solid rgba(127,227,208,.35);background:transparent;color:#bdeee4}.learning-explorer-controls button:disabled{opacity:.45;cursor:not-allowed}',
      '.learning-explorer-layout{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(260px,.9fr);gap:1.2rem;align-items:start}',
      '.learning-explorer-board-panel,.learning-explorer-analysis{min-width:0;padding:1rem;border:1px solid rgba(255,255,255,.08);border-radius:16px;background:rgba(4,10,10,.28)}',
      '.learning-explorer-board{width:100%;max-width:560px;margin:0 auto}',
      '.learning-explorer-board .board-svg{display:block;width:100%;height:auto}',
      '.learning-explorer-caption{margin:.75rem 0 0;color:var(--muted,#a9b5b1);font-size:.78rem;line-height:1.6}',
      '.learning-explorer-summary{min-height:76px;padding:.9rem;border-radius:12px;background:rgba(127,227,208,.08);color:#d9f6ef;line-height:1.65}',
      '.learning-explorer-candidates{display:grid;gap:.55rem;margin-top:.85rem}',
      '.learning-candidate{display:flex;width:100%;align-items:center;justify-content:space-between;gap:.8rem;padding:.75rem .85rem;border:1px solid rgba(255,255,255,.09);border-radius:11px;background:rgba(255,255,255,.025);color:inherit;text-align:left;cursor:pointer}',
      '.learning-candidate:hover,.learning-candidate[aria-pressed="true"]{border-color:rgba(127,227,208,.65);background:rgba(127,227,208,.09)}',
      '.learning-candidate strong{display:block;font-size:.9rem}.learning-candidate small{display:block;margin-top:.2rem;color:var(--muted,#a9b5b1);font-size:.74rem}',
      '.learning-candidate em{flex:none;color:#9de8d9;font-size:.85rem;font-style:normal;font-variant-numeric:tabular-nums}',
      '.learning-explorer-empty,.learning-explorer-footnote{color:var(--muted,#a9b5b1);font-size:.78rem;line-height:1.65}',
      '.learning-candidate-detail{margin-top:.7rem;padding:.85rem;border-left:2px solid #7fe3d0;border-radius:0 10px 10px 0;background:rgba(127,227,208,.06);color:#d8eee8;font-size:.8rem;line-height:1.7}',
      '.learning-candidate-detail strong{color:#9de8d9}',
      '.learning-budget-comparison{margin-top:.85rem;padding:.85rem;border:1px solid rgba(255,255,255,.08);border-radius:12px;background:rgba(255,255,255,.02)}.learning-budget-comparison h4{margin:0 0 .55rem;font-size:.85rem}.learning-budget-comparison table{width:100%;border-collapse:collapse;font-size:.75rem}.learning-budget-comparison th,.learning-budget-comparison td{padding:.5rem .3rem;border-bottom:1px solid rgba(255,255,255,.08);text-align:left}.learning-budget-comparison th{color:#9de8d9;font-weight:600}.learning-budget-comparison td:last-child,.learning-budget-comparison th:last-child{text-align:right}.learning-budget-comparison tr:last-child td{border-bottom:0}',
      '.learning-explorer-footnote{margin:1rem 0 0;padding-top:.8rem;border-top:1px solid rgba(255,255,255,.08)}',
      '@media(max-width:767px){.learning-explorer-heading{display:block}.learning-explorer-tag{display:inline-block;margin-top:.8rem}.learning-explorer-layout{grid-template-columns:1fr}.learning-explorer-controls{align-items:stretch}.learning-explorer-controls label{flex:1;min-width:135px}.learning-explorer-controls select{min-width:0;width:100%}.learning-explorer-controls button{width:100%}.learning-explorer-board-panel,.learning-explorer-analysis{padding:.75rem}}'
    ].join('');
    document.head.appendChild(style);
  }

  const boardHost = document.getElementById('learning-board');
  const caption = document.getElementById('learning-caption');
  const summary = document.getElementById('learning-summary');
  const candidatesHost = document.getElementById('learning-candidates');
  const candidateDetail = document.getElementById('learning-candidate-detail');
  const positionSelect = document.getElementById('learning-position');
  const budgetSelect = document.getElementById('learning-budget');
  const runButton = document.getElementById('learning-run');
  const compareButton = document.getElementById('learning-compare');
  const comparisonHost = document.getElementById('learning-budget-comparison');

  const presets = {
    star: {
      moves: [[2, 2], [6, 6], [2, 6], [6, 2], [4, 4]],
      description: '黑白双方分散占据星位附近，轮到白棋行动。'
    },
    contact: {
      moves: [[3, 3], [3, 4], [4, 3], [4, 4], [5, 3], [5, 4]],
      description: '黑白双方在局部相邻接触，轮到黑棋行动。'
    }
  };

  let position = null;
  let selectedMove = -1;
  let recommendedMove = -1;
  let guessedMove = -1;
  let activeStats = null;
  let requestId = 0;
  let searching = false;

  const makePosition = () => {
    const preset = presets[positionSelect.value] || presets.star;
    let board = new GoBoard(SIZE);
    for (const point of preset.moves) {
      const move = board.idx(point[0], point[1]);
      if (!board.isLegal(move)) throw new Error('预设局面包含非法着法');
      board = board.play(move);
    }
    return board;
  };

  const moveLabel = (index) => {
    const row = Math.floor(index / SIZE);
    const col = index % SIZE;
    // 与 renderBoard 的坐标标注一致：最上方一行为 1，向下递增。
    return COL_LETTERS[col] + (row + 1);
  };

  const drawPosition = () => {
    let heat = null;
    if (activeStats) {
      heat = { max: 0 };
      for (const entry of Object.entries(activeStats.visits || {})) {
        const index = Number(entry[0]);
        if (index < 0) continue;
        heat[index] = Number(entry[1]) || 0;
        heat.max = Math.max(heat.max, heat[index]);
      }
    }
    renderBoard(boardHost, position, {
      interactive: !activeStats && !searching,
      coords: true,
      heat: heat,
      focusMove: selectedMove >= 0 ? selectedMove : guessedMove
    });
  };

  const renderCandidates = () => {
    if (!activeStats) {
      candidatesHost.innerHTML = '<p class="learning-explorer-empty">搜索完成后，这里会列出访问次数最多的候选位置。</p>';
      candidateDetail.textContent = '点击候选位置，查看它获得的搜索资源。';
      return;
    }
    const total = Number(activeStats.total) || 0;
    const ranked = Object.entries(activeStats.visits || {})
      .filter((entry) => Number(entry[0]) >= 0 && Number(entry[1]) > 0)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, 5);
    if (!ranked.length) {
      candidatesHost.innerHTML = '<p class="learning-explorer-empty">本次搜索没有可展示的候选落点。</p>';
      candidateDetail.textContent = '本次搜索没有可供分析的候选落点。';
      return;
    }
    candidatesHost.innerHTML = ranked.map((entry, index) => {
      const move = Number(entry[0]);
      const visits = Number(entry[1]);
      const share = total ? visits / total * 100 : 0;
      const row = Math.floor(move / SIZE) + 1;
      const col = move % SIZE + 1;
      return '<button class="learning-candidate" type="button" data-learning-move="' + move +
        '" aria-pressed="' + (move === selectedMove) + '">' +
        '<span><strong>' + (index + 1) + '. ' + moveLabel(move) + '</strong>' +
        '<small>第 ' + row + ' 行 · 第 ' + col + ' 列 · ' + visits + ' 次访问</small></span>' +
        '<em>' + share.toFixed(1) + '%</em></button>';
    }).join('');
    const selectedVisits = Number(activeStats.visits?.[selectedMove]) || 0;
    const selectedShare = total ? (selectedVisits / total * 100).toFixed(1) : '0.0';
    const role = selectedMove === recommendedMove ? '这是 AI 本次最终推荐的落点。' : '这是一个候选落点，但不是 AI 本次最终推荐。';
    candidateDetail.innerHTML = '<strong>' + moveLabel(selectedMove) + '：' + selectedVisits + ' 次访问，占 ' + selectedShare + '%。</strong><br>' + role + ' 访问占比反映搜索资源分配，不代表胜率。';
  };

  const resetPosition = () => {
    requestId++;
    activeStats = null;
    selectedMove = -1;
    recommendedMove = -1;
    guessedMove = -1;
    position = makePosition();
    drawPosition();
    renderCandidates();
    caption.textContent = presets[positionSelect.value].description + ' 棋盘只读，分析不会改变这个局面。';
    summary.textContent = '先观察棋形，在棋盘上点一个空位，猜猜 AI 会选择哪里。';
    const guessStatus = document.getElementById('learning-guess-status');
    if (guessStatus) guessStatus.textContent = '第 1 步：点击棋盘上的空位，猜猜 AI 会下在哪里。';
    runButton.disabled = searching || guessedMove < 0;
    compareButton.disabled = searching || guessedMove < 0;
    comparisonHost.innerHTML = '<p class="learning-explorer-empty">完成一次预测后，可以比较 200、600、2000 次模拟的结果。</p>';
    runButton.textContent = searching ? '等待上次搜索结束…' : '先在棋盘上猜一手';
  };

  positionSelect.addEventListener('change', resetPosition);
  boardHost.addEventListener('click', (event) => {
    const target = event.target.closest('.hit-target');
    if (!target || activeStats || searching) return;
    const move = Number(target.dataset.i);
    if (!Number.isInteger(move) || !position.isLegal(move)) return;
    guessedMove = move;
    selectedMove = -1;
    drawPosition();
    const guessStatus = document.getElementById('learning-guess-status');
    if (guessStatus) guessStatus.textContent = '你的预测：' + moveLabel(guessedMove) + '。点击「开始分析」，看看 AI 是否也选这里。';
    summary.textContent = '你猜 AI 会下在 ' + moveLabel(guessedMove) + '。现在运行搜索，验证一下。';
    runButton.disabled = false;
    compareButton.disabled = false;
    runButton.textContent = '开始分析';
  });
  candidatesHost.addEventListener('click', (event) => {
    const button = event.target.closest('[data-learning-move]');
    if (!button || !activeStats) return;
    selectedMove = Number(button.dataset.learningMove);
    drawPosition();
    renderCandidates();
  });

  compareButton.addEventListener('click', async () => {
    if (!position || compareButton.disabled || searching || guessedMove < 0) return;
    const myRequest = ++requestId;
    const snapshot = position.copy();
    const budgets = [200, 600, 2000];
    const rows = [];
    searching = true;
    runButton.disabled = true;
    compareButton.disabled = true;
    runButton.textContent = '算力对比中…';
    comparisonHost.innerHTML = '<p class="learning-explorer-empty">正在对同一个局面依次运行三档搜索…</p>';
    summary.textContent = '固定棋盘、预测位置和随机种子，只改变模拟次数。';
    try {
      for (const budget of budgets) {
        const engine = new MCTSEngine(1.5, budget, 20261226);
        const started = performance.now();
        const result = await engine.searchAsync(snapshot.copy());
        if (myRequest !== requestId) return;
        const elapsed = performance.now() - started;
        const stats = result.stats || { visits: {}, total: 0 };
        const move = result.move ? snapshot.idx(result.move[0], result.move[1]) : -1;
        const label = move >= 0 ? moveLabel(move) : 'PASS';
        const visits = Number(stats.visits?.[move]) || 0;
        const total = Number(stats.total) || 0;
        rows.push({ budget, label, visits, share: total ? visits / total * 100 : 0, elapsed, matched: move === guessedMove });
        comparisonHost.innerHTML = '<h4>同一局面 · 三档搜索对比</h4><table><thead><tr><th>模拟次数</th><th>AI 推荐</th><th>预测命中</th><th>推荐点访问占比</th></tr></thead><tbody>' +
          rows.map((row) => '<tr><td>' + row.budget.toLocaleString('zh-CN') + '</td><td>' + row.label + '</td><td>' + (row.matched ? '是' : '否') + '</td><td>' + row.share.toFixed(1) + '%</td></tr>').join('') +
          '</tbody></table><p class="learning-explorer-empty">已完成 ' + rows.length + '/3 档；本次单档耗时约 ' + elapsed.toFixed(0) + ' ms。</p>';
      }
      if (myRequest === requestId) {
        const choices = new Set(rows.map((row) => row.label));
        const matchCount = rows.filter((row) => row.matched).length;
        summary.textContent = '三档搜索完成：推荐落点' + (choices.size === 1 ? '保持一致' : '出现变化') +
          '；你的预测命中 ' + matchCount + '/3 次。模拟次数增加不保证推荐一定改变，也不等于胜率提高。';
        const guessStatus = document.getElementById('learning-guess-status');
        if (guessStatus) guessStatus.textContent = '第 3 步完成：比较三档预算的推荐与访问分布。你可以换一个局面重新实验。';
      }
    } catch (error) {
      if (myRequest === requestId) comparisonHost.innerHTML = '<p class="learning-explorer-empty">对比失败，请稍后重试。</p>';
      console.error('[learning-explorer] 算力对比失败：', error);
    } finally {
      searching = false;
      runButton.disabled = guessedMove < 0;
      compareButton.disabled = guessedMove < 0;
      runButton.textContent = guessedMove < 0 ? '先在棋盘上猜一手' : (activeStats ? '重新分析' : '开始分析');
    }
  });

  runButton.addEventListener('click', async () => {
    if (!position || runButton.disabled || searching || guessedMove < 0) return;
    const myRequest = ++requestId;
    searching = true;
    const snapshot = position.copy();
    const budget = Number(budgetSelect.value);
    runButton.disabled = true;
    compareButton.disabled = true;
    runButton.textContent = '分析中…';
    summary.textContent = '正在运行 ' + budget.toLocaleString('zh-CN') + ' 次模拟，请稍候。';
    candidatesHost.innerHTML = '<p class="learning-explorer-empty">MCTS 正在搜索候选落点…</p>';
    try {
      const engine = new MCTSEngine(1.5, budget, 20261226);
      const started = performance.now();
      const result = await engine.searchAsync(snapshot);
      if (myRequest !== requestId) return;
      const elapsed = performance.now() - started;
      activeStats = result.stats || { visits: {}, total: 0 };
      const bestIndex = result.move ? snapshot.idx(result.move[0], result.move[1]) : -1;
      recommendedMove = bestIndex;
      selectedMove = bestIndex;
      const bestLabel = bestIndex >= 0 ? moveLabel(bestIndex) : 'PASS';
      const guessResult = guessedMove === bestIndex
        ? '你猜中了：AI 的最终推荐与预测相同。'
        : '你的预测是 ' + moveLabel(guessedMove) + '，AI 最终推荐 ' + bestLabel + '。';
      summary.textContent = guessResult + ' 本次完成 ' +
        Number(activeStats.total || 0).toLocaleString('zh-CN') + ' 次模拟，耗时 ' + elapsed.toFixed(0) + ' ms。';
      const guessStatus = document.getElementById('learning-guess-status');
      if (guessStatus) guessStatus.textContent = '第 2 步完成：对照你的预测与 AI 推荐；接着点击候选位置，观察搜索资源分配。';
      drawPosition();
      renderCandidates();
    } catch (error) {
      if (myRequest === requestId) {
        summary.textContent = '分析失败，请稍后重试。';
        candidatesHost.innerHTML = '<p class="learning-explorer-empty">请检查页面控制台中的错误信息。</p>';
      }
      console.error('[learning-explorer] 搜索失败：', error);
    } finally {
      searching = false;
      runButton.disabled = guessedMove < 0;
      compareButton.disabled = guessedMove < 0;
      runButton.textContent = guessedMove < 0
        ? '先在棋盘上猜一手'
        : (myRequest === requestId ? '重新分析' : '开始分析');
    }
  });

  resetPosition();
}

function initLenisScroll() {
  const desktop = window.matchMedia('(min-width: 768px)');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let lenis = null, rafId = 0, disposed = false;
  const stop = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (lenis) { lenis.destroy(); lenis = null; }
  };
  const start = async () => {
    if (!desktop.matches || reduced.matches || lenis || disposed) return;
    try {
      const module = await import('https://cdn.jsdelivr.net/npm/lenis@1.3.32/+esm');
      if (!desktop.matches || reduced.matches || disposed) return;
      const Lenis = module.default || module.Lenis;
      lenis = new Lenis({ duration: 1.05, smoothWheel: true, syncTouch: false });
      const frame = (time) => {
        if (!lenis) return;
        lenis.raf(time);
        rafId = requestAnimationFrame(frame);
      };
      rafId = requestAnimationFrame(frame);
      window.__goResearchLenis = lenis;
    } catch (error) {
      console.warn('[research-site] Lenis unavailable; using native scrolling.', error);
    }
  };
  const refresh = () => { stop(); start(); };
  desktop.addEventListener?.('change', refresh);
  reduced.addEventListener?.('change', refresh);
  start();
  window.addEventListener('pagehide', () => { disposed = true; stop(); }, { once: true });
}

function initHeroPreview() {
  const host = document.getElementById('hero-preview-board');
  const status = document.getElementById('hero-preview-status');
  if (!host || host.dataset.ready) return;
  host.dataset.ready = '1';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let board = new GoBoard(9), count = 0, timer = null, observer = null;
  const pad = 18, gap = 32, edge = pad + 8 * gap;
  let lines = '', stars = '', grain = '';
  for (let n = 0; n < 9; n++) {
    const p = pad + n * gap;
    lines += `<line x1="${pad}" y1="${p}" x2="${edge}" y2="${p}"/><line x1="${p}" y1="${pad}" x2="${p}" y2="${edge}"/>`;
  }
  [2,4,6].forEach(r => [2,4,6].forEach(c => {
    if ((r === 4 && c === 4) || (r !== 4 && c !== 4))
      stars += `<circle class="preview-star" cx="${pad+c*gap}" cy="${pad+r*gap}" r="2.2"/>`;
  }));
  for (let n = 0; n < 9; n++) {
    const y = 28 + n * 29;
    grain += `<path d="M 8 ${y} C 70 ${y-5}, 155 ${y+5}, 284 ${y-2}"/>`;
  }
  host.innerHTML = `<svg viewBox="0 0 292 292" aria-hidden="true">
    <defs>
      <radialGradient id="previewHeatGradient"><stop offset="0%" stop-color="#fff0b7" stop-opacity=".65"/><stop offset="48%" stop-color="#d08a35" stop-opacity=".28"/><stop offset="100%" stop-color="#9a5b20" stop-opacity="0"/></radialGradient>
      <radialGradient id="previewBlackStone" cx="35%" cy="28%"><stop offset="0%" stop-color="#666"/><stop offset="35%" stop-color="#202020"/><stop offset="100%" stop-color="#050505"/></radialGradient>
      <radialGradient id="previewWhiteStone" cx="32%" cy="25%"><stop offset="0%" stop-color="#fff"/><stop offset="65%" stop-color="#f3ead8"/><stop offset="100%" stop-color="#c9bda8"/></radialGradient>
    </defs>
    <rect class="preview-board-bg" x="1" y="1" width="290" height="290" rx="8"/>
    <g class="preview-wood-grain">${grain}</g>
    <g class="preview-grid">${lines}</g>
    <g class="preview-stars">${stars}</g>
    <g class="preview-heat-layer"></g>
    <g class="preview-stones"></g>
  </svg>`;
  const stonesLayer = host.querySelector('.preview-stones');
  const heatLayer = host.querySelector('.preview-heat-layer');
  const moveLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  moveLayer.setAttribute('class', 'preview-move-lines');
  heatLayer.after(moveLayer);
  const render = (animateLast = false) => {
    let stones = '';
    for (let i = 0; i < board.n; i++) {
      const v = board.cells[i];
      if (!v) continue;
      const x = pad + (i % 9) * gap, y = pad + Math.floor(i / 9) * gap;
      const isLast = i === board.lastMove;
      stones += `<circle class="${v === BLACK ? 'preview-black' : 'preview-white'}${animateLast && isLast ? ' preview-new-stone' : ''}" cx="${x}" cy="${y}" r="12"/>`;
      if (isLast) stones += `<circle class="preview-last" cx="${x}" cy="${y}" r="3"/>`;
    }
    stonesLayer.innerHTML = stones;
    if (board.lastMove >= 0) {
      const x = pad + (board.lastMove % 9) * gap, y = pad + Math.floor(board.lastMove / 9) * gap;
      heatLayer.innerHTML = `<circle class="preview-heat" cx="${x}" cy="${y}" r="23"/>`;
      moveLayer.innerHTML = animateLast
        ? `<path class="preview-move-line" d="M ${x-17} ${y} H ${x+17} M ${x} ${y-17} V ${y+17}"/>`
        : '';
    } else { heatLayer.innerHTML = ''; moveLayer.innerHTML = ''; }
    if (status) status.textContent = count ? `合法着法演示 · 第 ${count} 手` : '准备开始';
  };
  const reset = () => { board = new GoBoard(9); count = 0; render(false); };
  const play = () => {
    if (count >= 4) { reset(); return; }
    const moves = board.legalMoves().filter(m => m >= 0);
    if (!moves.length) { reset(); return; }
    const move = moves[Math.floor(Math.random() * moves.length)];
    board = board.play(move); count++; render(true);
  };
  const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
  const start = () => { if (timer === null && !reduced) timer = setInterval(play, 1200); };
  reset();
  if (reduced) {
    host.classList.add('is-revealed');
    if (status) status.textContent = '静态预览 · 已减少动效';
    return;
  }
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(entries => entries.forEach(e => {
      if (e.isIntersecting) { host.classList.add('is-revealed'); start(); }
      else stop();
    }), { threshold: .15 });
    observer.observe(host);
  } else { host.classList.add('is-revealed'); start(); }
  document.addEventListener('visibilitychange', () => document.hidden ? stop() : start());
}


function initMCTSNarrative() {
  const story=document.getElementById('mcts-story');
  if(!story)return;
  const board=story.querySelector('.mcts-story-board');
  const steps=[...story.querySelectorAll('.mcts-story-step')];
  const copy=story.querySelector('.mcts-story-copy');
  const close=story.querySelector('.mcts-story-close');
  const content=[
    ['SEARCH / 01','选：挑一个值得研究的方向','沿搜索树选择当前最值得继续探索的分支。'],
    ['SEARCH / 02','展：落子，推演新局面','扩展叶节点，把新局面加入搜索树。'],
    ['SEARCH / 03','模：快速模拟到终局','从新局面进行模拟，并评估结果。'],
    ['SEARCH / 04','传：胜负结果回传，好的方向下次多看','沿路径更新访问次数与价值统计。']
  ];
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mobile=window.matchMedia('(max-width: 767px)').matches;
  let active=-1, raf=0, liveSummary='等待真实对弈搜索数据…';
  const paint=()=>{
    raf=0;
    const rect=story.getBoundingClientRect();
    const range=Math.max(1,story.offsetHeight-window.innerHeight);
    const progress=Math.max(0,Math.min(1,-rect.top/range));
    const step=progress<.25?0:progress<.5?1:progress<.75?2:progress<1?3:4;
    if(step===active)return;
    active=step;
    board.dataset.step=String(step);
    steps.forEach((el,i)=>el.classList.toggle('is-active',i===step-1));
    if(close)close.classList.toggle('is-visible',step===4);
    if(copy){
      const item=step?content[step-1]:['SEARCH / LIVE','滚动，观察搜索循环','示意动画解释四步流程；真实访问百分比会在第三幕实际对弈后同步到这里。'];
      copy.innerHTML='<span class="story-step-kicker">'+item[0]+'</span><h3>'+item[1]+'</h3><p>'+item[2]+'</p><div class="mcts-story-stats" aria-live="polite">'+liveSummary+'</div>';
    }
  };
  const updateLiveStats=(event)=>{
    const stats=event.detail||{};
    const entries=Object.entries(stats.visits||{})
      .filter(([k,v])=>Number(k)>=0&&v>0)
      .sort((a,b)=>b[1]-a[1]).slice(0,3);
    const circles=board.querySelectorAll('.story-candidates circle');
    const lines=board.querySelectorAll('.story-lines path');
    const point=(key)=>({x:42+(Number(key)%9)*34.5,y:42+Math.floor(Number(key)/9)*34.5});
    entries.forEach(([key],i)=>{
      const p=point(key);
      if(circles[i]){circles[i].setAttribute('cx',p.x);circles[i].setAttribute('cy',p.y);}
      if(lines[i])lines[i].setAttribute('d',`M180 180L${p.x} ${p.y}`);
    });
    circles.forEach((circle,i)=>{if(i>=entries.length)circle.style.opacity='0.12';else circle.style.opacity='1';});
    lines.forEach((line,i)=>{if(i>=entries.length)line.style.opacity='0.12';else line.style.opacity='1';});
    if(entries[0]){
      const p=point(entries[0][0]);
      board.querySelector('.story-heat').setAttribute('cx',p.x);
      board.querySelector('.story-heat').setAttribute('cy',p.y);
      board.querySelector('.story-main-stone').setAttribute('cx',p.x);
      board.querySelector('.story-main-stone').setAttribute('cy',p.y);
    }
    const total=Number(stats.total)||0;
    const branchCount=Object.values(stats.visits||{}).filter(v=>v>0).length;
    const topShare=entries.length&&total?(100*Number(entries[0][1])/total).toFixed(1):'0.0';
    const ranked=entries.map(([k,v],i)=>{
      const p=point(k);
      return `${['①','②','③'][i]} (${Math.floor(Number(k)/9)+1},${(Number(k)%9)+1}) · ${v} 次 / ${(100*v/Math.max(total,1)).toFixed(1)}%`;
    }).join('　');
    liveSummary=entries.length
      ? `本次 ${total} 次模拟 · ${branchCount} 个访问分支 · Top1 占比 ${topShare}%\n${ranked} · 数据来自真实 MCTS 搜索`
      : '暂无有效候选点';
    const panel=copy&&copy.querySelector('.mcts-story-stats');
    if(panel)panel.textContent=liveSummary;
  };
  window.addEventListener('go:mcts-stats',updateLiveStats);
  if(reduced||mobile){
    const io=new IntersectionObserver(entries=>entries.forEach(e=>{if(e.isIntersecting)e.target.classList.add('is-visible');}),{threshold:.15});
    steps.forEach(el=>io.observe(el));
    if(close)io.observe(close);
    board.dataset.step='0';
    return;
  }
  const onScroll=()=>{if(!raf)raf=requestAnimationFrame(paint);};
  window.addEventListener('scroll',onScroll,{passive:true});
  window.addEventListener('resize',onScroll,{passive:true});
  paint();
}
function initPlayFocus(){
  const play=document.getElementById('play');
  if(!play)return;
  const io=new IntersectionObserver(entries=>entries.forEach(e=>play.classList.toggle('is-focused',e.isIntersecting)),{threshold:.28});
  io.observe(play);
}
function initMotionReveals(){
  // Media assets should not delay the first view; all other entrance motion
  // is handled once per chapter by motion.js, never card-by-card.
  document.querySelectorAll('img').forEach((img)=>{
    img.loading='lazy';
    img.decoding='async';
  });
}

document.addEventListener('DOMContentLoaded', () => {
  loadData().then((data) => {
    if (!data) {
      document.documentElement.dataset.experimentData = 'error';
      document.querySelectorAll('[id$="-detail"]').forEach(el => {
        if (el.textContent.includes('等待实验数据')) el.textContent = '数据暂时无法读取，请查看研究附录';
      });
      const note = document.getElementById('note-ladder');
      if (note) note.textContent = '实验数据读取失败；请查看页面末尾的完整实验报告。';
      return;
    }
    try {
      fillResearchOverview(data); fillHeroStats(data); fillThesisCards(data);
      makeCharts(data); fillGameTable(data); fillNeuralResults(data);
      document.documentElement.dataset.experimentData = 'ready';
    } catch (error) {
      document.documentElement.dataset.experimentData = 'partial';
      console.error('[research-site] 实验数据渲染失败：', error);
    }
  }).catch(error => {
    document.documentElement.dataset.experimentData = 'error';
    console.error('[research-site] 实验数据启动失败：', error);
  });
  const safely = (name, fn) => { try { fn(); } catch (error) { console.error('[research-site] '+name+' 初始化失败：', error); } };
  safely('Hero preview', initHeroPreview);
  safely('MCTS diagram', renderMCTSDiagram);
  safely('Learning explorer', initLearningExplorer);
  safely('MCTS narrative', initMCTSNarrative);
  safely('Play focus', initPlayFocus);
  safely('Motion reveals', initMotionReveals);
  safely('Lenis smooth scroll', initLenisScroll);
  safely('Changelog', fillChangelog);
  safely('Game controller', () => new GameController());
});
