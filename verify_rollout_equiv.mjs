/*
 * verify_rollout_equiv.mjs —— 验证改后的 rollout 与原版行为等价
 *
 * 改动的风险点
 * ------------
 * 原版 pass 规则：每一步都检查"合法着法数 ≤ 2"，是就 50% 停一手。
 * 改后规则：只在"空点 ≤ 2"时才检查。
 *
 * 两者只有在一种情况下不同：**空点 > 2 但合法着法 ≤ 2**
 * （空点里大部分是禁自杀点）。
 *
 * 这个脚本实测这种情况在真实对局里出现多少次，
 * 以及两种规则下棋局长度、最终比分的分布差异有多大。
 *
 * 用法：node verify_rollout_equiv.mjs
 */

import { GoBoard, MCTSEngine, BLACK } from './site/go.js';

console.log('='.repeat(72));
console.log('rollout 改版等价性实测');
console.log('='.repeat(72));

// ---- 复刻原版 rollout（只用于对照，不改动线上代码）----
function rolloutOriginal(board, rng, maxMoves = 120) {
  let sim = board.copy();
  const startColor = sim.toPlay;
  for (let step = 0; step < maxMoves; step++) {
    if (sim.consecutivePasses >= 2) break;
    const moves = sim.legalMoves().filter((m) => m >= 0);
    if (!moves.length) { sim = sim.play(-1); continue; }
    if (moves.length <= 2 && rng() < 0.5) { sim = sim.play(-1); continue; }
    sim = sim.play(moves[Math.floor(rng() * moves.length)]);
  }
  return sim;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- 统计：空点 > 2 但合法着法 ≤ 2 出现多少次 ----
console.log('\n[1] 「空点 > 2 但合法着法 ≤ 2」在真实对局中的出现频率');
let checked = 0, mismatchCases = 0, mismatchEmpty = [];

{
  const rng = mulberry32(12345);
  for (let g = 0; g < 40; g++) {
    let sim = new GoBoard(9);
    for (let step = 0; step < 120; step++) {
      if (sim.consecutivePasses >= 2) break;
      const all = sim.legalMoves();
      const moves = all.filter((m) => m >= 0);
      const empties = sim.cells.reduce((a, v) => a + (v === 0, 0), 0);
      checked++;
      if (empties > 2 && moves.length <= 2) {
        mismatchCases++;
        mismatchEmpty.push(empties);
      }
      if (!moves.length) { sim = sim.play(-1); continue; }
      if (moves.length <= 2 && rng() < 0.5) { sim = sim.play(-1); continue; }
      sim = sim.play(moves[Math.floor(rng() * moves.length)]);
    }
  }
  console.log(`    检查了 ${checked} 个局面`);
  console.log(`    「空点>2 且 合法着法≤2」出现 ${mismatchCases} 次 (${((mismatchCases / checked) * 100).toFixed(3)}%)`);
  if (mismatchEmpty.length) {
    console.log(`    这些情况下空点数：${[...new Set(mismatchEmpty)].sort((a, b) => a - b).join(', ')}`);
  }
}

// ---- 两种规则下的棋局长度分布 ----
console.log('\n[2] 两种规则下随机对局的步数分布（各 30 局）');
function runGames(original, nGames) {
  const lens = [];
  for (let g = 0; g < nGames; g++) {
    const rng = mulberry32(1000 + g);
    let sim = new GoBoard(9);
    let moves = 0;
    for (let step = 0; step < 300; step++) {
      if (sim.consecutivePasses >= 2) break;
      let mv;
      if (original) {
        const ms = sim.legalMoves().filter((m) => m >= 0);
        if (!ms.length) { sim = sim.play(-1); moves++; continue; }
        if (ms.length <= 2 && rng() < 0.5) { sim = sim.play(-1); moves++; continue; }
        mv = ms[Math.floor(rng() * ms.length)];
      } else {
        mv = -1;
        for (let t = 0; t < 64; t++) {
          const cand = Math.floor(rng() * 81);
          if (sim.cells[cand] === 0 && sim.isLegal(cand)) { mv = cand; break; }
        }
        if (mv < 0) {
          const ms = sim.legalMoves().filter((m) => m >= 0);
          if (!ms.length) { sim = sim.play(-1); moves++; continue; }
          mv = ms[Math.floor(rng() * ms.length)];
        }
        const empties = sim.cells.reduce((a, v) => a + (v === 0 ? 1 : 0), 0);
        if (empties <= 2 && rng() < 0.5) { sim = sim.play(-1); moves++; continue; }
      }
      sim = sim.play(mv);
      moves++;
    }
    lens.push(moves);
  }
  return lens;
}

const lenOld = runGames(true, 30);
const lenNew = runGames(false, 30);
const avg = (a) => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1);
console.log(`    原版（全量枚举 + 原 pass 规则）：平均 ${avg(lenOld)} 步，范围 ${Math.min(...lenOld)}–${Math.max(...lenOld)}`);
console.log(`    改版（拒绝采样 + 新 pass 规则）：平均 ${avg(lenNew)} 步，范围 ${Math.min(...lenNew)}–${Math.max(...lenNew)}`);

console.log('\n' + '='.repeat(72));
