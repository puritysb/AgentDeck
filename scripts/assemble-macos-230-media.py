#!/usr/bin/env python3
"""Assemble the Mac App Store previews and the web introduction.

Developer media preparation only: nothing here uploads, submits or changes a
version. Every moving picture is a real capture of the app (or an existing,
already-published AgentDeck asset); this script only cuts, frames, zooms and
adds captions, callouts and title cards on top. It never draws product UI.

    python3 scripts/assemble-macos-230-media.py <raw-dir> [film ...] [--locale en]

<raw-dir> holds the original takes named in scripts/macos-230-media-story.json
(`raw:` sources). `repo:` sources are committed AgentDeck media. Output paths
and the cut list location come from the story. Store previews stay in dist/.
"""
import hashlib
import json
import math
import os
import subprocess
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
STORY = json.load(open(os.path.join(ROOT, 'scripts/macos-230-media-story.json')))
FPS = 30


def token(name):
    css = open(os.path.join(ROOT, 'design/tokens.css')).read()
    import re
    m = re.search(r'--%s:\s*(#[0-9a-fA-F]{6})' % re.escape(name), css)
    if not m:
        raise SystemExit('missing token ' + name)
    h = m.group(1)
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


INK900, INK800, INK700 = token('ink-900'), token('ink-800'), token('ink-700')
TIDE50, TIDE300 = token('tide-50'), token('tide-300')
KELP300, KELP500, AMBER = token('kelp-300'), token('kelp-500'), token('amber-500')
COLORS = {'amber': AMBER, 'kelp': KELP300, 'tide': TIDE50}

FONT_DIR = os.path.join(ROOT, 'design/fonts')


def font(locale, bold, size):
    family = 'IBMPlexSansJP' if locale == 'ja' else 'IBMPlexSansKR'
    return ImageFont.truetype(os.path.join(FONT_DIR, '%s-%s.ttf' % (family, 'Bold' if bold else 'Regular')), size)


def ease(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)


def ease_out(t):
    t = min(1.0, max(0.0, t))
    return 1 - (1 - t) ** 3


def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def source_path(raw_dir, ref):
    kind, rel = ref.split(':', 1)
    if kind == 'raw':
        return os.path.join(raw_dir, rel)
    if kind == 'repo':
        return os.path.join(ROOT, rel)
    raise SystemExit('unknown source ' + ref)


def probe_size(path):
    out = subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                                   'stream=width,height', '-of', 'csv=p=0', path], text=True)
    w, h = out.strip().split('\n')[0].split(',')
    return int(w), int(h)


