import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'msedge', headless: true });

// 场景 1：真正禁用 JS
let ctx = await browser.newContext({ javaScriptEnabled: false });
let page = await ctx.newPage();
await page.goto('http://127.0.0.1:8765/index.html', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(600);
let r = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.q-card, .chart-card, .limit-card')];
  const invisible = cards.filter(c => parseFloat(getComputedStyle(c).opacity) < 0.9);
  return { total: cards.length, invisible: invisible.length, htmlClass: document.documentElement.className };
});
console.log('禁用 JS:', JSON.stringify(r));
await ctx.close();

// 场景 2：GSAP 加载失败（拦截脚本）
ctx = await browser.newContext();
await ctx.route('**/gsap.min.js', route => route.abort());
await ctx.route('**/ScrollTrigger.min.js', route => route.abort());
page = await ctx.newPage();
await page.goto('http://127.0.0.1:8765/index.html', { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
r = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.q-card, .chart-card, .limit-card')];
  const invisible = cards.filter(c => parseFloat(getComputedStyle(c).opacity) < 0.9);
  return { total: cards.length, invisible: invisible.length, htmlClass: document.documentElement.className };
});
console.log('GSAP 加载失败:', JSON.stringify(r));
await ctx.close();

// 场景 3：正常
ctx = await browser.newContext();
page = await ctx.newPage();
await page.goto('http://127.0.0.1:8765/index.html', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
r = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.q-card, .chart-card, .limit-card')];
  const invisible = cards.filter(c => parseFloat(getComputedStyle(c).opacity) < 0.9);
  return { total: cards.length, invisible: invisible.length, htmlClass: document.documentElement.className };
});
console.log('正常:', JSON.stringify(r));
await ctx.close();

await browser.close();
