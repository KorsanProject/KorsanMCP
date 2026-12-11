#!/usr/bin/env python3
"""Render docs/demo.cast to docs/demo.gif using PIL frames + ffmpeg.

Usage: py scripts/render-demo-gif.py [demo.cast] [demo.gif]
Requires Pillow and ffmpeg on PATH. Terminal-only rendering: no desktop
capture is involved at any step.
"""
import json
import os
import re
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

cast_path = sys.argv[1] if len(sys.argv) > 1 else "docs/demo.cast"
gif_path = sys.argv[2] if len(sys.argv) > 2 else "docs/demo.gif"
COLS, ROWS = 100, 30
FPS_INTERVAL = 0.5

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-B]")


def load_font(size):
    candidates = [
        r"C:\Windows\Fonts\consola.ttf",
        r"C:\Windows\Fonts\cour.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/System/Library/Fonts/Monaco.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def screen_at(events, when):
    lines = [[] for _ in range(ROWS)]
    row = 0
    col = 0
    for t, kind, data in events:
        if t > when:
            break
        if kind != "o":
            continue
        text = ANSI_RE.sub("", data)
        for ch in text:
            if ch == "\n":
                row = min(row + 1, ROWS - 1)
                col = 0
            elif ch == "\r":
                col = 0
            elif ch == "\b":
                col = max(0, col - 1)
            elif ch == "\t":
                col = min(COLS - 1, col + 4)
            else:
                if col >= COLS:
                    row = min(row + 1, ROWS - 1)
                    col = 0
                lines[row].append(ch)
                col += 1
    return ["".join(line) for line in lines[-ROWS:]]


def main():
    with open(cast_path, encoding="utf-8") as fh:
        rows = [json.loads(line) for line in fh if line.strip()]
    header, events = rows[0], rows[1:]
    duration = (events[-1][0] if events else 1) + 1.5
    font = load_font(15)
    probe = ImageDraw.Draw(Image.new("RGB", (8, 8)))
    char_w = max(6, int(probe.textlength("M", font=font)))
    line_h = 19
    width = COLS * char_w + 24
    height = ROWS * line_h + 24
    tmp = tempfile.mkdtemp(prefix="korsan-demo-frames-")
    frame = 0
    t = 0.0
    while t <= duration:
        img = Image.new("RGB", (width, height), (13, 17, 23))
        draw = ImageDraw.Draw(img)
        for i, line in enumerate(screen_at(events, t)):
            draw.text((12, 12 + i * line_h), line, font=font, fill=(230, 237, 243))
        img.save(os.path.join(tmp, f"frame{frame:04d}.png"))
        frame += 1
        t += FPS_INTERVAL
    fps = str(int(1 / FPS_INTERVAL))
    palette = os.path.join(tmp, "palette.png")
    subprocess.run(
        ["ffmpeg", "-y", "-framerate", fps, "-i", os.path.join(tmp, "frame%04d.png"),
         "-vf", "palettegen", palette],
        check=True, capture_output=True,
    )
    subprocess.run(
        ["ffmpeg", "-y", "-framerate", fps, "-i", os.path.join(tmp, "frame%04d.png"),
         "-i", palette, "-lavfi", "paletteuse", gif_path],
        check=True, capture_output=True,
    )
    print(f"Wrote {gif_path} ({frame} frames, {os.path.getsize(gif_path)} bytes)")


if __name__ == "__main__":
    main()
