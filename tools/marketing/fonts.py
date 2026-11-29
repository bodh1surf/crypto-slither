"""Make static TTF instances of the game's own fonts (Inter, Clash Display) for Blender text."""
import os
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
WORK = os.path.join(ROOT, 'data', 'marketing')  # gitignored working files
SRC = os.path.join(ROOT, 'apps', 'client', 'public', 'fonts')
OUT = os.path.join(WORK, 'fonts')
os.makedirs(OUT, exist_ok=True)

for src, name, weights in [
    ('InterVariable.woff2', 'Inter', [500, 700, 800]),
    ('ClashDisplay-Variable.woff2', 'ClashDisplay', [600, 700]),
]:
    for w in weights:
        f = TTFont(os.path.join(SRC, src))
        f.flavor = None
        axes = {a.axisTag: (a.minValue, a.maxValue) for a in f['fvar'].axes}
        loc = {'wght': max(axes['wght'][0], min(axes['wght'][1], w))}
        for tag, (lo, hi) in axes.items():
            if tag != 'wght':
                loc[tag] = None if False else lo if tag != 'opsz' else hi
        inst = instancer.instantiateVariableFont(f, loc)
        path = os.path.join(OUT, f'{name}-{w}.ttf')
        inst.save(path)
        print(path, os.path.getsize(path))