class VideoSource:
    """Decoded frames of one cut, read sequentially at 30 fps."""

    def __init__(self, path, start, dur, speed=1.0):
        self.w, self.h = probe_size(path)
        vf = 'fps=%d' % FPS if speed == 1.0 else 'setpts=PTS/%f,fps=%d' % (speed, FPS)
        self.proc = subprocess.Popen(['ffmpeg', '-v', 'error', '-ss', '%.3f' % start, '-t', '%.3f' % (dur * speed + 0.5),
                                      '-i', path, '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.frame_bytes = self.w * self.h * 3
        self.last = None

    def next(self):
        data = self.proc.stdout.read(self.frame_bytes)
        if len(data) == self.frame_bytes:
            self.last = Image.frombytes('RGB', (self.w, self.h), data)
        if self.last is None:
            raise SystemExit('source produced no frames')
        return self.last

    def close(self):
        self.proc.stdout.close()
        self.proc.kill()
        self.proc.wait()


class StillSource:
    def __init__(self, path):
        self.img = Image.open(path).convert('RGB')
        self.w, self.h = self.img.size

    def next(self):
        return self.img

    def close(self):
        pass


def privacy_mask(frame, spec):
    """Blur and darken the macOS menu bar outside the AgentDeck island.

    The takes are full-display captures; the menu bar beside the island carries
    other apps' status items and the operator's clock, which belong to neither
    the product nor the listing."""
    if not spec:
        return frame
    w, h = frame.size
    bar = int(round(spec['menuBar'] * h))
    keep0, keep1 = int(spec['keep'][0] * w), int(spec['keep'][1] * w)
    for x0, x1 in ((0, keep0), (keep1, w)):
        if x1 - x0 <= 0:
            continue
        box = (x0, 0, x1, bar)
        region = frame.crop(box).resize((max(1, (x1 - x0) // 24), max(1, bar // 24)), Image.BILINEAR)
        region = region.resize((x1 - x0, bar), Image.BILINEAR).filter(ImageFilter.GaussianBlur(6))
        region = Image.blend(region, Image.new('RGB', region.size, INK900), 0.55)
        frame.paste(region, box)
    return frame


def camera_at(keys, t):
    """Keyframes [t, zoom, cx, cy] in normalized source coordinates."""
    if t <= keys[0][0]:
        return keys[0][1:]
    for a, b in zip(keys, keys[1:]):
        if t <= b[0]:
            k = ease((t - a[0]) / max(1e-6, b[0] - a[0]))
            return [a[i] + (b[i] - a[i]) * k for i in (1, 2, 3)]
    return keys[-1][1:]


def frame_camera(src, keys, t, out_w, out_h):
    zoom, cx, cy = camera_at(keys, t)
    aspect = out_w / out_h
    # Fit the output aspect inside the source at zoom 1, then shrink by zoom.
    base_w = min(src.w, src.h * aspect)
    # Never stretch interface text past its native pixel count.
    cw = min(base_w, max(out_w, base_w / zoom))
    ch = cw / aspect
    x = min(max(cx * src.w - cw / 2, 0), src.w - cw)
    y = min(max(cy * src.h - ch / 2, 0), src.h - ch)
    return (x, y, cw, ch)


def render_cut(img, box, out_w, out_h):
    x, y, cw, ch = box
    return img.resize((out_w, out_h), Image.LANCZOS, box=(x, y, x + cw, y + ch))


def rounded(size, radius, fill):
    m = Image.new('L', size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), radius=radius, fill=255)
    layer = Image.new('RGBA', size, fill + (255,))
    layer.putalpha(m)
    return layer


def wrap(draw, text, fnt, width):
    if ' ' not in text and len(text) > 0:
        # CJK: wrap by characters.
        lines, line = [], ''
        for ch in text:
            if draw.textlength(line + ch, font=fnt) > width and line:
                lines.append(line)
                line = ch
            else:
                line += ch
        return lines + ([line] if line else [])
    lines, line = [], ''
    for word in text.split(' '):
        trial = (line + ' ' + word).strip()
        if draw.textlength(trial, font=fnt) > width and line:
            lines.append(line)
            line = word
        else:
            line = trial
    return lines + ([line] if line else [])


def caption_card(text, locale, scale, eyebrow):
    """Frosted caption plate: amber eyebrow, bold title, regular subtitle."""
    pad = int(30 * scale)
    title_f = font(locale, True, int(56 * scale))
    sub_f = font(locale, False, int(31 * scale))
    eye_f = font('en', True, int(19 * scale))
    probe = ImageDraw.Draw(Image.new('RGB', (10, 10)))
    max_w = int(900 * scale)
    title = wrap(probe, text['title'], title_f, max_w)
    sub = wrap(probe, text.get('sub', ''), sub_f, max_w) if text.get('sub') else []
    widths = [probe.textlength(l, font=title_f) for l in title] + [probe.textlength(l, font=sub_f) for l in sub]
    widths.append(probe.textlength(eyebrow, font=eye_f) + 40 * scale)
    w = int(max(widths) + pad * 2)
    th = int(70 * scale)
    sh = int(42 * scale)
    h = int(pad * 2 + 30 * scale + len(title) * th + (12 * scale + len(sub) * sh if sub else 0))
    card = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(card)
    y = pad
    d.rounded_rectangle((pad, y + 5 * scale, pad + 22 * scale, y + 9 * scale), radius=2, fill=AMBER + (255,))
    d.text((pad + 32 * scale, y - 4 * scale), eyebrow, font=eye_f, fill=AMBER + (255,))
    y += int(30 * scale)
    for line in title:
        d.text((pad, y), line, font=title_f, fill=TIDE50 + (255,))
        y += th
    if sub:
        y += int(12 * scale)
        for line in sub:
            d.text((pad, y), line, font=sub_f, fill=TIDE300 + (255,))
            y += sh
    return card


def place_card(frame, card, where, t, t0, t1, scale):
    """Slide up and fade in, fade out at the end; the plate behind is a blur."""
    if t < t0 or t > t1:
        return
    a_in = ease_out((t - t0) / 0.45)
    a_out = ease((t1 - t) / 0.35)
    alpha = min(a_in, a_out)
    if alpha <= 0.01:
        return
    W, H = frame.size
    margin = int(64 * scale)
    cw, ch = card.size
    x = margin if where.endswith('l') else (W - cw) // 2 if where.endswith('c') else W - cw - margin
    y = H - ch - margin if where.startswith('b') else margin + int(40 * scale)
    y += int((1 - a_in) * 28 * scale)
    box = (x, y, x + cw, y + ch)
    plate_mask = Image.new('L', (cw, ch), 0)
    ImageDraw.Draw(plate_mask).rounded_rectangle((0, 0, cw - 1, ch - 1), radius=int(22 * scale), fill=int(255 * alpha))
    behind = frame.crop(box).filter(ImageFilter.GaussianBlur(int(18 * scale)))
    behind = Image.blend(behind, Image.new('RGB', (cw, ch), INK900), 0.62)
    frame.paste(behind, box, plate_mask)
    border = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle((0, 0, cw - 1, ch - 1), radius=int(22 * scale),
                                             outline=KELP300 + (int(70 * alpha),), width=max(1, int(1.5 * scale)))
    frame.paste(border, box, border)
    if alpha < 1:
        faded = card.copy()
        faded.putalpha(card.getchannel('A').point(lambda v: int(v * alpha)))
        frame.paste(faded, box, faded)
    else:
        frame.paste(card, box, card)


def draw_callout(frame, rect_px, color, t, t0, t1, scale):
    """A ring that draws itself around the target, then breathes once."""
    if t < t0 or t > t1:
        return
    p = ease_out((t - t0) / 0.6)
    fade = ease((t1 - t) / 0.3)
    x0, y0, x1, y1 = rect_px
    grow = (1 - p) * 26 * scale + 10 * scale
    ss = 2
    pad = int(40 * scale)
    bx0, by0 = int(max(0, x0 - pad)), int(max(0, y0 - pad))
    bx1, by1 = int(min(frame.width, x1 + pad)), int(min(frame.height, y1 + pad))
    if bx1 <= bx0 or by1 <= by0:
        return
    layer = Image.new('RGBA', ((bx1 - bx0) * ss, (by1 - by0) * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    r = (min(x1 - x0, y1 - y0) / 2 + grow) * ss
    box = ((x0 - grow - bx0) * ss, (y0 - grow - by0) * ss, (x1 + grow - bx0) * ss, (y1 + grow - by0) * ss)
    d.rounded_rectangle(box, radius=min(r, 40 * scale * ss), outline=color + (int(235 * p * fade),), width=int(3.2 * scale * ss))
    glow = layer.filter(ImageFilter.GaussianBlur(8 * scale * ss))
    layer = Image.alpha_composite(glow, layer).resize((bx1 - bx0, by1 - by0), Image.LANCZOS)
    frame.paste(layer, (bx0, by0), layer)


def title_card(frame, spec, locale, t, dur, scale, assets):
    """Solid ink background with the icon and a localized title."""
    W, H = frame.size
    dim = ease_out(t / 0.5) if spec.get('fadeIn', True) else 1
    dim = min(dim, ease((dur - t) / 0.4)) if spec.get('fadeOut', True) else dim
    back = Image.new('RGB', (W, H), INK900)
    frame.paste(Image.blend(frame, back, dim))
    text = spec['text'][locale]
    icon = assets['icon'].resize((int(150 * scale),) * 2, Image.LANCZOS)
    a = ease_out((t - 0.15) / 0.6) * (ease((dur - t) / 0.35) if spec.get('fadeOut', True) else 1)
    if a <= 0.01:
        return
    lift = int((1 - a) * 30 * scale)
    title_f = font(locale, True, int(74 * scale))
    sub_f = font(locale, False, int(32 * scale))
    eye_f = font('en', True, int(22 * scale))
    layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cy = H // 2 - int(40 * scale) + lift
    layer.paste(icon, ((W - icon.width) // 2, cy - icon.height - int(40 * scale)), icon)
    eyebrow = spec.get('eyebrow', 'AGENTDECK')
    d.text((W / 2, cy), eyebrow, font=eye_f, fill=AMBER + (255,), anchor='mm')
    d.text((W / 2, cy + int(70 * scale)), text['title'], font=title_f, fill=TIDE50 + (255,), anchor='mm')
    if text.get('sub'):
        d.text((W / 2, cy + int(140 * scale)), text['sub'], font=sub_f, fill=TIDE300 + (255,), anchor='mm')
    layer.putalpha(layer.getchannel('A').point(lambda v: int(v * a)))
    frame.paste(layer, (0, 0), layer)


def progress_bar(frame, t, total, scale):
    W, H = frame.size
    d = ImageDraw.Draw(frame)
    y = H - int(6 * scale)
    d.rectangle((0, y, W, H), fill=INK800)
    d.rectangle((0, y, int(W * t / total), H), fill=KELP500)


def encode_cmd(out, film, w, h):
    if film.get('store'):
        # App Preview profile enforced by apple/scripts/validate-appstore-submission.sh.
        v = ['-c:v', 'libx264', '-profile:v', 'high', '-level:v', '4.0', '-preset', 'slow', '-threads', '4',
             '-b:v', '11M', '-minrate', '11M', '-maxrate', '11M', '-bufsize', '22M',
             '-x264-params', 'nal-hrd=cbr:force-cfr=1']
    else:
        v = ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow', '-threads', '4', '-crf', '16']
    return (['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '%dx%d' % (w, h),
             '-r', str(FPS), '-i', '-', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
             '-map', '0:v', '-map', '1:a', '-shortest'] + v +
            ['-pix_fmt', 'yuv420p', '-r', str(FPS), '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
             '-movflags', '+faststart', out])


def build(film_id, locale, raw_dir):
    film = STORY['films'][film_id]
    W, H = film['size']
    scale = W / 1920
    out = os.path.join(ROOT, film['output'].format(locale=locale))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    assets = {'icon': Image.open(os.path.join(ROOT, 'docs/media/agentdeck-icon.png')).convert('RGBA')}
    cards = {}
    total = sum(s['dur'] for s in film['segments'])
    enc = subprocess.Popen(encode_cmd(out, film, W, H), stdin=subprocess.PIPE)
    cuts, at, prev_tail = [], 0.0, None
    eyebrow = film.get('eyebrow', 'AGENTDECK')
    for seg in film['segments']:
        source = seg['source'].format(locale=locale)
        path = source_path(raw_dir, source)
        is_still = path.lower().endswith(('.png', '.jpg', '.jpeg'))
        src = StillSource(path) if is_still else VideoSource(path, seg.get('start', 0), seg['dur'], seg.get('speed', 1.0))
        keys = seg.get('camera', [[0, 1, 0.5, 0.5]])
        n = int(round(seg['dur'] * FPS))
        fade_in = seg.get('fadeIn', 0)
        for i in range(n):
            t = i / FPS
            img = src.next()
            if seg['source'].startswith('raw:'):
                img = privacy_mask(img.copy(), seg.get('mask', film.get('mask')))
            box = frame_camera(src, keys, t, W, H)
            frame = render_cut(img, box, W, H)
            x, y, cw, ch = box
            k = W / cw
            for c in seg.get('callouts', []):
                r = c['rect']
                rect = ((r[0] * src.w - x) * k, (r[1] * src.h - y) * k, ((r[0] + r[2]) * src.w - x) * k, ((r[1] + r[3]) * src.h - y) * k)
                draw_callout(frame, rect, COLORS[c.get('color', 'kelp')], t, c['t0'], c['t1'], scale)
            if seg.get('title'):
                title_card(frame, seg['title'], locale, t, seg['dur'], scale, assets)
            for cap in seg.get('captions', []):
                key = cap['key']
                if (key, locale) not in cards:
                    cards[(key, locale)] = caption_card(STORY['captions'][key][locale], locale, scale, eyebrow)
                place_card(frame, cards[(key, locale)], cap.get('at', 'bl'), t, cap.get('t0', 0.25), cap.get('t1', seg['dur'] - 0.1), scale)
            if prev_tail is not None and t < fade_in:
                frame = Image.blend(prev_tail, frame, ease(t / fade_in))
            if film.get('progress'):
                progress_bar(frame, at + t, total, scale)
            enc.stdin.write(frame.tobytes())
            last = frame
        src.close()
        prev_tail = last
        cuts.append({'start': round(at, 3), 'duration': seg['dur'], 'source': source, 'sourceStart': seg.get('start', 0),
                     'sourceSha256': sha(path), 'proof': seg.get('proof', '')})
        at += n / FPS
        print('  %s %s %-40s %5.2fs' % (film_id, locale, seg['source'][-40:], seg['dur']), flush=True)
    enc.stdin.close()
    if enc.wait() != 0:
        raise SystemExit('encoder failed')
    return {'film': film_id, 'locale': locale, 'file': os.path.relpath(out, ROOT), 'duration': round(at, 3), 'sha256': sha(out), 'cuts': cuts}


def write_vtt(film_id, raw_dir):
    film = STORY['films'][film_id]
    if 'vtt' not in film:
        return
    def stamp(s):
        ms = int(round(s * 1000))
        return '%02d:%02d:%02d.%03d' % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, ms % 1000)
    for locale in film.get('vttLocales', film['locales']):
        cues, at = [], 0.0
        for seg in film['segments']:
            if seg.get('title'):
                c = seg['title']['text'][locale]
                cues.append([None, at + 0.2, at + seg['dur'], c['title'] + ((' — ' + c['sub']) if c.get('sub') else '')])
            for cap in seg.get('captions', []):
                end = at + min(cap.get('t1', seg['dur'] - 0.1), seg['dur'])
                if cap.get('t0', 0.25) < 0 and cues and cues[-1][0] == cap['key']:
                    cues[-1][2] = end  # the same caption carried across a cut
                    continue
                c = STORY['captions'][cap['key']][locale]
                cues.append([cap['key'], at + max(0, cap.get('t0', 0.25)), end,
                             c['title'] + ((' — ' + c['sub']) if c.get('sub') else '')])
            at += seg['dur']
        lines = ['WEBVTT', '']
        for _, start, end, text in cues:
            lines += ['%s --> %s' % (stamp(start), stamp(end)), text, '']
        open(os.path.join(ROOT, film['vtt'].format(locale=locale)), 'w').write('\n'.join(lines))


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    raw_dir = os.path.abspath(args.pop(0))
    only_locale = None
    if '--locale' in args:
        i = args.index('--locale')
        only_locale = args[i + 1]
        del args[i:i + 2]
    films = args or list(STORY['films'])
    record_path = os.path.join(ROOT, STORY['cutList'])
    record = json.load(open(record_path)) if os.path.exists(record_path) else {'outputs': []}
    for film_id in films:
        film = STORY['films'][film_id]
        for locale in film['locales']:
            if only_locale and locale != only_locale:
                continue
            result = build(film_id, locale, raw_dir)
            record['outputs'] = [o for o in record['outputs'] if not (o['film'] == film_id and o['locale'] == locale)] + [result]
            print('%s %s → %s (%.2fs)' % (film_id, locale, result['file'], result['duration']), flush=True)
        write_vtt(film_id, raw_dir)
    record['outputs'].sort(key=lambda o: (o['film'], o['locale']))
    record['note'] = STORY['note']
    json.dump(record, open(record_path, 'w'), indent=2, ensure_ascii=False)
    open(record_path, 'a').write('\n')


if __name__ == '__main__':
    main()
