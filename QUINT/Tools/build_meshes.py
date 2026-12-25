"""Model the console, notes and both stages, and export them for Unreal.

Run: blender --background --factory-startup --python Tools/build_meshes.py
Everything is authored in Unreal space (centimetres, X forward, Y right, Z up) at its final world position.
Material slot names are the contract with AQuintStage, which assigns the live materials.
"""
import math
import random
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

OUT = Path(__file__).resolve().parent.parent / "SourceArt" / "Meshes"

# The gameplay camera (mirrored in QuintStage.cpp). `at` turns a pixel of the 1344x756 reference into a position.
CAMERA, PITCH, FOCAL = Vector((0, 0, 286)), math.radians(17.8), 876.0
FLOOR, CEILING = -260.0, 540.0


def at(px, py, depth):
    right, down = (px - 672) / FOCAL * depth, (py - 378) / FOCAL * depth
    c, s = math.cos(PITCH), math.sin(PITCH)
    return CAMERA + Vector((depth * c - down * s, right, -depth * s - down * c))


def frame(origin, yaw=0.0, pitch=0.0, roll=0.0):
    """Local space whose -X faces the player when yaw is 0. Positive yaw turns clockwise seen from above."""
    return (Matrix.Translation(origin) @ Matrix.Rotation(math.radians(yaw), 4, "Z")
            @ Matrix.Rotation(math.radians(pitch), 4, "Y") @ Matrix.Rotation(math.radians(roll), 4, "X"))


