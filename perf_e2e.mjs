/*
 * perf_e2e.mjs —— 端到端实测"下棋卡不卡"
 *
 * 指标
 * ----
 * 1. 主线程最长阻塞时长：AI 搜索期间页面能不能响应点击
 *    （这是"卡"的主观感受来源 —— 界面冻住，点了没反应）
 * 2. AI 落子总耗时
 * 3. 概率分析完成时间
 *
 * 方法：页面里装一个 rAF 心跳计数器，
 * 记录相邻两帧之间的间隔。间隔越长 = 主线程被占越久。
 *
 * 用法：node perf_e2e.mjs [url]
 */

import { chromium } from 'playwright';

const URL = process.argv[2] || 'http://127.0.0.1:8765/index.html';

console.log('='.repeat(70));
console.log('端到端性能实测：下棋到底卡不卡');
console.log('='.repeat(70));

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

await page.goto(URL, { waitUntil: 'networkidle' });

// 装心跳：记录每帧间隔
await page.evaluate(() => {
  window.__frames = [];
  let last = performance.now();
  function tick() {
    const now = performance.now();
    window.__frames.push(now - last);
    last = now;
    window.__raf = requestAnimationFrame(tick);
  }
  window.__raf = requestAnimationFrame(tick);
});

console.log('\n[1] 等待开局 AI 落子…');
await page.waitForFunction(
  () => document.getElementById('board-hint')?.textContent?.includes('点击交叉点'),
  { timeout: 30000 }
);
await page.evaluate(() => { window.__frames = []; });

console.log('[2] 玩家落子，测量响应…');

// 找一个可点的交叉点
const hit = await page.$('.hit-target');
if (!hit) {
  console.log('  ❌ 找不到落子点');
  await browser.close();
  process.exit(1);
}

const t0 = Date.now();
await hit.click();

// 关键：在 AI 搜索期间连点 20 次，统计有多少次立刻生效
// （能立刻响应 = 主线程没被冻结）
await page.evaluate(async () => {
  window.__clicks = 0;
  window.__clickTimes = [];
  const board = document.getElementById('board');
  for (let i = 0; i < 20; i++) {
    const t = performance.now();
    // 模拟用户点击派发
    const target = document.querySelector('.hit-target');
    if (target) {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    window.__clickTimes.push(performance.now() - t);
    await new Promise((r) => setTimeout(r, 30));
  }
});

// 等 AI 落子 + 概率分析完成
await page.waitForFunction(
  () => document.getElementById('info-time')?.textContent !== '—',
  { timeout: 30000 }
);
const aiTime = await page.textContent('#info-time');

// 等推演完成（提示里出现"往后推演"，新版的完成标志）
await page.waitForFunction(
  () => document.getElementById('prob-note')?.textContent?.includes('往后推演'),
  { timeout: 30000 }
);
const total = Date.now() - t0;

const frames = await page.evaluate(() => window.__frames);
const clickTimes = await page.evaluate(() => window.__clickTimes);

const maxFrame = Math.max(...frames);
const avgFrame = frames.reduce((a, b) => a + b, 0) / frames.length;
const over100 = frames.filter((f) => f > 100).length;
const over50 = frames.filter((f) => f > 50).length;

console.log(`\n  AI 搜索耗时（页面显示）：${aiTime}`);
console.log(`  落子到概率分析完成：${total} ms`);
console.log(`\n  主线程帧间隔（共 ${frames.length} 帧）：`);
console.log(`    平均 ${avgFrame.toFixed(1)} ms`);
console.log(`    最大 ${maxFrame.toFixed(1)} ms`);
console.log(`    >50ms 的帧：${over50} 个`);
console.log(`    >100ms 的帧：${over100} 个`);
console.log(`\n  搜索期间点击响应（连续 20 次）：`);
console.log(`    平均 ${(clickTimes.reduce((a, b) => a + b, 0) / clickTimes.length).toFixed(1)} ms`);
console.log(`    最大 ${Math.max(...clickTimes).toFixed(1)} ms`);

const verdict = maxFrame < 100 ? '✅ 不卡：主线程始终有响应' : '❌ 仍卡：存在超过 100ms 的冻结';
console.log(`\n  结论：${verdict}`);

await browser.close();
