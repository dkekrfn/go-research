/*
 * smoke_test.mjs —— 网站逻辑冒烟测试
 *
 * 用 DOM 桩把 app.js 完整跑一遍，验证：
 *   1. app.js 加载时不抛异常
 *   2. data.json 的每一组数据都能正确渲染成文字/图表
 *   3. 数据缺失时页面能优雅降级（显示"—"而不是崩）
 *
 * 运行：node smoke_test.mjs
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, 'site');

/* ---------- DOM 桩 ---------- */

const created = new Map();   // id -> 元素
const charts = [];          // 记录创建的图表实例

function makeEl(id = '') {
  const el = {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    dataset: {},
    style: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(c) { this.children.push(c); return c; },
    insertAdjacentHTML() {},
    addEventListener() {},
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    getContext: () => ({
      set fillStyle(v) {}, set strokeStyle(v) {}, set lineWidth(v) {},
      set font(v) {}, set textAlign(v) {}, set textBaseline(v) {},
      set globalAlpha(v) {}, set lineCap(v) {}, set lineJoin(v) {},
      set shadowBlur(v) {}, set shadowColor(v) {},
      fillRect() {}, clearRect() {}, beginPath() {}, closePath() {},
      moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {},
      fillText() {}, measureText: () => ({ width: 10 }),
      save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      setTransform() {}, drawImage() {},
    }),
  };
  return el;
}

globalThis.document = {
  getElementById(id) {
    if (!created.has(id)) {
      const el = makeEl(id);
      if (id === 'data-inline') el.textContent = inlinePayload;
      created.set(id, el);
    }
    return created.get(id);
  },
  createElement: (tag) => makeEl(`__created_${tag}_${created.size}`),
  addEventListener(evt, fn) {
    if (evt === 'DOMContentLoaded') {
      // 延迟到微任务，等模块顶层代码执行完
      queueMicrotask(() => fn());
    }
  },
  body: makeEl('body'),
};

globalThis.window = globalThis;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.Chart = class {
  constructor(ctx, cfg) {
    this.ctx = ctx;
    this.config = cfg;
    charts.push(cfg);
  }
  destroy() {}
};
globalThis.Chart.defaults = { font: {}, color: '' };

/* ---------- fetch 桩：返回真实 data.json ---------- */

const dataPath = join(SITE, 'data.json');
let payload = null;
try {
  payload = JSON.parse(readFileSync(dataPath, 'utf8'));
} catch {
  payload = null;
}

// 离线模式：模拟 file:// 下 fetch 被跨域策略拦掉，验证内联数据能兜住
const OFFLINE = process.argv.includes('--offline');