class Model:
    def __init__(self, name):
        self.name, self.bm, self.slots, self.xf = name, bmesh.new(), [], Matrix.Identity(4)
        self.uv = self.bm.loops.layers.uv.new("UVMap")

    def slot(self, name):
        if name not in self.slots:
            self.slots.append(name)
        return self.slots.index(name)

    def merge(self, part, mat, xf):
        """Copy a temporary bmesh in, box-projecting UVs at one unit per metre."""
        index, uv, full = self.slot(mat), self.uv, self.xf @ xf
        part.normal_update()
        verts = {v: self.bm.verts.new(full @ v.co) for v in part.verts}
        for face in part.faces:
            new = self.bm.faces.new([verts[v] for v in face.verts])
            new.material_index = index
            n = face.normal
            axis = max(range(3), key=lambda i: abs(n[i]))
            for loop, source in zip(new.loops, face.verts):
                co = source.co / 100
                loop[uv].uv = [(co.y, co.z), (co.x, co.z), (co.x, co.y)][axis]
        part.free()

    def box(self, mat, center, size, bevel=0.0, xf=None, segments=2):
        part = bmesh.new()
        bmesh.ops.create_cube(part, size=1)
        for v in part.verts:
            v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
        if bevel:
            bmesh.ops.bevel(part, geom=part.edges[:], offset=min(bevel, min(size) * 0.49), segments=segments,
                            profile=0.5, affect="EDGES")
        self.merge(part, mat, (xf or Matrix.Identity(4)) @ Matrix.Translation(center))

    def span(self, mat, low, high, bevel=0.0):
        low, high = Vector(low), Vector(high)
        self.box(mat, (low + high) / 2, high - low, bevel)

    def cylinder(self, mat, a, b, r1, r2=None, sides=24, caps=True):
        a, b = Vector(a), Vector(b)
        part = bmesh.new()
        bmesh.ops.create_cone(part, cap_ends=caps, segments=sides, radius1=r1, radius2=r1 if r2 is None else r2,
                              depth=(b - a).length)
        turn = Vector((0, 0, 1)).rotation_difference(b - a).to_matrix().to_4x4()
        self.merge(part, mat, Matrix.Translation((a + b) / 2) @ turn)

    def polyline(self, mat, points, radius, sides=8):
        for a, b in zip(points, points[1:]):
            self.cylinder(mat, a, b, radius, sides=sides)

    def prism(self, mat, outline, depth, bevel=0.0, x=0.0):
        """Extrude a (y, z) outline from x to x + depth."""
        part = bmesh.new()
        face = part.faces.new([part.verts.new((x, y, z)) for y, z in outline])
        extruded = bmesh.ops.extrude_face_region(part, geom=[face])
        bmesh.ops.translate(part, verts=[g for g in extruded["geom"] if isinstance(g, bmesh.types.BMVert)],
                            vec=(depth, 0, 0))
        bmesh.ops.recalc_face_normals(part, faces=part.faces[:])
        if bevel:
            bmesh.ops.bevel(part, geom=part.edges[:], offset=bevel, segments=2, profile=0.5, affect="EDGES")
        self.merge(part, mat, Matrix.Identity(4))

    def rounded(self, size, radius, steps=5):
        w, h = size[0] / 2 - radius, size[1] / 2 - radius
        return [(sx * w + radius * math.cos(math.radians(q * 90 + 90 * i / steps)),
                 sy * h + radius * math.sin(math.radians(q * 90 + 90 * i / steps)))
                for q, (sx, sy) in enumerate([(1, 1), (-1, 1), (-1, -1), (1, -1)]) for i in range(steps + 1)]

    def slab(self, mat, center, size, height, radius, bevel=0.0):
        """Rounded rectangle lying flat (x by y), extruded up from center.z."""
        part = bmesh.new()
        ring = self.rounded(size, radius)
        face = part.faces.new([part.verts.new((x, y, 0)) for x, y in ring])
        extruded = bmesh.ops.extrude_face_region(part, geom=[face])
        bmesh.ops.translate(part, verts=[g for g in extruded["geom"] if isinstance(g, bmesh.types.BMVert)],
                            vec=(0, 0, height))
        bmesh.ops.recalc_face_normals(part, faces=part.faces[:])
        if bevel:
            top = [e for e in part.edges if all(v.co.z > height - 1e-4 for v in e.verts)]
            bmesh.ops.bevel(part, geom=top, offset=bevel, segments=3, profile=0.5, affect="EDGES")
        self.merge(part, mat, Matrix.Translation(center))

    def ring(self, mat, center, size, width, height, radius):
        """Flat rounded-rectangle ring, used for the glowing rims."""
        part = bmesh.new()
        outer = self.rounded(size, radius)
        inner = self.rounded((size[0] - 2 * width, size[1] - 2 * width), max(radius - width, 0.5))
        loops = [[part.verts.new((x, y, z)) for x, y in line]
                 for line, z in ((outer, 0), (outer, height), (inner, height), (inner, 0))]
        count = len(outer)
        for a, b in zip(loops, loops[1:] + loops[:1]):
            for i in range(count):
                part.faces.new((a[i], a[(i + 1) % count], b[(i + 1) % count], b[i]))
        bmesh.ops.recalc_face_normals(part, faces=part.faces[:])
        self.merge(part, mat, Matrix.Translation(center))

    def quad(self, mat, corners):
        """Screen with 0..1 UVs; corners run top-left, top-right, bottom-right, bottom-left as the player sees it."""
        verts = [self.bm.verts.new(self.xf @ Vector(c)) for c in corners]
        face = self.bm.faces.new(verts)
        face.material_index = self.slot(mat)
        for loop, uv in zip(face.loops, [(0, 1), (1, 1), (1, 0), (0, 0)]):
            loop[self.uv].uv = uv

    def screen(self, mat, x, y0, y1, z0, z1):
        self.quad(mat, [(x, y0, z1), (x, y1, z1), (x, y1, z0), (x, y0, z0)])

    def export(self, folder, subdivide=0.0):
        if subdivide:  # the highway bends in the vertex shader, so it needs vertices along its length
            edges = [e for e in self.bm.edges if e.calc_length() > subdivide]
            while edges:
                bmesh.ops.subdivide_edges(self.bm, edges=edges, cuts=1, use_grid_fill=True)
                edges = [e for e in self.bm.edges if e.calc_length() > subdivide]
        for v in self.bm.verts:  # Unreal (left-handed) -> Blender (right-handed) metres
            v.co = Vector((v.co.x, -v.co.y, v.co.z)) / 100
        bmesh.ops.reverse_faces(self.bm, faces=self.bm.faces[:])
        # Blender's glTF exporter flips V; screens and box-projected parts do not depend on it.
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for name in self.slots:
            mesh.materials.append(bpy.data.materials.get(name) or bpy.data.materials.new(name))
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(38))
        thing = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(thing)
        bpy.ops.object.select_all(action="DESELECT")
        thing.select_set(True)
        target = OUT / folder
        target.mkdir(parents=True, exist_ok=True)
        bpy.ops.export_scene.gltf(filepath=str(target / f"{self.name}.glb"), use_selection=True,
                                  export_format="GLB", export_materials="EXPORT", export_yup=True)


# ---------------------------------------------------------------- console

