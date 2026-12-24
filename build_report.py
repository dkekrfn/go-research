#!/usr/bin/env python3
"""Render TECHNICAL_REPORT.md to a searchable Chinese PDF using ReportLab."""
from pathlib import Path
import re
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak, KeepTogether

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "TECHNICAL_REPORT.md"
OUT_DIRS = [ROOT / "site" / "reports", ROOT / "docs" / "reports"]

pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
styles = getSampleStyleSheet()
styles.add(ParagraphStyle(name="CNTitle", fontName="STSong-Light", fontSize=23, leading=31, alignment=TA_CENTER, textColor=colors.HexColor("#102b31"), spaceAfter=8*mm))
styles.add(ParagraphStyle(name="CNSub", fontName="STSong-Light", fontSize=11, leading=18, alignment=TA_CENTER, textColor=colors.HexColor("#547078"), spaceAfter=3*mm))
styles.add(ParagraphStyle(name="CNH1", fontName="STSong-Light", fontSize=16, leading=23, textColor=colors.HexColor("#153d43"), spaceBefore=6*mm, spaceAfter=3*mm, keepWithNext=True))
styles.add(ParagraphStyle(name="CNH2", fontName="STSong-Light", fontSize=12.5, leading=19, textColor=colors.HexColor("#23665d"), spaceBefore=4*mm, spaceAfter=2*mm, keepWithNext=True))
styles.add(ParagraphStyle(name="CNBody", fontName="STSong-Light", fontSize=9.3, leading=15.5, alignment=TA_LEFT, textColor=colors.HexColor("#26383b"), spaceAfter=2.4*mm, wordWrap="CJK"))
styles.add(ParagraphStyle(name="CNBullet", parent=styles["CNBody"], leftIndent=5*mm, firstLineIndent=-3*mm, spaceAfter=1.4*mm))
styles.add(ParagraphStyle(name="CNCell", fontName="STSong-Light", fontSize=8, leading=12, textColor=colors.HexColor("#26383b"), wordWrap="CJK"))
styles.add(ParagraphStyle(name="CNCellHead", parent=styles["CNCell"], textColor=colors.white, fontSize=8.2))
styles.add(ParagraphStyle(name="CNFoot", fontName="STSong-Light", fontSize=7.5, leading=10, textColor=colors.HexColor("#718184")))

def esc(s):
    s = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"\*(.+?)\*", r"<i>\1</i>", s)
    s = re.sub(r"`(.+?)`", r"<font name='Courier'>\1</font>", s)
    return s

def page(canvas, doc):
    canvas.saveState()
    w, h = A4
    canvas.setStrokeColor(colors.HexColor("#d9e4e2"))
    canvas.line(18*mm, 15*mm, w-18*mm, 15*mm)
    canvas.setFont("STSong-Light", 7.5)
    canvas.setFillColor(colors.HexColor("#718184"))
    canvas.drawString(18*mm, 10*mm, "GO RESEARCH LAB · 技术研究报告")
    canvas.drawRightString(w-18*mm, 10*mm, f"{doc.page}")
    canvas.restoreState()

def build(path):
    text = SOURCE.read_text(encoding="utf-8")
    lines = text.splitlines()
    story = []
    i = 0
    first_h1 = True
    while i < len(lines):
        line = lines[i].strip()
        if not line or line == "---":
            i += 1
            continue
        if line.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                raw = lines[i].strip().strip("|")
                cells = [c.strip() for c in raw.split("|")]
                if not all(re.fullmatch(r":?-{3,}:?", c or "-") for c in cells):
                    rows.append(cells)
                i += 1
            if rows:
                width = (A4[0]-36*mm) / max(1, len(rows[0]))
                data = []
                for ridx, row in enumerate(rows):
                    cells = [Paragraph(esc(c), styles["CNCellHead" if ridx == 0 else "CNCell"]) for c in row]
                    data.append(cells)
                table = Table(data, colWidths=[width]*len(rows[0]), repeatRows=1, hAlign="LEFT")
                table.setStyle(TableStyle([
                    ("BACKGROUND",(0,0),(-1,0),colors.HexColor("#1e5555")),
                    ("ROWBACKGROUNDS",(0,1),(-1,-1),[colors.white,colors.HexColor("#f2f6f5")]),
                    ("GRID",(0,0),(-1,-1),0.35,colors.HexColor("#d6e1df")),
                    ("VALIGN",(0,0),(-1,-1),"TOP"),
                    ("LEFTPADDING",(0,0),(-1,-1),5),("RIGHTPADDING",(0,0),(-1,-1),5),
                    ("TOPPADDING",(0,0),(-1,-1),5),("BOTTOMPADDING",(0,0),(-1,-1),5),
                ]))
                story += [Spacer(1,2*mm), table, Spacer(1,3*mm)]
            continue
        if line.startswith("# "):
            story.append(Paragraph(esc(line[2:]), styles["CNTitle"] if first_h1 else styles["CNH1"]))
            first_h1 = False
        elif line.startswith("## "):
            title = line[3:]
            if title == "技术研究报告":
                story.append(Paragraph(esc(title), styles["CNSub"]))
            else:
                story.append(Paragraph(esc(title), styles["CNH1"]))
        elif line.startswith("### "):
            story.append(Paragraph(esc(line[4:]), styles["CNH2"]))
        elif line.startswith("- ") or re.match(r"^d+. ", line):
            bullet = line[2:] if line.startswith("- ") else re.sub(r"^d+. ", "", line)
            story.append(Paragraph("• " + esc(bullet), styles["CNBullet"]))
        elif line.startswith("**") and line.endswith("**") and len(line) < 150:
            story.append(Paragraph(esc(line), styles["CNSub"]))
        else:
            story.append(Paragraph(esc(line), styles["CNBody"]))
        i += 1
    doc = SimpleDocTemplate(str(path), pagesize=A4, rightMargin=18*mm, leftMargin=18*mm, topMargin=18*mm, bottomMargin=21*mm, title="围棋 AI：从 MCTS 到神经网络评估", author="Go Research Lab", subject="人工智能应用课程技术研究报告")
    doc.build(story, onFirstPage=page, onLaterPages=page)

if __name__ == "__main__":
    if not SOURCE.exists():
        raise SystemExit("TECHNICAL_REPORT.md not found")
    for directory in OUT_DIRS:
        directory.mkdir(parents=True, exist_ok=True)
        output = directory / "go-research-technical-report.pdf"
        build(output)
        print(f"Generated {output}")
