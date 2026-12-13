#!/usr/bin/env python3
"""Trims the padding around the published device photographs for the intro film.

    python3 scripts/intro-film/prepare-photos.py <out-dir>
"""
import os, sys
from PIL import Image, ImageChops

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '../..'))
PHOTOS = {
    'ipad': 'ipad.jpg', 'android': 'android-tablet.jpg', 'crema': 'crema-eink.jpg', 'xteink': 'xteink.jpg',
    'box86': 'box86.jpg', 'round': 'round-amoled.jpg', 'ttgo': 'ttgo.jpg', 'pixoo': 'pixoo64.jpg',
    'idot': 'idotmatrix.jpg', 'ips10': 'ips10.jpg', 'trmnl': 'trmnl_75.jpg', 'tc001': 'tc001.jpg',
    'tembed': 't-embed.jpg', 'sdplus': 'streamdeck-plus-hw.jpg', 'd200h': 'd200h-hero.jpg',
}
out = sys.argv[1]
os.makedirs(out, exist_ok=True)
for key, name in PHOTOS.items():
    im = Image.open(os.path.join(ROOT, 'docs/media', name)).convert('RGB')
    # Most catalogue photos sit on a flat letterbox; crop to what differs from its corner.
    bg = Image.new('RGB', im.size, im.getpixel((2, 2)))
    box = ImageChops.difference(im, bg).convert('L').point(lambda v: 255 if v > 28 else 0).getbbox()
    if box and (box[2] - box[0]) * (box[3] - box[1]) < im.width * im.height * 0.97:
        im = im.crop(box)
    im.thumbnail((1400, 1400), Image.LANCZOS)
    im.save(os.path.join(out, key + '.jpg'), quality=90)
    print(key, im.size)
