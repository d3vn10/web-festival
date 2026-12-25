"""Import the art and meshes and author the materials and map. Run through Unreal:

UnrealEditor-Cmd.exe QUINT.uproject -run=pythonscript -script="<abs path>/Tools/build_assets.py"
Set QUINT_ONLY=textures,meshes,materials,map to rebuild part of it.
"""
import os
from pathlib import Path

import unreal

ROOT = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))
ONLY = [part for part in os.environ.get("QUINT_ONLY", "").split(",") if part]
tools = unreal.AssetToolsHelpers.get_asset_tools()
lib = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary


def wanted(part):
    return not ONLY or part in ONLY


def run_imports(jobs, options=None):
    tasks = []
    for source, folder in jobs:
        task = unreal.AssetImportTask()
        task.filename, task.destination_path, task.destination_name = str(source), folder, source.stem
        task.automated, task.replace_existing, task.save = True, True, True
        if options:
            task.options = options
        tasks.append(task)
    tools.import_asset_tasks(tasks)


# ---------------------------------------------------------------- textures

def textures():
    sprites = sorted((ROOT / "SourceArt" / "Sprites").glob("*.png"))
    run_imports([(path, "/Game/Art") for path in sprites])
    for path in sprites:
        texture = lib.load_asset(f"/Game/Art/{path.stem}")
        texture.set_editor_property("never_stream", True)
        texture.set_editor_property("lod_group", unreal.TextureGroup.TEXTUREGROUP_UI)
        texture.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_EDITOR_ICON)
        # Keep the importing PC's folder names out of the asset.
        texture.get_editor_property("asset_import_data").rename(outer=unreal.find_package("/Engine/Transient"))
        lib.save_loaded_asset(texture)


# ---------------------------------------------------------------- meshes

def meshes():
    pipeline = unreal.InterchangeGenericAssetsPipeline()
    pipeline.material_pipeline.set_editor_property("import_materials", False)
    pipeline.material_pipeline.texture_pipeline.set_editor_property("import_textures", False)
    pipeline.mesh_pipeline.set_editor_property("build_nanite", False)
    pipeline.mesh_pipeline.set_editor_property("collision", False)
    stack = unreal.InterchangePipelineStackOverride()
    stack.add_pipeline(pipeline)
    root = ROOT / "SourceArt" / "Meshes"
    run_imports([(path, f"/Game/Stage/{path.parent.name}") for path in sorted(root.glob("*/*.glb"))], stack)
    for path in sorted(root.glob("*/*.glb")):
        mesh = lib.load_asset(f"/Game/Stage/{path.parent.name}/{path.stem}")
        box = mesh.get_bounding_box()
        slots = [str(s.material_slot_name) for s in mesh.static_materials]
        unreal.log(f"QUINT mesh {path.stem} min={box.min} max={box.max} slots={slots}")


# ---------------------------------------------------------------- materials

