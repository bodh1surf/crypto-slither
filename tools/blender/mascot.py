"""
Snake Arena brand renders: a glossy violet snake coiled around a gold coin.

Run with Blender 5.x in background mode (no window needed):

  "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe" -b --python tools/blender/mascot.py -- <out_dir> <font_dir>

Writes to <out_dir>:
  mark.png   1024x1024, transparent  (logo mark / app icon source)
  hero.png   1600x900,  transparent  (lobby header art)
  og.png     1200x630,  opaque       (social share card with the name)
  mascot.blend                       (the scene, for later edits)
All geometry and materials are procedural; nothing is downloaded.
"""
import math
import os
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "brand-out")
FONTS = argv[1] if len(argv) > 1 else ""
os.makedirs(OUT, exist_ok=True)

VIOLET = (0.486, 0.227, 0.929)  # #7c3aed (a touch deeper than the UI violet; reads better lit)
VIOLET_DEEP = (0.25, 0.08, 0.62)
GOLD = (0.96, 0.77, 0.26)  # #f5c542
BG_LIGHT = (0.957, 0.953, 0.976)  # #f4f3f9
INK = (0.082, 0.071, 0.122)  # #15121f


def srgb_to_linear(c):
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = 64
    sc.cycles.use_denoising = True
    # Standard keeps brand colours exact (AgX desaturated the violet and greyed the text).
    sc.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("World")
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (*srgb_to_linear(BG_LIGHT), 1)
    bg.inputs["Strength"].default_value = 0.6
    return sc


def material(name, color, metallic=0.0, roughness=0.4, coat=0.0, scales=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*srgb_to_linear(color), 1)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in p.inputs:
        p.inputs["Coat Weight"].default_value = coat
        p.inputs["Coat Roughness"].default_value = 0.08
    if scales:
        # Scales: a Voronoi pattern drives both a darker edge colour and a bump.
        tc = nt.nodes.new("ShaderNodeTexCoord")
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (22, 6, 6)
        vo = nt.nodes.new("ShaderNodeTexVoronoi")
        vo.inputs["Scale"].default_value = 1.0
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.35
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.0
        ramp.color_ramp.elements[0].color = (*srgb_to_linear(color), 1)
        ramp.color_ramp.elements[1].position = 0.9
        ramp.color_ramp.elements[1].color = (*srgb_to_linear(VIOLET_DEEP), 1)
        nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
        nt.links.new(mp.outputs["Vector"], vo.inputs["Vector"])
        nt.links.new(vo.outputs["Distance"], bump.inputs["Height"])
        nt.links.new(vo.outputs["Distance"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], p.inputs["Base Color"])
        nt.links.new(bump.outputs["Normal"], p.inputs["Normal"])
    return m


