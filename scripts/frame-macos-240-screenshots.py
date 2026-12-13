#!/usr/bin/env python3
"""Frame the macOS 2.4.0 Session Island screenshots (2560x1600, en/ko/ja).

    python3 scripts/frame-macos-240-screenshots.py <island-take.mov>

Each screenshot is a frame of the screen recording made by
scripts/intro-film/capture-island.sh: the real Debug app pinned to a fictional
feed, filmed on a neutral wallpaper at 1.6 px per point, with the real cursor.
The island is cropped and framed under a localized heading in the style of the
2.3.0 set (scripts/frame-macos-230-screenshots.py).
"""
import hashlib
import io
import subprocess
import importlib.util
import json
import os
import sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
spec = importlib.util.spec_from_file_location('frame230', os.path.join(ROOT, 'scripts/frame-macos-230-screenshots.py'))
F = importlib.util.module_from_spec(spec)
spec.loader.exec_module(F)
A = F.A
W, H = F.W, F.H

PX = 1.6          # recording pixels per point (2560x1440 pt recorded at 4096x2304)
CENTRE = 1280     # island centre in points

SHOTS = [
    # name, recording second, crop around the island (half-width, bottom) in points, caption key
    ('05-island-answer', 9.0, (370, 262), 'answer'),
    ('06-recent-work', 26.0, (350, 720), 'recent'),
    ('07-island-settings', 34.5, (430, 410), 'settings'),
]

CAPTIONS = {
    'answer': {
        'en': ('Answer without leaving your work', 'Allow once, always allow or deny from the notch when the agent supports it.'),
        'ko': ('하던 일을 멈추지 않고 응답', '지원하는 에이전트에는 노치에서 바로 허용하거나 거부합니다.'),
        'ja': ('作業を止めずに応答', '対応するエージェントには、ノッチから許可・拒否できます。'),
    },
    'recent': {
        'en': ('See what finished today', 'Recent Work lists the last 24 hours with token use and an evaluation.'),
        'ko': ('오늘 끝난 작업을 한눈에', 'Recent Work가 지난 24시간의 작업, 토큰 사용량과 평가를 보여 줍니다.'),
        'ja': ('今日終わった作業をひと目で', 'Recent Work が直近 24 時間の作業、トークン量、評価を表示します。'),
    },
    'settings': {
        'en': ('Island settings, in the island', 'Placement, display, shortcut and privacy without opening a window.'),
        'ko': ('아일랜드 설정은 아일랜드 안에서', '위치, 디스플레이, 단축키, 개인정보 보호를 창을 열지 않고 바꿉니다.'),
        'ja': ('アイランドの設定はアイランドの中で', '配置、ディスプレイ、ショートカット、プライバシーをウインドウなしで。'),
    },
}


def sha(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()


def grab(take, second):
    """One full-resolution frame of the recording."""
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(second), '-i', take, '-frames:v', '1', '-f', 'image2pipe',
                          '-vcodec', 'png', '-'], capture_output=True, check=True).stdout
    return Image.open(io.BytesIO(raw)).convert('RGB')


def wrap(draw, text, font, width):
    """Greedy wrap by measured width; CJK text has no spaces, so it breaks per character."""
    units = text.split(' ') if ' ' in text else list(text)
    sep = ' ' if ' ' in text else ''
    lines, line = [], ''
    for unit in units:
        trial = line + sep + unit if line else unit
        if draw.textlength(trial, font=font) <= width or not line:
            line = trial
        else:
            lines.append(line)
            line = unit
    return lines + [line]


def frame(shot, key, locale):
    """Wide captures sit under the heading; a tall one (Recent Work) sits beside it."""
    tall = shot.height > shot.width * 0.8
    canvas = F.background()
    d = ImageDraw.Draw(canvas)
    if tall:
        box_x, box_y, box_w, box_h = 1180, 90, W - 1180 - 100, H - 180
    else:
        box_x, box_y, box_w, box_h = 100, 430, W - 200, H - 430 - 90
    k = min(box_w / shot.width, box_h / shot.height)
    shot = shot.resize((int(shot.width * k), int(shot.height * k)), Image.LANCZOS)
    x, y = box_x + (box_w - shot.width) // 2, box_y + (box_h - shot.height) // 2
    shadow = Image.new('L', (shot.width + 120, shot.height + 120), 0)
    ImageDraw.Draw(shadow).rounded_rectangle((60, 70, shot.width + 60, shot.height + 70), radius=30, fill=150)
    canvas.paste((5, 14, 14), (x - 60, y - 60), shadow.filter(ImageFilter.GaussianBlur(28)))
    mask = Image.new('L', shot.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, shot.width - 1, shot.height - 1), radius=26, fill=255)
    canvas.paste(shot, (x, y), mask)
    d.rounded_rectangle((x, y, x + shot.width - 1, y + shot.height - 1), radius=26, outline=(60, 96, 92), width=2)
    title, sub = CAPTIONS[key][locale]
    tf, sf = A.font(locale, True, 84), A.font(locale, False, 42)
    if not tall:
        d.text((100, 96), 'AGENTDECK', font=A.font('en', True, 38), fill=A.KELP300)
        d.text((100, 150), title, font=tf, fill=A.TIDE50)
        d.text((100, 272), sub, font=sf, fill=A.TIDE300)
        return canvas
    width = 1180 - 100 - 80
    title_lines, sub_lines = wrap(d, title, tf, width), wrap(d, sub, sf, width)
    top = (H - (60 + len(title_lines) * 104 + 30 + len(sub_lines) * 60)) // 2
    d.text((100, top), 'AGENTDECK', font=A.font('en', True, 38), fill=A.KELP300)
    for i, line in enumerate(title_lines):
        d.text((100, top + 60 + i * 104), line, font=tf, fill=A.TIDE50)
    base = top + 60 + len(title_lines) * 104 + 30
    for i, line in enumerate(sub_lines):
        d.text((100, base + i * 60), line, font=sf, fill=A.TIDE300)
    return canvas


def main():
    take = os.path.abspath(sys.argv[1])
    out = []
    for name, second, (half, bottom), key in SHOTS:
        shot = grab(take, second).crop((int((CENTRE - half) * PX), 0, int((CENTRE + half) * PX), int(bottom * PX)))
        for locale in ('en', 'ko', 'ja'):
            path = os.path.join(ROOT, 'apple/appstore-submission/macos-240/screenshots', locale, 'macOS', name + '.png')
            os.makedirs(os.path.dirname(path), exist_ok=True)
            frame(shot, key, locale).save(path, optimize=True)
            out.append({'file': os.path.relpath(path, ROOT), 'recording': os.path.basename(take), 'recordingSha256': sha(take),
                        'second': second, 'sha256': sha(path), 'locale': locale})
            print(out[-1]['file'])
    json.dump(out, open(os.path.join(ROOT, 'apple/appstore-submission/macos-240/screenshot-sources.json'), 'w'), indent=2)


if __name__ == '__main__':
    main()