def track(lanes):
    """The highway, its rails and the console in front, as wide as the lanes it carries."""
    w = lanes * 50
    m = Model(f"SM_Highway{lanes}")
    m.span("HwSurface", (466, -w, -14), (2290, w, 0))
    for i in range(lanes + 1):
        y = -w + i * 100
        m.span("HwTrim", (466, y - 1.6, -1), (2290, y + 1.6, 1.6))
    for side in (-1, 1):
        low, high = sorted((side * (w + 2), side * (w + 46)))
        m.span("HwMetal", (466, low, -46), (2300, high, 13), 5)
        low, high = sorted((side * (w + 46), side * (w + 54)))
        m.span("HwMetal", (466, low, -60), (2300, high, -4), 2)
    m.span("HwMetal", (2286, -w - 50, -46), (2304, w + 50, 16), 4)
    m.export("Console", subdivide=60)

    m = Model(f"SM_Console{lanes}")
    m.span("Brushed", (352, -w - 50, -30), (468, w + 50, 0), 5)
    m.span("Metal", (300, -w - 58, -330), (520, w + 58, -28), 10)
    m.span("Black", (292, -w - 30, -300), (302, w + 30, -60), 3)
    for side in (-1, 1):
        low, high = sorted((side * (w + 12), side * (w + 62)))
        m.span("Metal", (346, low, -60), (520, high, 12), 7)
        low, high = sorted((side * (w + 6), side * (w + 50)))
        m.span("Black", (520, low, -320), (2280, high, -46), 8)
        for x, y in ((366, w + 53), (366, w + 22), (452, w + 53), (505, w + 22)):
            m.cylinder("Brass", (x, side * y, 11), (x, side * y, 14.5), 5, sides=12)
            m.cylinder("Black", (x, side * y, 14.5), (x, side * y, 14.8), 2.4, sides=6)
    m.export("Console")

    m = Model(f"SM_RailEq{lanes}")  # hologram bars along the rails
    for side in (-1, 1):
        y = side * (w + 56)
        m.quad("RailEq", [(880, y, 118), (2280, y, 118), (2280, y, 10), (880, y, 10)])
    m.export("Console", subdivide=60)


def console():
    for lanes in (3, 4, 5):  # Easy, Normal and Hard, Expert
        track(lanes)

    m = Model("SM_RailLed")  # one glowing tick; the stage instances it along both rails
    m.box("Glow", (0, 0, 0), (7, 15, 3), 0.8)
    m.export("Console")

    m = Model("SM_LaneLine")
    m.span("Glow", (466, -1.0, 0.2), (2286, 1.0, 1.4))
    m.export("Console", subdivide=60)

    m = Model("SM_Pad")  # one receptor: origin at the pad centre on the strip
    m.slab("Black", (0, 0, 0), (84, 88), 6, 14, 2)
    m.slab("PadCap", (0, 0, 6), (60, 62), 5, 10, 3)
    m.export("Console")
    m = Model("SM_PadRim")
    m.ring("Glow", (0, 0, 5.4), (76, 80), 5, 2.6, 12)
    m.export("Console")

    m = Model("SM_Note")
    m.slab("Black", (0, 0, 2), (66, 72), 13, 12, 3)
    m.export("Notes")
    m = Model("SM_NoteRim")
    m.ring("Glow", (0, 0, 4), (69, 75), 3.6, 4.5, 13)
    m.ring("Glow", (0, 0, 14.4), (58, 64), 4.5, 2.0, 10)
    m.export("Notes")
    m = Model("SM_NoteCore")
    m.slab("Glow", (0, 0, 14.6), (30, 34), 2.4, 5, 1)
    m.export("Notes")

    m = Model("SM_Hold")  # one metre long, stretched along X by the stage
    m.quad("Hold", [(100, -34, 9), (100, 34, 9), (0, 34, 9), (0, -34, 9)])
    m.export("Notes", subdivide=12)
    m = Model("SM_Flat")  # sprite lying on the highway, 1 m square
    m.quad("Sprite", [(50, -50, 0), (50, 50, 0), (-50, 50, 0), (-50, -50, 0)])
    m.export("Notes")
    m = Model("SM_Card")  # sprite standing up and facing the player, pivot at its foot, 1 m square
    m.quad("Sprite", [(0, -50, 100), (0, 50, 100), (0, 50, 0), (0, -50, 0)])
    m.export("Notes")


def score_screen():
    """Tablet clamped to the left rail; local origin at the glass centre, -X towards the viewer."""
    m = Model("SM_ScoreScreen")
    m.box("Black", (7, 0, 0), (12, 252, 150), 6)
    m.box("Metal", (5, 0, 76), (15, 258, 7), 3)
    m.box("Metal", (5, 0, -76), (15, 258, 7), 3)
    for y in (-131, 131):
        m.box("Metal", (6, y, 0), (17, 10, 160), 4)
    for z in (-62, 62):
        m.cylinder("Metal", (5, -136, z), (5, -154, z), 10, sides=18)
        m.cylinder("Black", (5, -154, z), (5, -160, z), 7, sides=18)
    for y in (-120, 120):
        for z in (-69, 69):
            m.cylinder("Brass", (1, y, z), (-1.5, y, z), 3, sides=8)
    m.box("Metal", (22, 120, -78), (30, 46, 34), 5)
    m.export("Console")


# ---------------------------------------------------------------- shared props

