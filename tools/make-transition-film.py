"""Draw and encode Signal Platform, an annotated 28-second synthetic editing fixture."""

import argparse
import json
import math
import os
import random
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

W, H, FPS, LENGTH = 480, 270, 24, 672
CUTS = (96, 171, 339, 528, 540, 609)
PALETTES = (
    ("#629498", "#d7c593", "#31565b", "#183b43", "#d86847"),
    ("#c48154", "#f1d796", "#956946", "#593e37", "#f2b65c"),
    ("#ba7950", "#e2b982", "#826449", "#553d3a", "#dfaa81"),
    ("#56587e", "#d4a2ab", "#675878", "#33334c", "#ebae92"),
    ("#172c45", "#456572", "#273e54", "#162b40", "#ffb66d"),
    ("#9bbdb1", "#f4dca4", "#75977f", "#355654", "#cd7755"),
    ("#7b4161", "#d39e92", "#6c4c67", "#382e42", "#f8be75"),
    ("#91b2a6", "#dfc99e", "#739384", "#3a5652", "#b87c5d"),
)


def rgb(s):
    return tuple(bytes.fromhex(s[1:]))


def mixed(a, b, t):
    return tuple(round(x * (1 - t) + y * t) for x, y in zip(a, b))


def plate(scene):
    """An original wide illustration. The camera can travel without wrapping a texture."""
    width = W + 180
    sky, haze, far, near, glow = map(rgb, PALETTES[scene])
    rng = random.Random(4001 + scene)
    im = Image.new("RGB", (width, H))
    d = ImageDraw.Draw(im)
    for y in range(H):
        d.line((0, y, width, y), fill=mixed(sky, haze, min(y / 205, 1)))
    sunx = 85 + ((scene * 97) % 390)
    d.ellipse((sunx - 20, 35, sunx + 20, 75), fill=mixed(haze, glow, 0.48))
    x = -3
    while x < width + 20:
        bw = rng.randint(13, 40)
        top = rng.randint(62, 150)
        d.rectangle((x, top, x + bw, 177), fill=mixed(far, haze, 0.27))
        if bw > 25:
            d.rectangle(
                (x + 4, top - 4, x + bw - 4, top + 3), fill=mixed(far, haze, 0.19)
            )
        for yy in range(top + 6, 157, 10):
            for xx in range(x + 3, x + bw - 2, 8):
                if rng.random() < 0.32:
                    d.rectangle((xx, yy, xx + 2, yy + 3), fill=mixed(glow, haze, 0.40))
        x += bw + rng.randint(3, 12)
    horizon = 154 + (scene % 3) * 7
    vanish = 78 + (scene * 79) % 425
    d.polygon([(0, horizon + 9), (width, horizon - 3), (width, H), (0, H)], fill=near)
    for off in [-190, -95, -57, -22, 18, 51, 91, 188]:
        end = vanish + off * 5
        d.line(
            (vanish + off / 9, horizon, end, H + 15),
            fill=mixed(near, haze, 0.48),
            width=2,
        )
    for k in range(1, 15):
        y = horizon + round((k / 15) ** 2 * (H - horizon))
        d.line((0, y, width, y - 2), fill=mixed(near, far, 0.40), width=1)
    side = 0 if scene % 2 == 0 else width
    d.polygon(
        [
            (side, 0),
            (int(side * 0.18 + vanish * 0.82), 24),
            (vanish, horizon - 12),
            (side, 74),
        ],
        fill=mixed(near, far, 0.17),
    )
    for j in range(8):
        pos = int(side + (vanish - side) * (j / 8) ** 0.85)
        size = max(2, 10 - j)
        bottom = horizon + int((1 - j / 8) * 47)
        d.rectangle((pos - size, 38 + j * 11, pos + size, bottom), fill=near)
        d.line(
            (pos + size, 47 + j * 11, pos + size, bottom),
            fill=mixed(far, haze, 0.42),
            width=2,
        )
    for j in range(4):
        px = 21 + ((scene * 41 + j * 132) % 610)
        y = 94 + (j % 3) * 10
        d.line((px, y + 4, px, horizon + 11), fill=near, width=2)
        d.rounded_rectangle((px - 4, y - 6, px + 4, y + 7), radius=3, fill=near)
        d.ellipse((px - 1, y - 3, px + 2, y), fill=glow)
    return im


