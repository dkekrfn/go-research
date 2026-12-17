/*
 * bench_go.mjs —— 浏览器端引擎性能基准
 *
 * 目的：定位"下棋有点卡"到底卡在哪。
 * 关注三个环节：
 *   1. legalMoves()  —— 每次落子都要算一遍合法性
 *   2. rollout()     —— 每次模拟走 120 步，每步都要重算合法着法
 *   3. search()      —— N 次模拟 × 一次完整 rollout
 *
 * 用法：node bench_go.mjs
 */

import { GoBoard, MCTSEngine, evaluate, BLACK } from './site/go.js';

function timeIt(label, fn, repeat = 1) {
  const t0 = performance.now();
  let out;
  for (let i = 0; i < repeat; i++) out = fn(i);
  const ms = performance.now() - t0;
  console.log(`  ${label.padEnd(38)} ${(ms / repeat).toFixed(2)} ms`);
  return { ms: ms / repeat, out };
}

console.log('='.repeat(64));
console.log('JS 引擎性能基准');
console.log('='.repeat(64));

// 造一个中盘局面：黑棋占左半边，白棋占右半边
const b = new GoBoard(9);
for (let r = 0; r < 9; r++) {
  for (let c = 0; c < 4; c++) b.cells[r * 9 + c] = BLACK;
  for (let c = 5; c < 9; c++) b.cells[r * 9 + c] = 2;
}
b.toPlay = BLACK;

console.log('\n[1] 单次操作');
timeIt('evaluate(board)', () => evaluate(b), 200);
timeIt('board.legalMoves()', () => b.legalMoves(), 50);
timeIt('board.copy()', () => b.copy(), 200);
timeIt('board.play(一个合法点)', () => {
  const m = b.legalMoves().find((x) => x >= 0);
  return b.play(m);
}, 50);

console.log('\n[2] 走 120 步随机对局（= 一次 rollout 的量级）');
{
  const t0 = performance.now();
  const sim = b.copy();
  let steps = 0;
  for (let s = 0; s < 120; s++) {
    if (sim.consecutivePasses >= 2) break;
    const moves = sim.legalMoves().filter((m) => m >= 0);
    if (!moves.length) break;
    sim.play(moves[Math.floor(Math.random() * moves.length)]);
    steps++;
  }
  const ms = performance.now() - t0;
  console.log(`  ${'120 步随机走子'.padEnd(38)} ${ms.toFixed(2)} ms  (${steps} 步)`);
  console.log(`  ${'→ 每步'.padEnd(38)} ${(ms / steps).toFixed(3)} ms`);
  console.log(`  ${'→ 单次 rollout(120步) 估算'.padEnd(38)} ${ms.toFixed(2)} ms`);
}

console.log('\n[3] MCTS 完整搜索');
for (const sims of [120, 400, 600]) {
  const eng = new MCTSEngine(1.5, sims, 42);
  const t0 = performance.now();
  eng.search(b);
  const ms = performance.now() - t0;
  console.log(
    `  ${('search(' + sims + ' 次模拟)').padEnd(38)} ${ms.toFixed(0)} ms` +
    `  (${(ms / sims).toFixed(2)} ms/模拟)`
  );
}

console.log('\n[4] 网站实际场景估算');
for (const sims of [120, 200]) {
  const eng = new MCTSEngine(1.5, sims, 42);
  const t0 = performance.now();
  eng.search(b);
  const one = performance.now() - t0;
  // analyzeProbs: max(400, sims*4) 次模拟 × 2 个视角
  const probSims = Math.max(400, sims * 4);
  const total = one + probSims * 2 * (one / sims);
  console.log(
    `  滑块=${String(sims).padEnd(4)} 对局 ${(one / 1000).toFixed(2)}s + ` +
    `分析 2×${probSims} 次 ≈ ${(total / 1000).toFixed(2)}s 合计（主线程全阻塞）`
  );
}

console.log('\n' + '='.repeat(64));
