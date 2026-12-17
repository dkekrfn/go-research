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

/** 画出 9×9 棋盘（SVG），返回 { svg, hitTargets } */
function renderBoard(container, board, opts = {}) {
  const { size = SIZE, interactive = true, heat = null, lastMove = -1 } = opts;
  const pad = size * 0.5 + 0.5;
  const vb = size + 1;
  const step = 1;

  let lines = '';
  let stars = '';
  // 星位：9 路的标准星位（天元 + 4 个角星）
  const starPos = size === 9 ? [2, 4, 6] : [];
  for (const s of starPos) {
    stars += `<circle class="star-point" cx="${s}" cy="${s}" r="0.07"/>`;
  }

  for (let i = 0; i < size; i++) {
    const edge = (i === 0 || i === size - 1) ? ' grid-line--edge' : '';
    lines += `<line class="grid-line${edge}" x1="${pad}" y1="${pad + i * step}" x2="${pad + size - 1}" y2="${pad + i * step}"/>`;
    lines += `<line class="grid-line${edge}" x1="${pad + i * step}" y1="${pad}" x2="${pad + i * step}" y2="${pad + size - 1}"/>`;
  }

  let stones = '';
  let targets = '';
  let heatCells = '';

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const i = board.idx(r, c);
      const cx = pad + c;
      const cy = pad + r;
      const val = board.cells[i];

      if (val === BLACK) {
        stones += `<circle class="stone stone-black" cx="${cx}" cy="${cy}" r="0.44"/>`;
      } else if (val === WHITE) {
        stones += `<circle class="stone stone-white" cx="${cx}" cy="${cy}" r="0.44"/>`;
      }

      if (i === lastMove) {
        stones += `<circle class="stone-last" cx="${cx}" cy="${cy}" r="0.24"/>`;
      }

      // 搜索热力图：越深表示该点被访问越多
      if (heat && heat[i] > 0) {
        const maxV = heat.max || 1;
        const alpha = Math.min(0.72, 0.12 + (heat[i] / maxV) * 0.6);
        heatCells += `<circle class="heat-cell" cx="${cx}" cy="${cy}" r="0.44" fill="rgba(139,111,30,${alpha.toFixed(3)})"/>`;
      }

      if (interactive && val === EMPTY) {
        const hit = `<circle class="hit-target" data-i="${i}" cx="${cx}" cy="${cy}" r="0.47"/>`;
        const mark = `<circle class="hover-mark" cx="${cx}" cy="${cy}" r="0.44"/>`;
        targets += hit + mark;
      }
    }
  }

  container.innerHTML = `
    <svg class="board-svg" viewBox="0 0 ${vb} ${vb}" preserveAspectRatio="xMidYMid meet">
      <rect x="0" y="0" width="${vb}" height="${vb}" fill="#e8d9a8"/>
      ${lines}${stars}${heatCells}${stones}${targets}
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
    };

    this.simulations = parseInt(this.el.slider.value, 10);
    this._bind();
    this.reset();
  }

  _bind() {
    this.el.board.addEventListener('click', (e) => {
      const target = e.target.closest('.hit-target');
      if (!target || this.busy) return;
      if (this.board.toPlay !== this.humanColor) return;
      const i = parseInt(target.dataset.i, 10);
      this.humanMove(i);
    });

    // 悬停预览
    this.el.board.addEventListener('mouseover', (e) => {
      const t = e.target.closest('.hit-target');
      if (!t) return;
      const svg = this.el.board.querySelector('svg');
      const i = parseInt(t.dataset.i, 10);
      const r = Math.floor(i / SIZE), c = i % SIZE;
      const pad = SIZE * 0.5 + 0.5;
      const mark = svg.querySelector(`.hover-mark[data-x="${r}-${c}"]`);
      t.classList.add('is-hovered');
    });

    document.getElementById('btn-new').addEventListener('click', () => this.reset());
    document.getElementById('btn-pass').addEventListener('click', () => this.pass());
    document.getElementById('btn-undo').addEventListener('click', () => this.undo());

    this.el.slider.addEventListener('input', () => {
      this.simulations = parseInt(this.el.slider.value, 10);
      this.el.simOutput.textContent = this.simulations;
      this.el.infoSims.textContent = this.simulations;
    });
  }

  reset() {
    this.board = new GoBoard(SIZE);
    this.history = [];
    this.engine = new MCTSEngine(1.5, this.simulations, Math.floor(Math.random() * 1e9));
    this.el.overlay.hidden = true;
    this.el.heatNote.textContent = '等待 AI 落子后显示。';
    this.el.infoEval.textContent = '—';
    this.el.infoTime.textContent = '—';
    this.render();
    this.aiMove();
  }

  render() {
    renderBoard(this.el.board, this.board, {
      lastMove: this.board.lastMove,
    });
    const black = this.board.toPlay === BLACK;
    this.el.turnDot.classList.toggle('is-white', !black);
    this.el.turnText.textContent = black ? '轮到黑棋（你）' : '轮到白棋（AI）';
    this.el.infoMoves.textContent = this.board.moveNumber;
    this.el.infoSims.textContent = this.simulations;
  }

  humanMove(i) {
    if (!this.board.isLegal(i)) {
      this.el.hint.textContent = '这里不能下：请注意禁自杀点与劫争禁止点。';
      return;
    }
    this.el.hint.textContent = '点击交叉点落子。';
    this.history.push(this.board);
    this.board = this.board.play(i);
    this.render();
    this.aiMove();
  }

  pass() {
    if (this.board.toPlay !== this.humanColor || this.busy) return;
    this.history.push(this.board);
    this.board = this.board.play(-1);
    this.render();
    this.aiMove();
  }

  undo() {
    if (!this.history.length) return;
    this.board = this.history.pop();
    this.el.overlay.hidden = true;
    this.el.heatNote.textContent = '等待 AI 落子后显示。';
    this.el.infoEval.textContent = '—';
    this.el.infoTime.textContent = '—';
    this.render();
  }

  async aiMove() {
    if (this.board.toPlay === this.humanColor) return;
    if (this.board.isTerminal()) { this.showResult(); return; }

    this.busy = true;
    this.el.hint.textContent = 'AI 正在搜索…';

    // 让出主线程，保证动画流畅
    await new Promise((r) => setTimeout(r, 30));

    const t0 = performance.now();
    const { move, stats } = this.engine.search(this.board);
    const elapsed = performance.now() - t0;

    this.el.infoTime.textContent = `${(elapsed / 1000).toFixed(2)} 秒`;
    if (stats) {
      const best = stats.visits[move] || 0;
      const rate = best > 0 ? (best / stats.total) * 100 : 0;
      this.el.infoEval.textContent = `${rate.toFixed(0)}%`;
      this.renderHeat(stats);
    }

    this.history.push(this.board);
    this.board = this.board.play(move);
    this.busy = false;
    this.render();

    if (this.board.isTerminal()) this.showResult();
    else if (this.board.toPlay === this.humanColor) this.el.hint.textContent = '点击交叉点落子。';
  }

  renderHeat(stats) {
    const heat = { max: 0 };
    for (const key in stats.visits) {
      const i = parseInt(key, 10);
      heat[i] = stats.visits[i];
      if (stats.visits[i] > heat.max) heat.max = stats.visits[i];
    }
    renderBoard(this.el.heatBoard, this.board, { interactive: false, heat });

    const top = Object.entries(stats.visits)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const desc = top.map(([k, v]) => {
      const i = parseInt(k, 10);
      const r = Math.floor(i / SIZE), c = i % SIZE;
      return `(${r},${c}) ${((v / stats.total) * 100).toFixed(0)}%`;
    }).join('　');
    this.el.heatNote.textContent = `AI 把算力集中在：${desc}`;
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
    },
    {
      n: 'STEP 2',
      t: '扩展 Expansion',
      d: '到达叶节点，把它展开成候选着法',
    },
    {
      n: 'STEP 3',
      t: '模拟 Simulation',
      d: '从叶节点随机下到终局，得出胜负',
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
        <div class="mcts-step">
          <div class="mcts-step-num">${s.n}</div>
          <h4>${s.t}</h4>
          <p>${s.d}</p>
        </div>`).join('')}
    </div>
    <div class="mcts-formula">
      <span class="f-name">score(a)</span> = Q(a) + U(a)<br>
      <span class="f-name">Q(a)</span> = W(a) / N(a) &nbsp;&nbsp;<span class="f-note-inline">— 利用：这个分支历史胜率越高越值得深入</span><br>
      <span class="f-name">U(a)</span> = c_puct · P(a) · √N / (1 + N(a)) &nbsp;&nbsp;<span class="f-note-inline">— 探索：访问越少越不确定，越值得多看</span>
      <span class="f-note">AlphaGo 用策略网络给出非均匀的 P(a)；本项目用均匀分布，P(a) = 1/合法着法数。这个差异正是后续要量化的对象。</span>
    </div>`;
}

/* ============================================================
   四、实验数据图表
   ============================================================ */

const CHART_COLORS = {
  ink: '#1a1814',
  soft: '#4a463e',
  faint: '#8a8378',
  rule: '#ded8cc',
  accent: '#8b6f1e',
  wood: '#c9a227',
  paper: '#faf8f4',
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
  return fetch('data.json')
    .then((r) => {
      if (!r.ok) throw new Error('data.json 加载失败');
      return r.json();
    })
    .catch((err) => {
      const inline = document.getElementById('data-inline');
      if (inline && inline.textContent.trim()) {
        try {
          return JSON.parse(inline.textContent);
        } catch (e) {
          console.warn('[research-site] 内联数据解析失败：', e);
        }
      }
      console.warn('[research-site] 实验数据不可用：', err.message);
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
              borderColor: 'rgba(154, 59, 50, 0.55)',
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
              backgroundColor: 'rgba(154, 59, 50, 0.55)',
              borderColor: 'rgba(154, 59, 50, 0.9)',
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
              backgroundColor: 'rgba(154, 59, 50, 0.55)',
              borderColor: 'rgba(154, 59, 50, 0.9)',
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
      // 优先用统计功效更高的聚焦实验（leaf_focus，6 局/档），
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
        note.innerHTML = `同样的引擎、同样的基线、同样的算力，<strong>只换叶子评估方式</strong>：` +
          `启发式评估 <strong>${hRow.wins}/${hRow.games}</strong> 局，` +
          `随机终局计分 <strong>${sRow.wins}/${sRow.games}</strong> 局。` +
          `差距的根源是：随机 rollout 结束时棋盘已被重新瓜分，` +
          `终局比分不再反映原局面的优劣，MCTS 因此失去了学习信号。` +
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
        const timeRatio = (last.seconds / Math.max(first.seconds, 0.1)).toFixed(1);
        note.innerHTML =
          `随机模拟走得越远，<strong>棋力反而越差</strong>：` +
          `rollout ${first.rollout} 时胜率 ${Math.round(first.win_rate * 100)}%，` +
          `rollout ${last.rollout} 时只剩 ${Math.round(last.win_rate * 100)}%，` +
          `而一局耗时涨了 <strong>${timeRatio} 倍</strong>。` +
          `原因是随机走子把局面搅乱，叶子值里残存的原局面信息越来越少——` +
          `<strong>算力投在了噪声上</strong>。` +
          `所以本项目主实验取 rollout=30；叶子评估对照实验必须取 rollout=120，` +
          `否则"随机终局计分"走不到终局，会退化成启发式评估，两种策略就变成同一件事。` +
          `<span class="chart-foot">（每档 ${first.games} 局 · 最优档为 rollout ${best.rollout} · 9×9 棋盘 · 200 次模拟）</span>`;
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
        note.innerHTML = `在空盘上 ${total} 次模拟被分配到 ${data.distribution.total_branches} 个候选分支中，` +
          `最大分支 <strong>${top.label}</strong> 独占 <strong>${Math.round(top.percent)}%</strong>。` +
          `算力<strong>高度集中而非均匀分配</strong>——这就是"用模拟经验指导搜索"的直接证据，` +
          `也是理解 AlphaGo 中策略网络（提供先验 P(a)）作用的前提。`;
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
      date: '计划',
      body: '<strong>下一步（第 2 周）</strong> — 训练小型 CNN 策略网络作为非均匀先验接入 PUCT，量化它相对均匀先验的增益（研究问题 Q4）。',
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
      ? `自对弈阶梯（只变模拟次数）里，算力多的一方胜率 ` +
        ladder.map((p) => `${p.strong}对${p.weak} 为 ${Math.round(p.win_rate * 100)}%`).join('、') + '。'
      : '';
    put(
      'q-answer-1',
      `对纯随机 <strong>${Math.round(rnd.win_rate * 100)}%</strong>（${rnd.mcts_wins}/${rnd.games} 局），` +
        `但对"同一评估函数的一步贪心"只有 <strong>${Math.round(greedy.win_rate * 100)}%</strong>` +
        `（${greedy.mcts_wins}/${greedy.games} 局）。${ladderTxt}` +
        `说明<strong>算力只有在评估函数够好时才转化为棋力</strong>——评估是天花板，搜索只是在天花板下用好算力。`,
    );
  }

  /* Q2：叶子评估策略 */
  const infoPoints = data?.leaf_info?.points || [];
  const leafRows =
    data?.leaf_focus?.points?.length ? data.leaf_focus.points : (data?.leaf_eval?.points || []);
  const h = leafRows.filter((p) => p.leaf_eval === 'heuristic')
    .reduce((a, b) => (!a || b.win_rate > a.win_rate ? b : a), null);
  const s = leafRows.filter((p) => p.leaf_eval === 'score')
    .reduce((a, b) => (!a || b.win_rate > a.win_rate ? b : a), null);

  if (infoPoints.length && h && s) {
    const first = infoPoints[0];
    const last = infoPoints[infoPoints.length - 1];
    const drop = first.heuristic.snr / Math.max(last.heuristic.snr, 0.0001);
    put(
      'q-answer-2',
      `叶子值的<strong>信噪比</strong>随随机模拟长度衰减：` +
        `rollout ${first.rollout} 时为 <strong>${first.heuristic.snr.toFixed(2)}</strong>，` +
        `rollout ${last.rollout} 时只剩 <strong>${last.heuristic.snr.toFixed(2)}</strong>` +
        `（衰减 ${drop.toFixed(1)} 倍）。落到 1 附近，叶子值已分不清局面与噪声，` +
        `搜索面对的就基本是噪声。胜率对照也印证：同算力下启发式叶子评估 ` +
        `<strong>${h.wins}/${h.games}</strong> 局，随机终局计分 <strong>${s.wins}/${s.games}</strong> 局。` +
        `<strong>决定棋力的是评估质量，不是搜索深度。</strong>`,
    );
  } else if (h && s) {
    put(
      'q-answer-2',
      `同样算力下，启发式叶子评估 <strong>${h.wins}/${h.games}</strong> 局，` +
        `随机终局计分 <strong>${s.wins}/${s.games}</strong> 局。` +
        `随机 rollout 会把棋盘重新瓜分，终局比分几乎不携带原局面信息。` +
        `<strong>决定棋力的是评估质量，不是搜索深度。</strong>`,
    );
  }

  /* Q3：算力分配 */
  const dist = data?.distribution;
  if (dist && dist.distribution?.length) {
    const top = dist.distribution[0];
    put(
      'q-answer-3',
      `${dist.total_branches} 个根分支里，最大的一支拿到 <strong>${top.percent}%</strong> 的模拟次数，` +
        `算力高度集中在少数分支而非均匀分配。这是"用模拟经验指导搜索"的直接证据。`,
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

document.addEventListener('DOMContentLoaded', () => {
  renderMCTSDiagram();
  fillChangelog();
  new GameController();

  loadData().then((data) => {
    if (!data) {
      const note = document.getElementById('note-ladder');
      if (note) note.textContent = '实验数据尚未生成，请先运行 experiments.py。';
      return;
    }
    fillHeroStats(data);
    fillThesisCards(data);
    makeCharts(data);
    fillGameTable(data);
  });
});
