import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => { if (m.type()==='error') errs.push(m.text()); });
await page.goto('http://127.0.0.1:8765/index.html', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

console.log('GSAP 加载:', await page.evaluate(() => typeof window.gsap));
console.log('ScrollTrigger 加载:', await page.evaluate(() => typeof window.ScrollTrigger));
console.log('body class:', await page.evaluate(() => document.body.className));
console.log('ScrollTrigger 实例数:', await page.evaluate(() => window.ScrollTrigger?.getAll?.().length ?? 'N/A'));

// 分隔条
console.log('分隔条数量:', await page.locator('.part-divider').count());
console.log('分隔条标题:', await page.locator('.part-title').allTextContents());

// 滚动到第三部分，触发动效
await page.evaluate(() => document.querySelector('#leaf').scrollIntoView());
await page.waitForTimeout(1500);
const qcardOpacity = await page.evaluate(() => {
  const el = document.querySelector('#leaf .q-card') || document.querySelector('#leaf .chart-card');
  return el ? getComputedStyle(el).opacity : 'not-found';
});
console.log('滚动后元素 opacity:', qcardOpacity);

// 导航高亮
const cur = await page.evaluate(() => {
  const a = document.querySelector('.nav-links a.is-current');
  return a ? a.textContent.trim() : '无';
});
console.log('当前导航高亮:', cur);

console.log('错误:', errs.length ? errs : '无');
await browser.close();
