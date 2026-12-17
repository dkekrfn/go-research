/*
 * parity_rollout_test.mjs —— rollout 轨迹跨语言对拍
 *
 * 为什么要有这个测试
 * ------------------
 * 之前的 parity_test.mjs 只覆盖"单步评估"和"合法着法数"，
 * 没覆盖**完整 rollout 轨迹**。结果 Python 端引擎 200 手不终局、
 * JS 端 12 手就终局，两端行为严重分叉，却没有任何测试报警。
 *
 * 怎么对拍
 * --------
 * Python 和 JS 的伪随机数生成器不同，同样的种子不会产生同样的轨迹。
 * 所以做法是：Python 端把**每一步选中的棋盘下标**记录下来，
 * JS 端按同样的下标序列逐手落子，然后比对每步之后的棋盘状态。
 *
 * 这测的是"给定相同的落子序列，两端对规则的实现是否一致" ——
 * 正是之前漏掉的那部分。
 */

import { GoBoard, BLACK, WHITE, EMPTY } from './site/go.js';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = join(HERE, 'parity_rollout_cases.json');

let pass = 0, fail = 0;
const failures = [];

function check(desc, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  ✅ ${desc}`);
  } else {
    fail++;
    failures.push(`${desc}${detail ? ' — ' + detail : ''}`);
    console.log(`  ❌ ${desc}${detail ? ' — ' + detail : ''}`);
  }
}

if (!existsSync(CASES)) {
  console.error('缺少 parity_rollout_cases.json，先跑 python parity_rollout_gen.py');
  process.exit(1);
}

const data = JSON.parse(readFileSync(CASES, 'utf-8'));
console.log('='.repeat(68));
console.log('rollout 轨迹跨语言对拍');
console.log('='.repeat(68));
console.log(`用例 ${data.summary.n_cases} 个，共 ${data.summary.total_steps} 步\n`);

for (const c of data.cases) {
  console.log(`[用例 ${c.id}] ${c.chosen.length} 步`);

  // 从起始局面重建
  // 注意：必须用 let —— 循环里要 b = next 推进棋局。
  // 用 const 会抛 "Assignment to constant variable"（go.js 里踩过同一个坑）。
  let b = new GoBoard(c.size);
  b.cells = new Uint8Array(c.start_cells);
  b.toPlay = c.start_to_play;

  let mismatch = null;
  let step = 0;

  for (const mv of c.chosen) {
    const idx = mv === null ? -1 : mv;
    let next;
    try {
      next = b.play(idx);
    } catch (e) {
      mismatch = `第 ${step} 步 play(${idx}) 抛异常：${e.message}`;
      break;
    }

    const snap = c.trace[step];
    // 逐项比对棋盘状态
    for (let i = 0; i < next.cells.length; i++) {
      if (next.cells[i] !== snap.cells[i]) {
        mismatch = `第 ${step} 步 cell[${i}] 不一致：JS=${next.cells[i]} Python=${snap.cells[i]}`;
        break;
      }
    }
    if (!mismatch) {
      if (next.toPlay !== snap.to_play) {
        mismatch = `第 ${step} 步 to_play 不一致：JS=${next.toPlay} Python=${snap.to_play}`;
      } else if ((next.koPoint ?? -1) !== (snap.ko_point ?? -1)) {
        mismatch = `第 ${step} 步 ko_point 不一致：JS=${next.koPoint} Python=${snap.ko_point}`;
      } else if (next.consecutivePasses !== snap.consecutive_passes) {
        mismatch = `第 ${step} 步 consecutive_passes 不一致：JS=${next.consecutivePasses} Python=${snap.consecutive_passes}`;
      }
    }
    if (mismatch) break;

    b = next;
    step++;
  }

  if (mismatch) {
    check(`用例 ${c.id} 轨迹一致`, false, mismatch);
  } else {
    check(`用例 ${c.id} 轨迹一致（${step} 步全部匹配）`, true);
  }
}

// --- 终局口径一致性 ---
console.log('\n[终局口径]');
{
  // 空点 <= 2 的局面，两端都必须判定为 exhausted
  let ok = true, detail = '';
  for (const c of data.cases) {
    const b = new GoBoard(c.size);
    b.cells = new Uint8Array(c.start_cells);
    const empties = b.cells.reduce((a, v) => a + (v === EMPTY ? 1 : 0), 0);
    const jsExhausted = b.isExhausted();
    const pyExhausted = empties <= 2;
    if (jsExhausted !== pyExhausted) {
      ok = false;
      detail = `用例 ${c.id} 空点=${empties}`;
      break;
    }
  }
  check('isExhausted 与 Python 端 empty<=2 口径一致', ok, detail);
}

console.log('\n' + '='.repeat(68));
console.log(`${pass + fail} 项，${pass} 项通过，${fail} 项未通过`);
if (failures.length) {
  console.log('\n未通过明细：');
  failures.forEach((f) => console.log('  - ' + f));
}
console.log('='.repeat(68));
process.exit(fail > 0 ? 1 : 0);
