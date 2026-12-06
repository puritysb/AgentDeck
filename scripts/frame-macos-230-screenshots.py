#!/usr/bin/env python3
"""Frame the macOS 2.3.0 App Store screenshots (2560x1600, en/ko/ja).

    python3 scripts/frame-macos-230-screenshots.py <raw-dir>

Each screenshot is one real capture (see macos-230-media-story.json for the
capture setup), cropped and placed under a localized heading in the style of
the existing Mac listing screenshots. The menu bar beside the island is
blurred, as in the previews.
"""
import importlib.util
import json
import os
import sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
spec = importlib.util.spec_from_file_location('assemble', os.path.join(ROOT, 'scripts/assemble-macos-230-media.py'))
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)

W, H = 2560, 1600
MASK = {'menuBar': 0.0215, 'keep': [0.40, 0.60]}
SHOTS = [
    # name, raw file, crop (normalized x0, y0, x1, y1), caption key
    ('01-notch-needs-you', 'st-19.2.png', (0.325, 0.0, 0.675, 0.27), 'notch.needs'),
    ('02-notch-panel', 'dry-needs-you-panel.png', (0.30, 0.0, 0.70, 0.33), 'notch.panel'),
    ('03-notch-work', 'work-jump2-2.3.png', (0.27, 0.05, 0.73, 0.62), 'notch.jump'),
    ('04-aquarium', 'st-26.5.png', (0.0, 0.0215, 1.0, 1.0), 'aquarium.shared'),
]


def background():
    top, mid, bottom = (21, 47, 47), (26, 57, 57), (14, 31, 31)
    g = Image.new('RGB', (1, H))
    for y in range(H):
        t = y / (H - 1)
        a, b, k = (top, mid, t / 0.5) if t < 0.5 else (mid, bottom, (t - 0.5) / 0.5)
        g.putpixel((0, y), tuple(int(a[i] + (b[i] - a[i]) * k) for i in range(3)))
    return g.resize((W, H))


def frame(raw_dir, name, raw, crop, key, locale):
    src = Image.open(os.path.join(raw_dir, raw)).convert('RGB')
    src = A.privacy_mask(src, MASK)
    w, h = src.size
    shot = src.crop((int(crop[0] * w), int(crop[1] * h), int(crop[2] * w), int(crop[3] * h)))
    box_w, box_h = W - 200, H - 430 - 90
    k = min(box_w / shot.width, box_h / shot.height)
    shot = shot.resize((int(shot.width * k), int(shot.height * k)), Image.LANCZOS)
    canvas = background()
    x, y = (W - shot.width) // 2, 430 + (box_h - shot.height) // 2
    shadow = Image.new('L', (shot.width + 120, shot.height + 120), 0)
    ImageDraw.Draw(shadow).rounded_rectangle((60, 70, shot.width + 60, shot.height + 70), radius=30, fill=150)
    canvas.paste((5, 14, 14), (x - 60, y - 60), shadow.filter(ImageFilter.GaussianBlur(28)))
    mask = Image.new('L', shot.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, shot.width - 1, shot.height - 1), radius=26, fill=255)
    canvas.paste(shot, (x, y), mask)
    d = ImageDraw.Draw(canvas)
    d.rounded_rectangle((x, y, x + shot.width - 1, y + shot.height - 1), radius=26, outline=(60, 96, 92), width=2)
    text = A.STORY['captions'][key][locale]
    d.text((100, 96), 'AGENTDECK 2.3', font=A.font('en', True, 38), fill=A.KELP300)
    d.text((100, 150), text['title'], font=A.font(locale, True, 84), fill=A.TIDE50)
    d.text((100, 272), text['sub'], font=A.font(locale, False, 42), fill=A.TIDE300)
    return canvas


def main():
    raw_dir = os.path.abspath(sys.argv[1])
    out = []
    for locale in ('en', 'ko', 'ja'):
        for name, raw, crop, key in SHOTS:
            path = os.path.join(ROOT, 'apple/appstore-submission/macos-230/screenshots', locale, 'macOS', name + '.png')
            os.makedirs(os.path.dirname(path), exist_ok=True)
            frame(raw_dir, name, raw, crop, key, locale).save(path, optimize=True)
            out.append({'file': os.path.relpath(path, ROOT), 'source': raw, 'sourceSha256': A.sha(os.path.join(raw_dir, raw)),
                        'sha256': A.sha(path), 'locale': locale})
            print(out[-1]['file'])
    json.dump(out, open(os.path.join(ROOT, 'apple/appstore-submission/macos-230/screenshot-sources.json'), 'w'), indent=2)


if __name__ == '__main__':
    main()
