"""Original, royalty-free audio for the ads: a calm synth bed plus two UI sounds.

python -I music.py <out_dir> <seconds>
Writes bed_<seconds>.wav, pop.wav, whoosh.wav (48 kHz, 16-bit stereo).
"""
import os
import sys
import wave

import numpy as np

SR = 48_000
BPM = 100
BEAT = 60 / BPM
rng = np.random.default_rng(7)  # fixed seed: the same audio every run


def note_hz(n):  # MIDI note -> Hz
    return 440.0 * 2 ** ((n - 69) / 12)


def env(n, a, d, s, r_len, total):
    """ADSR envelope of `total` samples (a, d, r_len in samples, s level)."""
    e = np.ones(total) * s
    a = max(1, min(a, total))
    e[:a] = np.linspace(0, 1, a)
    dd = max(1, min(d, total - a))
    e[a:a + dd] = np.linspace(1, s, dd)
    rr = max(1, min(r_len, total))
    e[-rr:] *= np.linspace(1, 0, rr)
    return e


def lowpass(x, cutoff):
    k = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):  # one-pole filter
        acc = (1 - k) * x[i] + k * acc
        y[i] = acc
    return y


def pad_chord(notes, seconds):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for m in notes:
        for det in (-0.08, 0.0, 0.07):  # slight detune for width
            f = note_hz(m + det)
            # soft saw from a few harmonics
            for h in range(1, 6):
                out += np.sin(2 * np.pi * f * h * t) / (h * 1.6)
    out *= env(n, int(0.6 * SR), int(0.4 * SR), 0.8, int(0.5 * SR), n)
    return out / (len(notes) * 3 * 2.2)


def pluck(m, seconds=0.5):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    f = note_hz(m)
    x = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * 2 * f * t) + 0.12 * np.sin(2 * np.pi * 3 * f * t)
    return x * np.exp(-t * 7.0) * 0.32


def kick():
    n = int(0.35 * SR)
    t = np.arange(n) / SR
    f = 50 + 70 * np.exp(-t * 28)
    phase = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(phase) * np.exp(-t * 9) * 0.55


def hat():
    n = int(0.06 * SR)
    x = rng.standard_normal(n)
    x = x - lowpass(x, 6000)  # high-pass
    return x * np.exp(-np.arange(n) / SR * 70) * 0.06


def place(buf, clip, at):
    i = int(at * SR)
    j = min(len(buf), i + len(clip))
    if i < len(buf):
        buf[i:j] += clip[: j - i]


def bed(seconds):
    n = int(seconds * SR)
    mix = np.zeros(n)
    # Am - F - C - G, one chord per bar (4 beats)
    chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]
    arps = [[69, 72, 76, 72], [65, 69, 72, 69], [64, 67, 72, 67], [67, 71, 74, 71]]
    bar = 4 * BEAT
    b = 0
    while b * bar < seconds:
        c = b % 4
        place(mix, pad_chord(chords[c], bar + 0.4), b * bar)
        for e in range(8):  # eighth-note arpeggio
            place(mix, pluck(arps[c][e % 4] + (12 if e >= 4 and b % 2 else 0)), b * bar + e * BEAT / 2)
        for k in (0, 2):
            place(mix, kick(), b * bar + k * BEAT)
        for h in range(4):
            place(mix, hat(), b * bar + h * BEAT + BEAT / 2)
        b += 1
    # a little space: two feedback echoes
    d = int(0.375 * SR)
    wet = np.zeros(n)
    wet[d:] += mix[:-d] * 0.28
    wet[2 * d:] += mix[:-2 * d] * 0.12
    mix = mix + wet
    # fade in 0.3 s, fade out 1.5 s
    fi, fo = int(0.3 * SR), int(1.5 * SR)
    mix[:fi] *= np.linspace(0, 1, fi)
    mix[-fo:] *= np.linspace(1, 0, fo)
    return mix


def pop():
    n = int(0.18 * SR)
    t = np.arange(n) / SR
    f = 660 + 500 * np.exp(-t * 40)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 22)
    return x * 0.35


def whoosh():
    n = int(0.45 * SR)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    out = np.zeros(n)
    acc = 0.0
    for i in range(n):  # sweeping low-pass
        cutoff = 300 + 5000 * (i / n)
        k = np.exp(-2 * np.pi * cutoff / SR)
        acc = (1 - k) * x[i] + k * acc
        out[i] = acc
    shape = np.sin(np.pi * t / t[-1]) ** 2
    return out * shape * 0.5


def write(path, mono, width=0.0):
    peak = np.max(np.abs(mono)) or 1.0
    mono = mono / peak * 0.85
    left = mono
    right = np.roll(mono, int(width * SR)) if width else mono
    data = (np.stack([left, right], axis=1) * 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())
    print('wrote', path)


if __name__ == '__main__':
    out, secs = sys.argv[1], float(sys.argv[2])
    os.makedirs(out, exist_ok=True)
    write(os.path.join(out, f'bed_{int(secs)}.wav'), bed(secs), width=0.012)
    write(os.path.join(out, 'pop.wav'), pop())
    write(os.path.join(out, 'whoosh.wav'), whoosh())