class Graph:
    """Small wrapper: a material whose logic lives in one HLSL node per output."""

    def __init__(self, name, blend=None, unlit=False, two_sided=False, overlay=False, ui=False):
        path = f"/Game/Materials/{name}"
        self.material = lib.load_asset(path) if lib.does_asset_exist(path) else tools.create_asset(
            name, "/Game/Materials", unreal.Material, unreal.MaterialFactoryNew())
        mel.delete_all_material_expressions(self.material)
        m = self.material
        m.set_editor_property("material_domain", unreal.MaterialDomain.MD_UI if ui else unreal.MaterialDomain.MD_SURFACE)
        m.set_editor_property("blend_mode", blend or unreal.BlendMode.BLEND_OPAQUE)
        m.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT if unlit
                              else unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
        m.set_editor_property("two_sided", two_sided)
        m.set_editor_property("used_with_instanced_static_meshes", True)
        m.set_editor_property("disable_depth_test", overlay)
        self.y = 0

    def add(self, kind, **props):
        node = mel.create_material_expression(self.material, kind, -900, self.y)
        self.y += 160
        for key, value in props.items():
            node.set_editor_property(key, value)
        return node

    def scalar(self, name, value):
        return self.add(unreal.MaterialExpressionScalarParameter, parameter_name=name, default_value=value)

    def vector(self, name, value):
        return self.add(unreal.MaterialExpressionVectorParameter, parameter_name=name,
                        default_value=unreal.LinearColor(*value))

    def texture(self, name, asset):
        return self.add(unreal.MaterialExpressionTextureObjectParameter, parameter_name=name,
                        texture=lib.load_asset(asset))

    def stage(self, name):
        return self.add(unreal.MaterialExpressionCollectionParameter,
                        collection=lib.load_asset("/Game/Materials/MPC_Stage"), parameter_name=name)

    def uv(self):
        return self.add(unreal.MaterialExpressionTextureCoordinate)

    def world(self):
        return self.add(unreal.MaterialExpressionWorldPosition)

    def time(self):
        return self.add(unreal.MaterialExpressionTime)

    def custom(self, code, output, **inputs):
        node = self.add(unreal.MaterialExpressionCustom, code=code, output_type=output, description="QUINT")
        pins = []
        for name in inputs:
            pin = unreal.CustomInput()
            pin.set_editor_property("input_name", name)
            pins.append(pin)
        node.set_editor_property("inputs", pins)
        for name, source in inputs.items():
            pin = "RGBA" if isinstance(source, unreal.MaterialExpressionVectorParameter) else ""
            if not mel.connect_material_expressions(source, pin, node, name):
                raise RuntimeError(f"{self.material.get_name()}: could not connect {name}")
        return node

    def out(self, node, prop, pin=""):
        if not mel.connect_material_property(node, pin, prop):
            raise RuntimeError(f"{self.material.get_name()}: could not connect {prop}")

    def bend(self):
        """Curve everything on the highway upwards past X=1500 when the player picks the curved track."""
        node = self.custom(BEND, F3, P=self.add(unreal.MaterialExpressionWorldPosition,
                           world_position_shader_offset=unreal.WorldPositionIncludedOffsets.WPT_EXCLUDE_ALL_SHADER_OFFSETS),
                           Curve=self.stage("Curve"))
        self.out(node, P.MP_WORLD_POSITION_OFFSET)

    def done(self):
        mel.recompile_material(self.material)
        lib.save_loaded_asset(self.material)


F1 = unreal.CustomMaterialOutputType.CMOT_FLOAT1
F3 = unreal.CustomMaterialOutputType.CMOT_FLOAT3
F4 = unreal.CustomMaterialOutputType.CMOT_FLOAT4
P = unreal.MaterialProperty
ADD, TRANS = unreal.BlendMode.BLEND_ADDITIVE, unreal.BlendMode.BLEND_TRANSLUCENT

BEND = """
float s = max(P.x - 1500.0, 0.0);
if (Curve < 0.001 || s <= 0.0) return float3(0, 0, 0);
float r = 450.0 / Curve;
float a = s / r;
float3 bent = float3(1500.0 + (r - P.z) * sin(a), P.y, r - (r - P.z) * cos(a));
return bent - P;
"""

NOISE = """
struct FN {
  float h(float3 p) { p = frac(p * 0.3183099 + 0.1); p *= 17.0; return frac(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float n(float3 x) {
    float3 i = floor(x), f = frac(x); f = f * f * (3.0 - 2.0 * f);
    return lerp(lerp(lerp(h(i), h(i + float3(1,0,0)), f.x), lerp(h(i + float3(0,1,0)), h(i + float3(1,1,0)), f.x), f.y),
                lerp(lerp(h(i + float3(0,0,1)), h(i + float3(1,0,1)), f.x), lerp(h(i + float3(0,1,1)), h(i + float3(1,1,1)), f.x), f.y), f.z);
  }
  float f(float3 x) { return n(x) * 0.5 + n(x * 2.03) * 0.25 + n(x * 4.01) * 0.125 + n(x * 8.05) * 0.0625; }
} N;
"""

