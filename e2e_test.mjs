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

const browser = await chromium.launch({ channel: 'msedge', headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

const pageErrors = [];
const badResponses = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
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
await page.locator('.hit-target').nth(40).click({ force: true });

// 人落子后手数应立刻变成 1。这里不能写死等待时长 —— AI 回应很快，
// 固定 sleep 会把 AI 的手数一起读进来，测不出人机各自的动作。
await page
  .waitForFunction(
    (before) => Number(document.getElementById('info-moves').textContent) > Number(before),
    movesBefore,
    { timeout: 3000 },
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

// --- 4. 回合应交回玩家 ---
console.log('\n[4] 回合控制');
const turnText = (await page.textContent('#turn-text'))?.trim();
check(/轮到黑棋（你）|轮到白棋（你）/.test(turnText), `回合已交回玩家（${turnText}）`);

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

await page.click('#btn-new');
await page.waitForTimeout(300);
const movesAfterNew = await page.textContent('#info-moves');
check(Number(movesAfterNew) === 0, `新开一局已重置（手数 ${movesAfterNew}）`);
const stonesAfterNew = await page.locator('#board .stone').count();
check(stonesAfterNew === 0, `新开一局后棋盘已清空（${stonesAfterNew} 颗子）`);

// --- 6. 无 JS 异常、无 404 ---
console.log('\n[6] 运行时健康');
check(pageErrors.length === 0, `无未捕获 JS 异常${pageErrors.length ? '：' + pageErrors.join(' | ') : ''}`);
check(badResponses.length === 0, `无 4xx/5xx 资源${badResponses.length ? '：' + badResponses.join(' | ') : ''}`);

await browser.close();

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项未通过`}`);
process.exit(failed === 0 ? 0 : 1);