def flat(name, color):
    """Unlit colour: renders exactly as the brand hex (text, card background)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*srgb_to_linear(color), 1)
    em.inputs["Strength"].default_value = 1.0
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return m


def coin():
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=1.0, depth=0.22, location=(0, 0, 0))
    c = bpy.context.object
    c.rotation_euler = (math.radians(90), 0, 0)
    bev = c.modifiers.new("bevel", "BEVEL")
    bev.width = 0.05
    bev.segments = 4
    bpy.ops.object.shade_smooth()
    c.data.materials.append(material("Gold", GOLD, metallic=1.0, roughness=0.22))
    # A raised rim on the face, so it reads as a coin and not a disc.
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.78, minor_radius=0.045, location=(0, -0.11, 0), rotation=(math.radians(90), 0, 0)
    )
    rim = bpy.context.object
    bpy.ops.object.shade_smooth()
    rim.data.materials.append(c.data.materials[0])
    clash_path = os.path.join(FONTS, "ClashDisplay-Bold.otf")
    if os.path.exists(clash_path):
        bpy.ops.object.text_add(location=(0, -0.115, -0.02), rotation=(math.radians(90), 0, 0))
        s_obj = bpy.context.object
        s_obj.data.body = "S"
        s_obj.data.font = bpy.data.fonts.load(clash_path)
        s_obj.data.size = 1.05
        s_obj.data.align_x = "CENTER"
        s_obj.data.align_y = "CENTER"
        s_obj.data.extrude = 0.03
        s_obj.data.bevel_depth = 0.012
        s_obj.data.materials.append(material("Gold emboss", (0.85, 0.62, 0.14), metallic=1.0, roughness=0.3))
    return c


def snake():
    cu = bpy.data.curves.new("SnakeBody", "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = 0.27
    cu.bevel_resolution = 8
    cu.resolution_u = 24
    cu.use_fill_caps = True
    sp = cu.splines.new("NURBS")
    n = 46
    sp.points.add(n - 1)
    for i in range(n):
        t = i / (n - 1)
        a = math.radians(-120) + t * math.radians(560)  # just over one and a half turns
        r = 1.42 - 0.12 * t
        x = r * math.cos(a)
        z = r * math.sin(a)
        y = 0.42 * math.sin(a * 1.0 + 0.6)  # weaves in front of and behind the coin
        if t > 0.86:  # the neck lifts away from the coin towards the camera
            k = (t - 0.86) / 0.14
            z += 0.55 * k
            y -= 0.6 * k
        sp.points[i].co = (x, y, z, 1)
        sp.points[i].radius = 0.25 + 1.0 * t ** 1.4  # thin tail -> thick neck
    sp.order_u = 4
    sp.use_endpoint_u = True
    ob = bpy.data.objects.new("Snake", cu)
    bpy.context.collection.objects.link(ob)
    cu.materials.append(material("Violet scales", VIOLET, roughness=0.32, coat=0.6, scales=True))
    head_co = sp.points[n - 1].co
    hx, hy, hz = head_co[0], head_co[1], head_co[2]
    # Head: a slightly flattened sphere, with eyes looking at the viewer.
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.42, location=(hx, hy - 0.05, hz + 0.05), segments=48, ring_count=24)
    head = bpy.context.object
    head.scale = (1.15, 1.0, 0.85)
    bpy.ops.object.shade_smooth()
    head.data.materials.append(cu.materials[0])
    white = material("Eye white", (1, 1, 1), roughness=0.15, coat=1.0)
    pupil = material("Pupil", (0.05, 0.04, 0.09), roughness=0.1, coat=1.0)
    for side in (-1, 1):
        ex, ey, ez = hx + side * 0.19, hy - 0.4, hz + 0.08
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.12, location=(ex, ey, ez), segments=32, ring_count=16)
        e = bpy.context.object
        bpy.ops.object.shade_smooth()
        e.data.materials.append(white)
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.06, location=(ex, ey - 0.08, ez + 0.01), segments=24, ring_count=12)
        pp = bpy.context.object
        bpy.ops.object.shade_smooth()
        pp.data.materials.append(pupil)
    # A small smile (a short arc), so the mascot reads as friendly.
    sm = bpy.data.curves.new("Smile", "CURVE")
    sm.dimensions = "3D"
    sm.bevel_depth = 0.02
    sm.bevel_resolution = 4
    sm.use_fill_caps = True
    arc = sm.splines.new("NURBS")
    k = 9
    arc.points.add(k - 1)
    for i in range(k):
        a = math.radians(200 + 140 * i / (k - 1))  # lower part of a circle
        arc.points[i].co = (hx + 0.15 * math.cos(a), hy - 0.43, hz - 0.06 + 0.1 * math.sin(a), 1)
    arc.order_u = 4
    arc.use_endpoint_u = True
    smile = bpy.data.objects.new("Smile", sm)
    bpy.context.collection.objects.link(smile)
    sm.materials.append(pupil)
    return ob


def lights():
    def area(name, loc, power, size, color=(1, 1, 1)):
        d = bpy.data.lights.new(name, "AREA")
        d.energy = power
        d.size = size
        d.color = color
        o = bpy.data.objects.new(name, d)
        o.location = loc
        bpy.context.collection.objects.link(o)
        direction = -o.location.normalized()
        o.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    area("Key", (-4.5, -5.5, 5.0), 1600, 5)
    area("Fill", (5.0, -4.5, 1.0), 450, 6, (0.92, 0.9, 1.0))
    area("Rim", (2.5, 5.0, 3.5), 1100, 3, (0.75, 0.6, 1.0))


def camera(loc, lens=55, target=(0, 0, 0.1)):
    d = bpy.data.cameras.new("Camera")
    d.lens = lens
    o = bpy.data.objects.new("Camera", d)
    bpy.context.collection.objects.link(o)
    o.location = loc
    from mathutils import Vector

    direction = Vector(target) - Vector(loc)
    o.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = o
    return o


def render(path, w, h, transparent):
    sc = bpy.context.scene
    sc.render.resolution_x = w
    sc.render.resolution_y = h
    sc.render.film_transparent = transparent
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)


sc = reset()
coin()
snake()
lights()
cam = camera((0.2, -8.4, 1.0), lens=55, target=(0.1, 0, 0.35))
render(os.path.join(OUT, "mark.png"), 1024, 1024, True)

cam.location = (1.4, -8.6, 1.5)
cam.data.lens = 50
from mathutils import Vector

cam.rotation_euler = (Vector((0.1, 0, 0.35)) - cam.location).to_track_quat("-Z", "Y").to_euler()
render(os.path.join(OUT, "hero.png"), 1600, 900, True)

# Share card: the mascot on the left, the name and line on the right, on the light background.
# Shrink the mascot about the origin and move it left so the whole snake fits the card.
for o in bpy.context.scene.objects:
    if o.type in {"MESH", "CURVE", "FONT"}:
        o.location *= 0.8
        o.scale *= 0.8
        o.location.x -= 2.35
        o.location.z -= 0.32
bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 3.0, 0), rotation=(math.radians(90), 0, 0))
plane = bpy.context.object
plane.data.materials.append(flat("Card", BG_LIGHT))


def text(body, size, loc, color, font_file):
    bpy.ops.object.text_add(location=loc, rotation=(math.radians(90), 0, 0))
    t = bpy.context.object
    t.data.body = body
    t.data.size = size
    t.data.align_x = "LEFT"
    if font_file and os.path.exists(font_file):
        t.data.font = bpy.data.fonts.load(font_file)
    t.data.materials.append(flat("Text " + body[:6], color))
    return t


clash = os.path.join(FONTS, "ClashDisplay-Bold.otf")
inter = os.path.join(FONTS, "Inter-SemiBold.ttf")
text("Snake", 0.92, (0.35, -0.2, 0.32), INK, clash)
text("Arena", 0.92, (0.35, -0.2, -0.62), VIOLET, clash)
text("Skill-based. Player vs player.", 0.26, (0.38, -0.2, -1.18), (0.42, 0.40, 0.52), inter)
cam.location = (0.45, -10.2, 0.05)
cam.data.lens = 50
cam.rotation_euler = (Vector((0.45, 0, -0.05)) - cam.location).to_track_quat("-Z", "Y").to_euler()
render(os.path.join(OUT, "og.png"), 1200, 630, False)

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "mascot.blend"))
print("BRAND RENDERS DONE", OUT)