EQ = """
float b = floor(UV.x * Bars);
float2 cell = float2(frac(UV.x * Bars), frac(UV.y * Rows));
float level = Texture2DSampleLevel(Spectrum, SpectrumSampler, float2((b + 0.5) / Bars, 0.5), 0).r;
float up = 1.0 - (floor(UV.y * Rows) + 0.5) / Rows;
float mask = step(0.12, cell.x) * step(cell.x, 0.88) * step(0.2, cell.y) * step(cell.y, 0.85);
float lit = step(up, 0.06 + level * 0.94);
float ghost = step(up, 0.18 + level * 1.2) * 0.07;
float3 c = lerp(Low.rgb, High.rgb, saturate(up * 1.35));
"""


UI_BUTTON = """
float4 t = Texture2DSample(Tex, TexSampler, UV);
float2 q = (UV - 0.5) * 2.0;
float2 e = float2(q.x * Aspect, q.y);
// Outline and halo: the frame's coverage, and the same blurred outwards.
float core = smoothstep(0.55, 0.9, t.a), blur = 0.0;
for (int i = 0; i < 16; i++) {
  float an = i * 0.392699;
  float r = (i % 2) ? 0.085 : 0.045;
  blur += smoothstep(0.55, 0.9, Texture2DSampleLevel(Tex, TexSampler, UV + float2(cos(an) / Aspect, sin(an)) * r, 0).a);
}
blur /= 16.0;
float halo = blur * (1.0 - core) * 1.7;
// The middle holds lettering, which keeps its own colours.
float edge = saturate(max((Aspect - abs(e.x)) < 0.62 ? 1.0 : 0.0, smoothstep(0.42, 0.6, abs(q.y))));
float lum = dot(t.rgb, float3(0.35, 0.45, 0.2));
float peak = max(t.r, max(t.g, t.b));
// Way round the frame, 0..1, measured on the box so both lights keep an even speed.
float2 b = float2(clamp(e.x, -Aspect, Aspect), clamp(e.y, -1.0, 1.0));
float way = abs(b.y) * Aspect > abs(b.x) ? (b.y < 0 ? (b.x + Aspect) : 2.0 * Aspect + 2.0 + (Aspect - b.x)) : (b.x > 0 ? 2.0 * Aspect + (b.y + 1.0) : 4.0 * Aspect + 2.0 + (1.0 - b.y));
way /= 4.0 * Aspect + 4.0;
float da = frac(way - Phase), db = frac(way - Phase - 0.5);
// Bright head, long tail behind it.
float wa = pow(da, 3.0) + smoothstep(0.06, 0.0, da), wb = pow(db, 3.0) + smoothstep(0.06, 0.0, db);
float3 run = ColA.rgb * wa + ColB.rgb * wb;
float3 frame = lerp(t.rgb, peak * float3(0.34, 0.40, 0.50), edge * 0.8);
float3 c = lerp(t.rgb, frame, saturate(Glow * 4.0)) + run * edge * peak * Glow * 2.2;
c += lerp(ColA.rgb, ColB.rgb, UV.x) * Fill * core * (1.0 - edge * 0.5);
float sheen = exp(-pow((UV.x + UV.y * 0.25 - Sheen) * 9.0, 2.0));
c += sheen * core * (0.10 + peak * 0.7);
float rest = t.a * lerp(1.0, core, saturate(Glow * 4.0) * edge);
float lit = halo * saturate(wa + wb) * saturate(Glow);
float a = saturate(rest + lit);
c = lerp(c, run * 1.3, saturate(lit / max(a, 0.001)) * (1.0 - core));
"""

