#!/usr/bin/env python3
"""Render docs/hero/hero.html into docs/hero.gif.

Needs Google Chrome and Pillow (pip install pillow). Run from anywhere:
    python3 docs/hero/render.py
Set CHROME=/path/to/chrome if Chrome lives elsewhere.

Each storyboard step in hero.html becomes one GIF frame that stays on screen
for that step's "ms", so a long pause costs one frame, not dozens.
"""
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
SRC = HERE / "hero.html"
OUT = HERE.parent / "hero.gif"
CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
SCALE = 2                         # render at 2x so it stays sharp on HiDPI screens
PANEL_BG = (0x1B, 0x1D, 0x27)     # .mock background; soft corner pixels are blended onto it
CLEAR = 255                       # palette index kept for the transparent corners


def load_steps():
    html = SRC.read_text(encoding="utf-8")
    m = re.search(r'<script type="application/json" id="steps">(.*?)</script>', html, re.S)
    return json.loads(m.group(1))


def shoot(frame, path):
    subprocess.run(
        [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars",
         f"--force-device-scale-factor={SCALE}", "--default-background-color=00000000",
         "--window-size=880,600", f"--screenshot={path}", f"{SRC.as_uri()}?f={frame}"],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def main():
    steps = load_steps()
    with tempfile.TemporaryDirectory() as tmp:
        shots = []
        for i in range(len(steps)):
            path = Path(tmp) / f"{i:03}.png"
            shoot(i, path)
            shots.append(Image.open(path).convert("RGBA"))

    # Same crop for every frame: the panel's outline.
    box = shots[0].getchannel("A").getbbox()
    for im in shots[1:]:
        b = im.getchannel("A").getbbox()
        box = (min(box[0], b[0]), min(box[1], b[1]), max(box[2], b[2]), max(box[3], b[3]))
    shots = [im.crop(box) for im in shots]
    w, h = shots[0].size

    # GIF transparency is on/off: corners under 50% alpha go clear, the rest is blended onto the panel color.
    clear_mask = shots[0].getchannel("A").point(lambda a: 255 if a < 128 else 0)
    base = Image.new("RGBA", (w, h), PANEL_BG + (255,))
    rgb = [Image.alpha_composite(base, im).convert("RGB") for im in shots]

    # One shared palette from every frame, so colors don't shift between frames.
    stack = Image.new("RGB", (w, h * len(rgb)))
    for i, im in enumerate(rgb):
        stack.paste(im, (0, h * i))
    palette_img = stack.quantize(colors=255, method=Image.Quantize.MEDIANCUT)
    pal = (palette_img.getpalette() or [])[: 255 * 3]
    pal += [0, 0, 0] * (255 - len(pal) // 3) + [255, 0, 255]
    palette_img.putpalette(pal)

    frames = []
    for im in rgb:
        q = im.quantize(palette=palette_img, dither=Image.Dither.NONE)
        q.paste(CLEAR, mask=clear_mask)
        frames.append(q)

    frames[0].save(
        OUT, save_all=True, append_images=frames[1:],
        duration=[s["ms"] for s in steps], loop=0,
        transparency=CLEAR, disposal=1, optimize=False,
    )
    total = sum(s["ms"] for s in steps) / 1000
    print(f"{OUT}  {w}x{h}  {len(frames)} frames  {total:.1f}s loop  {OUT.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
