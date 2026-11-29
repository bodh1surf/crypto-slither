"""Make a coin-free variant of the brand mascot script (for TikTok: no money imagery).

python -I tools/marketing/make_nocoin.py  -> writes data/marketing/mascot_nocoin.py, then:
  blender -b --python data/marketing/mascot_nocoin.py -- data/marketing/brand ""
The snake coils around a glowing teal food pellet (what snakes eat in the game) instead of a coin.
"""
import io
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
WORK = os.path.join(ROOT, 'data', 'marketing')  # gitignored working files
src = io.open(os.path.join(ROOT, 'tools', 'blender', 'mascot.py'), encoding='utf-8').read()
head, _, _ = src.partition('sc = reset()\ncoin()')
assert _, 'unexpected mascot.py layout'

pellet = '''

def pellet():
    """A soft, glowing food pellet in the game's teal, where the coin was."""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=0.62, location=(0, 0, 0))
    p = bpy.context.object
    bpy.ops.object.shade_smooth()
    m = bpy.data.materials.new("Pellet")
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    teal = srgb_to_linear((0.36, 0.86, 0.84))
    bsdf.inputs["Base Color"].default_value = (*teal, 1)
    bsdf.inputs["Roughness"].default_value = 0.25
    bsdf.inputs["Emission Color"].default_value = (*teal, 1)
    bsdf.inputs["Emission Strength"].default_value = 1.6
    p.data.materials.append(m)
    # A faint halo, like the pellets' glow in the arena.
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=0.9, location=(0, 0.15, 0))
    h = bpy.context.object
    bpy.ops.object.shade_smooth()
    hm = bpy.data.materials.new("Halo")
    hm.use_nodes = True
    hn = hm.node_tree
    hb = hn.nodes["Principled BSDF"]
    hb.inputs["Base Color"].default_value = (*teal, 1)
    hb.inputs["Alpha"].default_value = 0.12
    hb.inputs["Emission Color"].default_value = (*teal, 1)
    hb.inputs["Emission Strength"].default_value = 0.6
    try:
        hm.surface_render_method = "BLENDED"
    except Exception:
        pass
    h.data.materials.append(hm)
    return p


sc = reset()
pellet()
snake()
lights()
cam = camera((0.2, -8.4, 1.0), lens=55, target=(0.1, 0, 0.35))
render(os.path.join(OUT, "mark_nocoin.png"), 1024, 1024, True)
print("NOCOIN DONE", OUT)
'''
os.makedirs(WORK, exist_ok=True)
out = os.path.join(WORK, 'mascot_nocoin.py')
io.open(out, 'w', encoding='utf-8').write(head + pellet)
print(out)