def view(plates, scene, frame):
    x = round(61 + 24 * math.sin(frame / 118 + scene))
    if scene == 4 and 372 <= frame <= 420:
        # A fast continuous camera sweep, with soft starts and stops.
        x += round(79 * (1 - math.cos(2 * math.pi * (frame - 372) / 48)) / 2)
    return plates[scene].crop((x, 0, x + W, H))


def picture(plates, n):
    if n < 96:
        return view(plates, 0, n)
    if n < 171:
        image = view(plates, 1, n)
        return (
            Image.blend(image, Image.new("RGB", (W, H), "white"), 0.94)
            if n == 126
            else image
        )
    if n < 216:
        return view(plates, 2, n)
    if n < 252:
        return Image.blend(view(plates, 2, n), view(plates, 3, n), (n - 216) / 36)
    if n < 339:
        return view(plates, 3, n)
    if n < 432:
        return view(plates, 4, n)
    if n < 456:
        return Image.blend(view(plates, 4, n), Image.new("RGB", (W, H)), (n - 432) / 24)
    if n < 480:
        return Image.blend(Image.new("RGB", (W, H)), view(plates, 5, n), (n - 456) / 24)
    if n < 528:
        return view(plates, 5, n)
    if n < 540:
        return view(plates, 6, n)
    if n < 609:
        return view(plates, 5, n)
    return view(plates, 7, n)


def generate(output, ffmpeg):
    output.mkdir(parents=True, exist_ok=True)
    truth = {
        "title": "Signal Platform",
        "fps": FPS,
        "frames": LENGTH,
        "width": W,
        "height": H,
        "duration": LENGTH / FPS,
        "cuts": [n / FPS for n in CUTS],
        "hardFrames": list(CUTS),
        "gradual": [
            {"kind": "dissolve", "start": 9, "end": 10.5},
            {"kind": "dip", "start": 18, "end": 20, "black": 19},
        ],
        "nuisance": [
            {"kind": "flash", "start": 126 / FPS, "end": 127 / FPS},
            {"kind": "camera-sweep", "start": 15.5, "end": 17.5},
        ],
    }
    plates = [plate(i) for i in range(len(PALETTES))]
    with tempfile.TemporaryDirectory(dir=output) as scratchdir:
        scratch = Path(scratchdir)
        video = scratch / "signal-platform.webm"
        command = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-video_size",
            f"{W}x{H}",
            "-framerate",
            str(FPS),
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "libvpx-vp9",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "31",
            "-b:v",
            "0",
            "-g",
            "72",
            "-threads",
            "1",
            "-cpu-used",
            "4",
            "-fflags",
            "+bitexact",
            "-flags:v",
            "+bitexact",
            str(video),
        ]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            try:
                for n in range(LENGTH):
                    image = picture(plates, n)
                    if n == 53:
                        image.save(
                            scratch / "signal-platform.jpg", quality=89, subsampling=0
                        )
                    encoder.stdin.write(image.tobytes())
            except BaseException:
                encoder.kill()
                raise
            finally:
                encoder.stdin.close()
            if encoder.wait():
                raise RuntimeError("FFmpeg failed to encode Signal Platform.")
        (scratch / "signal-platform.json").write_bytes(
            (json.dumps(truth, indent=2) + "\n").encode()
        )
        for name in [
            "signal-platform.webm",
            "signal-platform.jpg",
            "signal-platform.json",
        ]:
            os.replace(scratch / name, output / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output", type=Path, default=Path(__file__).resolve().parents[1] / "assets"
    )
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()
    generate(args.output, args.ffmpeg)
