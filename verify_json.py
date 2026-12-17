"""
verify_json.py —— 校验网站用到的 JSON 是否是浏览器能读的合法 JSON

背景：踩过一次很隐蔽的坑。
Python 的 json.dump 默认 allow_nan=True，遇到 inf 会写出 `Infinity`。
这**不是合法 JSON**，浏览器的 JSON.parse 直接抛错 ——
于是内联数据和 data.json 两条路同时断掉，页面上所有图表静默消失，
控制台只留下一句警告，HTTP 状态码全是 200。

这种"看起来正常、其实内容全空"的故障最难查，所以单独做一个校验脚本，
挂进 publish.sh，每次发布前跑一遍。
"""

from __future__ import annotations

import json
import os
import re
import sys

DATA_MARKER = '<script id="data-inline" type="application/json">'

FILES = [
    "data.json",
    os.path.join("site", "data.json"),
    os.path.join("docs", "data.json"),
]


def strict_constant(name: str):
    """JSON 规范里没有 NaN / Infinity，parse_constant 只在遇到它们时被调用。"""
    raise ValueError(f"出现非法常量 {name}（JSON 规范不允许）")


def check_json_text(text: str, label: str) -> list[str]:
    errors: list[str] = []
    try:
        json.loads(text, parse_constant=strict_constant)
    except ValueError as e:
        errors.append(f"{label}: {e}")
    except json.JSONDecodeError as e:
        errors.append(f"{label}: JSON 语法错误 —— {e}")
    return errors


def main() -> int:
    errors: list[str] = []
    checked = 0

    for path in FILES:
        if not os.path.exists(path):
            continue
        checked += 1
        with open(path, encoding="utf-8") as f:
            errors += check_json_text(f.read(), path)

    # 内联在 index.html 里的那份
    for html_path in (os.path.join("site", "index.html"), os.path.join("docs", "index.html")):
        if not os.path.exists(html_path):
            continue
        checked += 1
        with open(html_path, encoding="utf-8") as f:
            html = f.read()
        i = html.find(DATA_MARKER)
        if i < 0:
            continue
        start = i + len(DATA_MARKER)
        end = html.find("</script>", start)
        if end < 0:
            errors.append(f"{html_path}: 内联数据没有闭合的 </script>")
            continue
        payload = html[start:end].replace("<\\/", "</")
        errors += check_json_text(payload, f"{html_path}(内联)")

    # 顺便看一眼有没有 NaN / Infinity 的字面量残留
    for path in FILES:
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            raw = f.read()
        for bad in ("Infinity", "NaN"):
            if re.search(rf"(?<![\w\"]){bad}(?![\w\"])", raw):
                errors.append(f"{path}: 残留 {bad} 字面量")

    if errors:
        print("❌ JSON 校验不通过：")
        for e in errors:
            print(f"   - {e}")
        return 1

    print(f"✅ JSON 校验通过（{checked} 个文件）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
