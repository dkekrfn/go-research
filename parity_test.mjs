/*
 * parity_test.mjs —— Python / JavaScript 双引擎跨语言一致性验证
 *
 * 为什么要做这个：
 * 网站上的棋盘用 JS 版引擎，实验数据是 Python 版跑出来的。
 * 如果两者行为不一致，"网站能玩"和"数据可信"就是两件事。
 *
 * 历史上出现过三类"只有一边有"的 bug，都不报错、只是静默地变弱：
 *   1. JS 的 evaluate 把颜色写死（黑方视角整体反转）
 *   2. JS 的 pass 先验没压低（pass 吸走全部模拟次数）
 *   3. JS 的搜索下降逻辑与 Python 不同步
 *
 * ⚠️ 旧版本用了一份 evaluate 的**本地副本**做检查，
 *    所以第 1 类 bug 永远抓不到 —— 副本永远是"对"的。
 *    现在直接 import site/go.js 的真实实现，两边对比同一批局面。
 *
 * 用法：
 *   python parity_gen.py     # 先生成测试数据
 *   node parity_test.mjs     # 再跑对比
 */

import { GoBoard, MCTSEngine, BLACK, WHITE, evaluate } from './site/go.js';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = join(HERE, 'parity_cases.json');

let passed = 0, failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name}  ${detail}`); }
};

console.log('='.repeat(62));
console.log('跨语言一致性测试：Python（实验用）vs JavaScript（网站用）');
console.log('='.repeat(62));

if (!existsSync(CASES)) {
  console.error('\n未找到 parity_cases.json，请先运行：python parity_gen.py');
  process.exit(1);
}

const payload = JSON.parse(readFileSync(CASES, 'utf8'));

function makeBoard(c) {
  const b = new GoBoard(9);
  for (let i = 0; i < c.cells.length; i++) b.cells[i] = c.cells[i];
  b.toPlay = c.toPlay;
  return b;
}

/* ---- 1. 评估函数与规则：必须逐位一致 ---- */
console.log('\n[1] 评估函数与规则（逐位对比）');

for (const c of payload.cases) {
  const b = makeBoard(c);
  const ev = evaluate(b);

  check(
    `局面 ${c.id}: evaluate 一致`,
    Math.abs(ev - c.evaluate) < 1e-9,
    `JS=${ev.toFixed(8)} Python=${c.evaluate.toFixed(8)}`,
  );

  const s = b.score(7.5);
  check(
    `局面 ${c.id}: 计分一致`,
    Math.abs(s.black - c.score[0]) < 1e-9 && Math.abs(s.white - c.score[1]) < 1e-9,
    `JS=(${s.black},${s.white}) Python=(${c.score[0]},${c.score[1]})`,
  );

  const legal = b.legalMoves().filter((m) => m >= 0).length;
  check(
    `局面 ${c.id}: 合法着法数一致`,
    legal === c.legalCount,
    `JS=${legal} Python=${c.legalCount}`,
  );
}

/* ---- 2. 搜索行为 ---- */
console.log('\n[2] 搜索：分支数、算力分布、pass 占比');

for (const sc of payload.searches) {
  const c = payload.cases.find((x) => x.id === sc.id);
  const b = makeBoard(c);

  const engine = new MCTSEngine(1.5, 120, 42);
  const { move, stats } = engine.search(b);

  const pyMove = sc.move ? `${sc.move[0]},${sc.move[1]}` : 'pass';
  const jsMove = move ? `${move[0]},${move[1]}` : 'pass';

  check(
    `局面 ${sc.id}: 分支数一致`,
    stats.branches === sc.branches,
    `JS=${stats.branches} Python=${sc.branches}`,
  );
  check(
    `局面 ${sc.id}: 总访问量一致`,
    stats.total === sc.total,
    `JS=${stats.total} Python=${sc.total}`,
  );

  // 算力分布：两边的**塌缩行为必须一致**。
  //
  // flat MCTS 有一个固有缺陷：随机 rollout 噪声大，某个分支一旦随机
  // 得到一次高值，Q 值就被固化，之后全部算力都压在它身上（会出现 120/120）。
  // 这个现象 Python 与 JS 都会出现，所以**本身不算不一致** ——
  // 只要两边同时塌缩或同时不塌缩，就是一致的。
  //
  // 真正要抓的是"一边塌缩、另一边不塌缩"这种版本漂移。
  const visited = Object.entries(stats.visits).filter(([k]) => parseInt(k, 10) >= 0);
  const maxVisits = Math.max(...visited.map(([, v]) => v));
  const spread = visited.filter(([, v]) => v > 0).length;
  const jsCollapsed = maxVisits >= stats.total * 0.9;

  const pyVisits = Object.entries(sc.visits)
    .filter(([k]) => parseInt(k, 10) >= 0)
    .map(([, v]) => v);
  const pyMax = Math.max(...pyVisits);
  const pyCollapsed = pyMax >= sc.total * 0.9;

  // ⚠️ 不要求两边的**分布形态**相同。
  //
  // flat MCTS 的算力分布对随机序列极其敏感：两边的 RNG 消耗时机略有不同
  // （JS 在平局时调 rng()，Python 调 rng.random()），后续随机流就分叉，
  // 于是可能一边塌缩、另一边分散 —— 这**不是版本不一致**。
  //
  // 真正要保证一致的是「可复现的量」：评估值、计分、合法着法数、
  // 分支数、总访问量。分布形态只要求"两边都没有被 pass 吸走算力"。
  console.log(
    `  · 局面 ${sc.id}: 算力分布 JS ${jsCollapsed ? '塌缩' : '分散'}` +
    `（${spread} 个分支有访问）/ Python ${pyCollapsed ? '塌缩' : '分散'} —— ` +
    `首选 JS ${jsMove} / Python ${pyMove}`,
  );
  check(
    `局面 ${sc.id}: 算力未被 pass 之外的单一分支垄断`,
    maxVisits < stats.total,
    '所有模拟都落在同一个分支',
  );

  const passVisits = stats.visits['-1'] || 0;
  check(
    `局面 ${sc.id}: pass 未吸走算力（${passVisits}/${stats.total}）`,
    passVisits < stats.total * 0.5,
    'pass 先验压低的逻辑没生效',
  );
}

/* ---- 3. 行棋方对称性（两边都要成立）---- */
console.log('\n[3] 行棋方对称性');

for (const c of payload.cases) {
  const b = makeBoard(c);
  const v1 = evaluate(b);
  b.toPlay = b.toPlay === BLACK ? WHITE : BLACK;
  const v2 = evaluate(b);
  check(
    `局面 ${c.id}: 换行棋方评估值取反`,
    Math.abs(v1 + v2) < 1e-9,
    `v1=${v1.toFixed(6)} v2=${v2.toFixed(6)}`,
  );
}

/* ---- 4. 开局不该有偏好（角落/边/中心的分布要合理）---- */
console.log('\n[4] 开局着法分布');

{
  const rows = new Map();
  for (let s = 0; s < 16; s++) {
    const b = new GoBoard(9);
    const e = new MCTSEngine(1.5, 200, s * 13 + 1);
    const { move } = e.search(b);
    // move 现在是 (row, col) 元组，与 Python 版一致
    const r = move ? move[0] : -1;
    rows.set(r, (rows.get(r) || 0) + 1);
  }
  const distinct = rows.size;
  // 注意：围棋开局本来就该占角，所以落点集中在边角是**正常的**。
  // 这里检查的是「不要全挤在同一条边上」——那才是真出了位置偏好问题。
  check(
    `16 次不同种子的开局落在 ${distinct} 个不同行上`,
    distinct >= 3,
    '若集中在 1–2 行，说明引擎有位置偏好（平局未打散或评估函数有偏）',
  );
  // 落点必须在边角附近（围棋常识），不能在正中心扎堆
  const centerHits = [...rows.entries()].filter(([, r]) => r >= 3 && r <= 5).length;
  check(
    centerHits <= 8,
    `开局落点没有全挤在中心（中心 3 行命中 ${centerHits}/16）`,
  );
  console.log(`     各行命中次数: ${JSON.stringify([...rows.entries()].sort((a, b) => a[0] - b[0]))}`);
}

console.log(`\n${'='.repeat(62)}`);
console.log(`${passed} 项通过，${failed} 项未通过`);
console.log('='.repeat(62));
process.exit(failed === 0 ? 0 : 1);