def eq_tower(name, folder, origin, yaw, glow, mirrored, width=330, height=640):
    m = Model(name)
    m.xf = frame(origin, yaw)
    s = -1 if mirrored else 1
    w, h = width / 2, height
    m.box("Wall", (40, 0, h / 2), (70, width + 40, h), 6)
    m.box("Metal", (0, 0, h * 0.86), (60, width + 20, h * 0.2), 14)
    m.box("Metal", (0, 0, h * 0.12), (70, width + 20, h * 0.22), 16)
    m.box("Black", (12, 0, h * 0.5), (14, width - 6, h * 0.54), 4)
    m.screen("EqCyan" if not mirrored else "EqRed", 2, -w + 16, w - 16, h * 0.25, h * 0.75)
    for z in (h * 0.90, h * 0.82):
        m.box(glow, (-31, 0, z), (4, width - 10, 7), 1.5)
    m.box(glow, (-37, 0, h * 0.2), (4, width - 10, 7), 1.5)
    m.polyline(glow, [(-37, -w * 0.95, h * 0.08), (-37, s * w * 0.3 if s > 0 else -w * 0.5, h * 0.08),
                      (-37, w * 0.6, h * 0.115), (-37, w * 0.95, h * 0.115)], 3.2)
    # neon-edged pillar on the inner side
    y = s * (w + 62)
    outline = [(-50, 0), (50, 0), (50, h * 0.24), (28, h * 0.33), (28, h * 0.66), (50, h * 0.76), (50, h * 0.96), (22, h + 20),
               (-50, h + 20)]
    if mirrored:
        outline = [(-a, b) for a, b in reversed(outline)]
    keep, m.xf = m.xf, m.xf @ Matrix.Translation((-50, y, 0))
    m.prism("Metal", outline, 110, 6)
    edge = [(30, 0), (30, h * 0.25), (10, h * 0.34), (10, h * 0.65), (30, h * 0.75), (30, h * 0.98)]
    m.polyline(glow, [(-3, s * a, b) for a, b in edge], 4.2)
    m.polyline(glow, [(-3, s * (a - 52), b) for a, b in edge], 2.6)
    m.xf = keep
    m.export(folder)


def spotlight(m, origin, target, glow):
    origin, target = Vector(origin), Vector(target)
    aim = (target - origin).normalized()
    m.cylinder("Black", origin - aim * 34, origin + aim * 14, 17, 21, sides=20)
    m.cylinder(glow, origin + aim * 14, origin + aim * 16, 17, sides=20)
    m.cylinder("Black", origin - aim * 12, origin - aim * 12 + Vector((0, 0, 46)), 4, sides=8)


