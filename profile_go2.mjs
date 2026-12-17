/*
 * profile_go2.mjs —— 精确拆解 rollout 内部开销
 *
 * 上一版 profile 的"legalMoves 占比 1.7%"是错的：
 * 它拿稀疏开局局面的 legalMoves 耗时（0.05ms）去比整局 rollout，
 * 但 rollout 过程中棋盘逐渐填满，legalMoves 会越来越便宜。
 * 这一版在 rollout 内部直接打点。
 */

import { GoBoard, BLACK } from './site/go.js';

console.log('='.repeat(72));
console.log('rollout 内部打点（120 步随机走子）');
console.log('='.repeat(72));

const b = new GoBoard(9);
for (let r = 0; r < 9; r++) {
  for (let c = 0; c < 4; c++) b.cells[r * 9 + c] = BLACK;
  for (let c = 5; c < 9; c++) b.cells[r * 9 + c] = 2;
}
b.toPlay = BLACK;

let tLegal = 0, tPlay = 0, tFilter = 0;
let steps = 0, legalCalls = 0, emptyChecks = 0;

const t0 = performance.now();
let sim = b.copy();
for (let s = 0; s < 120; s++) {
  if (sim.consecutivePasses >= 2) break;

  const ta = performance.now();
  const all = sim.legalMoves();
  const tb = performance.now();
  tLegal += tb - ta;
  legalCalls++;

  const moves = all.filter((m) => m >= 0);
  const tc = performance.now();
  tFilter += tc - tb;

  if (!moves.length) { sim = sim.play(-1); continue; }
  if (moves.length <= 2 && Math.random() < 0.5) { sim = sim.play(-1); continue; }
  sim = sim.play(moves[Math.floor(Math.random() * moves.length)]);
  const td = performance.now();
  tPlay += td - tc;
  steps++;
}
const total = performance.now() - t0;

console.log(`\n  总耗时                    ${total.toFixed(2)} ms  (${steps} 步)`);
console.log(`  ├ legalMoves()             ${tLegal.toFixed(2)} ms  ${((tLegal / total) * 100).toFixed(1)}%`);
console.log(`  ├ filter() 数组过滤        ${tFilter.toFixed(2)} ms  ${((tFilter / total) * 100).toFixed(1)}%`);
console.log(`  └ play() 复制+提子         ${tPlay.toFixed(2)} ms  ${((tPlay / total) * 100).toFixed(1)}%`);

console.log(`\n  平均每步：${(total / steps).toFixed(3)} ms`);
console.log(`  平均每次 legalMoves：${(tLegal / legalCalls).toFixed(3)} ms（开局稀疏时最贵）`);

// 棋盘越下越满，legalMoves 越便宜 —— 验证一下
console.log('\n  legalMoves 随棋盘填充的变化：');
const probe = b.copy();
for (const fill of [0, 20, 40, 60]) {
  // 填掉一部分空点
  const p2 = probe.copy();
  let filled = 0;
  for (let i = 0; i < p2.size * p2.size && filled < fill; i++) {
    if (p2.cells[i] === 0) { p2.cells[i] = BLACK; filled++; }
  }
  const t = performance.now();
  for (let k = 0; k < 200; k++) p2.legalMoves();
  console.log(
    `    已填 ${String(fill).padStart(2)} 点 → legalMoves ${((performance.now() - t) / 200).toFixed(4)} ms`
  );
}

console.log('\n' + '='.repeat(72));
