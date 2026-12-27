#!/usr/bin/env python3
"""Render demo/transcript.txt (real captured CLI output) as a terminal GIF.

Lines appear one by one in a scrolling window; verdict lines are colored.
The transcript is the source of truth - this script only draws it.
"""
import os
import textwrap

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W, VIEW, LINE_H, PAD = 840, 20, 17, 16
H = PAD * 2 + VIEW * LINE_H + 26
BG = (18, 16, 22)
BAR = (32, 28, 38)
FG = (232, 230, 238)
DIM = (152, 150, 168)
GREEN = (126, 224, 150)
AMBER = (245, 183, 90)
RED = (246, 118, 118)
CYAN = (132, 200, 238)

font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 12)
bold = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 12)

raw = open(os.path.join(ROOT, "demo", "transcript.txt")).read().splitlines()
lines = []
for line in raw:
    if len(line) <= 100:
        lines.append(line)
    else:
        lines.extend(
            textwrap.wrap(line, width=100, subsequent_indent="    ", break_on_hyphens=False)
        )


def color(line):
    if line.startswith("$"):
        return CYAN
    if line.startswith("#"):
        return DIM
    if "DENY" in line:
        return RED
    if "REVIEW" in line:
        return AMBER
    if "PASS" in line or "calibration: OK" in line:
        return GREEN
    if line.startswith("exit code: 2"):
        return RED
    if line.startswith("exit code: 1"):
        return AMBER
    if line.startswith("exit code: 0"):
        return GREEN
    return FG


def frame(upto):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 26], fill=BAR)
    for i, c in enumerate([(246, 118, 118), (245, 183, 90), (126, 224, 150)]):
        d.ellipse([PAD + i * 20, 8, PAD + i * 20 + 10, 18], fill=c)
    d.text((PAD + 72, 6), "rowledger - recorded demo", font=font, fill=DIM)
    visible = lines[max(0, upto - VIEW):upto]
    y = 26 + PAD
    for line in visible:
        f = bold if line.startswith(("$", "Verdict", "Calibration")) else font
        d.text((PAD, y), line, font=f, fill=color(line))
        y += LINE_H
    return img


frames, durations = [], []
for i in range(1, len(lines) + 1):
    frames.append(frame(i))
    line = lines[i - 1]
    if line.startswith("$"):
        durations.append(700)
    elif line == "":
        durations.append(120)
    elif line.startswith("exit code"):
        durations.append(900)
    elif line.startswith(("Verdict", "Calibration")):
        durations.append(600)
    else:
        durations.append(170)
durations[-1] += 1800

out = os.path.join(ROOT, "demo", "rowledger-demo.gif")
palette = [f.convert("P", palette=Image.ADAPTIVE, colors=32) for f in frames]
palette[0].save(
    out, save_all=True, append_images=palette[1:], duration=durations, loop=0, optimize=True
)
total = sum(durations) / 1000
print(f"wrote {out}: {len(frames)} frames, {total:.1f}s, {os.path.getsize(out)} bytes")
