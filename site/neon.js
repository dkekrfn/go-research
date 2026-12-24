/*
 * neon.js —— 深色主题专属的霓虹动效
 *
 * 与 motion.js 的分工：
 *   motion.js  负责结构性的滚动动效（元素入场、视差、时间线）
 *   neon.js    负责"氛围"——流光、辉光、扫描线这类纯装饰效果
 *
 * 全部效果都遵守 prefers-reduced-motion，
 * 并且只在 JS 成功加载后才添加标记（见文末），
 * 避免 JS 禁用时元素被藏起来却没人把它们放出来。
 */

(function () {
  'use strict';

  const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MOBILE = window.matchMedia('(max-width: 767px)').matches;

  /* ---------- 1. 标题流光 ----------
     一道薄荷色的高光从左到右扫过主标题，
     周期 6 秒，扫过即隐，不影响阅读。 */
  function initTitleSheen() {
    const hero = document.querySelector('.hero h1');
    if (!hero || REDUCED) return;

    hero.style.background = 'linear-gradient(100deg, #f2f6fa 42%, #9df0e0 50%, #f2f6fa 58%)';
    hero.style.backgroundSize = '280% 100%';
    hero.style.webkitBackgroundClip = 'text';
    hero.style.backgroundClip = 'text';
    hero.style.color = 'transparent';
    // 用 CSS 动画而非 JS，保证主线程忙时也不掉帧
    hero.style.animation = 'title-sheen 7s ease-in-out infinite';
  }

  /* ---------- 2. 卡片光扫 ----------
     鼠标划过面板时，一道斜向的柔光扫过表面。
     用 CSS 伪元素 + 自定义属性记录鼠标位置，不监听 mousemove 全局。 */
  function initCardSheen() {
    if (REDUCED) return;
    const targets = document.querySelectorAll(
      '.explain-card, .compare-col, .chart-card, .metric-explain, .takeaway'
    );

    targets.forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${e.clientX - r.left}px`);
        el.style.setProperty('--my', `${e.clientY - r.top}px`);
      });
      el.addEventListener('pointerenter', () => el.classList.add('sheen-on'));
      el.addEventListener('pointerleave', () => el.classList.remove('sheen-on'));
    });
  }

  /* ---------- 3. 滚动光带 ----------
     一条横向的柔光沿着页面宽度缓缓移动，
     制造"数据在流动"的暗示。只在首屏 hero 区域内可见。 */
  function initScanBeam() {
    const hero = document.querySelector('.hero');
    if (!hero || REDUCED) return;

    const beam = document.createElement('div');
    beam.className = 'scan-beam';
    hero.appendChild(beam);
  }

  /* ---------- 4. 数字呼吸 ----------
     顶部统计数字（100%、4.70→0.80）加载后轻微发光呼吸，
     提示它们是"活"的指标。 */
  function initStatGlow() {
    if (REDUCED) return;
    const stats = document.querySelectorAll('.stat-value');
    if (!stats.length) return;
    stats.forEach((el, i) => {
      el.style.animationDelay = `${i * 0.35}s`;
      el.classList.add('stat-glow');
    });
  }

  /* ---------- 5. 章节编号闪烁 ----------
     每个 section 的编号在进入视口时短暂亮起一次，
     强调"这里是新的一节"。 */
  function initSectionFlash() {
    if (REDUCED || MOBILE || !window.gsap || !window.ScrollTrigger) return;

    document.querySelectorAll('.section-num').forEach((el) => {
      gsap.fromTo(
        el,
        { textShadow: '0 0 0px rgba(127,227,208,0)' },
        {
          textShadow: '0 0 22px rgba(127,227,208,0.95)',
          duration: 0.5,
          ease: 'power2.out',
          yoyo: true,
          repeat: 1,
          scrollTrigger: {
            trigger: el,
            start: 'top 85%',
            once: true,
          },
        }
      );
    });
  }

  function safeInit() {
    try {
      initTitleSheen();
      initCardSheen();
      initScanBeam();
      initStatGlow();
      initSectionFlash();
      // 标记：CSS 里 .neon-ready 才启用那些需要初始隐藏的元素
      document.documentElement.classList.add('neon-ready');
    } catch (err) {
      // 动效失败不应该影响内容可读，静默降级
      console.warn('[neon] 动效初始化失败，已降级：', err && err.message);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeInit);
  } else {
    safeInit();
  }
})();
