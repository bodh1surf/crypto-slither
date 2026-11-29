"""Blender: assemble one vertical ad from a JSON spec and render it to H.264 MP4.

blender -b --factory-startup --python ad.py -- <spec.json>

spec = {
  "out": "C:/.../ad.mp4", "fps": 30, "seconds": 15.0,
  "clips":    [{"src": ".mp4", "from": 12.0, "to": 14.5, "at": 0.0}],
  "overlays": [{"src": ".png", "at": 0.2, "to": 1.6, "cx": 540, "cy": 980, "fade": 0.12, "pop": true}],
  "audio":    [{"src": ".wav", "at": 0.0, "to": 15.0, "volume": 0.8, "fade_out": 1.0}]
}
Positions are pixels on the 1080x1920 frame, top-left origin.
"""
import json
import sys

import bpy

spec = json.load(open(sys.argv[sys.argv.index('--') + 1], encoding='utf-8'))
W, H = 1080, 1920
FPS = int(spec.get('fps', 30))
total = int(round(spec['seconds'] * FPS))
f = lambda s: 1 + int(round(s * FPS))  # seconds -> frame (frames start at 1)

scene = bpy.context.scene
scene.render.resolution_x, scene.render.resolution_y = W, H
scene.render.resolution_percentage = 100
scene.render.fps = FPS
scene.frame_start, scene.frame_end = 1, total
scene.view_settings.view_transform = 'Standard'
try:
    scene.sequencer_colorspace_settings.name = 'sRGB'
except Exception:
    pass
ed = scene.sequence_editor_create()
strips = ed.strips if hasattr(ed, 'strips') else ed.sequences


def trim(s, start, end):
    """Show the strip only from frame `start` to `end` (exclusive)."""
    s.frame_final_end = end
    s.frame_final_start = start


for i, c in enumerate(spec.get('clips', [])):
    at, a, b = f(c['at']), c['from'], c['to']
    s = strips.new_movie(f'clip{i}', c['src'], channel=1 + i, frame_start=1)
    # Browser recordings can come out below 30 fps when the machine is busy. Retime them so
    # they play at real speed in the 30 fps edit (never faster or slower than the game).
    if s.fps and abs(s.fps - FPS) > 0.3:
        src = s.frame_final_duration
        keys = s.retiming_keys
        keys.add(timeline_frame=1)
        keys[len(keys) - 1].timeline_frame = 1 + int(round(src * FPS / s.fps))
    s.frame_start = at - int(round(a * FPS))
    trim(s, at, at + int(round((b - a) * FPS)))
    if c.get('zoom'):
        s.transform.scale_x = s.transform.scale_y = float(c['zoom'])

for i, o in enumerate(spec.get('overlays', [])):
    ch = 20 + i
    s = strips.new_image(f'ov{i}', o['src'], channel=ch, frame_start=f(o['at']), fit_method='ORIGINAL')
    start, end = f(o['at']), f(o['to'])
    trim(s, start, end)
    s.blend_type = 'ALPHA_OVER'
    s.transform.offset_x = o.get('cx', W / 2) - W / 2
    s.transform.offset_y = H / 2 - o.get('cy', H / 2)
    fade = max(1, int(round(o.get('fade', 0.12) * FPS)))
    if o.get('fade', 0.12) > 0:
        s.blend_alpha = 0.0
        s.keyframe_insert('blend_alpha', frame=start)
        s.blend_alpha = 1.0
        s.keyframe_insert('blend_alpha', frame=start + fade)
        if not o.get('hold_end'):
            s.keyframe_insert('blend_alpha', frame=max(start + fade, end - fade))
            s.blend_alpha = 0.0
            s.keyframe_insert('blend_alpha', frame=end)
    if o.get('pop'):
        for fr, sc in ((start, 0.86), (start + 4, 1.04), (start + 7, 1.0)):
            s.transform.scale_x = s.transform.scale_y = sc
            s.transform.keyframe_insert('scale_x', frame=fr)
            s.transform.keyframe_insert('scale_y', frame=fr)
    if o.get('drift'):  # a slow push-in, for the end card
        s.transform.scale_x = s.transform.scale_y = 1.0
        s.transform.keyframe_insert('scale_x', frame=start)
        s.transform.keyframe_insert('scale_y', frame=start)
        s.transform.scale_x = s.transform.scale_y = float(o['drift'])
        s.transform.keyframe_insert('scale_x', frame=end)
        s.transform.keyframe_insert('scale_y', frame=end)

for i, a in enumerate(spec.get('audio', [])):
    s = strips.new_sound(f'snd{i}', a['src'], channel=60 + i, frame_start=f(a['at']))
    if a.get('to') is not None:
        trim(s, f(a['at']), min(f(a['to']), s.frame_final_end))
    s.volume = float(a.get('volume', 1.0))
    if a.get('fade_out'):
        end = s.frame_final_end
        s.keyframe_insert('volume', frame=end - int(a['fade_out'] * FPS))
        s.volume = 0.0
        s.keyframe_insert('volume', frame=end)

r = scene.render
try:
    r.image_settings.media_type = 'VIDEO'
except Exception:
    pass
r.image_settings.file_format = 'FFMPEG'
r.ffmpeg.format = 'MPEG4'
r.ffmpeg.codec = 'H264'
r.ffmpeg.constant_rate_factor = 'HIGH'
r.ffmpeg.ffmpeg_preset = 'GOOD'
r.ffmpeg.gopsize = FPS
r.ffmpeg.audio_codec = 'AAC'
r.ffmpeg.audio_bitrate = 192
r.ffmpeg.audio_channels = 'STEREO'
r.ffmpeg.audio_mixrate = 48000
r.use_sequencer = True
r.filepath = spec['out']
bpy.ops.render.render(animation=True)
print('AD RENDERED', spec['out'], total, 'frames')