UI_LOGO = """
float4 t = Texture2DSample(Tex, TexSampler, UV);
float peak = max(t.r, max(t.g, t.b));
// Lights run down the five tracks, above and below the lettering.
float tracks = smoothstep(0.30, 0.24, UV.y) + smoothstep(0.62, 0.70, UV.y);
float lane = floor((UV.x - 0.31) / 0.077);
float speed = 0.55 + 0.17 * frac(lane * 0.618 + 0.2);
float down = frac(UV.y * 1.25 - Phase * speed + lane * 0.37);
float note = pow(down, 9.0) + smoothstep(0.05, 0.0, down);
float3 c = t.rgb * (1.0 + Beat * 0.35 + tracks * note * 3.2 * Glow);
// A glint crosses the lettering.
float glint = exp(-pow((UV.x + (UV.y - 0.45) * 0.55 - Sheen) * 13.0, 2.0)) * (1.0 - tracks);
c += glint * (peak * peak * 1.6 + 0.03);
float a = saturate(t.a * (1.0 + tracks * note * 0.8));
"""


def materials():
    path = "/Game/Materials/MPC_Stage"
    if not lib.does_asset_exist(path):
        tools.create_asset("MPC_Stage", "/Game/Materials", unreal.MaterialParameterCollection,
                           unreal.MaterialParameterCollectionFactoryNew())
    collection = lib.load_asset(path)
    entries = []
    for name in ("Curve", "Energy", "Beat"):
        entry = unreal.CollectionScalarParameter()
        entry.set_editor_property("parameter_name", name)
        entry.set_editor_property("default_value", 0.0)
        entries.append(entry)
    if len(collection.get_editor_property("scalar_parameters")) != len(entries):
        collection.set_editor_property("scalar_parameters", entries)
    lib.save_loaded_asset(collection)

    # Lit surfaces. The Hw version is the same material with the bend.
    for name, bend in (("M_Surface", False), ("M_HwSurface", True)):
        g = Graph(name)
        color, params = g.vector("Color", (0.05, 0.05, 0.06, 1)), g.vector("Surface", (0.4, 0.0, 0.1, 0.01))
        world = g.world()
        # Surface = roughness, metallic, wear, noise scale
        g.out(g.custom(NOISE + """
float w = N.f(W * S.w); float fine = N.n(W * S.w * float3(1.0, 9.0, 9.0) * 3.0);
return C.rgb * lerp(1.0, 0.45 + w * 1.3 + (fine - 0.5) * 0.25, S.z);""", F3, W=world, C=color, S=params), P.MP_BASE_COLOR)
        g.out(g.custom(NOISE + "return saturate(S.x + (N.f(W * S.w * 1.7 + 9.1) - 0.47) * S.z * 1.1);", F1, W=world, S=params), P.MP_ROUGHNESS)
        g.out(g.custom("return S.y;", F1, S=params), P.MP_METALLIC)
        if bend:
            g.bend()
        g.done()

    for name, bend in (("M_Glow", False), ("M_HwGlow", True)):
        g = Graph(name, unlit=True)
        g.out(g.custom("return C.rgb * I;", F3, C=g.vector("Color", (0.1, 0.8, 1, 1)), I=g.scalar("Intensity", 6)), P.MP_EMISSIVE_COLOR)
        if bend:
            g.bend()
        g.done()

    # Sheet sprites: additive light
    g = Graph("M_Fx", ADD, True, True, overlay=True)
    g.out(g.custom("""
float t = Texture2DSample(Tex, TexSampler, UV).r;
return (C.rgb * t + t * t * t * 0.55) * I;""", F3, Tex=g.texture("Tex", "/Game/Art/fx_burst"), UV=g.uv(),
                   C=g.vector("Color", (0.2, 0.8, 1, 1)), I=g.scalar("Intensity", 0)), P.MP_EMISSIVE_COLOR)
    g.done()

    # Diamond shockwave drawn flat on a hit pad; Age runs 0..1
    g = Graph("M_Shock", ADD, True, True, overlay=True)
    g.out(g.custom("""
float2 p = abs(UV - 0.5) * 2.0;
float d = p.x + p.y, q = max(p.x, p.y);
float size = lerp(0.35, 0.96, 1.0 - pow(1.0 - Age, 3.0));
float line1 = smoothstep(0.03, 0.0, abs(d - size)), line2 = smoothstep(0.025, 0.0, abs(d - size * 0.72));
float glow = exp(-abs(d - size) * 14.0) * 0.35;
return C.rgb * (line1 * 2.0 + line2 + glow) * pow(1.0 - Age, 1.5) * 9.0;""", F3, UV=g.uv(),
                   C=g.vector("Color", (0.2, 0.8, 1, 1)), Age=g.scalar("Age", 1)), P.MP_EMISSIVE_COLOR)
    g.done()

    # Sustains: glass slab with a live current in it
    g = Graph("M_Hold", TRANS, True, True)
    uv, world, time = g.uv(), g.world(), g.time()
    color, held = g.vector("Color", (1, 0.45, 0.05, 1)), g.scalar("Held", 0)
    bolt = NOISE + """
float x = (UV.x - 0.5) * 2.0; float l = W.x * 0.012;
float a = 0.0;
for (int i = 0; i < 3; i++) {
  float seed = i * 7.3 + floor(T * 14.0) * 3.1;
  float path = (N.n(float3(l * 2.1, seed, 1.0)) - 0.5) * 1.1 + (N.n(float3(l * 7.0, seed, 5.0)) - 0.5) * 0.45;
  a += exp(-abs(x - path) * (i == 0 ? 26.0 : 40.0)) * (i == 0 ? 1.0 : 0.5);
}
float rim = smoothstep(0.86, 0.94, abs(x)) * step(abs(x), 0.995);
"""
    g.out(g.custom(bolt + "return C.rgb * (0.35 + rim * 5.0 + a * (2.0 + Held * 7.0)) + a * a * (0.6 + Held * 2.0);", F3,
                   UV=uv, W=world, T=time, C=color, Held=held), P.MP_EMISSIVE_COLOR)
    g.out(g.custom(bolt + "return saturate(0.3 + rim + a);", F1, UV=uv, W=world, T=time), P.MP_OPACITY)
    g.bend()
    g.done()

    # Equalisers: solid wall screens, and holograms (one bent along the rails)
    for name, blend, extra in (("M_Eq", None, "return c * (mask * (lit * 3.2 + ghost * 3.0)) * I + c * 0.012;"),
                               ("M_HoloEq", ADD, "return c * mask * (lit * 1.8 + ghost) * I;"),
                               ("M_RailEq", ADD, "c = lerp(Low.rgb, High.rgb, saturate(UV.x * 1.1 - 0.1)); "
                                                 "return c * mask * lit * (0.5 + 0.9 * (1.0 - up)) * I * (1.0 - Curve * step(1500.0, W.x));")):
        g = Graph(name, blend, True, blend is not None)
        g.out(g.custom(EQ + extra, F3, UV=g.uv(), W=g.world(), Curve=g.stage("Curve"), Bars=g.scalar("Bars", 7), Rows=g.scalar("Rows", 22),
                       Spectrum=g.texture("Spectrum", "/Game/Art/fx_burst"), Low=g.vector("Low", (0.05, 0.9, 0.6, 1)),
                       High=g.vector("High", (0.1, 0.55, 1, 1)), I=g.scalar("Intensity", 1)), P.MP_EMISSIVE_COLOR)
        if name == "M_RailEq":
            g.bend()
        g.done()

    g = Graph("M_Wave", unlit=True)
    g.out(g.custom("""
float n = 58.0; float b = floor(UV.x * n);
float v = Texture2DSampleLevel(Wave, WaveSampler, float2((b + 0.5) / n, 0.5), 0).r * (1.0 - pow(abs(UV.x * 2.0 - 1.0), 3.0));
float bar = step(0.25, frac(UV.x * n)) * step(abs(UV.y - 0.5), 0.015 + v * 0.46);
return C.rgb * (bar * 3.0 * I + 0.01);""", F3, UV=g.uv(), Wave=g.texture("Wave", "/Game/Art/fx_burst"),
                   C=g.vector("Color", (0.05, 0.8, 1, 1)), I=g.scalar("Intensity", 1)), P.MP_EMISSIVE_COLOR)
    g.done()

    g = Graph("M_Beam", ADD, True, True)
    normal = g.add(unreal.MaterialExpressionVertexNormalWS)
    view = g.add(unreal.MaterialExpressionCameraVectorWS)
    g.out(g.custom("""
float edge = pow(saturate(abs(dot(normalize(N), V))), 1.6);
return C.rgb * edge * pow(saturate(1.0 - UV.x), 1.7) * I;""", F3, N=normal, V=view, UV=g.uv(),
                   C=g.vector("Color", (0.2, 0.7, 1, 1)), I=g.scalar("Intensity", 0.4)), P.MP_EMISSIVE_COLOR)
    g.done()

    # Interface: button art whose lights run around the frame. The baked blue and pink corners are taken
    # out of the frame and put back as two moving lights, with a halo grown from the frame's own outline.
    for name, code in (("M_UiButton", UI_BUTTON), ("M_UiLogo", UI_LOGO)):
        g = Graph(name, TRANS, True, ui=True)
        inputs = dict(Tex=g.texture("Tex", "/Game/Art/btn_active"), UV=g.uv(), Tint=g.add(unreal.MaterialExpressionVertexColor))
        for param, value in (("Phase", 0), ("Glow", 1), ("Sheen", -1), ("Fill", 0), ("Aspect", 2.8), ("Beat", 0)):
            inputs[param] = g.scalar(param, value)
        inputs["ColA"] = g.vector("ColA", (0.05, 0.75, 1, 1))
        inputs["ColB"] = g.vector("ColB", (1, 0.06, 0.35, 1))
        g.out(g.custom(code + "return c * Tint;", F3, **inputs), P.MP_EMISSIVE_COLOR)
        opacity = g.add(unreal.MaterialExpressionVertexColor)
        inputs["Tint"] = opacity
        node = g.add(unreal.MaterialExpressionCustom, code=code + "return a;", output_type=F1, description="QUINT")
        pins = []
        for key in inputs:
            pin = unreal.CustomInput()
            pin.set_editor_property("input_name", key)
            pins.append(pin)
        node.set_editor_property("inputs", pins)
        for key, source in inputs.items():
            mel.connect_material_expressions(source, "RGBA" if isinstance(source, unreal.MaterialExpressionVectorParameter) else "", node, key)
        fade = g.add(unreal.MaterialExpressionMultiply)
        mel.connect_material_expressions(node, "", fade, "A")
        mel.connect_material_expressions(opacity, "A", fade, "B")
        g.out(fade, P.MP_OPACITY)
        g.done()

    # The score tablet. Drawn after temporal upscaling, which would smear its fast digits.
    g = Graph("M_Tablet", TRANS, True)
    g.material.set_editor_property("has_pixel_animation", False)
    g.material.set_editor_property("translucency_pass", unreal.MaterialTranslucencyPass.MTP_AFTER_MOTION_BLUR)
    g.out(g.scalar("Solid", 1), P.MP_OPACITY)
    g.out(g.custom("return Texture2DSample(SlateUI, SlateUISampler, UV).rgb * TintColorAndOpacity.rgb;", F3, SlateUI=g.texture("SlateUI", "/Game/Art/fx_burst"),
                   UV=g.uv(), TintColorAndOpacity=g.vector("TintColorAndOpacity", (1, 1, 1, 1))), P.MP_EMISSIVE_COLOR)
    g.done()

    # The booth behind the control-room glass
    g = Graph("M_Booth", unlit=True)
    g.out(g.custom("""
float3 c = lerp(float3(0.006, 0.022, 0.03), float3(0.016, 0.05, 0.062), pow(1.0 - abs(UV.x - 0.35), 2.0) * (1.0 - UV.y * 0.6));
c *= 0.75 + 0.25 * step(0.25, frac(UV.x * 26.0)) * step(UV.x, 0.4) + 0.25 * step(0.4, UV.x);
c += float3(0.09, 0.02, 0.12) * exp(-length((UV - float2(0.86, 0.35)) * float2(1.4, 1.0)) * 5.0);
float streak = smoothstep(0.05, 0.0, abs(frac(UV.x * 0.9 + UV.y * 0.5) - 0.42)) * 0.012;
return c * 2.2 + streak;""", F3, UV=g.uv()), P.MP_EMISSIVE_COLOR)
    g.done()

    # City at night. Distance haze keeps the skyline readable behind the notes.
    g = Graph("M_Building", unlit=True)
    pixel = g.add(unreal.MaterialExpressionPixelNormalWS)
    g.out(g.custom(NOISE + """
float d = length(W.xy); float s = max(1.0, d / 5200.0);
float u = abs(Nm.x) > abs(Nm.y) ? W.y : W.x;
float2 q = float2(u / (17.0 * s), W.z / (25.0 * s)); float2 id = floor(q), f = frac(q);
float r = N.h(float3(id, floor(d / 900.0)));
float pane = step(0.2, f.x) * step(f.x, 0.8) * step(0.28, f.y) * step(f.y, 0.75);
float floorLit = step(0.55, N.h(float3(id.y, floor(u / (500.0 * s)), 3.0)));
float on = step(0.90 - floorLit * 0.14, r) * pane * step(abs(Nm.z), 0.5);
float3 tint = lerp(float3(1.0, 0.55, 0.22), float3(0.25, 0.7, 1.0), step(0.55, frac(r * 91.7)));
float3 body = float3(0.004, 0.009, 0.018) * (0.6 + 0.8 * saturate(-Nm.x));
float haze = 1.0 - exp(-max(d - 2500.0, 0.0) / 11000.0);
float low = exp(-max(W.z + 1500.0, 0.0) / 900.0);
float3 fog = lerp(float3(0.009, 0.023, 0.048), float3(0.030, 0.062, 0.108), low);
return lerp(body + tint * on * (0.35 + frac(r * 13.0)) * 0.55, fog, haze);""", F3, W=g.world(), Nm=pixel), P.MP_EMISSIVE_COLOR)
    g.done()

    g = Graph("M_Sky", unlit=True)
    g.out(g.custom(NOISE + """
float2 a = float2(W.y / 26000.0, (W.z - 286.0) / 26000.0);
float h = saturate((a.y + 0.10) / 0.42);
float3 c = lerp(float3(0.022, 0.060, 0.115), float3(0.0022, 0.006, 0.019), pow(h, 0.6));
float cloud = N.f(float3(a * float2(7.0, 26.0), 2.0)); c += float3(0.010, 0.020, 0.034) * smoothstep(0.42, 0.8, cloud) * (1.0 - h);
float2 g1 = a * 190.0; float star = N.h(float3(floor(g1), 1.0));
c += step(0.985, star) * smoothstep(0.32, 0.0, length(frac(g1) - 0.5)) * (star - 0.985) * 40.0 * h;
float2 m = a - float2(0.0, 0.010); float R = 0.066;
float disc = smoothstep(R, R - 0.0012, length(m)), cut = smoothstep(R * 0.93, R * 0.93 + 0.004, length(m - float2(0.012, 0.015)));
float crater = 0.7 + 0.5 * N.f(float3(a * 95.0, 4.0));
c += disc * cut * crater * float3(0.75, 0.92, 1.05) * 0.8 + exp(-max(length(m) - R, 0.0) * 26.0) * float3(0.012, 0.032, 0.055);
float2 ring = m; float rr = length(ring);
c += (smoothstep(0.0016, 0.0, abs(rr - 0.152)) + 0.6 * smoothstep(0.0012, 0.0, abs(rr - 0.176))) * (0.05 + Beat * 0.12)
     * lerp(float3(0.1, 0.8, 1.0), float3(0.9, 0.2, 1.0), saturate(ring.x * 4.0 + 0.5));
return c;""", F3, W=g.world(), Beat=g.stage("Beat")), P.MP_EMISSIVE_COLOR)
    g.done()


def level():
    subsystem = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    if not lib.does_asset_exist("/Game/Maps/Quint"):
        subsystem.new_level("/Game/Maps/Quint")
    subsystem.save_current_level()


for part, job in (("textures", textures), ("materials", materials), ("meshes", meshes), ("map", level)):
    if wanted(part):
        job()
unreal.log("QUINT assets complete")