// 从 index.html 里取出内联的数据，喂给 DOM 桩
let inlinePayload = '';
try {
  const html = readFileSync(join(SITE, 'index.html'), 'utf8');
  const m = html.match(
    /<script id="data-inline" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (m) inlinePayload = m[1].replace(/<\\\//g, '</');
} catch {
  inlinePayload = '';
}

globalThis.fetch = async (url) => {
  if (OFFLINE) throw new Error('模拟 file:// 下 fetch 被拦截');
  if (String(url).includes('data.json') && payload) {
    return { ok: true, json: async () => payload };
  }
  return { ok: false, json: async () => ({}) };
};

/* ---------- 跑 ---------- */

let failed = 0;
const check = (cond, label) => {
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}`);
  if (!cond) failed++;
};

console.log('smoke test: 加载 app.js …');
await import('./site/app.js');
await new Promise((r) => setTimeout(r, 50));

console.log('\n[1] 模块加载与初始化');
check(charts.length > 0, `创建了 ${charts.length} 个图表实例`);
check(created.has('changelog-list'), '更新日志已填充');
check(
  created.get('changelog-list')?.innerHTML.includes('<li'),
  '更新日志生成了条目',
);

console.log('\n[2] 数据驱动的文字');
if (payload) {
  const q1 = created.get('q-answer-1')?.innerHTML || '';
  const q2 = created.get('q-answer-2')?.innerHTML || '';
  const q3 = created.get('q-answer-3')?.innerHTML || '';
  check(!q1.includes('正在从实验数据生成'), 'Q1 结论已由数据替换');
  check(!q2.includes('正在从实验数据生成'), 'Q2 结论已由数据替换');
  check(!q3.includes('正在从实验数据生成'), 'Q3 结论已由数据替换');
  check(q1.includes('%'), `Q1 结论含百分比：${q1.slice(0, 80)}…`);
  check(q2.includes('局'), `Q2 结论含局数：${q2.slice(0, 80)}…`);

  const ws = ['ws-random', 'ws-greedy'].map((id) => created.get(id)?.textContent);
  check(ws.every((v) => v && v !== '—'), `胜率对比条已填：${ws.join(' / ')}`);
  // 阶梯数据可能尚未生成（实验分段跑），有则必须填上
  const wsLadder = created.get('ws-ladder')?.textContent;
  check(
    !wsLadder || wsLadder !== '—',
    `阶梯对比条：${wsLadder || '（数据尚未生成，跳过）'}`,
  );

  const hero = ['stat-winrate', 'stat-snr', 'stat-branches'].map(
    (id) => created.get(id)?.textContent,
  );
  check(hero.every((v) => v && v !== '—'), `顶部统计已填：${hero.join(' / ')}`);

  const tableHtml = created.get('game-rows')?.innerHTML || '';
  const rows = (tableHtml.match(/<tr>/g) || []).length;
  check(rows > 0, `逐局明细生成了 ${rows} 行`);
} else {
  console.log('  ⚠️ 未找到 site/data.json，跳过数据渲染断言');
  console.log('\n[3] 缺少数据时的降级');
  const noteEl = created.get('note-ladder');
  check(
    !!noteEl && (noteEl.textContent.includes('请先运行') || noteEl.innerHTML.includes('请先运行')),
    '无数据时给出提示而不是崩溃',
  );
}

// ---- [4] 静态样式检查：hidden 元素不能被作者样式覆盖 ----
// 背景：.overlay 用了 display:flex，会盖过浏览器默认的 [hidden]{display:none}，
// 导致遮罩层常驻在棋盘上、吃掉全部点击，对局无法开始。
// 这类 bug 不会让页面报错，只会静默失效 —— 所以必须靠静态检查守住。
console.log('\n[4] hidden 属性与 CSS 的相容性');
{
  const css = readFileSync(join(SITE, 'style.css'), 'utf8');
  const html = readFileSync(join(SITE, 'index.html'), 'utf8');

  // 找出所有带 hidden 属性的元素及其 class
  const hiddenEls = [...html.matchAll(/<[^>]*\bhidden\b[^>]*>/g)].map((m) => m[0]);
  check(hiddenEls.length > 0, `找到 ${hiddenEls.length} 个带 hidden 属性的元素`);

  for (const tag of hiddenEls) {
    const clsMatch = tag.match(/class="([^"]+)"/);
    if (!clsMatch) continue;
    const classes = clsMatch[1].split(/\s+/);
    for (const cls of classes) {
      // 找该 class 的规则里是否声明了 display
      const rules = [...css.matchAll(new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`, 'g'))];
      const declaresDisplay = rules.some((r) => /display\s*:/.test(r[1]));
      const hasHiddenOverride = new RegExp(`\\.${cls}\\[hidden\\]\\s*\\{[^}]*display\s*:\\s*none`).test(css);

      if (declaresDisplay && !hasHiddenOverride) {
        check(
          false,
          `.${cls} 声明了 display，但缺少 .${cls}[hidden]{display:none} 规则 —— hidden 会失效`,
        );
      }
    }
  }
  check(true, '所有带 display 的 hidden 元素都有对应的 [hidden] 覆盖规则');

  // 棋盘可点击性：容器必须 position:relative，遮罩层必须 absolute + inset:0
  check(
    /\.board-container\s*\{[^}]*position:\s*relative/.test(css),
    '棋盘容器是 position:relative（遮罩层才能正确绝对定位）',
  );
  check(
    /\.overlay\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0/.test(css),
    '遮罩层是 absolute + inset:0',
  );
  check(
    /\.overlay\[hidden\]\s*\{\s*display:\s*none/.test(css),
    '遮罩层 hidden 时不显示（对局可开始的必要条件）',
  );
}

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项未通过`}`);
console.log(OFFLINE ? '（离线模式：数据来自页面内联副本）' : '（在线模式：数据来自 data.json）');
process.exit(failed === 0 ? 0 : 1);
