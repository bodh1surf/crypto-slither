"""Build the TikTok edits: draw the overlay cards, write a Blender spec per video, render.

python -I build_ads.py <video-key> [<video-key> ...]
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cards  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
WORK = os.path.join(ROOT, 'data', 'marketing')  # gitignored working files
CAP = os.path.join(ROOT, 'data', 'captures')
OUT = os.path.join(ROOT, 'docs', 'marketing', 'videos')
BLENDER = r'C:\Program Files\Blender Foundation\Blender 5.2\blender.exe'
MARK = os.path.join(WORK, 'brand', 'mark_nocoin.png')
AUD = os.path.join(WORK, 'audio')
TAKE_A = os.path.join(CAP, 'takeA-1795914883091.mp4')


def card_dir(key):
    d = os.path.join(WORK, 'cards', key)
    os.makedirs(d, exist_ok=True)
    return d


def common(key, seconds, gameplay_end):
    """The parts every edit shares: brand pill, practice label, music bed."""
    d = card_dir(key)
    brand = cards.save(cards.brand_pill(MARK), os.path.join(d, 'brand.png'))
    label = cards.save(
        cards.pill('Practice mode vs bots', size=30, dot=(94, 234, 212, 255)), os.path.join(d, 'label.png')
    )
    overlays = [
        # brand comes in after the hook (about 2 s), label for all gameplay
        {'src': brand['path'], 'at': 1.8, 'to': gameplay_end, 'cx': 540, 'cy': 300, 'fade': 0.2},
        {'src': label['path'], 'at': 0.0, 'to': gameplay_end, 'cx': 540, 'cy': 1190, 'fade': 0.0},
    ]
    audio = [{'src': os.path.join(AUD, 'bed_32.wav'), 'at': 0.0, 'to': seconds, 'volume': 0.75, 'fade_out': 1.2}]
    return d, overlays, audio


def sfx(kind, at, volume=0.45):
    return {'src': os.path.join(AUD, f'{kind}.wav'), 'at': at, 'volume': volume}


def end_card(d, at, seconds, line1, line2):
    card = cards.save(cards.end_card(MARK, line1, line2), os.path.join(d, 'end.png'))
    return {'src': card['path'], 'at': at, 'to': seconds, 'cx': 540, 'cy': 960, 'fade': 0.25, 'hold_end': True, 'drift': 1.04}


def v1_calm():
    """'Steer. Grow. Outplay. Or don't.' A calm kinetic-type spot, 15 s."""
    key, seconds, game_end = 'v1-steer-grow-outplay', 15.0, 10.3
    d, overlays, audio = common(key, seconds, game_end)
    clips = [
        {'src': TAKE_A, 'from': 96.0, 'to': 97.5, 'at': 0.0},
        {'src': TAKE_A, 'from': 115.0, 'to': 116.5, 'at': 1.5},
        {'src': TAKE_A, 'from': 10.5, 'to': 12.0, 'at': 3.0},
        {'src': TAKE_A, 'from': 12.0, 'to': 13.6, 'at': 4.5},
        {'src': TAKE_A, 'from': 98.0, 'to': 102.2, 'at': 6.1},
    ]
    words = [('Steer.', 0.05, 1.45), ('Grow.', 1.55, 2.95), ('Outplay.', 3.05, 4.45), ("Or don't.", 4.75, 6.05)]
    for i, (w, a, b) in enumerate(words):
        p = cards.save(cards.hook(w, size=150), os.path.join(d, f'word{i}.png'))
        overlays.append({'src': p['path'], 'at': a, 'to': b, 'cx': 540, 'cy': 900, 'fade': 0.08, 'pop': True})
        audio.append(sfx('pop', a, 0.4))
    line = cards.save(cards.caption('A snake game where skill decides.', size=62, highlight='skill'), os.path.join(d, 'line.png'))
    overlays.append({'src': line['path'], 'at': 6.4, 'to': game_end, 'cx': 540, 'cy': 900, 'fade': 0.15, 'pop': True})
    for t in (1.5, 3.0, 4.5, 6.1):
        audio.append(sfx('whoosh', t - 0.15, 0.3))
    overlays.append(end_card(d, game_end, seconds, 'Play free in your browser.', 'No download. Practise against bots.'))
    audio.append(sfx('pop', game_end + 0.1, 0.35))
    return key, seconds, clips, overlays, audio


TAKE_B = os.path.join(CAP, 'takeB-1795915376971.mp4')