def truss(m, a, b, size=34, step=60):
    a, b = Vector(a), Vector(b)
    along = (b - a).normalized()
    side = along.cross(Vector((0, 0, 1)))
    side = Vector((0, 1, 0)) if side.length < 0.1 else side.normalized()
    up = side.cross(along).normalized()
    corners = [side * sx * size / 2 + up * sz * size / 2 for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    for c in corners:
        m.cylinder("Truss", a + c, b + c, 3.4, sides=8)
    count = max(1, int((b - a).length // step))
    for i in range(count):
        p, q = a + (b - a) * (i / count), a + (b - a) * ((i + 1) / count)
        for j in range(4):
            c, d = corners[j], corners[(j + 1) % 4]
            m.cylinder("Truss", p + (c if i % 2 else d), q + (d if i % 2 else c), 1.8, sides=6, caps=False)


# The spotlights AQuintStage pairs with light cones: keep in step with QuintStage.cpp.
STUDIO_SPOTS = [((330, 26, 1900), 0), ((556, 54, 2250), 0), ((860, 76, 2250), 1), ((985, 56, 2150), 1), ((1096, 42, 2000), 1)]


# ---------------------------------------------------------------- studio

def studio():
    back = 2620
    m = Model("SM_StudioShell")
    m.span("Floor", (-400, -1700, FLOOR - 20), (back, 1700, FLOOR))
    m.span("Wall", (back, -1700, FLOOR), (back + 30, 1700, CEILING))
    m.span("Wall", (-400, -1700, FLOOR), (back, -1670, CEILING))
    m.span("Wall", (-400, 1670, FLOOR), (back, 1700, CEILING))
    m.span("Ceiling", (-400, -1700, CEILING), (back, 1700, CEILING + 20))
    m.export("Studio")

    m = Model("SM_StudioNeon")
    m.polyline("GlowCyan", [(back - 14, -1500, CEILING - 62), (back - 14, -180, CEILING - 62)], 5)
    m.polyline("GlowViolet", [(back - 14, 300, CEILING - 62), (back - 14, 1600, CEILING - 62)], 5)
    m.polyline("GlowCyan", [(back - 500, -40, CEILING - 8), (back - 200, 240, CEILING - 8)], 4)
    m.export("Studio")

    # control-room window
    m = Model("SM_StudioWindow")
    y0, y1, z0, z1 = -1030, -330, -120, 350
    w, h, cy, cz = y1 - y0, z1 - z0, (y0 + y1) / 2, (z0 + z1) / 2
    cut = 46
    outer = [(y0 - 34 + cut, z0 - 34), (y1 + 34 - cut, z0 - 34), (y1 + 34, z0 - 34 + cut), (y1 + 34, z1 + 34 - cut),
             (y1 + 34 - cut, z1 + 34), (y0 - 34 + cut, z1 + 34), (y0 - 34, z1 + 34 - cut), (y0 - 34, z0 - 34 + cut)]
    inner = [(cy + (y - cy) * (w - 30) / (w + 68), cz + (z - cz) * (h - 30) / (h + 68)) for y, z in outer]
    for i in range(8):
        a, b, c, d = outer[i], outer[(i + 1) % 8], inner[(i + 1) % 8], inner[i]
        m.prism("Metal", [a, b, c, d], 60, 0, back - 62)
    mid = [((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) for a, b in zip(outer, inner)]
    edge = lambda i, j, f0, f1: [(back - 66, mid[i][0] + (mid[j][0] - mid[i][0]) * f, mid[i][1] + (mid[j][1] - mid[i][1]) * f)
                                 for f in (f0, f1)]
    for i, j in ((4, 5), (0, 1), (2, 3), (6, 7)):
        m.polyline("GlowCyan", edge(i, j, 0.12, 0.88), 4.5)
    m.screen("Booth", back - 6, y0 + 10, y1 - 10, z0 + 10, z1 - 10)
    # silhouettes inside the booth
    m.span("Black", (back - 26, y0 + 40, z0 + 14), (back - 8, y1 - 60, z0 + 90), 6)
    for y, mat in ((-800, "ScreenWarm"), (-700, "ScreenCool"), (-600, "ScreenCool")):
        m.box("Black", (back - 30, y, z0 + 128), (6, 84, 58), 3)
        m.screen(mat, back - 34, y - 36, y + 36, z0 + 104, z0 + 152)
    m.export("Studio")

    # ribbed acoustic foam and the small waveform screens beside the window
    m = Model("SM_StudioFoam")
    for y0, y1 in ((-1420, -1090), (-290, -110)):
        z = FLOOR + 10
        while z < CEILING - 90:
            if not 95 < z < 235:
                m.box("Foam", (back - 14, (y0 + y1) / 2, z + 10), (30, y1 - y0, 13), 5, segments=1)
            z += 21
        m.span("Metal", (back - 34, y0, 96), (back - 2, y1, 236), 8)
        m.screen("Wave", back - 36, y0 + 12, y1 - 12, 112, 222)
    m.export("Studio")

    # centre equaliser behind the far end of the highway
    m = Model("SM_StudioCentre")
    m.span("Metal", (back - 50, -110, FLOOR), (back - 2, 320, CEILING - 6), 10)
    m.screen("EqViolet", back - 53, -46, 256, -30, 300)
    m.box("GlowViolet", (back - 54, 105, 342), (5, 260, 8), 2)
    for y, mat in ((-78, "GlowCyan"), (288, "GlowViolet")):
        s = -1 if y < 0 else 1
        m.polyline(mat, [(back - 56, y, FLOOR), (back - 56, y, 20), (back - 56, y + s * 26, 70), (back - 56, y + s * 26, 380),
                         (back - 56, y, 430), (back - 56, y, CEILING - 10)], 5)
    m.export("Studio")

    # padded panels on the right half of the back wall
    m = Model("SM_StudioPanels")
    for i in range(4):
        m.span("Foam", (back - 34, 440 + i * 270, -60), (back - 2, 660 + i * 270, 390), 14)
    m.export("Studio")

    eq_tower("SM_StudioTowerL", "Studio", Vector((at(58, 200, 1500).x, at(58, 200, 1500).y, FLOOR)), -30, "GlowCyan", False)
    eq_tower("SM_StudioTowerR", "Studio", Vector((at(1290, 200, 1500).x, at(1290, 200, 1500).y, FLOOR)), 30, "GlowRed", True)

    m = Model("SM_StudioRig")
    truss(m, (1750, -1500, CEILING - 30), (2420, 0, CEILING - 30))
    truss(m, (2420, 0, CEILING - 30), (1750, 1500, CEILING - 30))
    for (px, py, depth), side in STUDIO_SPOTS:
        spotlight(m, at(px, py, depth), (1500, -300 if side == 0 else 500, FLOOR), "GlowViolet" if side else "GlowCyan")
    m.export("Studio")

    for name, (px, py, depth), size in (("SM_SpeakerL", (815, 205, 2350), 1.0), ("SM_SpeakerR", (1091, 215, 1700), 1.15)):
        m = Model(name)
        m.xf = frame(at(px, py, depth), 12 if name.endswith("R") else 6) @ Matrix.Scale(size, 4)
        m.box("Black", (0, 0, 0), (90, 92, 142), 6)
        m.box("Metal", (-45, 0, 0), (4, 80, 130), 2)
        for z, r in ((-22, 33), (40, 16)):
            m.cylinder("Black", (-46, 0, z), (-51, 0, z), r + 5, r + 3)
            m.cylinder("Chrome", (-50, 0, z), (-52, 0, z), r + 1, r, caps=False)
            m.cylinder("Cone", (-52, 0, z), (-40, 0, z), r, r * 0.3)
            m.cylinder("Chrome", (-47, 0, z), (-52, 0, z), r * 0.32, r * 0.15)
        stand = (FLOOR - at(px, py, depth).z) / size
        m.cylinder("Metal", (0, 0, -70), (0, 0, stand + 6), 6)
        m.cylinder("Metal", (0, 0, stand + 8), (0, 0, stand), 44, 50)
        m.export("Studio")

    # drum kit
    m = Model("SM_Drums")
    m.xf = frame(Vector((at(925, 385, 1950).x, at(925, 385, 1950).y, FLOOR)), 14)
    def drum(c, axis, r, depth, mat="DrumShell"):
        c, axis = Vector(c), Vector(axis).normalized()
        m.cylinder(mat, c - axis * depth / 2, c + axis * depth / 2, r, sides=36)
        for s in (-1, 1):
            m.cylinder("Chrome", c + axis * s * (depth / 2 - 4), c + axis * s * (depth / 2 + 2), r + 3, sides=36)
            m.cylinder("DrumHead", c + axis * s * (depth / 2 + 2), c + axis * s * (depth / 2 + 2.6), r - 1, sides=36)
        for i in range(8):
            t = math.radians(i * 45)
            u = axis.orthogonal().normalized()
            p = u * math.cos(t) * (r + 3) + axis.cross(u) * math.sin(t) * (r + 3)
            m.cylinder("Chrome", c + p - axis * depth * 0.4, c + p + axis * depth * 0.4, 1.7, sides=6)
    drum((0, 0, 82), (1, 0, 0), 80, 88)
    drum((-10, -62, 205), (0.45, 0.1, 1), 44, 52)
    drum((-10, 50, 205), (0.45, -0.1, 1), 47, 56)
    drum((60, -150, 135), (0.15, 0, 1), 46, 34, "Chrome")
    drum((30, 165, 105), (0.1, 0, 1), 58, 80)
    for (x, y, z), r in (((40, -205, 285), 66), ((20, 150, 300), 74), ((60, 250, 215), 58)):
        m.cylinder("Brass", (x, y, z), (x - 2, y, z + 7), r, 8, sides=40)
        m.cylinder("Chrome", (x, y, z + 12), (x + 20, y, 30), 2.6, sides=8)
        for a in (0, 120, 240):
            t = math.radians(a)
            m.cylinder("Chrome", (x + 20, y, 44), (x + 20 + 44 * math.cos(t), y + 44 * math.sin(t), 2), 2.2, sides=6)
    m.export("Studio")

    # rack units on the right
    m = Model("SM_Racks")
    m.xf = frame(Vector((at(1215, 415, 1420).x, at(1215, 415, 1420).y, FLOOR)), 24)
    m.box("Black", (0, 0, 14), (150, 460, 16), 4)
    m.box("Black", (0, 0, 258), (156, 470, 14), 4)
    random.seed(5)
    for column, y in enumerate((-116, 116)):
        m.box("Black", (0, y, 135), (140, 222, 236), 4)
        for row in range(5):
            z = 42 + row * 46
            m.box("Rack" if (row + column) % 2 else "Metal", (-72, y, z), (6, 206, 40), 2)
            for k in range(6):
                m.cylinder("Black", (-75, y - 86 + k * 22, z + 4), (-83, y - 86 + k * 22, z + 4), 6, 5, sides=12)
            for k in range(7):
                m.box(random.choice(("LedGreen", "LedGreen", "LedAmber", "LedRed")), (-76, y + 44 + k * 7, z + random.choice((-8, 0, 8))),
                      (2, 4, 4))
            if row % 2:
                m.screen("ScreenCool", -76, y + 44, y + 92, z + 6, z + 17)
    m.box("Rack", (0, -120, 288), (130, 190, 44), 4)
    m.box("Metal", (0, 100, 286), (130, 200, 40), 4)
    for k in range(9):
        m.box("LedAmber", (-66, 20 + k * 18, 286), (2, 5, 5))
        m.box("LedGreen", (-66, -200 + k * 18, 290), (2, 5, 5))
    m.export("Studio")

    # keyboard, guitar and amp on the left
    m = Model("SM_Keyboard")
    m.xf = frame(at(446, 284, 1850), 6)
    m.box("Black", (0, 0, 0), (100, 460, 24), 6)
    for i in range(36):
        m.box("Ivory", (-26, -206 + i * 11.8, 13), (48, 10.8, 5), 1, segments=1)
        if i % 7 not in (2, 6):
            m.box("Black", (-14, -200 + i * 11.8, 18), (30, 6, 6), 1, segments=1)
    m.box("ScreenCool", (30, 0, 13), (16, 60, 2))
    drop = FLOOR - at(446, 284, 1850).z
    for s in (-1, 1):
        m.cylinder("Metal", (-30, s * 160, -10), (30, s * 160, drop), 5)
        m.cylinder("Metal", (30, s * 160, -10), (-30, s * 160, drop), 5)
    m.export("Studio")

    m = Model("SM_Amp")
    m.xf = frame(Vector((at(58, 440, 1150).x, at(58, 440, 1150).y, FLOOR)), -22)
    m.box("Black", (0, 0, 84), (90, 190, 164), 8)
    m.box("Cone", (-46, 0, 70), (4, 170, 118), 2)
    m.box("Metal", (-46, 0, 146), (4, 170, 22), 2)
    for k in range(7):
        m.cylinder("Chrome", (-48, -66 + k * 22, 146), (-55, -66 + k * 22, 146), 5, sides=12)
    m.export("Studio")

    m = Model("SM_Guitar")
    m.xf = frame(at(284, 262, 2050), -8, -8, 6)
    body = [(0, -200), (52, -190), (66, -150), (46, -112), (50, -78), (34, -52), (10, -66), (-10, -66), (-36, -46), (-52, -76),
            (-44, -112), (-66, -150), (-52, -190)]
    m.prism("Wood", body, 12, 3)
    m.box("Ivory", (-1, 0, -130), (2, 34, 90), 1)
    m.box("Wood", (2, 0, 20), (8, 12, 190), 2)
    m.box("Wood", (4, 0, 128), (6, 20, 34), 3)
    m.export("Studio")


# ---------------------------------------------------------------- rooftop

CITY_SPOTS = [((228, 48, 1500), 0), ((337, 74, 1750), 0), ((1005, 74, 1750), 1), ((1114, 48, 1500), 1),
              ((360, 288, 1500), 2), ((985, 288, 1500), 3)]


def rooftop():
    m = Model("SM_RoofDeck")
    m.span("Deck", (-400, -2200, FLOOR - 40), (2500, 2200, FLOOR))
    for i in range(-7, 8):
        m.span("Black", (-400, i * 300 - 2, FLOOR - 1), (2500, i * 300 + 2, FLOOR + 0.8))
    for i in range(9):
        m.span("Black", (i * 300 - 2, -2200, FLOOR - 1), (i * 300 + 2, 2200, FLOOR + 0.8))
    m.export("Rooftop")

    m = Model("SM_RoofNeon")
    for side, mat in ((-1, "GlowCyan"), (1, "GlowViolet")):
        for y, r in ((640, 8), (980, 6)):
            m.polyline(mat, [(-100, side * y, FLOOR + 4), (1500, side * y, FLOOR + 4), (1900, side * (y - 220), FLOOR + 4)], r, 6)
        m.polyline(mat, [(200, side * 1560, FLOOR + 4), (2100, side * 1560, FLOOR + 4)], 6, 6)
    m.export("Rooftop")

    m = Model("SM_RoofRail")
    path = [(300, -1900), (2000, -1560), (2380, -700), (2380, 700), (2000, 1560), (300, 1900)]
    for (x0, y0), (x1, y1) in zip(path, path[1:]):
        for z in (-160, -90, -20):
            m.cylinder("Metal", (x0, y0, z), (x1, y1, z), 8 if z == -20 else 4, sides=10)
        count = max(2, int(math.hypot(x1 - x0, y1 - y0) // 170))
        for i in range(count + 1):
            x, y = x0 + (x1 - x0) * i / count, y0 + (y1 - y0) * i / count
            m.box("Metal", (x, y, (FLOOR - 16) / 2), (14, 14, -FLOOR - 16), 3)
    m.export("Rooftop")

    m = Model("SM_RoofRig")
    for side in (-1, 1):
        for y, x in ((1000, 1500), (760, 1850)):
            truss(m, (x, side * y, FLOOR), (x, side * y, 900), 62, 90)
        truss(m, (1250, side * 1150, 640), (1950, side * 640, 640), 52, 70)
    for (px, py, depth), kind in CITY_SPOTS:
        origin = at(px, py, depth)
        mat = "GlowViolet" if kind in (1, 3) else "GlowCyan"
        if kind < 2:
            spotlight(m, origin, (1700, -900 if kind == 0 else 900, FLOOR), mat)
        else:
            s = -1 if kind == 2 else 1
            m.box("Black", origin - Vector((0, 0, 36)), (70, 78, 34), 8)
            m.cylinder("Black", origin - Vector((0, 0, 26)), origin + Vector((0, s * 6, 26)), 28, 26)
            m.cylinder(mat, origin + Vector((0, s * 6, 26)), origin + Vector((0, s * 6, 28)), 22)
            m.box("Metal", (origin.x, origin.y, (FLOOR + origin.z - 50) / 2), (50, 50, origin.z - 50 - FLOOR), 4)
    m.export("Rooftop")

    m = Model("SM_RoofEq")
    for (px, depth), mat, yaw in (((165, 1750), "HoloCyan", -20), ((1160, 1750), "HoloViolet", 20)):
        base = at(px, 300, depth)
        m.xf = frame(Vector((base.x, base.y, FLOOR + 40)), yaw)
        m.box("Metal", (0, 0, -16), (50, 300, 44), 8)
        m.screen(mat, 0, -140, 140, 6, 560)
    m.export("Rooftop")

    random.seed(11)
    for part in range(3):
        m = Model(f"SM_City{part}")
        for i in range((26, 34, 60)[part]):
            distance = random.uniform(4200, 6500) if part == 0 else random.uniform(6500, 10500) if part == 1 else random.uniform(10500, 17000)
            bearing = random.uniform(-52, 52)
            if abs(bearing) < 7 and part < 2:
                bearing = math.copysign(random.uniform(8, 50), bearing)
            x, y = distance * math.cos(math.radians(bearing)), distance * math.sin(math.radians(bearing))
            # Skyline height is set by eye angle: low in the middle so the moon and highway stay clear, taller at the sides.
            side = min(1.0, abs(bearing) / 30)
            elevation = -7.5 + 3.2 * side + (random.random() ** 2.2) * (1.5 + 6.0 * side)
            top = CAMERA.z + distance * math.tan(math.radians(elevation))
            wide = random.uniform(260, 620) * (distance / 7000) ** 0.5
            m.xf = frame(Vector((x, y, 0)), random.uniform(-30, 30))
            m.span("Building", (-wide / 2, -wide / 2, -3000), (wide / 2, wide / 2, top))
            step = random.random()
            if step < 0.55:
                m.span("Building", (-wide * 0.32, -wide * 0.32, top), (wide * 0.32, wide * 0.32, top + wide * random.uniform(0.3, 1.1)))
            if step < 0.3:
                m.cylinder("Black", (0, 0, top), (0, 0, top + wide * 2), 8, 2, sides=6)
                m.box("LedRed", (0, 0, top + wide * 2), (22, 22, 22))
            if step > 0.86:
                mat = random.choice(("CityCyan", "CityViolet", "CityCyan", "CityRed"))
                m.box(mat, (-wide / 2 - 4, wide * 0.46, top - wide * 0.9), (8, 14, wide * 1.7))
        m.export("Rooftop")

    m = Model("SM_Mountains")
    random.seed(3)
    part = bmesh.new()
    count = 90
    ridge = [(math.radians(-46 + 92 * i / count), 500 * abs(math.sin(i * 0.37)) + 700 * random.random() ** 1.5) for i in range(count + 1)]
    top = [part.verts.new((21000 * math.cos(a), 21000 * math.sin(a), z - 1900)) for a, z in ridge]
    mid = [part.verts.new((19800 * math.cos(a), 19800 * math.sin(a), z * 0.42 - 2000 + 120 * random.random())) for a, z in ridge]
    low = [part.verts.new((18600 * math.cos(a), 18600 * math.sin(a), -4200)) for a, _ in ridge]
    for upper, lower in ((top, mid), (mid, low)):
        for i in range(count):
            part.faces.new((upper[i], upper[i + 1], lower[i + 1]))
            part.faces.new((upper[i], lower[i + 1], lower[i]))
    m.merge(part, "Mountain", Matrix.Identity(4))
    m.export("Rooftop")

    m = Model("SM_Sky")
    m.quad("Sky", [(26000, -34000, 17000), (26000, 34000, 17000), (26000, 34000, -8000), (26000, -34000, -8000)])
    m.export("Rooftop")

    m = Model("SM_FlyingCar")
    m.box("Black", (0, 0, 0), (60, 150, 22), 9)
    m.box("Metal", (0, 8, 15), (46, 70, 18), 8)
    m.box("LedRed", (-10, -76, 0), (30, 4, 8))
    m.box("GlowCyan", (-31, 0, -6), (3, 120, 4))
    m.export("Props")


def light_cone():
    m = Model("SM_LightCone")  # apex at the origin, one metre long down +X, one metre wide at the end
    part = bmesh.new()
    sides, rings = 40, 8
    loops = [[part.verts.new((100 * r / rings, (4 + 46 * r / rings) * math.cos(2 * math.pi * i / sides),
                              (4 + 46 * r / rings) * math.sin(2 * math.pi * i / sides))) for i in range(sides)] for r in range(rings + 1)]
    for r in range(rings):
        for i in range(sides):
            part.faces.new((loops[r][i], loops[r][(i + 1) % sides], loops[r + 1][(i + 1) % sides], loops[r + 1][i]))
    m.merge(part, "Beam", Matrix.Identity(4))
    for face in m.bm.faces:
        for loop in face.loops:
            loop[m.uv].uv = (loop.vert.co.x / 100, 0.5)
    m.export("Props")


if __name__ == "__main__":
    bpy.ops.wm.read_factory_settings(use_empty=True)
    console()
    score_screen()
    studio()
    rooftop()
    light_cone()
    print("QUINT meshes written to", OUT)
