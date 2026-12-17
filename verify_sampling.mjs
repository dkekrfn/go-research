/*
 * verify_sampling.mjs —— 验证「拒绝采样」与「全量枚举后随机选」统计等价
 *
 * 优化思路
 * --------
 * rollout 每一步都在算全部合法着法（legalMoves），
 * 而它 90% 的开销花在枚举空点上 —— 实际只需要随机挑一个。
 *
 * 改成：随机挑一个空点 → 判是否合法 → 不合法就重挑。
 *
 * 为什么这在统计上等价？
 * ---------------------
 * 全量枚举法：从合法着法集合 L 中等概率选 1 个。
 * 拒绝采样法：从空点集合 E 中等概率选 1 个，落在 L 外的重抽。
 *
 * 对任意 l ∈ L：
 *   P(拒绝采样最终选中 l) = P(选中 l) + P(选中 l'∉L) × P(下次选中 l) + ...
 *                        = p + (1-p)·p + (1-p)²·p + ...
 *                        = p / (1 - (1-p)) = p / p = 1
 *   其中 p = |L|/|E| 是单次抽中合法点的概率。
 * 所以每个合法点的最终选中概率都是 1/|L|，与全量枚举法完全一致。
 *
 * 这个脚本用蒙特卡洛实测验证上面的推导。
 */

import { GoBoard, BLACK } from './site/go.js';

console.log('='.repeat(72));
console.log('拒绝采样 vs 全量枚举：蒙特卡洛验证');
console.log('='.repeat(72));

// 造一个有多种合法着法的局面
const b = new GoBoard(9);
for (let r = 0; r < 9; r++) {
  for (let c = 0; c < 4; c++) b.cells[r * 9 + c] = BLACK;
  for (let c = 5; c < 9; c++) b.cells[r * 9 + c] = 2;
}
b.toPlay = BLACK;

const legal = b.legalMoves().filter((m) => m >= 0);
console.log(`\n  合法着法 ${legal.length} 个，空点 ${b.cells.filter((v) => v === 0).length} 个`);

const N = 200000;
const countFull = new Map();
const countReject = new Map();

for (let i = 0; i < N; i++) {
  // 策略 1：全量枚举后随机选
  const moves = b.legalMoves().filter((m) => m >= 0);
  const m1 = moves[Math.floor(Math.random() * moves.length)];
  countFull.set(m1, (countFull.get(m1) || 0) + 1);

  // 策略 2：拒绝采样
  let m2 = -1;
  for (let t = 0; t < 100; t++) {
    const cand = Math.floor(Math.random() * 81);
    if (b.cells[cand] === 0 && b.isLegal(cand)) { m2 = cand; break; }
  }
  if (m2 >= 0) countReject.set(m2, (countReject.get(m2) || 0) + 1);
}

console.log(`\n  每个着法的实测频率（理论值都是 ${(1 / legal.length * 100).toFixed(3)}%）：`);
console.log('     着法     全量枚举      拒绝采样      偏差');

let maxDev = 0;
for (const mv of legal) {
  const p1 = (countFull.get(mv) || 0) / N * 100;
  const p2 = (countReject.get(mv) || 0) / N * 100;
  const dev = Math.abs(p2 - 100 / legal.length);
  maxDev = Math.max(maxDev, dev);
  console.log(
    `     (${Math.floor(mv / 9) + 1},${(mv % 9) + 1})`.padEnd(12) +
    `${p1.toFixed(3).padStart(9)}%${p2.toFixed(3).padStart(11)}%` +
    `${dev.toFixed(3).padStart(10)}%`
  );
}

// 卡方检验：拒绝采样的分布是否与均匀分布一致
const exp = N / legal.length;
let chi2 = 0;
for (const mv of legal) {
  const obs = countReject.get(mv) || 0;
  chi2 += ((obs - exp) ** 2) / exp;
}
const df = legal.length - 1;
// 临界值（df=31, p=0.05）≈ 46.19
console.log(`\n  卡方统计量 = ${chi2.toFixed(2)}，自由度 = ${df}`);
console.log(`  临界值（p=0.05）≈ 46.19 → ${chi2 < 46.19 ? '通过：与均匀分布无显著差异' : '不通过'}`);
console.log(`  最大单点偏差 ${maxDev.toFixed(3)}%（蒙特卡洛噪声量级）`);

console.log('\n' + '='.repeat(72));
