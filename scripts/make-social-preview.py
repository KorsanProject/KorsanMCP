#!/usr/bin/env python3
"""Generate docs/social-preview.png (1200x630 GitHub social preview card).

Usage: py scripts/make-social-preview.py
Requires Pillow fonts on the system (Consolas/Courier on Windows,
DejaVu on Linux). No network, no screenshots of any real desktop.
"""
import os

from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), "..", "docs", "social-preview.png")
W, H = 1200, 630
BG = (13, 17, 23)
FG = (230, 237, 243)
MUTED = (139, 148, 158)


def font(size, bold=False):
    candidates = []
    if bold:
        candidates += [r"C:\Windows\Fonts\consolab.ttf", r"C:\Windows\Fonts\arialbd.ttf"]
    candidates += [r"C:\Windows\Fonts\consola.ttf", r"C:\Windows\Fonts\arial.ttf",
                   "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                   "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def centered(draw, y, text, fnt, fill):
    w = draw.textlength(text, font=fnt)
    draw.text(((W - w) / 2, y), text, font=fnt, fill=fill)


def main():
    img = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(img)
    # Five provider dots.
    colors = [(217, 119, 87), (107, 91, 255), (245, 158, 11), (66, 133, 244), (251, 84, 43)]
    labels = ["Claude", "Qwen", "Hark", "Google AI", "Brave Leo"]
    total = 5 * 46 + 4 * 36
    x0 = (W - total) // 2
    y = 120
    for i, color in enumerate(colors):
        cx = x0 + i * (46 + 36) + 23
        draw.ellipse([cx - 23, y - 23, cx + 23, y + 23], fill=color)
    centered(draw, y + 36, "  ·  ".join(labels), font(24), MUTED)
    centered(draw, 230, "KorsanMCP", font(110, bold=True), FG)
    centered(draw, 360, "Your AI client, connected to your signed-in browser.", font(34), FG)
    centered(draw, 415, "Claude · Qwen · Hark · Google AI Mode · Brave Leo — no API keys", font(28), MUTED)
    centered(draw, 520, "github.com/KorsanProject/KorsanMCP", font(26), (88, 166, 255))
    img.save(OUT)
    print(f"Wrote {OUT} ({os.path.getsize(OUT)} bytes)")


if __name__ == "__main__":
    main()
