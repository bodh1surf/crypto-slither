"""Overlay graphics for the TikTok edits, drawn with Pillow in the game's own fonts.

Each function returns an RGBA image sized to its content, plus where its centre goes on
the 1080x1920 frame. Key text stays inside TikTok's safe zone (x 120-960, y 240-1260).
"""
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
WORK = os.path.join(ROOT, 'data', 'marketing')  # gitignored working files
FONTS = os.path.join(WORK, 'fonts')
W, H = 1080, 1920

WHITE = (255, 255, 255, 255)
INK = (10, 8, 20)
VIOLET = (139, 92, 246)
VIOLET_SOFT = (167, 139, 250)
TEAL = (94, 234, 212)


def font(name, size):
    return ImageFont.truetype(os.path.join(FONTS, name), size)


def _text_size(draw, text, f):
    l, t, r, b = draw.textbbox((0, 0), text, font=f)
    return r - l, b - t, l, t


def wrap(text, f, max_w):
    """Greedy word wrap to `max_w` pixels."""
    d = ImageDraw.Draw(Image.new('RGBA', (8, 8)))
    lines, cur = [], ''
    for word in text.split():
        trial = f'{cur} {word}'.strip()
        if _text_size(d, trial, f)[0] <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def hook(text, size=132, max_w=820, accent_last=False):
    """Big display title, white with a soft shadow (no box), centred."""
    f = font('ClashDisplay-700.ttf', size)
    lines = wrap(text, f, max_w)
    d = ImageDraw.Draw(Image.new('RGBA', (8, 8)))
    gap = int(size * 0.08)
    sizes = [_text_size(d, ln, f) for ln in lines]
    w = max(s[0] for s in sizes) + 80
    h = sum(s[1] for s in sizes) + gap * (len(lines) - 1) + 80
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    shadow = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ds, dt = ImageDraw.Draw(shadow), ImageDraw.Draw(img)
    y = 40
    for i, (ln, (tw, th, ox, oy)) in enumerate(zip(lines, sizes)):
        x = (w - tw) // 2 - ox
        last = accent_last and i == len(lines) - 1
        ds.text((x, y - oy + 6), ln, font=f, fill=(0, 0, 0, 200))
        dt.text((x, y - oy), ln, font=f, fill=(*VIOLET_SOFT, 255) if last else WHITE)
        y += th + gap
    shadow = shadow.filter(ImageFilter.GaussianBlur(14))
    return Image.alpha_composite(shadow, img)


def caption(text, size=58, max_w=760, highlight=None):
    """Caption in a rounded dark pill: 3-6 words a line, high contrast."""
    f = font('Inter-800.ttf', size)
    lines = wrap(text, f, max_w)
    d = ImageDraw.Draw(Image.new('RGBA', (8, 8)))
    pad_x, pad_y, gap = 44, 30, int(size * 0.28)
    sizes = [_text_size(d, ln, f) for ln in lines]
    lh = max(s[1] for s in sizes)
    w = max(s[0] for s in sizes) + pad_x * 2
    h = lh * len(lines) + gap * (len(lines) - 1) + pad_y * 2
    img = Image.new('RGBA', (w + 40, h + 40), (0, 0, 0, 0))
    sh = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((20, 26, 20 + w, 26 + h), radius=34, fill=(0, 0, 0, 120))
    sh = sh.filter(ImageFilter.GaussianBlur(12))
    img = Image.alpha_composite(img, sh)
    dr = ImageDraw.Draw(img)
    dr.rounded_rectangle((20, 20, 20 + w, 20 + h), radius=34, fill=(*INK, 214), outline=(255, 255, 255, 34), width=2)
    y = 20 + pad_y
    for ln, (tw, th, ox, oy) in zip(lines, sizes):
        x = 20 + (w - tw) // 2 - ox
        if highlight and highlight in ln:
            # one accent word, the rest white
            pre, post = ln.split(highlight, 1)
            cx = x
            for part, fill in ((pre, WHITE), (highlight, (*TEAL, 255)), (post, WHITE)):
                if part:
                    dr.text((cx, y - oy), part, font=f, fill=fill)
                    cx += dr.textlength(part, font=f)
        else:
            dr.text((x, y - oy), ln, font=f, fill=WHITE)
        y += lh + gap
    return img


