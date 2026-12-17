/*
 * ui_audit.mjs —— 视觉审查：找出真正影响阅读的问题
 *
 * 不靠感觉改样式。先把页面截下来，逐屏看，
 * 再用数据找出客观问题（溢出、重叠、对比度、字号过小）。
 */

import { chromium } from 'playwright';
import { mkdirSync } from 'fs';

const URL = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const OUT = 'shots';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'msedge', headless: true });

// ---------- 桌面 ----------
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);

// 全页截图
await page.screenshot({ path: `${OUT}/full_desktop.png`, fullPage: true });

// 分段截图（首屏 + 每个 part-divider 之后）
const parts = await page.locator('.part-divider').count();
console.log(`part-divider: ${parts} 个`);
for (let i = 0; i < parts; i++) {
  const el = page.locator('.part-divider').nth(i);
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/part_${i + 1}.png` });
}

// 首屏
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/hero.png` });

// ---------- 客观检查 ----------
console.log('\n=== 客观检查 ===');

// 1. 横向溢出
const overflow = await page.evaluate(() => {
  const docW = document.documentElement.clientWidth;
  const bad = [];
  document.querySelectorAll('*').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (r.right > docW + 2 || r.left < -2)) {
      bad.push({
        tag: el.tagName.toLowerCase(),
        cls: (el.className || '').toString().slice(0, 40),
        left: Math.round(r.left),
        right: Math.round(r.right),
      });
    }
  });
  return { docW, bad: bad.slice(0, 10) };
});
console.log(`视口宽 ${overflow.docW}px，横向溢出元素 ${overflow.bad.length} 个`);
overflow.bad.forEach((b) => console.log(`  ${b.tag}.${b.cls} left=${b.left} right=${b.right}`));

// 2. 正文行宽（中文阅读舒适区 30-45 字）
const lineWidths = await page.evaluate(() => {
  const out = [];
  document.querySelectorAll('.section-lede, .case-p, .explain-card p, .section-inner > p').forEach((el) => {
    const fs = parseFloat(getComputedStyle(el).fontSize);
    const w = el.getBoundingClientRect().width;
    if (w > 0) out.push({ cls: el.className.slice(0, 30), width: Math.round(w), fontSize: fs, chars: Math.round(w / fs) });
  });
  return out;
});
console.log('\n正文块宽度（字符数，舒适区 30-45）：');
const seen = new Set();
lineWidths.forEach((l) => {
  const key = l.cls + l.width;
  if (seen.has(key)) return;
  seen.add(key);
  const flag = l.chars > 60 ? ' ⚠️过宽' : l.chars < 20 ? ' ⚠️过窄' : '';
  console.log(`  ${l.cls.padEnd(28)} ${String(l.width).padStart(4)}px ≈ ${l.chars} 字${flag}`);
});

// 3. 正文字号
const fontSizes = await page.evaluate(() => {
  const m = {};
  document.querySelectorAll('p, li, td, th').forEach((el) => {
    const fs = getComputedStyle(el).fontSize;
    m[fs] = (m[fs] || 0) + 1;
  });
  return m;
});
console.log('\n字号分布：');
Object.entries(fontSizes).sort((a, b) => parseFloat(a[0]) - parseFloat(b[0]))
  .forEach(([fs, n]) => console.log(`  ${fs.padStart(7)} × ${n}`));

// 4. 导航项与锚点是否都存在
const navCheck = await page.evaluate(() => {
  const bad = [];
  document.querySelectorAll('.nav-links a').forEach((a) => {
    const id = a.getAttribute('href')?.replace('#', '');
    if (id && !document.getElementById(id)) bad.push(a.textContent + ' -> #' + id);
  });
  return bad;
});
console.log('\n导航死链：', navCheck.length ? navCheck : '无');

// 5. 对比度检查（正文 vs 背景）
const contrast = await page.evaluate(() => {
  function lum(rgb) {
    const [r, g, b] = rgb.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function parse(c) {
    const m = c.match(/\d+(\.\d+)?/g);
    return m ? m.slice(0, 3).map(Number) : null;
  }
  function bgOf(el) {
    let n = el;
    while (n && n !== document.documentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      const p = parse(bg);
      if (p && !/rgba\(.*,\s*0\)/.test(bg)) return p;
      n = n.parentElement;
    }
    return [255, 255, 255];
  }
  const out = [];
  const targets = document.querySelectorAll('.section-lede, .case-p, .explain-card p, .part-desc, li');
  targets.forEach((el) => {
    const fg = parse(getComputedStyle(el).color);
    const bg = bgOf(el);
    if (!fg || !bg) return;
    const l1 = lum(fg), l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const fs = parseFloat(getComputedStyle(el).fontSize);
    const need = fs >= 18.66 ? 3 : 4.5;
    if (ratio < need) {
      out.push({ cls: el.className.slice(0, 30), ratio: ratio.toFixed(2), need, fs });
    }
  });
  return out.slice(0, 10);
});
console.log('\n对比度不足（WCAG AA）：', contrast.length ? '' : '无');
contrast.forEach((c) => console.log(`  ${c.cls.padEnd(28)} ${c.ratio}:1 (需 ${c.need}:1, ${c.fs}px)`));

// ---------- 移动端 ----------
const mobile = await browser.newPage({ viewport: { width: 375, height: 812 } });
await mobile.goto(URL, { waitUntil: 'networkidle' });
await mobile.waitForTimeout(1500);
await mobile.screenshot({ path: `${OUT}/mobile_hero.png` });
await mobile.screenshot({ path: `${OUT}/mobile_full.png`, fullPage: true });

const mOverflow = await mobile.evaluate(() => {
  const docW = document.documentElement.clientWidth;
  const bad = [];
  document.querySelectorAll('*').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.right > docW + 2) {
      bad.push({ tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 40), right: Math.round(r.right) });
    }
  });
  return { docW, bad: bad.slice(0, 8) };
});
console.log(`\n移动端 375px：溢出元素 ${mOverflow.bad.length} 个`);
mOverflow.bad.forEach((b) => console.log(`  ${b.tag}.${b.cls} right=${b.right}`));

await browser.close();
console.log('\n截图已保存到 shots/');
