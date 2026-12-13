#!/usr/bin/env python3
"""Draws the neutral laptop wallpaper shown behind the real island while filming.

    python3 scripts/intro-film/make-backdrop.py <out.png> [width height]

Colours come from design/tokens.css. There is nothing on it from a real desktop:
a deep-water gradient, soft light bands, a translucent menu bar strip and a clock.
"""
import math, os, re, sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '../..'))
css = open(os.path.join(ROOT, 'design/tokens.css')).read()
tok = lambda n: tuple(int(re.search(r'--%s:\s*#([0-9a-fA-F]{6})' % n, css).group(1)[i:i + 2], 16) for i in (0, 2, 4))
out = sys.argv[1]
W, H = (int(sys.argv[2]), int(sys.argv[3])) if len(sys.argv) > 3 else (5120, 2880)
s = W / 2560

top, bottom = tok('ink-900'), (18, 60, 70)  # deep water toward the bottom edge
img = Image.new('RGB', (W, H))
px = ImageDraw.Draw(img)
for y in range(H):
    t = y / H
    px.line([(0, y), (W, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t ** 1.4) for i in range(3)))
glow = Image.new('L', (W, H), 0)
g = ImageDraw.Draw(glow)
for k, (amp, off, width) in enumerate([(0.06, 0.62, 260), (0.05, 0.72, 180), (0.04, 0.80, 120)]):
    pts = [(x, H * (off + amp * math.sin(x / W * math.pi * 2 + k))) for x in range(0, W + 1, 16)]
    g.line(pts, fill=46 - k * 10, width=int(width * s))
glow = glow.filter(ImageFilter.GaussianBlur(90 * s))
img = Image.composite(Image.new('RGB', (W, H), tok('kelp-300')), img, glow)
bar = int(30 * s)
strip = Image.new('RGBA', (W, bar), (8, 16, 20, 150))
img.paste(strip, (0, 0), strip)
font = ImageFont.truetype(os.path.join(ROOT, 'design/fonts/IBMPlexSansKR-Bold.ttf'), int(13 * s))
d = ImageDraw.Draw(img)
d.text((W - int(24 * s), bar // 2), 'Mon 9:41', font=font, fill=(226, 236, 234), anchor='rm')
img.save(out)
print(out, W, H)
