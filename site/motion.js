/*
 * motion.js —— 滚动驱动的动效系统
 *
 * 设计原则（参考「让上一屏的主体自然过渡到下一屏，并保持整体运动节奏一致」）：
 *
 * 1. **章节转场有统一节奏**：所有 section 的进入动效共享同一套
 *    时长与缓动曲线（power2.out / 0.7s），所以整站的运动语汇一致。
 *    不同的是"位移方向"和"变形方式"，让每一屏有自己的性格。
 *
 * 2. **每个元素有自己的入场方式**：
 *    - 卡片类：从下方托起 + 轻微缩放（像被拿起）
 *    - 时间线：从左侧划入 + 节点依次点亮（像时间轴被拉开）
 *    - 数字/统计：从 0 计数到目标值（数据感）
 *    - 图表：从底部"生长"出来
 *    - 文字块：淡入 + 上移（最克制的一种）
 *
 * 3. **滚动驱动**：用 ScrollTrigger 的 scrub 做视差，
 *    让背景元素与前景元素以不同速度移动，产生深度感。
 *
 * 4. **尊重用户的偏好**：prefers-reduced-motion 下全部关闭。
 *    这是无障碍的基本要求，不能省。
 */

(function () {
  'use strict';

  const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MOBILE = window.matchMedia('(max-width: 767px)').matches;

  // ---- 统一的节奏常量：整站所有动效共享这套参数 ----
  const RHYTHM = {
    fast: 0.45,      // 小元素（标签、图标）
    base: 0.7,       // 常规卡片
    slow: 1.0,       // 大块内容（图表、章节主体）
    stagger: 0.08,   // 同组元素依次入场的间隔
  };

  // 统一缓动：开头快、尾巴稳，符合"自然过渡"的物理直觉
  const EASE = 'power2.out';

  let gsap, ScrollTrigger;

  function init() {
    gsap = window.gsap;
    ScrollTrigger = window.ScrollTrigger;
    if (!gsap || !ScrollTrigger) {
      console.warn('[motion] GSAP 未加载，动效已跳过');
      return;
    }
    gsap.registerPlugin(ScrollTrigger);

    if (REDUCED || MOBILE) {
      document.documentElement.classList.add('no-motion');
      const reveal = document.querySelectorAll('.section-head,.section-lede,.q-card,.chart-card,.takeaway-grid>div');
      const io = new IntersectionObserver(entries => entries.forEach(entry => {
        if (entry.isIntersecting) { entry.target.classList.add('motion-fade-in'); io.unobserve(entry.target); }
      }), { threshold: 0.12 });
      reveal.forEach(el => io.observe(el));
      console.info('[motion] reduced/mobile: simple once-only fades; pin and parallax disabled');
      return;
    }

    // Lenis 与 GSAP 共用同一帧时钟，避免双重平滑滚动。
    if (window.Lenis) {
      const lenis = new window.Lenis({ duration: 1.05, smoothWheel: true, anchors: { offset: -72 } });
      window.__goResearchLenis = lenis;
      lenis.on('scroll', ScrollTrigger.update);
      gsap.ticker.add((time) => lenis.raf(time * 1000));
      gsap.ticker.lagSmoothing(0);
    }

    // ⚠️ 关键：只有 JS 确认跑起来之后，才加上 motion-ready 类。
    //    动画的初始状态（opacity:0）由 JS 设置，CSS 里内容默认是可见的。
    //    这样即使 JS 加载失败、被拦截、或执行到一半出错，
    //    内容依然完整可读 —— 可访问性不能依赖 JS 跑通。
    document.documentElement.classList.add('motion-ready');

    buildSectionTransitions();
    buildElementEntrances();
    // 叙事滚动由专用轻量逻辑处理；禁用全站 scrub 视差与长时间轴。
    buildCounters();
    buildSectionNavHighlight();

    // 字体加载完成后重算触发位置（避免测量误差）
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => ScrollTrigger.refresh());
    }
    window.addEventListener('load', () => ScrollTrigger.refresh());
  }

  /* ============================================================
     一、章节转场：上一屏主体 → 下一屏
     ============================================================ */
  function buildSectionTransitions() {
    document.querySelectorAll('section.section').forEach((section, idx) => {
      const head = section.querySelector('.section-head');
      const lede = section.querySelector('.section-lede');
      const inner = section.querySelector('.section-inner');

      if (!head) return;

      // 章节序号先到位（像翻页时页码先动）
      const num = head.querySelector('.section-num');
      if (num) {
        gsap.fromTo(
          num,
          { opacity: 0, x: -24, rotate: -6 },
          {
            opacity: 1, x: 0, rotate: 0,
            duration: RHYTHM.base,
            ease: EASE,
            scrollTrigger: { trigger: section, start: 'top 78%', once: true },
          },
        );
      }

      const title = head.querySelector('h2');
      if (title) {
        gsap.fromTo(
          title,
          { opacity: 0, y: 34, clipPath: 'inset(0 0 100% 0)' },
          {
            opacity: 1, y: 0, clipPath: 'inset(0 0 0% 0)',
            duration: RHYTHM.slow,
            ease: EASE,
            scrollTrigger: { trigger: section, start: 'top 78%', once: true },
          },
        );
      }

      // 导语：紧跟标题，像同一口气说完
      if (lede) {
        gsap.fromTo(
          lede,
          { opacity: 0, y: 18 },
          {
            opacity: 1, y: 0,
            duration: RHYTHM.base,
            delay: 0.12,
            ease: EASE,
            scrollTrigger: { trigger: section, start: 'top 74%', once: true },
          },
        );
      }

      // 标题左侧的装饰线从中间向两边展开
      const rule = head.querySelector('::after');
      if (rule) return;
    });
  }

  /* ============================================================
     二、元素入场：每类元素有自己的"性格"
     ============================================================ */
  function buildElementEntrances() {
    // --- 卡片：从下方托起，像被拿起 ---
    const cardSelectors = [
      '.q-card', '.chart-card', '.limit-card', '.explain-card',
      '.ws-card', '.rm-item', '.case-note', '.split-col', '.metric-explain',
      '.takeaway', '.compare-col', '.dispute-box', '.board-wrap', '.play-side',
    ];
    cardSelectors.forEach((sel) => {
      gsap.utils.toArray(sel).forEach((el) => {
        gsap.fromTo(
          el,
          { opacity: 0, y: 44, scale: 0.975 },
          {
            opacity: 1, y: 0, scale: 1,
            duration: RHYTHM.base,
            ease: EASE,
            scrollTrigger: { trigger: el, start: 'top 88%', once: true },
          },
        );
      });
    });

    // --- 同一组内的卡片依次入场（错落感）---
    document.querySelectorAll('.q-grid, .limits-grid, .explain-grid, .chart-grid, .split-grid, .compare').forEach((grid) => {
      const items = grid.children;
      if (items.length < 2) return;
      gsap.fromTo(
        items,
        { opacity: 0, y: 36 },
        {
          opacity: 1, y: 0,
          duration: RHYTHM.base,
          ease: EASE,
          stagger: RHYTHM.stagger,
          scrollTrigger: { trigger: grid, start: 'top 85%', once: true },
        },
      );
    });

    // --- 表格行：逐行揭开 ---
    gsap.utils.toArray('.data-table tbody tr').forEach((row) => {
      gsap.fromTo(
        row,
        { opacity: 0, x: -18 },
        {
          opacity: 1, x: 0,
          duration: RHYTHM.fast,
          ease: EASE,
          scrollTrigger: { trigger: row, start: 'top 92%', once: true },
        },
      );
    });

    // --- 引用块：从左侧滑入 ---
    gsap.utils.toArray('.takeaway-quote, .case-links, .explain-key').forEach((el) => {
      gsap.fromTo(
        el,
        { opacity: 0, x: -28 },
        {
          opacity: 1, x: 0,
          duration: RHYTHM.base,
          ease: EASE,
          scrollTrigger: { trigger: el, start: 'top 88%', once: true },
        },
      );
    });

    // --- 公式块：像推导过程一样被"写"出来 ---
    gsap.utils.toArray('.mcts-formula').forEach((el) => {
      gsap.fromTo(
        el,
        { opacity: 0, y: 22, scale: 0.98 },
        {
          opacity: 1, y: 0, scale: 1,
          duration: RHYTHM.slow,
          ease: EASE,
          scrollTrigger: { trigger: el, start: 'top 85%', once: true },
        },
      );
    });
  }

  /* ============================================================
     三、时间线：轴被拉开，节点依次点亮
     ============================================================ */
  function buildTimelineSequence() {
    const items = gsap.utils.toArray('.tl-item');
    if (!items.length) return;

    // 竖轴随滚动"生长"
    const axis = document.querySelector('.timeline');
    if (axis) {
      gsap.fromTo(
        axis,
        { '--axis-scale': 0 },
        {
          '--axis-scale': 1,
          ease: 'none',
          scrollTrigger: {
            trigger: axis,
            start: 'top 72%',
            end: 'bottom 78%',
            scrub: 0.6,
          },
        },
      );
    }

    items.forEach((item) => {
      // 节点卡片：像被逐张翻开
      const body = item.querySelector('.tl-body');
      if (body) {
        gsap.fromTo(
          body,
          { opacity: 0, x: -34, rotateY: -6 },
          {
            opacity: 1, x: 0, rotateY: 0,
            duration: RHYTHM.slow,
            ease: EASE,
            scrollTrigger: { trigger: item, start: 'top 84%', once: true },
          },
        );
      }

      // 圆点：先"啪"地出现，再向外扩一圈
      const dot = item.querySelector('.tl-dot');
      if (dot) {
        gsap.fromTo(
          dot,
          { scale: 0, opacity: 0 },
          {
            scale: 1, opacity: 1,
            duration: RHYTHM.fast,
            ease: 'back.out(2.5)',
            scrollTrigger: { trigger: item, start: 'top 86%', once: true },
          },
        );
      }
    });
  }

  /* ============================================================
     四、视差：背景与前景以不同速度移动
     ============================================================ */
  function buildParallax() {
    // 时间线年份：滚动时缓慢上移
    gsap.utils.toArray('.tl-year').forEach((el) => {
      gsap.fromTo(
        el,
        { y: 12 },
        {
          y: -12,
          ease: 'none',
          scrollTrigger: {
            trigger: el.closest('.tl-item') || el,
            start: 'top bottom',
            end: 'bottom top',
            scrub: 1,
          },
        },
      );
    });

    // 章节序号：滚动时轻微下沉，强化"翻页"感
    gsap.utils.toArray('.section-num').forEach((el) => {
      gsap.fromTo(
        el,
        { y: -10 },
        {
          y: 14,
          ease: 'none',
          scrollTrigger: {
            trigger: el.closest('section') || el,
            start: 'top bottom',
            end: 'bottom top',
            scrub: 1.2,
          },
        },
      );
    });
  }

  /* ============================================================
     五、数字滚动：统计数字从 0 涨到目标值
     ============================================================ */
  function buildCounters() {
    gsap.utils.toArray('.stat-value').forEach((el) => {
      const raw = el.textContent.trim();
      // 只处理纯数字或"数字%"这类可动画的
      const match = raw.match(/^([\d.]+)(%?)$/);
      if (!match) return;

      const target = parseFloat(match[1]);
      const suffix = match[2];
      if (!isFinite(target) || target === 0) return;

      const proxy = { v: 0 };
      el.textContent = '0' + suffix;
      gsap.to(proxy, {
        v: target,
        duration: 1.2,
        ease: 'power1.out',
        scrollTrigger: { trigger: el, start: 'top 90%', once: true },
        onUpdate() {
          el.textContent = proxy.v.toFixed(target % 1 === 0 ? 0 : 2) + suffix;
        },
      });
    });
  }

  /* ============================================================
     六、导航高亮：告诉读者"我在第几节"
     ============================================================ */
  function buildSectionNavHighlight() {
    const links = gsap.utils.toArray('.nav-links a');
    if (!links.length) return;

    const sections = links
      .map((a) => {
        const id = a.getAttribute('href');
        if (!id || id === '#top') return null;
        const el = document.querySelector(id);
        return el ? { link: a, el } : null;
      })
      .filter(Boolean);

    sections.forEach(({ link, el }) => {
      ScrollTrigger.create({
        trigger: el,
        start: 'top 45%',
        end: 'bottom 45%',
        onToggle(self) {
          if (self.isActive) {
            links.forEach((l) => l.classList.remove('is-current'));
            link.classList.add('is-current');
          }
        },
      });
    });
  }

  function safeInit() {
    try {
      init();
    } catch (err) {
      // 动效失败绝不能影响内容可读性
      console.error('[motion] 动效初始化失败，内容保持静态显示：', err);
      document.documentElement.classList.remove('motion-ready');
      document.documentElement.classList.add('no-motion');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeInit);
  } else {
    safeInit();
  }
})();
