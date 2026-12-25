"""Cut the supplied art sheets (SourceArt/Reference) into the sprites the game uses (SourceArt/Sprites).

Run with any Python 3 that has Pillow and numpy:  python Tools/slice_sprites.py
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent / "SourceArt"
REF, OUT = ROOT / "Reference", ROOT / "Sprites"

SHEETS = {
    "2.webp": {
        "btn_play": (165, 45, 990, 393), "btn_settings": (24, 436, 384, 590), "btn_retry": (396, 436, 756, 590),
        "btn_back": (768, 436, 1128, 590), "btn_active": (52, 642, 572, 828), "btn_idle": (584, 650, 1096, 816),
    },
    "3.webp": {
        "ico_play": (30, 33, 266, 269), "ico_pause": (315, 33, 551, 269), "ico_volume": (601, 33, 837, 269),
        "ico_mute": (886, 33, 1122, 269), "ico_search": (30, 319, 266, 555), "ico_folder": (315, 319, 551, 555),
        "ico_sort": (601, 319, 837, 555), "ico_shuffle": (886, 319, 1122, 555),
        "star_on": (164, 600, 412, 840), "star_off": (452, 600, 700, 840), "heart": (748, 616, 982, 828),
    },
    "10.webp": {
        "judge_perfect": (30, 26, 834, 260), "judge_great": (126, 326, 732, 540),
        "judge_good": (152, 616, 714, 822), "judge_miss": (196, 914, 666, 1102),
    },
    "14.webp": {
        "digit_0": (20, 20, 212, 230), "digit_1": (246, 20, 438, 230), "digit_2": (480, 20, 672, 230),
        "digit_3": (710, 20, 902, 230), "digit_4": (940, 20, 1132, 230), "digit_5": (20, 270, 212, 480),
        "digit_6": (250, 270, 442, 480), "digit_7": (480, 270, 672, 480), "digit_8": (710, 270, 902, 480),
        "digit_9": (940, 270, 1132, 480),
        "mult_2": (440, 524, 608, 654), "mult_3": (612, 524, 780, 654), "mult_4": (784, 524, 952, 654),
    },
    "15.webp": {
        "count_3": (18, 34, 226, 264), "count_2": (252, 34, 460, 264), "count_1": (462, 34, 670, 264),
        "count_go": (664, 34, 1134, 264), "panel_pause": (354, 318, 798, 834),
    },
    "18.webp": {
        "rank_splus": (12, 30, 294, 342), "rank_s": (291, 30, 573, 342), "rank_a": (570, 30, 852, 342),
        "rank_b": (12, 366, 294, 670), "rank_c": (291, 366, 573, 670), "rank_f": (570, 366, 852, 670),
        "banner_fc": (30, 718, 834, 890), "banner_ap": (30, 912, 834, 1122),
    },
    "20.webp": {
        "toggle_on": (212, 44, 552, 206), "toggle_off": (600, 44, 940, 206), "slider_track": (212, 248, 940, 332),
        "slider_knob": (626, 512, 706, 578), "key_wait": (472, 622, 680, 830), "key_blank": (712, 622, 920, 830),
    },
}


def additive(image: Image.Image) -> Image.Image:
    """Greyscale light on black, so materials can tint it per lane."""
    data = np.asarray(image.convert("RGB")).astype(np.float32).max(axis=2)
    data = np.clip((data - 10) * 255 / 245, 0, 255)
    height, width = data.shape
    edge = 14  # fade to black at the borders so the quad never shows
    ramp = lambda n: np.clip(np.minimum(np.arange(n), n - 1 - np.arange(n)) / edge, 0, 1)
    data *= ramp(height)[:, None] * ramp(width)[None, :]
    return Image.fromarray(data.astype(np.uint8)).convert("RGB")


def luminance_alpha(image: Image.Image, filled: bool = True) -> Image.Image:
    """Turn art on a black background into a sprite. Filled keeps the dark parts inside the logo solid."""
    rgb = np.asarray(image.convert("RGB")).astype(np.float32)
    alpha = np.clip(rgb.max(axis=2) / 255 * 1.6, 0, 1)
    if filled:
        alpha = np.maximum(alpha, solid_area(rgb))
    colour = np.where(alpha[..., None] > 0.02, rgb / np.maximum(alpha[..., None], 0.02), 0)
    out = np.dstack([np.clip(colour, 0, 255), alpha * 255]).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def solid_area(rgb: np.ndarray) -> np.ndarray:
    solid = Image.fromarray(((rgb.max(axis=2) > 70) * 255).astype(np.uint8))
    solid = solid.filter(ImageFilter.MaxFilter(21)).filter(ImageFilter.MinFilter(21)).filter(ImageFilter.GaussianBlur(1.2))
    return np.asarray(solid).astype(np.float32) / 255


def title_art() -> None:
    """The title mark on its own, so it keeps its size next to the buttons, and a plain backdrop that can fill any window."""
    mark = np.asarray(luminance_alpha(Image.open(REF / "17.jpg").crop((197, 0, 1181, 756)), filled=False)).copy()
    rows = np.arange(mark.shape[0])
    fade = np.clip(np.minimum(rows / 150, (mark.shape[0] - 1 - rows) / 190), 0, 1)
    mark[..., 3] = (mark[..., 3] * (fade * fade * (3 - 2 * fade))[:, None]).astype(np.uint8)
    Image.fromarray(mark, "RGBA").save(OUT / "logo_title.png")

    y, x = np.mgrid[0:756, 0:1344].astype(np.float32)
    x, y = (x - 672) / 672, (y - 330) / 378
    left, right = np.exp(-((x + 0.35) ** 2 * 5 + y ** 2 * 1.6)), np.exp(-((x - 0.35) ** 2 * 5 + y ** 2 * 1.6))
    back = np.array([5, 7, 18]) + left[..., None] * np.array([4, 26, 40]) + right[..., None] * np.array([34, 6, 40])
    back += np.random.default_rng(1).uniform(-0.8, 0.8, back.shape)  # hides banding
    Image.fromarray(np.clip(back, 0, 255).astype(np.uint8)).save(OUT / "bg_title.png")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for sheet, cuts in SHEETS.items():
        image = Image.open(REF / sheet).convert("RGBA")
        for name, box in cuts.items():
            image.crop(box).save(OUT / f"{name}.png")

    # The knob is drawn on top of a slider in the sheet, so cut along its hexagon.
    knob = Image.open(REF / "20.webp").convert("RGBA").crop((626, 505, 706, 585))
    mask = Image.new("L", (320, 320))
    ImageDraw.Draw(mask).polygon([(8, 160), (84, 40), (236, 40), (312, 160), (236, 280), (84, 280)], fill=255)
    knob.putalpha(mask.resize((80, 80), Image.LANCZOS))
    knob.save(OUT / "slider_knob.png")

    effects = Image.open(REF / "4.jpg")
    additive(effects.crop((40, 20, 222, 325))).save(OUT / "fx_beam.png")
    additive(effects.crop((20, 340, 242, 576))).save(OUT / "fx_burst.png")
    additive(effects.crop((90, 590, 520, 850))).save(OUT / "fx_ring.png")
    additive(effects.crop((580, 590, 1120, 850))).save(OUT / "fx_flare.png")

    Image.open(REF / "1.jpg").convert("RGB").save(OUT / "bg_arena.png")
    title_art()
    luminance_alpha(Image.open(REF / "17.jpg").crop((222, 256, 1156, 536))).save(OUT / "logo.png")

    icon = Image.open(REF / "12.jpg").convert("RGB")
    windows = ROOT.parent / "Build" / "Windows"
    windows.mkdir(parents=True, exist_ok=True)
    icon.save(windows / "Application.ico", sizes=[(s, s) for s in (16, 32, 48, 64, 128, 256)])


if __name__ == "__main__":
    main()