def pill(text, size=34, fill=(*INK, 200), color=WHITE, dot=None):
    """Small label pill, e.g. "Practice mode vs bots"."""
    f = font('Inter-700.ttf', size)
    d = ImageDraw.Draw(Image.new('RGBA', (8, 8)))
    tw, th, ox, oy = _text_size(d, text, f)
    pad_x, pad_y = 26, 16
    dot_w = 26 if dot else 0
    w, h = tw + pad_x * 2 + dot_w, th + pad_y * 2
    img = Image.new('RGBA', (w + 8, h + 8), (0, 0, 0, 0))
    dr = ImageDraw.Draw(img)
    dr.rounded_rectangle((4, 4, 4 + w, 4 + h), radius=h // 2, fill=fill, outline=(255, 255, 255, 40), width=2)
    x = 4 + pad_x
    if dot:
        r = 8
        cy = 4 + h // 2
        dr.ellipse((x, cy - r, x + 2 * r, cy + r), fill=dot)
        x += dot_w
    dr.text((x - ox, 4 + pad_y - oy), text, font=f, fill=color)
    return img


def brand_pill(mark_path, size=40):
    """Mascot mark + "Snake Arena" wordmark in a pill (brand at 2-3 s, after the hook)."""
    f = font('ClashDisplay-700.ttf', size)
    d = ImageDraw.Draw(Image.new('RGBA', (8, 8)))
    s1 = _text_size(d, 'Snake', f)
    s2 = _text_size(d, 'Arena', f)
    mark = Image.open(mark_path).convert('RGBA').resize((76, 76), Image.LANCZOS)
    pad = 18
    w = pad + 76 + 12 + s1[0] + 10 + s2[0] + pad + 10
    h = 96
    img = Image.new('RGBA', (w + 8, h + 8), (0, 0, 0, 0))
    dr = ImageDraw.Draw(img)
    dr.rounded_rectangle((4, 4, 4 + w, 4 + h), radius=h // 2, fill=(*INK, 205), outline=(255, 255, 255, 40), width=2)
    img.alpha_composite(mark, (4 + pad - 4, 4 + (h - 76) // 2))
    x = 4 + pad + 76 + 8
    ty = 4 + (h - s1[1]) // 2 - s1[3]
    dr.text((x - s1[2], ty), 'Snake', font=f, fill=WHITE)
    dr.text((x + s1[0] + 10 - s2[2], ty), 'Arena', font=f, fill=(*VIOLET_SOFT, 255))
    return img


def end_card(mark_path, line1, line2):
    """Full-frame end card: deep violet glow, the mascot, the name and one plain call to action."""
    img = Image.new('RGBA', (W, H), (*INK, 255))
    # radial violet glow
    glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for i, a in enumerate(range(150, 0, -6)):
        r = 900 - i * 30
        gd.ellipse((W / 2 - r, 820 - r, W / 2 + r, 820 + r), fill=(*VIOLET, max(0, 6 + i // 3)))
    glow = glow.filter(ImageFilter.GaussianBlur(60))
    img = Image.alpha_composite(img, glow)
    # faint dot lattice (the lobby's background motif)
    dots = ImageDraw.Draw(img)
    for y in range(40, H, 52):
        for x in range(26, W, 52):
            dots.ellipse((x - 1.5, y - 1.5, x + 1.5, y + 1.5), fill=(255, 255, 255, 18))
    mark = Image.open(mark_path).convert('RGBA').resize((600, 600), Image.LANCZOS)
    img.alpha_composite(mark, ((W - 600) // 2, 420))
    dr = ImageDraw.Draw(img)
    f = font('ClashDisplay-700.ttf', 128)
    s1 = _text_size(dr, 'Snake', f)
    s2 = _text_size(dr, 'Arena', f)
    total = s1[0] + 24 + s2[0]
    x = (W - total) // 2
    y = 1060
    dr.text((x - s1[2], y - s1[3]), 'Snake', font=f, fill=WHITE)
    dr.text((x + s1[0] + 24 - s2[2], y - s2[3]), 'Arena', font=f, fill=(*VIOLET_SOFT, 255))
    f2 = font('Inter-800.ttf', 56)
    t2 = _text_size(dr, line1, f2)
    dr.text(((W - t2[0]) // 2 - t2[2], 1230 - t2[3]), line1, font=f2, fill=WHITE)
    f3 = font('Inter-500.ttf', 40)
    t3 = _text_size(dr, line2, f3)
    dr.text(((W - t3[0]) // 2 - t3[2], 1320 - t3[3]), line2, font=f3, fill=(207, 200, 239, 255))
    return img


def save(img, path):
    img.save(path)
    return {'path': path, 'w': img.width, 'h': img.height}
