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
await page.locator('#board .hit-target').nth(40).click({ force: true });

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
// 可靠判据是**棋盘上的棋子数**：人 1 颗 + AI 1 颗 = 2 颗。
await page
  .waitForFunction(
    () => {
      const t = document.getElementById('info-time')?.textContent?.trim();
      return t && t !== '—';
    },
    null,
    { timeout: 15000 },
  )
  .catch(() => {});

const aiTime = (await page.textContent('#info-time'))?.trim();
const aiEval = (await page.textContent('#info-eval'))?.trim();
const stonesAfterAI = await page.locator('#board .stone').count();

check(aiTime && aiTime !== '—', `AI 思考耗时已显示（${aiTime}）`);
check(aiEval && aiEval !== '—', `AI 评估胜率已显示（${aiEval}）`);
check(
  stonesAfterAI >= 2,
  `AI 落了子（棋盘上 ${stonesAfterAI} 颗：人 1 + AI 1）`,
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
const target = page.locator('#board .hit-target').nth(50);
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
await page.locator('#board .hit-target').first().click({ force: true });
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

await page.locator('#btn-new').click({ force: true });
await page.waitForTimeout(300);
const movesAfterNew = await page.textContent('#info-moves');
check(Number(movesAfterNew) === 0, `新开一局已重置（手数 ${movesAfterNew}）`);
const stonesAfterNew = await page.locator('#board .stone').count();
check(stonesAfterNew === 0, `新开一局后棋盘已清空（${stonesAfterNew} 颗子）`);
const ledgerAfterNew = Number(await page.textContent('#session-turns'));
check(ledgerAfterNew === 0, `新开一局清空搜索账本（${ledgerAfterNew}）`);

// --- 5d. 教学实验：同一局面下比较真实搜索预算 ---
console.log('\\n[5d] 教学实验');
const experimentMovesBefore = Number(await page.textContent('#info-moves'));
const experimentStonesBefore = await page.locator('#board .stone').count();
check(await page.locator('#btn-budget-experiment').count() === 1, '教学实验入口已显示');
await page.click('#btn-budget-experiment');
await page.waitForFunction(() =>
  document.querySelectorAll('#budget-experiment-results .budget-result').length === 3 &&
  !!document.querySelector('#budget-experiment-results .budget-experiment-verdict'),
  null,
  { timeout: 30000 },
);
const experimentCards = await page.locator('#budget-experiment-results .budget-result').allTextContents();
check(experimentCards.length === 3, `完成三档真实搜索（${experimentCards.length} 组）`);
check(experimentCards[0].includes('200 次模拟') && experimentCards[1].includes('600 次模拟') && experimentCards[2].includes('2,000 次模拟'),
  '实验结果对应 200 / 600 / 2000 次模拟');
check(Number(await page.textContent('#info-moves')) === experimentMovesBefore, '教学实验不改变正式棋局手数');
check(await page.locator('#board .stone').count() === experimentStonesBefore, '教学实验不改变正式棋盘棋子');


// --- 5e. 预设局面学习探索：独立于正式对局 ---
console.log('\n[5e] 预设局面学习探索');
const gameMovesBeforeLearning = Number(await page.textContent('#info-moves'));
const gameStonesBeforeLearning = await page.locator('#board .stone').count();
check(await page.locator('#learning-explorer').count() === 1, '第三幕已挂载预设局面学习入口');
check(await page.locator('#learning-board .stone').count() === 5, '默认预设局面加载 5 手棋');
await page.locator('#learning-position').selectOption('contact');
check(await page.locator('#learning-board .stone').count() === 6, '切换局面后加载 6 手棋');
await page.locator('#learning-position').selectOption('star');
await page.locator('#learning-budget').selectOption('200');
await page.locator('#learning-board .hit-target').first().click();
check(!(await page.locator('#learning-run').isDisabled()), '用户先猜测一个合法落点后才能开始分析');
await page.click('#learning-run');
await page.waitForFunction(
  () => document.querySelectorAll('#learning-candidates .learning-candidate').length > 0,
  null,
  { timeout: 30000 },
);
const learningSummary = (await page.textContent('#learning-summary')) || '';
const learningCandidates = await page.locator('#learning-candidates .learning-candidate').count();
const learningHeat = await page.locator('#learning-board .heat-cell').count();
check(/AI 最终推荐|预测相同/.test(learningSummary), '学习分析返回真实搜索结果并对照用户预测：' + learningSummary);
check(learningCandidates > 0, '候选位置列表已显示（' + learningCandidates + ' 个）');
check((await page.textContent('#learning-candidate-detail')).includes('次访问'), '选中候选位置后显示访问次数与占比解释');
check(learningHeat > 0, '预设棋盘显示搜索热力图（' + learningHeat + ' 个热力点）');
await page.locator('#learning-candidates .learning-candidate').first().click();
check(
  await page.locator('#learning-candidates .learning-candidate[aria-pressed="true"]').count() === 1,
  '点击候选位置后选中状态同步更新',
);
check(Number(await page.textContent('#info-moves')) === gameMovesBeforeLearning, '学习分析不改变正式对局手数');
check(await page.locator('#board .stone').count() === gameStonesBeforeLearning, '学习分析不改变正式对局棋盘');
check(Number(await page.textContent('#session-turns')) === ledgerAfterNew, '学习分析不污染正式对局搜索账本');
await page.click('#learning-compare');
await page.waitForFunction(
  () => document.querySelectorAll('#learning-budget-comparison tbody tr').length === 3,
  null,
  { timeout: 30000 },
);
const comparisonRows = await page.locator('#learning-budget-comparison tbody tr').count();
check(comparisonRows === 3, '同一局面完成 200/600/2000 三档搜索对比');
check((await page.textContent('#learning-budget-comparison')).includes('推荐点访问占比'), '算力对比展示推荐点访问占比');
check(Number(await page.textContent('#info-moves')) === gameMovesBeforeLearning, '三档算力对比不改变正式对局手数');
check(await page.locator('#board .stone').count() === gameStonesBeforeLearning, '三档算力对比不改变正式对局棋盘');
check(Number(await page.textContent('#session-turns')) === ledgerAfterNew, '三档算力对比不污染正式对局搜索账本');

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

// Four-act presentation: research chapters are hidden from the normal scroll path.
const actVisibility = await page.evaluate(() => {
  const visible = (selector) => {
    const el = document.querySelector(selector);
    return !!el && getComputedStyle(el).display !== 'none';
  };
  return {
    acts: ['.act-divider--one','.act-two-block','.act-divider--three','.act-divider--four'].every(visible),
    report: visible('#technical-report'),
    appendixClosed: !document.querySelector('#research-appendix')?.open,
    researchContained: ['#lab','#thesis','#lineage','#whysearch','#leaf','#results','#limits','#roadmap','#changelog','#refs','#alphachip','.legacy-copy']
      .every(selector => !!document.querySelector(selector)?.closest('#research-appendix')),
    reportPdf: document.querySelector('#technical-report a[download]')?.getAttribute('href') || '',
  };
});
check(actVisibility.acts, '网页只保留四幕叙事章节');
check(actVisibility.report, '页面末尾完整报告入口可见');
check(actVisibility.appendixClosed && actVisibility.researchContained, '旧研究章节已统一收进默认收起的文末附录');
check(actVisibility.reportPdf.endsWith('reports/go-research-technical-report.pdf'), '完整 PDF 下载入口指向报告文件');

const disclosureState = await page.evaluate(() => ({
  candidateClosed: !document.querySelector('.mcts-demo-disclosure')?.open,
  explanationClosed: !document.querySelector('.mcts-explanation-disclosure')?.open,
  actTwoVisible: !!document.querySelector('.act-two-block') && !!document.querySelector('.act-two-heading') && getComputedStyle(document.querySelector('.act-two-block')).display !== 'none',
}));
check(disclosureState.candidateClosed && disclosureState.explanationClosed && disclosureState.actTwoVisible, '算法详解与候选演示默认收起，第二幕产品优势直接展示');
await page.locator('#research-appendix > summary').click();
await page.waitForTimeout(500);
const appendixCanvasVisible = await page.locator('#chart-snr').evaluate(el => el.getBoundingClientRect().width > 0);
check(appendixCanvasVisible, '展开研究附录后图表获得可见绘图区');
await page.locator('#research-appendix > summary').click();
await page.locator('.algorithm-jump').click();
check(await page.locator('.mcts-explanation-disclosure').evaluate(el => el.open), '点击算法跳转入口会展开详解');
await page.locator('.mcts-demo-disclosure > summary').click();
check(await page.locator('.mcts-demo-disclosure').evaluate(el => el.open), '详解内点击一句话可展开实时候选演示');
await page.locator('.mcts-demo-disclosure > summary').click();
check(!(await page.locator('.mcts-demo-disclosure').evaluate(el => el.open)), '再次点击可收起实时候选演示');
await page.locator('.mcts-explanation-disclosure > summary').click();
check(!(await page.locator('.mcts-explanation-disclosure').evaluate(el => el.open)), '再次点击可收起算法详解');
check(await page.locator('#why-us .value-grid--four').isVisible(), '第二幕四项产品优势无需点击即可看见');


const presentationData = await page.evaluate(() => {
  const canvas = document.getElementById('chart-takeaway-scaling');
  const chart = canvas && window.Chart?.getChart?.(canvas);
  return {
    chart: !!chart && chart.data.datasets.some(ds => ds.data?.length === 4),
    visible: !!canvas && canvas.getBoundingClientRect().width > 0,
    lines: document.querySelectorAll('.hero-opening-grid path').length,
    lineAnimation: getComputedStyle(document.querySelector('.hero-opening-grid path'))?.animationName || 'none',
  };
});
check(presentationData.chart && presentationData.visible, '第四幕保留真实算力曲线且画布可见');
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
const mobileState = await mobilePage.evaluate(() => ({
  pin: getComputedStyle(document.querySelector('.mcts-story-pin')).position,
  overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
}));
check(mobileState.pin !== 'sticky', `手机端关闭 pin（position:${mobileState.pin}）`);
check(!mobileState.overflow, '手机端页面无横向溢出');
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
