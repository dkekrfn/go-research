/*
 * motion.js — restrained cinematic movement for the five-act story.
 * One chapter, one entrance: a single soft reveal for the chapter content.
 * The MCTS pin/step progression is owned by app.js; no global parallax or
 * competing per-card timelines are created here.
 */
(function () {
  'use strict';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mobile = window.matchMedia('(max-width: 767px)').matches;

  // Smooth scrolling is desktop-only. Mobile keeps native scrolling and never pins.
  if (!reduced && !mobile && window.Lenis) {
    const lenis = new window.Lenis({
      duration: 1.05,
      smoothWheel: true,
      anchors: { offset: -72 },
    });
    window.__goResearchLenis = lenis;
    let rafId = 0;
    const frame = (time) => {
      lenis.raf(time);
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
    window.addEventListener('pagehide', () => {
      cancelAnimationFrame(rafId);
      lenis.destroy();
    }, { once: true });
  }

  const targets = [
    ...document.querySelectorAll('main > section.section > .section-inner'),
    ...document.querySelectorAll('main > .lab-overview > .lab-inner'),
    ...document.querySelectorAll('main > .technical-report > .technical-report-inner'),
  ];
  if (reduced || !('IntersectionObserver' in window)) return;

  targets.forEach((el) => el.classList.add('cinematic-reveal'));
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.08 });
  targets.forEach((el) => observer.observe(el));
})();