def v2_tips():
    """'3 tips for your first game': a micro-tutorial, every tip true to the game's rules, 24 s."""
    key, seconds, game_end = 'v2-three-tips', 24.0, 19.4
    d, overlays, audio = common(key, seconds, game_end)
    clips = [
        {'src': TAKE_B, 'from': 28.0, 'to': 30.6, 'at': 0.0},
        {'src': TAKE_B, 'from': 19.6, 'to': 25.4, 'at': 2.6},
        {'src': TAKE_B, 'from': 32.2, 'to': 38.2, 'at': 8.4},
        {'src': TAKE_B, 'from': 138.0, 'to': 143.0, 'at': 14.4},
    ]
    hook = cards.save(cards.hook('3 tips for your first game', size=118, max_w=800, accent_last=False), os.path.join(d, 'hook.png'))
    overlays.append({'src': hook['path'], 'at': 0.05, 'to': 2.55, 'cx': 540, 'cy': 860, 'fade': 0.08, 'pop': True})
    audio.append(sfx('pop', 0.05, 0.4))
    tips = [
        ('1', 'Boost to escape. It burns length.', 'length', 2.6, 8.4),
        ('2', 'When a snake dies, it spills everything. Get there first.', 'first', 8.4, 14.4),
        ('3', 'Head-on, the bigger snake always wins.', 'bigger', 14.4, game_end),
    ]
    for n, text, hi, a0, a1 in tips:
        num = cards.save(cards.hook(n, size=170), os.path.join(d, f'num{n}.png'))
        cap = cards.save(cards.caption(text, size=60, max_w=760, highlight=hi), os.path.join(d, f'tip{n}.png'))
        overlays.append({'src': num['path'], 'at': a0 + 0.05, 'to': a1, 'cx': 540, 'cy': 700, 'fade': 0.1, 'pop': True})
        overlays.append({'src': cap['path'], 'at': a0 + 0.25, 'to': a1, 'cx': 540, 'cy': 930, 'fade': 0.12, 'pop': True})
        audio.append(sfx('whoosh', a0 - 0.15, 0.3))
        audio.append(sfx('pop', a0 + 0.25, 0.4))
    overlays.append(end_card(d, game_end, seconds, 'Practise free against bots.', 'In your browser. No download.'))
    audio.append(sfx('pop', game_end + 0.1, 0.35))
    return key, seconds, clips, overlays, audio


TAKE_D = os.path.join(CAP, 'takeD-1795916277413.mp4')


def v3_pov():
    """'POV: you finally got big', then a greedy cut-off attempt and a crash. 15.5 s.

    Take D, one real life: grows from mass 84 to 202, our snake dies at 59.75 s next to the
    bot Kingsnake, which then collects the spill; we respawn small at 61.5 s.
    """
    key, seconds, game_end = 'v3-pov-greedy', 15.5, 11.6
    d, overlays, audio = common(key, seconds, game_end)
    clips = [
        {'src': TAKE_D, 'from': 48.0, 'to': 51.0, 'at': 0.0},
        {'src': TAKE_D, 'from': 54.0, 'to': 57.2, 'at': 3.0},
        {'src': TAKE_D, 'from': 57.2, 'to': 61.0, 'at': 6.2},
        {'src': TAKE_D, 'from': 62.0, 'to': 63.6, 'at': 10.0},
    ]
    beats = [
        ('hook', 'POV: you finally got big', 0.05, 2.95, 880),
        ('cap', 'so you try to cut him off', 3.05, 6.1, 900),
        ('cap', 'Bad idea.', 8.3, 10.0, 900),
        ('hook', 'Run it back.', 10.05, game_end, 880),
    ]
    for i, (kind, text, a0, a1, cy) in enumerate(beats):
        img = cards.hook(text, size=118, max_w=800) if kind == 'hook' else cards.caption(text, size=62)
        c = cards.save(img, os.path.join(d, f'beat{i}.png'))
        overlays.append({'src': c['path'], 'at': a0, 'to': a1, 'cx': 540, 'cy': cy, 'fade': 0.1, 'pop': True})
        audio.append(sfx('pop', a0, 0.4))
    for t in (3.0, 6.2, 10.0):
        audio.append(sfx('whoosh', t - 0.15, 0.3))
    overlays.append(end_card(d, game_end, seconds, 'Practise free against bots.', 'In your browser. No download.'))
    audio.append(sfx('pop', game_end + 0.1, 0.35))
    return key, seconds, clips, overlays, audio


VIDEOS = {'v1': v1_calm, 'v2': v2_tips, 'v3': v3_pov}


def render(builder):
    key, seconds, clips, overlays, audio = builder()
    os.makedirs(OUT, exist_ok=True)
    spec = {'out': os.path.join(OUT, f'{key}.mp4'), 'fps': 30, 'seconds': seconds,
            'clips': clips, 'overlays': overlays, 'audio': audio}
    path = os.path.join(card_dir(key), 'spec.json')
    json.dump(spec, open(path, 'w', encoding='utf-8'), indent=1)
    r = subprocess.run([BLENDER, '-b', '--factory-startup', '--python', os.path.join(HERE, 'ad.py'), '--', path],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    tail = [ln for ln in (r.stdout + r.stderr).splitlines() if 'AD RENDERED' in ln or 'Error' in ln or 'Traceback' in ln or 'error' in ln.lower()]
    print(key, 'exit', r.returncode, '\n'.join(tail[-12:]))


if __name__ == '__main__':
    for k in sys.argv[1:]:
        render(VIDEOS[k])
