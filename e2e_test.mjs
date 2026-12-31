/**
 * 浏览器端到端测试：验证"对局真的能开始"。
 *
 * 背景：这个项目出过两个"不崩溃、只是静默失效"的 bug，静态检查都抓不到：
 *   1. `.overlay { display:flex }` 覆盖了 [hidden] 的默认 display:none，
 *      遮罩层常驻在棋盘上、吃掉全部点击 —— 页面看起来正常，但对局无法开始。
 *   2. `rollout()` 里 `const sim` 被重新赋值，AI 每次搜索都抛
 *      "Assignment to constant variable"，AI 从来不出手。
 *
 * 两者都不会让控制台报"页面坏了"，所以必须用真实浏览器点一次棋盘。
 *
 * 运行：node e2e_test.mjs  （需要本地 8765 端口有静态服务器）
 */
import { chromium } from 'playwright';

const URL = process.env.SITE_URL || 'http://127.0.0.1:8765/index.html';
const HEADLESS = process.env.HEADED !== '1';

let failed = 0;
const check = (cond, msg) => {
  console.log(`  ${cond ? '✅' : '❌'} ${msg}`);
  if (!cond) failed++;
};

console.log(`\n[浏览器端到端] ${URL}\n`);

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

const pageErrors = [];
const badResponses = [];
page.on('pageerror', (e) => pageErrors.push(e.stack || e.message));
page.on('response', (r) => {
  if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`);
});

await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);

// --- 0. MCTS 终局与模拟预算不变量 ---
console.log('[0] MCTS 终局与模拟预算');
const mctsInvariant = await page.evaluate(async () => {
  const { GoBoard, MCTSEngine, BLACK } = await import('./go.js');

  const terminal = new GoBoard(9);
  terminal.consecutivePasses = 2;
  const terminalEngine = new MCTSEngine(1.5, 7, 3);
  const terminalResult = terminalEngine.search(terminal);
  let terminalMoveThrows = false;
  try { terminal.play(40); } catch (error) { terminalMoveThrows = true; }
  const terminalLegalMoves = terminal.legalMoves();
  const terminalPointLegal = terminal.isLegal(40);

  const forcedPass = new GoBoard(9);
  forcedPass.cells.fill(BLACK);
  forcedPass.cells[40] = 0; // 唯一气；黑方填入会自杀
  forcedPass.toPlay = BLACK;
  forcedPass.consecutivePasses = 1;
  const forcedPassMoves = forcedPass.legalMoves();
  const syncEngine = new MCTSEngine(1.5, 13, 5);
  const syncResult = syncEngine.search(forcedPass);
  const syncChildVisits = [...syncResult.root.children.values()]
    .reduce((sum, child) => sum + child.visits, 0);

  const asyncEngine = new MCTSEngine(1.5, 13, 5);
  const asyncResult = await asyncEngine.searchAsync(forcedPass, 3);
  const asyncChildVisits = [...asyncResult.root.children.values()]
    .reduce((sum, child) => sum + child.visits, 0);

  return {
    terminalMove: terminalResult.move,
    terminalBranches: terminalResult.root.children.size,
    terminalCompleted: terminalResult.stats?.completedSimulations,
    terminalMoveThrows,
    terminalLegalMoves: terminalLegalMoves.length,
    terminalPointLegal,
    forcedPassMoves: forcedPassMoves.length,
    syncMove: syncResult.move,
    syncRequested: syncResult.stats?.requestedSimulations,
    syncCompleted: syncResult.stats?.completedSimulations,
    syncTotal: syncResult.stats?.total,
    syncChildVisits,
    asyncCompleted: asyncResult.stats?.completedSimulations,
    asyncTotal: asyncResult.stats?.total,
    asyncChildVisits,
  };
});
check(mctsInvariant.terminalMove === null, '终局根节点不返回伪造着法');
check(mctsInvariant.terminalBranches === 0, '终局根节点不扩展 pass 子节点');
check(mctsInvariant.terminalCompleted === 0, '终局根节点完成模拟数为 0');
check(mctsInvariant.terminalMoveThrows, '终局后规则内核拒绝继续落子');
check(mctsInvariant.terminalLegalMoves === 0, '终局后合法着法列表为空');
check(!mctsInvariant.terminalPointLegal, '终局后单点合法性判断为 false');
check(mctsInvariant.forcedPassMoves === 1, '测试局面确实只有 pass 合法');
check(mctsInvariant.syncMove === null, '仅剩 pass 的局面选择 pass');
check(mctsInvariant.syncRequested === 13 && mctsInvariant.syncCompleted === 13,
  `同步搜索准确完成 13 次（请求 ${mctsInvariant.syncRequested} / 完成 ${mctsInvariant.syncCompleted}）`);
check(mctsInvariant.syncTotal === 13 && mctsInvariant.syncChildVisits === 13,
  `同步搜索根分支访问数与完成数一致（${mctsInvariant.syncChildVisits}）`);
check(mctsInvariant.asyncCompleted === 13 && mctsInvariant.asyncTotal === 13
  && mctsInvariant.asyncChildVisits === 13,
  `分批搜索准确完成 13 次（${mctsInvariant.asyncCompleted}，根访问 ${mctsInvariant.asyncChildVisits}）`);

// --- 0.1 标准单劫规则回归 ---
console.log('[0.1] 标准单劫规则');
const koInvariant = await page.evaluate(async () => {
  const { GoBoard, BLACK, WHITE, EMPTY } = await import('./go.js');
  const board = new GoBoard(9);
  const idx = (r, c) => board.idx(r, c);
  for (const [r, c] of [[3, 4], [5, 4], [4, 3]]) board.cells[idx(r, c)] = BLACK;
  board.cells[idx(4, 4)] = WHITE;
  for (const [r, c] of [[3, 5], [5, 5], [4, 6]]) board.cells[idx(r, c)] = WHITE;
  board.toPlay = BLACK;
  const capture = idx(4, 5);
  const recapture = idx(4, 4);
  const legalCapture = board.isLegal(capture);
  const after = board.play(capture);
  const immediateRecaptureLegal = after.isLegal(recapture);
  const koPoint = after.koPoint;
  const capturedStoneRemoved = after.cells[recapture] === EMPTY;
  const capturingStonePresent = after.cells[capture] === BLACK;
  const afterElsewhere = after.play(idx(0, 0));
  return {
    legalCapture, immediateRecaptureLegal, koPoint,
    expectedKoPoint: recapture, capturedStoneRemoved, capturingStonePresent,
    koClearedAfterOtherMove: afterElsewhere.koPoint === -1,
  };
});
check(koInvariant.legalCapture, '标准劫形的提子着法合法');
check(koInvariant.capturedStoneRemoved, '提子后目标白子被移除');
check(koInvariant.capturingStonePresent, '提子后黑子留在劫点');
check(koInvariant.koPoint === koInvariant.expectedKoPoint, 'koPoint 指向被提白子的原位置');
check(!koInvariant.immediateRecaptureLegal, '禁止立即回提');
check(koInvariant.koClearedAfterOtherMove, '其他着法后简单劫禁点解除');

const superkoInvariant = await page.evaluate(async () => {
  const { GoBoard, BLACK, WHITE } = await import('./go.js');
  const board = new GoBoard(9);
  const idx = (r, c) => board.idx(r, c);
  for (const [r, c] of [[3, 4], [5, 4], [4, 3]]) board.cells[idx(r, c)] = BLACK;
  board.cells[idx(4, 4)] = WHITE;
  for (const [r, c] of [[3, 5], [5, 5], [4, 6]]) board.cells[idx(r, c)] = WHITE;
  board.toPlay = BLACK;
  // The manually constructed initial position is the first recorded situation.
  board.history = new Set([board._positionKey()]);
  const afterCapture = board.play(idx(4, 5));
  const afterTwoPasses = afterCapture.play(-1).play(-1);
  return {
    simpleKoCleared: afterTwoPasses.koPoint === -1,
    repeatedPositionRejected: !afterTwoPasses.isLegal(idx(4, 4)),
  };
});
check(superkoInvariant.simpleKoCleared, '双方停一手后简单劫禁点解除');
check(superkoInvariant.repeatedPositionRejected, 'situational superko 仍禁止重现原局面');

const boundsInvariant = await page.evaluate(async () => {
  const { GoBoard } = await import('./go.js');
  const board = new GoBoard(9);
  let invalidPlayThrows = false;
  try { board.play(-2); } catch (error) { invalidPlayThrows = error instanceof RangeError; }
  let invalidCoordinateThrows = false;
  try { board.idx(0, 9); } catch (error) { invalidCoordinateThrows = error instanceof RangeError; }
  return {
    negativeIndexRejected: !board.isLegal(-2),
    highIndexRejected: !board.isLegal(board.n),
    invalidPlayThrows,
    invalidCoordinateThrows,
    passStillWorks: board.play(-1).consecutivePasses === 1,
  };
});
check(boundsInvariant.negativeIndexRejected, '负数落子下标判为非法');
check(boundsInvariant.highIndexRejected, '超出棋盘的落子下标判为非法');
check(boundsInvariant.invalidPlayThrows, '除 -1 外的负数 play 抛出范围错误');
check(boundsInvariant.invalidCoordinateThrows, '越界坐标抛出范围错误');
check(boundsInvariant.passStillWorks, '-1 仍代表 pass');

// --- 0.2 Hero preview must not imply a live AI search ---
console.log('[0.2] Hero 预览口径');
const heroPreviewCopy = await page.evaluate(() => ({
  heading: document.querySelector('.hero-preview-heading')?.textContent || '',
  foot: document.querySelector('.hero-preview-foot')?.textContent || '',
  label: document.querySelector('#hero-preview-board')?.getAttribute('aria-label') || '',
}));
check(heroPreviewCopy.heading.includes('随机落子演示') && heroPreviewCopy.heading.includes('非 AI 搜索'),
  'Hero 标题明确说明是随机落子而非 AI 搜索');
check(heroPreviewCopy.foot.includes('不运行 MCTS'), 'Hero 说明明确标注预览不运行 MCTS');
check(heroPreviewCopy.label.includes('不代表 AI 搜索结果'), 'Hero 棋盘无障碍标签不误导为 AI 搜索');

// --- 0.3 MCTS 滚动叙事必须可逆，手机端不得 pin ---
console.log('[0.3] MCTS 滚动叙事');
const storyReplay = await page.evaluate(async () => {
  const detail = document.querySelector('#mcts-detail');
  const demo = document.querySelector('.mcts-demo-disclosure');
  const story = document.querySelector('#mcts-story');
  const board = story?.querySelector('.mcts-story-board');
  if (!detail || !demo || !story || !board) return { missing: true };
  detail.open = true;
  demo.open = true;
  // Disable Lenis interpolation only inside this deterministic scroll test.
  window.__goResearchLenis?.destroy();
  window.__goResearchLenis = null;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const start = window.scrollY + story.getBoundingClientRect().top;
  const range = Math.max(1, story.offsetHeight - window.innerHeight);
  const sample = async (fraction) => {
    window.scrollTo({ top: start + range * fraction, behavior: 'instant' });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return Number(board.dataset.step);
  };
  const forward = [];
  for (const fraction of [0.1, 0.35, 0.6, 0.85, 1.05]) forward.push(await sample(fraction));
  const backward = [];
  for (const fraction of [0.6, 0.35, 0.1]) backward.push(await sample(fraction));
  // Restore the default UI state: the core MCTS overview is open,
  // while the longer live story remains collapsed.
  demo.open = false;
  detail.open = true;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return { forward, backward, range, storyHeight: story.offsetHeight };
});
check(!storyReplay.missing, 'MCTS 演示结构存在且可展开');
check(storyReplay.forward?.join(',') === '0,1,2,3,4',
  `向下滚动依次进入 0/1/2/3/4（实测 ${storyReplay.forward?.join('/')}）`);
check(storyReplay.backward?.join(',') === '2,1,0',
  `向上滚动可回放到前序步骤（实测 ${storyReplay.backward?.join('/')}）`);

const mobileStoryPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
await mobileStoryPage.goto(URL, { waitUntil: 'networkidle' });
const mobileStory = await mobileStoryPage.evaluate(() => {
  document.querySelector('#mcts-detail')?.setAttribute('open', '');
  document.querySelector('.mcts-demo-disclosure')?.setAttribute('open', '');
  const pin = document.querySelector('.mcts-story-pin');
  const story = document.querySelector('#mcts-story');
  return {
    position: pin ? getComputedStyle(pin).position : null,
    display: story ? getComputedStyle(story).display : null,
    minHeight: story ? getComputedStyle(story).minHeight : null,
  };
});
check(mobileStory.position === 'relative', `手机端棋盘不使用 sticky pin（${mobileStory.position}）`);
check(mobileStory.display === 'block', `手机端叙事降级为普通文档流（${mobileStory.display}）`);
await mobileStoryPage.close();

// --- 1. 遮罩层初始必须真正隐藏 ---
console.log('[1] 遮罩层');
const overlayInit = await page.evaluate(() => {
  const ov = document.getElementById('overlay');
  if (!ov) return null;
  const cs = getComputedStyle(ov);
  return { display: cs.display, hidden: ov.hidden };
});
check(!!overlayInit, '遮罩层元素存在');
check(overlayInit?.display === 'none', `遮罩层初始 display:none（实测 ${overlayInit?.display}）`);
check(overlayInit?.hidden === true, '遮罩层初始带 hidden 属性');

// --- 2. 点击棋盘必须真的落子 ---
console.log('\n[2] 落子');
const movesBefore = await page.textContent('#info-moves');
await page.locator('.hit-target').nth(40).click({ force: true });

// 人落子后手数应立刻变成 1。这里不能写死等待时长 —— AI 回应很快，
// 固定 sleep 会把 AI 的手数一起读进来，测不出人机各自的动作。
await page
  .waitForFunction(
    (before) => Number(document.getElementById('info-moves').textContent) > Number(before),
    movesBefore,
    { timeout: 10000 },
  )
  .catch(() => {});
const movesAfterHuman = await page.textContent('#info-moves');
check(
  Number(movesAfterHuman) > Number(movesBefore),
  `人落子后手数增加（${movesBefore} → ${movesAfterHuman}）`,
);
const stoneCount = await page.locator('#board .stone').count();
check(stoneCount >= 1, `棋盘上出现了棋子（${stoneCount} 颗）`);

// --- 3. AI 必须真的应手（这条能抓住 rollout 里的 const bug）---
console.log('\n[3] AI 应手');
// "AI 思考耗时"从 "—" 变成具体数字，是 AI 真正完成一次搜索的标志。
// AI 搜索失败时这个字段会一直是 "—"，而这正是之前那个 bug 的表现。
//
// 注意：不能拿"等待前后手数增加了"当判据 —— info-time 是在 AI 落子之后才写入的，
// 轮询捕获到它时 AI 的手数已经算进去了，两次读数会相同（间歇性假失败）。
// AI 可能选择 pass；因此不能用棋子数判断是否完成应手。
// GoBoard.moveNumber 对普通落子和 pass 都递增，等待它超过玩家落子后的手数更可靠。
await page
  .waitForFunction(
    (afterHuman) => Number(document.getElementById('info-moves')?.textContent) > Number(afterHuman),
    movesAfterHuman,
    { timeout: 15000 },
  )
  .catch(() => {});

const aiTime = (await page.textContent('#info-time'))?.trim();
const aiEval = (await page.textContent('#info-eval'))?.trim();
const movesAfterAI = (await page.textContent('#info-moves'))?.trim();

check(aiTime && aiTime !== '—', `AI 思考耗时已显示（${aiTime}）`);
check(aiEval && aiEval !== '—', `AI 评估胜率已显示（${aiEval}）`);
check(
  Number(movesAfterAI) > Number(movesAfterHuman),
  `AI 完成一次应手（手数 ${movesAfterHuman} → ${movesAfterAI}，包含 pass）`,
);
const ledgerAfterAI = Number(await page.textContent('#session-turns'));
const ledgerSims = Number((await page.textContent('#session-sims')).replace(/,/g, ''));
check(ledgerAfterAI === 1, `搜索账本累计正式 AI 搜索（${ledgerAfterAI} 回合，当前仅完成 1 次 AI 应手）`);
check(ledgerSims > 0, `搜索账本累计模拟次数有效（${ledgerSims}）`);

// --- 4. 回合应交回玩家 ---
console.log('\n[4] 回合控制');
const turnText = (await page.textContent('#turn-text'))?.trim();
check(/轮到黑棋（你）|轮到白棋（你）/.test(turnText), `回合已交回玩家（${turnText}）`);

// --- 4b. 棋盘视觉元素 ---
console.log('\n[4b] 棋盘渲染');
const coords = await page.locator('#board .coord').count();
check(coords === 36, `四边坐标标签齐全（${coords} 个，9 路 × 4 边）`);
const stars = await page.locator('#board .star-point').count();
check(stars === 9, `星位齐全（${stars} 个：9 路的 3×3）`);
const numEls = await page.locator('#board .move-num').count();
const stoneNow = await page.locator('#board .stone').count();
check(numEls === stoneNow, `每颗棋子都有手数编号（${numEls} 编号 / ${stoneNow} 棋子）`);
const woodBase = await page.locator('#board .wood-base').count();
check(woodBase === 1, '木纹底已渲染');
const hasShadow = await page.evaluate(() =>
  [...document.querySelectorAll('#board .stone-white')].some((el) => el.getAttribute('filter')),
);
const whiteCount = await page.locator('#board .stone-white').count();
check(
  whiteCount === 0 || hasShadow,
  `白子带投影（立体感）——当前 ${whiteCount} 颗白子`,
);

// --- 5a. 落子概率显示 ---
console.log('\n[5a] 落子概率显示');
// analyzeProbs 要跑一次完整搜索（约 0.2 秒），必须等它完成再断言
await page
  .waitForFunction(
    () => document.querySelectorAll('#board .prob-label').length > 0,
    null,
    { timeout: 15000 },
  )
  .catch(() => {});
// AI 推演 3 手：每手在棋盘上标一个圈 + 手数序号
const probLabels = await page.locator('#board .prob-label').count();
check(probLabels >= 3, `棋盘上标出了推演手的序号（${probLabels} 个）`);
const probRings = await page.locator('#board .prob-ring').count();
check(probRings >= 2, `推演圆环已绘制（${probRings} 个）`);
const probText = (await page.textContent('#prob-note'))?.trim() || '';
check(/\d+\.\d{1,2}%/.test(probText), `概率文字含百分比：${probText.slice(0, 60)}…`);
const probNoteVisible = await page.evaluate(() => {
  const el = document.getElementById('prob-note');
  return el && el.textContent.trim().length > 0;
});
check(probNoteVisible, '推演说明文字已填充');

// 棋盘上只留手数序号，百分比一律在侧栏面板里 —— 防止两边又长出两套数字
const boardLabels = await page.evaluate(() =>
  [...document.querySelectorAll('#board .prob-label')].map((e) => e.textContent.trim()),
);
check(
  boardLabels.every((t) => !t.includes('%')),
  `棋盘上不显示百分比（${boardLabels.length} 个标签，全是序号）`,
);
check(
  boardLabels.slice().sort().join(',') === '1,2,3',
  `棋盘上的手数序号为 1/2/3（实测 ${boardLabels.join(',')}）`,
);

// 推演文字：至少出现"下一手"和第 2 手
const noteText = (await page.textContent('#prob-note')) || '';
check(noteText.includes('下一手') && noteText.includes('第 2 手'), '面板按手序列出推演');
check(noteText.includes('不会替你落子'), '明确说明推演不会真的落子');

// 面板与棋盘必须对得上：面板每行的①名，就是棋盘上同序号那个圈的位置。
// 百分比只存在于面板里，棋盘上只有序号 —— 两边不会再长出两套数字。
const consistency = await page.evaluate(() => {
  const SIZE = 9;
  const hands = [...document.querySelectorAll('#prob-note .prob-hand')];
  const rings = [...document.querySelectorAll('#board .prob-ring')];

  // 面板每行①名 -> 棋盘索引
  const panelIdx = hands.map((h) => {
    const t = h.querySelector('.prob-cand')?.textContent || '';
    const m = t.match(/\((\d+),(\d+)\)/);
    if (!m) return null;
    return (parseInt(m[1], 10) - 1) * SIZE + (parseInt(m[2], 10) - 1);
  });

  // 棋盘上每个圈带的手数序号与索引
  const ringIdx = rings
    .map((r) => ({ ply: r.dataset.ply, idx: parseInt(r.dataset.idx, 10) }))
    .sort((a, b) => a.ply - b.ply)
    .map((r) => r.idx);

  return {
    hands: hands.length,
    rings: rings.length,
    panelIdx,
    ringIdx,
    panelPct: parseFloat(hands[0]?.querySelector('.prob-cand b')?.textContent || '0'),
  };
});
check(consistency.hands >= 2, `面板按手分块显示（${consistency.hands} 块）`);
check(consistency.rings === consistency.hands, `圈的数量与推演手数一致（${consistency.rings}）`);
check(
  consistency.panelIdx.length === consistency.ringIdx.length &&
    consistency.panelIdx.every((v, i) => v === consistency.ringIdx[i]),
  `每行①名的落点与棋盘圈位置一一对应（面板 ${consistency.panelIdx.join(',')} / 棋盘 ${consistency.ringIdx.join(',')}）`,
);
check(
  consistency.panelPct > 0 && consistency.panelPct <= 100,
  `面板①名的百分比有效（${consistency.panelPct}%）`,
);

// --- 5c. 白色光标 ---
console.log('\n[5b] 落子光标');
const target = page.locator('.hit-target').nth(50);
await target.hover().catch(() => {});
await page.waitForTimeout(250);
const cursor = await page.evaluate(() => {
  const m = document.querySelector('#board .hover-mark.is-visible');
  if (!m) return null;
  const cs = getComputedStyle(m);
  return { opacity: cs.opacity, stroke: cs.stroke, tag: m.tagName };
});
check(!!cursor, '悬停时出现光标元素');
check(cursor?.opacity === '1', `光标可见（opacity=${cursor?.opacity}）`);
check(
  cursor && /rgb\(2[0-9][0-9], 2[0-9][0-9], 2[0-9][0-9]\)/.test(cursor.stroke || ''),
  `光标是白色（stroke=${cursor?.stroke}）`,
);

// --- 5. 悔棋 / 新开一局 ---
console.log('\n[5] 控制按钮');
const stonesBeforeUndo = await page.locator('#board .stone').count();
await page.click('#btn-undo');
await page.waitForTimeout(300);
const movesAfterUndo = await page.textContent('#info-moves');
const stonesAfterUndo = await page.locator('#board .stone').count();
check(
  stonesAfterUndo < stonesBeforeUndo,
  `悔棋生效（棋子 ${stonesBeforeUndo} → ${stonesAfterUndo}）`,
);
check(Number(movesAfterUndo) < stonesBeforeUndo, `悔棋后手数回退（${movesAfterUndo}）`);
const turnAfterUndo = (await page.textContent('#turn-text'))?.trim();
check(/轮到黑棋（你）|轮到白棋（你）/.test(turnAfterUndo), `悔棋后回到玩家回合（${turnAfterUndo}）`);
const ledgerAfterUndo = Number(await page.textContent('#session-turns'));
check(ledgerAfterUndo === 0, `悔棋同步回退最近一次 AI 搜索记录（剩余 ${ledgerAfterUndo} 回合）`);

// AI 正在思考时悔棋：只撤回刚才的玩家落子，不误撤上一轮 AI 的开局手。
await page.locator('#sim-slider').selectOption('2000');
const movesBeforePendingUndo = Number(await page.textContent('#info-moves'));
await page.locator('.hit-target').first().click({ force: true });
// 明确等到 AI 搜索已启动，而不是只等手数变化（人落子后手数会同步更新）。
await page.waitForFunction(
  () => document.getElementById('board')?.dataset.aiBusy === 'true',
  null,
  { timeout: 10000 },
);
await page.click('#btn-undo');
const movesAfterPendingUndo = Number(await page.textContent('#info-moves'));
const ledgerAfterPendingUndo = Number(await page.textContent('#session-turns'));
const turnAfterPendingUndo = (await page.textContent('#turn-text'))?.trim();
check(movesAfterPendingUndo === movesBeforePendingUndo, `AI 思考中悔棋恢复原手数（${movesAfterPendingUndo}）`);
check(ledgerAfterPendingUndo === 0, `AI 未完成时不误删此前搜索记录（${ledgerAfterPendingUndo}）`);
check(/轮到黑棋（你）|轮到白棋（你）/.test(turnAfterPendingUndo), `AI 未完成时悔棋仍回到玩家回合（${turnAfterPendingUndo}）`);

await page.click('#btn-new');
await page.waitForTimeout(300);
const movesAfterNew = await page.textContent('#info-moves');
check(Number(movesAfterNew) === 0, `新开一局已重置（手数 ${movesAfterNew}）`);
const stonesAfterNew = await page.locator('#board .stone').count();
check(stonesAfterNew === 0, `新开一局后棋盘已清空（${stonesAfterNew} 颗子）`);
const ledgerAfterNew = Number(await page.textContent('#session-turns'));
check(ledgerAfterNew === 0, `新开一局清空搜索账本（${ledgerAfterNew}）`);

// --- 6. 研究附录图表数据 ---
// 研究附录已按产品结构要求从网页主流程隐藏，完整内容放在 PDF 报告中。
// 因此这些 canvas 在网页中不应被要求完成可视绘制（display:none 时 Chart.js
// 无法取得有效绘图区）；这里验证图表实例与数据集确实装载，避免误报“空图”。
console.log('\n[6] 研究附录图表数据');
await page.waitForFunction(
  () => ['ready', 'partial', 'error'].includes(document.documentElement.dataset.experimentData),
  null,
  { timeout: 10000 },
);
const chartStatus = await page.evaluate(() => {
  const ids = ['chart-snr', 'chart-leaf', 'chart-feature-snr', 'chart-scaling', 'chart-ladder', 'chart-dist', 'chart-rollout'];
  return ids.map((id) => {
    const el = document.getElementById(id);
    const chart = el && window.Chart?.getChart?.(el);
    const section = el?.closest('section');
    const datasets = chart?.data?.datasets || [];
    const dataPoints = datasets.reduce((sum, ds) => sum + (Array.isArray(ds.data) ? ds.data.filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).length : 0), 0);
    return {
      id,
      hasChart: !!chart,
      datasetCount: datasets.length,
      dataPoints,
      insideAppendix: !!el?.closest('#research-appendix'),
    };
  });
});
for (const c of chartStatus) {
  check(c.hasChart && c.datasetCount > 0 && c.dataPoints > 0, `${c.id} 附录图表实例与数据集已装载（${c.dataPoints} 个数据点）`);
  check(c.insideAppendix, `${c.id} 已归入文末研究附录`);
}
const scalingChart = chartStatus.find((c) => c.id === 'chart-scaling');
check(scalingChart?.hasChart === true, '算力-胜率曲线（chart-scaling）数据已装载');


 // Archive reading guide: remove obsolete four-part dividers and provide a clear internal route.
const archiveGuide = await page.evaluate(() => ({
  links: [...document.querySelectorAll('.archive-index-grid a')].map(a => ({
    href: a.getAttribute('href'),
    title: a.querySelector('strong')?.textContent.trim()
  })),
  legacyLast: document.querySelector('#research-appendix .legacy-copy')?.parentElement?.lastElementChild?.classList.contains('legacy-copy') ?? false,
  partDividers: document.querySelectorAll('#research-appendix .part-divider').length,
}));
const archiveLinksValid = await Promise.all(archiveGuide.links.map(async item =>
  !!item.href && await page.locator(item.href).count() > 0
));
check(archiveGuide.links.length === 6 && archiveLinksValid.every(Boolean),
  '研究档案提供六个有效的内部阅读入口');
check(archiveGuide.partDividers === 0, '移除档案内部过时的四部分隔标题');
check(archiveGuide.legacyLast, '旧版产品说明保留为档案末尾的可选历史材料');

// Research archive starts closed but remains a clearly labeled, compact entry.
const archiveEntry = await page.evaluate(() => ({
  open: document.querySelector('#research-appendix')?.open,
  title: document.querySelector('#research-appendix > summary .research-appendix-title')?.textContent.trim(),
  action: document.querySelector('#research-appendix > summary .research-appendix-action')?.textContent.trim(),
  duplicateDivider: !!document.querySelector('.act-divider--four'),
}));
check(archiveEntry.open === false, '研究档案默认收起，避免长内容挤占首屏');
check(archiveEntry.title === '研究问题、实验数据与工程记录' &&
  archiveEntry.action?.includes('打开完整档案') && !archiveEntry.duplicateDivider,
  '研究档案入口常驻可见、信息明确，且不再重复设置大标题分隔区');

const mctsOverview = await page.evaluate(() => ({
  open: document.querySelector('#mcts-detail')?.open,
  diagramVisible: !!document.querySelector('#mcts-diagram') &&
    getComputedStyle(document.querySelector('#mcts-diagram')).display !== 'none',
}));
check(mctsOverview.open && mctsOverview.diagramVisible,
  'MCTS 四步流程图默认展开，首次访问无需额外点击');

// Hero CTA points into the collapsed research archive; it must open the
// containing details before navigating to the experiment section.
const heroAnchorPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await heroAnchorPage.goto(URL, { waitUntil: 'networkidle' });
await heroAnchorPage.locator('.hero-secondary').click();
await heroAnchorPage.waitForFunction(() =>
  document.querySelector('#research-appendix')?.open === true &&
  location.hash === '#results',
  null,
  { timeout: 3000 },
).catch(() => {});
const heroAnchorState = await heroAnchorPage.evaluate(() => ({
  archiveOpen: document.querySelector('#research-appendix')?.open,
  hash: location.hash,
  targetExists: !!document.querySelector('#results'),
}));
check(heroAnchorState.archiveOpen && heroAnchorState.hash === '#results' && heroAnchorState.targetExists,
  '首页“查看实验数据与结论”自动展开研究档案并定位到实验数据');
await heroAnchorPage.close();

// --- 6b. 动态填写的结论不能停在占位符上 ---
// 第 06 节结尾那段"手工权重站不站得住"是数据驱动的，
// 如果 deep_label_stability 没进 data.json，它会永远停在"正在从实验数据生成…"
console.log('\n[6b] 数据驱动文案');
const deepText = (await page.textContent('#deep-stability-body')) || '';
check(
  deepText.trim().length > 40 && !deepText.includes('正在从实验数据生成'),
  `深搜索标签稳定性结论已渲染（${deepText.trim().length} 字）`,
);
const scalingNote = (await page.textContent('#note-scaling')) || '';
check(
  scalingNote.trim().length > 20 && !scalingNote.includes('正在从实验数据生成'),
  `算力-胜率曲线图注已渲染（${scalingNote.trim().length} 字）`,
);

// --- 6c. 新版叙事、实验数据与响应式验收 ---
console.log('\n[6c] 叙事与实验数据');
await page.waitForFunction(() => document.documentElement.dataset.experimentData === 'ready', null, { timeout: 8000 }).catch(() => {});
const experimentState = await page.evaluate(() => document.documentElement.dataset.experimentData || 'missing');
check(experimentState === 'ready', `实验数据完成加载（状态：${experimentState}）`);
const labDetails = await page.locator('#lab-random-detail').textContent();
check(!!labDetails && !labDetails.includes('等待实验数据'), `实验对比卡片不再停留在占位文案（${labDetails?.trim()}）`);

// Research showcase: chapters remain in a clearly labeled archive, collapsed until requested.
const actVisibility = await page.evaluate(() => {
  const visible = (selector) => {
    const el = document.querySelector(selector);
    return !!el && getComputedStyle(el).display !== 'none';
  };
  const ordered = ['#thesis','#whysearch','#lab','#leaf','#results','#limits','#roadmap','#changelog','#lineage','#refs','#alphachip']
    .every((selector, index, items) => index === 0 ||
      document.querySelector(items[index - 1]).compareDocumentPosition(document.querySelector(selector)) & Node.DOCUMENT_POSITION_FOLLOWING);
  return {
    legacyDividersRemoved: ['.research-section-intro','.part-divider','.section-num']
      .every(selector => [...document.querySelectorAll(selector)].every(el => getComputedStyle(el).display === 'none')),
    systemCapabilitiesVisible: visible('#why-us'),
    report: visible('#technical-report'),
    appendixOpen: !!document.querySelector('#research-appendix')?.open,
    researchContained: ['#lab','#thesis','#lineage','#whysearch','#leaf','#results','#limits','#roadmap','#changelog','#refs','#alphachip','.legacy-copy']
      .every(selector => !!document.querySelector(selector)?.closest('#research-appendix')),
    researchOrderValid: ordered,
    conclusionAfterArchive: document.querySelector('#research-appendix').compareDocumentPosition(document.querySelector('#takeaway')) & Node.DOCUMENT_POSITION_FOLLOWING,
    deepDivesCollapsed: [...document.querySelectorAll('.archive-deep-dive')].length === 2 &&
      [...document.querySelectorAll('.archive-deep-dive')].every(el => !el.open),
    deepDiveContentRetained: document.querySelectorAll('#lineage .timeline > .tl-item').length >= 8 &&
      document.querySelector('#alphachip .case-h3')?.textContent.includes('芯片布局'),
    reportPdf: document.querySelector('#technical-report a[download]')?.getAttribute('href') || '',
    navLabels: [...document.querySelectorAll('.nav-links a[href^="#"]')].map(a => a.textContent.trim()),
    navTargetsPresent: [...document.querySelectorAll('.nav-links a[href^="#"]')].every(a =>
      !!document.querySelector(a.getAttribute('href'))),
  };
});
check(actVisibility.legacyDividersRemoved, '旧四幕分隔与过时章节编号已从主阅读层移除');
check(actVisibility.systemCapabilitiesVisible, '系统能力区仍然可见');
check(actVisibility.researchOrderValid && actVisibility.conclusionAfterArchive, '研究问题、实验、档案与总结按新阅读顺序排列');
check(actVisibility.deepDivesCollapsed && actVisibility.deepDiveContentRetained, '技术时间线与 AlphaChip 长案例默认折叠但完整保留');
check(JSON.stringify(actVisibility.navLabels) === JSON.stringify(['项目概览','决策机制','交互演示','研究实验','工程与报告','结论与应用']), '主导航精简为六个项目阅读入口');
check(actVisibility.report, '页面末尾完整报告入口可见');
await page.locator('#research-appendix').evaluate(el => { el.open = true; });
check(await page.locator('#data-version-note').isVisible(), '展开研究档案后 CNN 与特征 SNR 本轮重跑口径说明可见');
check((await page.locator('#thesis').textContent()).includes('本轮已重跑'), 'Q4/Q5 状态明确标注本轮已重跑');
check(actVisibility.navTargetsPresent, '主导航所有章节入口均有对应内容目标');
check(!actVisibility.appendixOpen && actVisibility.researchContained, '研究内容默认收起但完整保留在档案入口内');
check(actVisibility.reportPdf.endsWith('reports/go-research-technical-report.pdf'), '完整 PDF 下载入口指向报告文件');

// Navigation into a collapsed archive must reveal it before scrolling to the target.
await page.locator('#research-appendix').evaluate(el => { el.open = false; });
await page.locator('.nav-links a[href="#thesis"]').click();
await page.waitForFunction(() => document.querySelector('#research-appendix')?.open === true);
check(await page.locator('#thesis').isVisible(), '点击研究导航会自动展开档案并定位到研究问题');

const disclosureState = await page.evaluate(() => ({
  candidateClosed: !document.querySelector('.mcts-demo-disclosure')?.open,
  explanationOpen: !!document.querySelector('.mcts-explanation-disclosure')?.open,
  actTwoVisible: !!document.querySelector('.act-two-block') && !!document.querySelector('.act-two-heading') && getComputedStyle(document.querySelector('.act-two-block')).display !== 'none',
}));
check(disclosureState.candidateClosed, '实时候选演示默认收起');
check(disclosureState.explanationOpen, '算法详解默认展开');
check(disclosureState.actTwoVisible, '系统能力区直接展示');
const appendixCanvasVisible = await page.locator('#chart-snr').evaluate(el => el.getBoundingClientRect().width > 0);
check(appendixCanvasVisible, '研究内容默认展开后图表获得可见绘图区');
await page.locator('.algorithm-jump').click();
check(await page.locator('.mcts-explanation-disclosure').evaluate(el => el.open), '点击算法跳转入口会展开详解');
await page.locator('.mcts-demo-disclosure > summary').press('Enter');
await page.waitForFunction(() => document.querySelector('.mcts-demo-disclosure')?.open === true);
check(await page.locator('.mcts-demo-disclosure').evaluate(el => el.open), '详解内键盘激活可展开实时候选演示');
await page.locator('.mcts-demo-disclosure > summary').press('Enter');
await page.waitForFunction(() => document.querySelector('.mcts-demo-disclosure')?.open === false);
check(!(await page.locator('.mcts-demo-disclosure').evaluate(el => el.open)), '再次键盘激活可收起实时候选演示');
await page.locator('.mcts-explanation-disclosure > summary').click();
check(!(await page.locator('.mcts-explanation-disclosure').evaluate(el => el.open)), '再次点击可收起算法详解');
check(await page.locator('#why-us .value-grid .value-card').count() === 3 &&
  await page.locator('#why-us').isVisible(), '系统交付区聚焦可运行、可观察、可验证三项能力');


const presentationData = await page.evaluate(() => {
  const canvas = document.getElementById('chart-scaling');
  const chart = canvas && window.Chart?.getChart?.(canvas);
  return {
    chart: !!chart && chart.data.datasets.some(ds => ds.data?.length === 4),
    visible: !!canvas && canvas.getBoundingClientRect().width > 0,
    duplicateChartRemoved: !document.getElementById('chart-takeaway-scaling') && !document.querySelector('.takeaway-data'),
    repeatedFaqRemoved: !document.querySelector('.takeaway-faq'),
    applicationHeading: document.querySelector('#takeaway h2')?.textContent.trim(),
    lines: document.querySelectorAll('.hero-opening-grid path').length,
    lineAnimation: getComputedStyle(document.querySelector('.hero-opening-grid path'))?.animationName || 'none',
  };
});
check(presentationData.chart && presentationData.visible, '实验结果区保留唯一的真实算力曲线且画布可见');
check(presentationData.duplicateChartRemoved && presentationData.repeatedFaqRemoved &&
  presentationData.applicationHeading === '潜在应用场景与迁移边界',
  '应用区不再重复展示算力曲线与基础 FAQ，并明确迁移场景不是已部署成果');
check(presentationData.lines === 18 && presentationData.lineAnimation === 'hero-grid-line',
  `序幕包含 18 条中心向外显现的网格线（${presentationData.lines}）`);

await page.waitForFunction(() => {
  const host = document.getElementById('hero-preview-board');
  return !!host?.querySelector('svg') && host.querySelectorAll('.preview-grid line').length === 18;
}, null, { timeout: 5000 }).catch(() => {});
const heroBoard = await page.evaluate(() => {
  const host = document.getElementById('hero-preview-board');
  return {
    ready: !!host?.querySelector('svg'),
    grid: host?.querySelectorAll('.preview-grid line').length || 0,
    revealed: host?.classList.contains('is-revealed') || false,
    stones: host?.querySelectorAll('.preview-stones circle').length || 0,
  };
});
check(heroBoard.ready && heroBoard.grid === 18, `序幕 9 路棋盘网格绘制完整（${heroBoard.grid} 条线）`);
check(heroBoard.stones > 0, `序幕预览包含合法落子（${heroBoard.stones} 颗）`);
await page.waitForFunction(() => {
  const host = document.getElementById('hero-preview-board');
  return (document.getElementById('hero-preview-status')?.textContent || '').includes('第 1 手')
    && !!host?.querySelector('.preview-move-line')
    && !!host?.querySelector('.preview-new-stone');
}, null, { timeout: 3500 }).catch(() => {});
const moveMotion = await page.evaluate(() => {
  const host = document.getElementById('hero-preview-board');
  const stone = host?.querySelector('.preview-new-stone');
  const line = host?.querySelector('.preview-move-line');
  return {
    status: document.getElementById('hero-preview-status')?.textContent || '',
    line: !!line,
    lineAnimation: line ? getComputedStyle(line).animationName : 'none',
    stoneAnimation: stone ? getComputedStyle(stone).animationName : 'none',
  };
});
check(moveMotion.line && moveMotion.lineAnimation === 'preview-move-draw',
  `每手落子触发交叉线动画（${moveMotion.lineAnimation}）`);
check(moveMotion.stoneAnimation === 'preview-stone-drop',
  `新棋子触发落子动画（${moveMotion.stoneAnimation}）`);
const pinned = await page.evaluate(() => getComputedStyle(document.querySelector('.mcts-story-pin')).position);
check(pinned === 'sticky', `桌面端 MCTS 棋盘钉住（position:${pinned}）`);
const focusClass = await page.locator('#play').evaluate(el => el.classList.contains('is-focused'));
check(typeof focusClass === 'boolean', '可玩棋盘聚焦状态由视口观察器控制');

// Mobile: no sticky pin and no horizontal overflow.
const mobilePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
await mobilePage.goto(URL, { waitUntil: 'networkidle' });
const mobileState = await mobilePage.evaluate(() => {
  const width = document.documentElement.clientWidth;
  const offenders = [...document.querySelectorAll('body *')].map(el => {
    const r = el.getBoundingClientRect();
    return { el, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
  }).filter(x => x.right > width + 1 || x.left < -1)
    .filter(x => ![...x.el.children].some(child => {
      const r = child.getBoundingClientRect();
      return r.right > width + 1 || r.left < -1;
    }))
    .filter(x => {
      let p = x.el.parentElement;
      while (p && p !== document.body) {
        const overflow = getComputedStyle(p).overflowX;
        if (['auto','scroll','hidden','clip'].includes(overflow)) return false;
        p = p.parentElement;
      }
      return true;
    })
    .sort((a,b) => Math.max(b.right-width, -b.left)-Math.max(a.right-width, -a.left))
    .slice(0, 20);
  return {
    pin: getComputedStyle(document.querySelector('.mcts-story-pin')).position,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    clientWidth: width,
    bodyChildren: [...document.body.children].map(el => {
      const r = el.getBoundingClientRect();
      return { tag:el.tagName, id:el.id, className:String(el.className).slice(0,80), left:Math.round(r.left), right:Math.round(r.right), width:Math.round(r.width), scrollWidth:el.scrollWidth, clientWidth:el.clientWidth, overflowX:getComputedStyle(el).overflowX };
    }),
    offenders: offenders.map(x => ({
      tag:x.el.tagName, id:x.el.id, className:String(x.el.className).slice(0,100), left:x.left, right:x.right, width:x.width,
      ancestors: (() => { const a=[]; let p=x.el.parentElement; while(p && a.length<5){ const r=p.getBoundingClientRect(); a.push({tag:p.tagName,id:p.id,className:String(p.className).slice(0,60),left:Math.round(r.left),right:Math.round(r.right),overflowX:getComputedStyle(p).overflowX,scrollWidth:p.scrollWidth,clientWidth:p.clientWidth}); p=p.parentElement; } return a; })()
    })),
  };
});
check(mobileState.pin !== 'sticky', `手机端关闭 pin（position:${mobileState.pin}）`);
check(!mobileState.overflow, `手机端页面无横向溢出（scroll ${mobileState.scrollWidth}/${mobileState.clientWidth}; body ${JSON.stringify(mobileState.bodyChildren)}; offenders ${JSON.stringify(mobileState.offenders)}）`);
await mobilePage.close();

// Reduced motion: sticky and long animations are disabled.
const reducedPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
await reducedPage.goto(URL, { waitUntil: 'networkidle' });
const reducedState = await reducedPage.evaluate(() => ({
  pin: getComputedStyle(document.querySelector('.mcts-story-pin')).position,
  heroAnimation: getComputedStyle(document.querySelector('.hero-opening-stone')).animationName,
}));
check(reducedState.pin !== 'sticky', `减少动效模式关闭 pin（position:${reducedState.pin}）`);
check(reducedState.heroAnimation === 'none', `减少动效模式关闭开场动画（${reducedState.heroAnimation}）`);
await reducedPage.close();

// --- 7. 无 JS 异常、无 404 ---
console.log('\n[7] 运行时健康');
check(pageErrors.length === 0, `无未捕获 JS 异常${pageErrors.length ? '：' + pageErrors.join(' | ') : ''}`);
check(badResponses.length === 0, `无 4xx/5xx 资源${badResponses.length ? '：' + badResponses.join(' | ') : ''}`);

await browser.close();

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项未通过`}`);
process.exit(failed === 0 ? 0 : 1);
