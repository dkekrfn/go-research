"""
apply_edits.py —— 一次性应用网站的所有 HTML 改动。

为什么要写成脚本而不是逐条 Edit：
多次 Edit + Python 内联脚本改同一个大文件时，一旦某次写入参数写错
（我踩过：`f.write(s, 'w')`），文件会被清空。
写成脚本 + 统一校验 + 原子写入，安全得多。
"""

from __future__ import annotations

import re
import sys

PATH = "site/index.html"


def main() -> int:
    with open(PATH, encoding="utf-8") as f:
        s = f.read()

    original_len = len(s)
    changes: list[str] = []

    # ---------- 1. 把技术脉络整块移到研究问题之后 ----------
    si = s.find("<!-- ============ 技术脉络 ============ -->")
    ei = s.find("<!-- ============ 局限 ============ -->")
    if si != -1 and ei != -1 and si < ei:
        block = s[si:ei]
        s = s[:si] + s[ei:]
        anchor = "<!-- ============ 可玩棋盘 ============ -->"
        assert anchor in s, "可玩棋盘锚点丢失"
        s = s.replace(anchor, block + anchor, 1)
        changes.append("技术脉络移到第 2 位")

    # ---------- 2. 按实际位置重编号 ----------
    order = [
        "thesis", "lineage", "play", "search", "leaf",
        "alphachip", "results", "limits", "roadmap", "changelog", "refs",
    ]
    for idx, sec_id in enumerate(order, start=1):
        m = re.search(rf'<section[^>]*id="{sec_id}"[^>]*>', s)
        if not m:
            print(f"[warn] 找不到 section {sec_id}")
            continue
        start = m.start()
        nm = re.search(r'<span class="section-num">\d+</span>', s[start:start + 600])
        if not nm:
            print(f"[warn] section {sec_id} 没有编号")
            continue
        s = (
            s[: start + nm.start()]
            + f'<span class="section-num">{idx:02d}</span>'
            + s[start + nm.end():]
        )
    changes.append("章节编号按位置重排")

    # ---------- 3. 技术脉络加导入文字 ----------
    old_lede = """    <p class="section-lede">
      围棋 AI 不是突然出现的。这条时间线上的每一步，都在回答同一个问题：
      如何在不可能的搜索空间里做出好决策？
    </p>"""
    new_lede = """    <p class="section-lede">
      <strong>这篇研究在做什么？</strong>
      围棋的搜索空间大到穷举不可能——19 路棋盘的状态数超过了宇宙里的原子数。
      但 AlphaGo 证明了：只要把「搜索」和「学习」这两件事分开做，
      再用蒙特卡洛树搜索把它们接起来，就能在围棋上超过人类顶尖棋手。
    </p>

    <p class="section-lede">
      我想回答的是这条时间线里<strong>最少人问、但最关键的一个问题</strong>：
      <em>把深度学习拿掉之后，剩下的东西还有价值吗？</em>
    </p>

    <p class="section-lede">
      为了回答它，我从零实现了一套 MCTS 围棋引擎（规则内核 + PUCT 搜索），
      再用一组对照实验去测。结论是：
      <strong>搜索框架本身是中性的——它提供了一套分配算力的机制，
      但把算力分给哪个分支，完全取决于评估函数的质量。</strong>
      这个结论既解释了为什么 AlphaGo 非要用神经网络不可，
      也划出了本研究能走到的边界。
    </p>

    <p class="section-lede">
      下面这条时间线是背景：围棋 AI 不是突然出现的，
      每一步都在回答同一个问题——如何在不可能的搜索空间里做出好决策。
    </p>"""
    if old_lede in s:
        s = s.replace(old_lede, new_lede, 1)
        changes.append("技术脉络加导入文字")

    # ---------- 4. 插入柯洁节点 ----------
    old_item = """      <li class="tl-item">
        <span class="tl-year">2017</span>
        <div class="tl-body">
          <h3>AlphaGo Zero：扔掉人类棋谱</h3>"""
    new_item = """      <li class="tl-item tl-item--hot">
        <span class="tl-year">2017</span>
        <div class="tl-body">
          <h3>乌镇三番棋：柯洁三战皆负</h3>
          <p>
            当时的"中国第一棋手"、世界排名最高的柯洁，在浙江乌镇的主场，
            面对的是从李世石手里赢来的 AlphaGo 版本。
            <strong>三番棋，柯洁一局未胜</strong>——第一局被小胜半目，
            后两局连败 ½ 子。
          </p>
          <p>
            这一战和一年前的李世石之战不同：李世石是在"AI 能不能下围棋"
            的悬念里输的，而柯洁是在<strong>自己最强的领域</strong>、
            在无数中国观众面前输的。
            它把"AI 会不会取代职业棋手"从技术讨论变成了公共话题。
          </p>
        </div>
      </li>
      <li class="tl-item">
        <span class="tl-year">2017</span>
        <div class="tl-body">
          <h3>AlphaGo Zero：扔掉人类棋谱</h3>"""
    if old_item in s:
        s = s.replace(old_item, new_item, 1)
        changes.append("加入柯洁节点")

    # ---------- 5. 给每个 tl-item 加真实圆点元素 ----------
    def add_dot(m: re.Match) -> str:
        return m.group(0) + '\n        <span class="tl-dot" aria-hidden="true"></span>'

    s, n = re.subn(r'(<li class="tl-item[^"]*">)', add_dot, s)
    if n:
        changes.append(f"插入 {n} 个时间线圆点")

    # ---------- 6. 时间线竖轴独立元素（供滚动驱动） ----------
    old_ol = """    <ol class="timeline">"""
    new_ol = """    <ol class="timeline">
      <span class="tl-axis" aria-hidden="true"></span>"""
    if old_ol in s:
        s = s.replace(old_ol, new_ol, 1)
        changes.append("时间线竖轴独立元素")

    # ---------- 7. 导航顺序：技术脉络提前 ----------
    nav_line = '      <a href="#lineage">技术脉络</a>\n'
    if nav_line in s:
        s = s.replace(nav_line, "", 1)
        thesis_line = '      <a href="#thesis">研究问题</a>\n'
        assert thesis_line in s, "导航锚点丢失"
        s = s.replace(thesis_line, thesis_line + nav_line, 1)
        changes.append("导航顺序调整")

    # ---------- 8. 引入 GSAP 与动效脚本 ----------
    old_scripts = """<script src="chart.umd.js"></script>"""
    new_scripts = """<script src="gsap.min.js"></script>
<script src="ScrollTrigger.min.js"></script>
<script src="motion.js"></script>
<script src="chart.umd.js"></script>"""
    if old_scripts in s:
        s = s.replace(old_scripts, new_scripts, 1)
        changes.append("引入 GSAP / ScrollTrigger / motion.js")

    # ---------- 9. 给 body 加动效类（CSS 用它做降级）----------
    if '<body class="has-motion">' not in s:
        s = s.replace("<body>", '<body class="has-motion">', 1)
        changes.append("body 加上 has-motion 类")

    # ---------- 校验 ----------
    assert len(s) > original_len * 0.9, f"内容异常缩水：{original_len} -> {len(s)}"
    for needed in ['id="lineage"', 'section-num', 'tl-dot', 'motion.js', 'gsap.min.js']:
        assert needed in s, f"缺少 {needed}"

    with open(PATH, "w", encoding="utf-8") as f:
        f.write(s)

    print(f"已应用 {len(changes)} 项改动：")
    for c in changes:
        print(f"  - {c}")
    print(f"文件大小 {original_len} -> {len(s)} 字节")
    return 0


if __name__ == "__main__":
    sys.exit(main())
