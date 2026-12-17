"""
build_site.py —— 网站构建脚本（唯一的发布入口）

做三件事：
  1. 合并 data_parts/ 里的分片实验结果 → data.json 与 site/data.json
  2. 把数据内联进 site/index.html（让 file:// 双击打开也能工作）
  3. 注入版本信息（版本号 / 构建时间 / 提交号 / 仓库链接）

用法：
    python build_site.py              # 正常构建
    python build_site.py --bump 1.3  # 同时把版本号升到 1.3

配合 GitHub 的发布节奏：
    git add -A && git commit -m "..." && python build_site.py && git add -A && git commit -m "build"
    git push
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import subprocess
from datetime import datetime

SITE_DATA = os.path.join("site", "data.json")
SITE_HTML = os.path.join("site", "index.html")
DATA_MARKER = '<script id="data-inline" type="application/json">'
BUILD_ID = "build-info"
VERSION_FILE = "VERSION"
REPO_URL = "https://github.com/yourname/go-research"


# ---------------------------------------------------------------------------
# 数据
# ---------------------------------------------------------------------------

def collect() -> dict:
    """合并顺序：先主实验，再按字母序叠加分片。"""
    merged: dict = {}

    if os.path.exists(SITE_DATA):
        with open(SITE_DATA, encoding="utf-8") as f:
            try:
                merged = json.load(f)
            except json.JSONDecodeError:
                merged = {}

    for path in sorted(glob.glob(os.path.join("data_parts", "*.json"))):
        with open(path, encoding="utf-8") as f:
            part = json.load(f)
        print(f"  合并 {path}: {', '.join(k for k in part if k != 'meta')}")
        merged.update(part)

    return merged


def inject_inline_data(merged: dict) -> None:
    """
    把数据内联进 index.html。

    为什么需要：file:// 下 fetch('data.json') 会被浏览器的跨域策略拦掉，
    双击打开页面时图表就会是空的。内联一份兜底，两种打开方式都能正常工作。
    """
    if not os.path.exists(SITE_HTML):
        return
    with open(SITE_HTML, encoding="utf-8") as f:
        html = f.read()

    payload = json.dumps(merged, ensure_ascii=False, indent=2)
    # 防止 JSON 内容意外截断 script 标签
    payload = payload.replace("</", "<\\/")

    if DATA_MARKER in html:
        start = html.index(DATA_MARKER) + len(DATA_MARKER)
        end = html.index("</script>", start)
        html = html[:start] + payload + html[end:]
    else:
        anchor = '<script src="chart.umd.js"></script>'
        if anchor not in html:
            print(f"  [warn] 在 {SITE_HTML} 里找不到 {anchor}，跳过内联")
            return
        html = html.replace(anchor, f"{DATA_MARKER}{payload}</script>\n{anchor}")

    with open(SITE_HTML, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"  已内联数据到 {SITE_HTML}（{len(payload) // 1024} KB）")


# ---------------------------------------------------------------------------
# 版本信息
# ---------------------------------------------------------------------------

def read_version() -> str:
    if os.path.exists(VERSION_FILE):
        with open(VERSION_FILE, encoding="utf-8") as f:
            return f.read().strip()
    return "1.0"


def git_info() -> tuple[str, str]:
    """返回 (短提交号, 提交日期)。不在 git 仓库里时返回空串。"""
    def run(*args: str) -> str:
        try:
            out = subprocess.run(
                ["git", *args], capture_output=True, text=True, timeout=10, check=True
            )
            return out.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return ""

    return run("rev-parse", "--short", "HEAD"), run("log", "-1", "--format=%Y-%m-%d")


def inject_build_info(version: str) -> None:
    if not os.path.exists(SITE_HTML):
        return
    with open(SITE_HTML, encoding="utf-8") as f:
        html = f.read()

    short_sha, commit_date = git_info()
    now = datetime.now()

    bits = [f"版本 v{version}"]
    bits.append(f"构建于 {now.strftime('%Y-%m-%d %H:%M')}")
    if short_sha:
        bits.append(f'提交 <a href="{REPO_URL}/commit/{short_sha}">{short_sha}</a>')
        if commit_date:
            bits.append(f"（{commit_date}）")
    bits.append(f'· <a href="{REPO_URL}/commits">更新日志</a>')

    html_text = " · ".join(bits)

    start = html.find(f'id="{BUILD_ID}"')
    if start == -1:
        print(f"  [warn] 在 {SITE_HTML} 里找不到 id={BUILD_ID}")
        return
    open_tag = html.rfind(">", start, start + 200) + 1
    close_tag = html.find("</p>", open_tag)
    if open_tag == 0 or close_tag == -1:
        print("  [warn] build-info 区块结构异常，跳过")
        return
    html = html[:open_tag] + html_text + html[close_tag:]

    with open(SITE_HTML, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"  已注入版本信息：{html_text}")


# ---------------------------------------------------------------------------

def main() -> None:
    parser = argparse.ArgumentParser(description="构建网站（合并数据 + 内联 + 版本信息）")
    parser.add_argument("--bump", default=None, help="同时把版本号写成这个值")
    args = parser.parse_args()

    version = args.bump or read_version()
    if args.bump:
        with open(VERSION_FILE, "w", encoding="utf-8") as f:
            f.write(args.bump.strip() + "\n")

    print("构建网站：")
    merged = collect()

    for out in ("data.json", SITE_DATA):
        with open(out, "w", encoding="utf-8") as f:
            json.dump(merged, f, ensure_ascii=False, indent=2)
        print(f"  已写入 {out}")

    inject_inline_data(merged)
    inject_build_info(version)

    print("\n包含的实验组：")
    for key in sorted(k for k in merged if k not in ("meta", "board_size", "komi", "protocol")):
        print(f"  - {key}")


if __name__ == "__main__":
    main()
