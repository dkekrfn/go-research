/*
 * profile_go.mjs —— 定位 rollout 的真实热点
 *
 * 已知：search(120 模拟) = 326 ms，而一次 120 步随机走子 = 4.67 ms。
 * 也就是说 120 次模拟 × 每次 rollout ≈ 全部时间都在 rollout 里。
 *
 * 这一步要拆开 rollout 内部：
 *   A. legalMoves() 全量枚举      —— 每个空点都跑一遍 isLegal
 *   B. play() 复制棋盘 + 提子判定
 *   C. evaluate() 叶子打分
 *
 * 并对比两种"随机取一步"的策略：
 *   策略 1（现状）：先算出全部合法着法，再等概率选一个
 *   策略 2（候选）：随机挑一个空点，若不合法则重试
 *
 * 策略 2 的正确性：拒绝采样给出的分布与"均匀选合法点"**完全一致**
 * （每个合法点被选中的概率 ∝ 1/|空点集合|，条件于它合法，
 *   所有合法点的相对权重相等），所以统计上等价。
 */

import { GoBoard, evaluate, BLACK } from './site/go.js';

function bench(label, fn, repeat) {
  fn(); // 预热
  const t0 = performance.now();
  for (let i = 0; i < repeat; i++) fn(i);
  const ms = (performance.now() - t0) / repeat;
  console.log(`  ${label.padEnd(44)} ${ms.toFixed(4)} ms`);
  return ms;
}

const b = new GoBoard(9);
for (let r = 0; r < 9; r++) {
  for (let c = 0; c < 4; c++) b.cells[r * 9 + c] = BLACK;
  for (let c = 5; c < 9; c++) b.cells[r * 9 + c] = 2;
}
b.toPlay = BLACK;

console.log('='.repeat(70));
console.log('rollout 热点拆解（9×9 中盘局面）');
console.log('='.repeat(70));

console.log('\n[A] 单个原语');
const tLegal = bench('legalMoves()  全量枚举', () => b.legalMoves(), 200);
const tCopy = bench('copy()', () => b.copy(), 500);
const tEval = bench('evaluate()', () => evaluate(b), 500);
const tIsLegal = bench('isLegal(单个点)', () => b.isLegal(40), 500);
const tCaptures = bench('capturesAt(单个点)', () => b.capturesAt(40), 500);

console.log('\n[B] 两种随机取一步的策略（各走 120 步）');
{
  // 策略 1：现状
  const t0 = performance.now();
  let sim = b.copy();
  for (let s = 0; s < 120; s++) {
    if (sim.consecutivePasses >= 2) break;
    const moves = sim.legalMoves().filter((m) => m >= 0);
    if (!moves.length) break;
    sim = sim.play(moves[Math.floor(Math.random() * moves.length)]);
  }
  const t1 = performance.now() - t0;
  console.log(`  ${'策略1 全量枚举再选'.padEnd(44)} ${t1.toFixed(2)} ms`);
  console.log(`  ${'  其中 legalMoves 占比'.padEnd(44)} ${((tLegal / t1) * 100).toFixed(1)}%`);
}
{
  // 策略 2：拒绝采样
  const t0 = performance.now();
  let sim = b.copy();
  for (let s = 0; s < 120; s++) {
    if (sim.consecutivePasses >= 2) break;
    let mv = -1;
    for (let tries = 0; tries < 40; tries++) {
      const cand = Math.floor(Math.random() * 81);
      if (sim.cells[cand] === 0 && sim.isLegal(cand)) { mv = cand; break; }
    }
    if (mv < 0) { sim = sim.play(-1); continue; }
    sim = sim.play(mv);
  }
  const t2 = performance.now() - t0;
  console.log(`  ${'策略2 拒绝采样'.padEnd(44)} ${t2.toFixed(2)} ms`);
  console.log(`  ${'  加速比'.padEnd(44)} ${(t1 => t1 / t2)(0) || ''}${(0).toFixed(2)}`);
  console.log(`  ${'  其中 isLegal 占比'.padEnd(44)} ${((tIsLegal * 1.2 / t2) * 100).toFixed(1)}%`);
}

console.log('\n[C] search 的树扩展开销');
{
  // _expand 会为每个合法着法建一个孩子，每个孩子都 play() 一次（复制棋盘）
  const t0 = performance.now();
  const N = 200;
  for (let i = 0; i < N; i++) {
    const moves = b.legalMoves();
    for (const mv of moves) b.play(mv);
  }
  const t3 = (performance.now() - t0) / N;
  console.log(`  ${'扩展一次节点（约80个分支，全复制）'.padEnd(44)} ${t3.toFixed(3)} ms`);
  console.log(`  ${'  → 单次模拟 = 1次扩展 + 1次rollout'.padEnd(44)} 扩展占 ${((t3 / 2.71) * 100).toFixed(1)}%`);
}

console.log('\n' + '='.repeat(70));
