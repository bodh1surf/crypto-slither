"""Blender: print a video's size/length and save stills at given seconds.

blender -b --factory-startup --python frames.py -- <video> <out_dir> <sec> [<sec> ...]
"""
import os
import sys
import bpy

argv = sys.argv[sys.argv.index('--') + 1:]
video, out = argv[0], argv[1]
secs = [float(x) for x in argv[2:]]
os.makedirs(out, exist_ok=True)

scene = bpy.context.scene
scene.sequence_editor_create()
seqs = scene.sequence_editor.strips if hasattr(scene.sequence_editor, 'strips') else scene.sequence_editor.sequences
strip = seqs.new_movie('v', video, channel=1, frame_start=1)
fps = (getattr(strip, 'fps', 0) or 30.0)
print('RAW fps', getattr(strip, 'fps', None), 'duration', strip.frame_final_duration)
w, h = strip.elements[0].orig_width, strip.elements[0].orig_height
print(f'VIDEO {w}x{h} frames={strip.frame_final_duration} fps={fps:.2f} seconds={strip.frame_final_duration / fps:.1f}')
scene.render.resolution_x, scene.render.resolution_y = w, h
scene.render.resolution_percentage = 50
scene.render.fps = int(round(fps))
scene.frame_end = strip.frame_final_duration
scene.render.image_settings.file_format = 'JPEG'
for s in secs:
    f = 1 + int(s * fps)
    if f > strip.frame_final_duration:
        continue
    scene.frame_set(f)
    scene.render.filepath = os.path.join(out, f'still_{s:05.1f}.jpg')
    bpy.ops.render.render(write_still=True)
    print('STILL', scene.render.filepath)
