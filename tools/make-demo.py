"""Render the original Four Horizons fixture with Pillow, NumPy, and FFmpeg.

    python -m pip install Pillow numpy
    python tools/make-demo.py --ffmpeg ffmpeg

Each shot is a pan across separately drawn paper layers. Deliberate edits are
specified in frames so that the annotations and the encoded pictures agree.
"""

import argparse
import json
import math
import random
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


WIDTH, HEIGHT, BLEED = 960, 540, 64
PLATE = WIDTH + 2 * BLEED
FPS = 24
STARTS = (0, 72, 156, 228, 312)
TITLES = ("Alpine ember", "Singing dunes", "Tidal glass", "Moonlit basin")


def rgb(value):
    return tuple(bytes.fromhex(value.lstrip("#")))


def mix(first, second, amount):
    return tuple(round(a + (b - a) * amount) for a, b in zip(first, second))


def shade(color, steps):
    return tuple(max(0, min(255, c + steps)) for c in color)


def sheet():
    return Image.new("RGBA", (PLATE, HEIGHT))


def sky(top, bottom):
    base = Image.new("RGB", (PLATE, HEIGHT))
    draw = ImageDraw.Draw(base)
    for y in range(HEIGHT):
        draw.line((0, y, PLATE, y), mix(rgb(top), rgb(bottom), y / (HEIGHT - 1)))
    return base


def disc(draw, x, y, r, color):
    draw.ellipse((x-r, y-r, x+r, y+r), fill=color)


def rocky_profile(knots, roughness, seed):
    """Displace line segments recursively while preserving their named summits."""
    rng = random.Random(seed)
    points = [(round(x * PLATE), round(y * HEIGHT)) for x, y in knots]
    amplitude = roughness * HEIGHT
    for _ in range(5):
        detail = [points[0]]
        for (x1, y1), (x2, y2) in zip(points, points[1:]):
            if x2 - x1 > 5:
                detail.append(((x1 + x2) // 2, round((y1 + y2) / 2 + rng.uniform(-amplitude, amplitude))))
            detail.append((x2, y2))
        points = detail
        amplitude *= .50
    return np.interp(np.arange(PLATE), *zip(*points))


def silhouette(line, color):
    layer = sheet()
    shape = [(x, round(y)) for x, y in enumerate(line)]
    ImageDraw.Draw(layer).polygon(shape + [(PLATE, HEIGHT), (0, HEIGHT)], fill=color)
    return layer


def alpine_face(profile, seed, colors, snow):
    """Plate engraving. Sun-facing slopes catch snow, rock gullies split below."""
    rng = random.Random(seed)
    light, dark, cap = map(rgb, colors)
    layer = silhouette(profile, dark)
    draw = ImageDraw.Draw(layer)
    # Each summit ridge fans into a lower ridge: varying fall line and spacing
    # makes vertical rock faces read even when the thumbnail is 120 pixels wide.
    ridge_x = list(range(0, PLATE, 12)) + [PLATE-1]
    ridge_y = [float(profile[x]) for x in ridge_x]
    shoulders = [
        (x + 65 * math.sin(x / 101) - 36 * math.cos(x / 62),
         y + 65 + 25 * math.sin(x / 73) + rng.uniform(-12, 12))
        for x, y in zip(ridge_x, ridge_y)
    ]
    for i in range(len(ridge_x)-1):
        x1, x2 = ridge_x[i:i+2]
        y1, y2 = ridge_y[i:i+2]
        m1, m2 = shoulders[i:i+2]
        fall = max(-1, min(1, (y2-y1) / 17))
        sun = .53 - .32*fall + rng.uniform(-.11, .11)
        top_color = mix(dark, light, sun)
        rim = [(x, float(profile[x])) for x in range(x1, x2+1)]
        draw.polygon(rim + [m2, m1], fill=top_color)
        draw.polygon([m1, m2, (m2[0]-70, HEIGHT), (m1[0]-70, HEIGHT)],
                     fill=mix(dark, light, max(.06, sun*.63)))
        if snow:
            length = (218 - (y1+y2)/2) * (.38+.52*sun) + rng.uniform(-8, 11)
            if length > 3:
                snowline = [(x2-2*fall, y2+length*.48), ((x1+x2)/2-9, (y1+y2)/2+length), (x1, y1+length*.35)]
                draw.polygon(rim + snowline, fill=mix(light,cap,.45+.45*sun))
        for _ in range(3):
            k = rng.random()
            xa = m1[0]+(m2[0]-m1[0])*k
            ya = m1[1]+(m2[1]-m1[1])*k+rng.uniform(2, 25)
            draw.line((xa, ya, xa-rng.uniform(5,15), ya+rng.uniform(7,28)),
                      fill=shade(top_color,-9), width=1)
    # Adjacent faces can spread above a steeper ridge. A silhouette mask clips
    # every engraving mark to the terrain instead of drawing into the sky.
    layer.putalpha(silhouette(profile, (0,0,0)).getchannel("A"))
    return layer


def pine(draw, x, ground, tall, ink):
    width = tall * .22
    draw.line((x, ground-tall, x, ground+1), fill=ink, width=1)
    for level in (.23,.42,.64,.87):
        point = ground-tall+tall*max(0,level-.25)
        foot = ground-tall+tall*level
        half = width*level
        draw.polygon([(x,point),(x-half,foot),(x-1,foot-1),(x+half,foot+1)], fill=ink)


def woodline(seed, base, ink):
    rng = random.Random(seed)
    x_axis = np.arange(PLATE)
    line = base + 15*np.sin(x_axis/88) + 12*np.sin(x_axis/167+.4)
    layer = silhouette(line, rgb(ink))
    draw = ImageDraw.Draw(layer)
    for x in range(0, PLATE, 4):
        pine(draw,x,line[x]+2,rng.uniform(6,31) * (1+.4*math.cos(x/62)),rgb(ink))
    return layer


def sky_streaks(image, seed, first, second, count, low, high):
    rng = random.Random(seed)
    draw = ImageDraw.Draw(image)
    for _ in range(count):
        x,y = rng.randrange(-50, PLATE),rng.randint(low,high)
        width = rng.randrange(16,110)
        color = mix(rgb(first),rgb(second),rng.random())
        draw.polygon([(x,y),(x+width*.30,y-1.2),(x+width,y),(x+width*.35,y+1)], fill=color)


def alpine():
    base = sky("384e80","efab9d")
    sky_streaks(base, 12, "88829e","b69aa6",32,120,202)
    layer = sheet()
    draw = ImageDraw.Draw(layer)
    disc(draw,PLATE*.72,154,53,rgb("ff977f"))
    for y in (158,163,179):
        half = math.sqrt(53**2-(y-154)**2)
        draw.line((PLATE*.72-half,y,PLATE*.72+half,y), fill=rgb("e88e84"))
    far = rocky_profile([(0,.57),(.12,.41),(.20,.47),(.36,.36),(.46,.54),(.61,.35),(.68,.48),(.78,.41),(.86,.52),(1,.38)], .020, 18)
    peak = rocky_profile([(0,.75),(.16,.51),(.22,.57),(.31,.39),(.38,.22),(.46,.42),(.48,.39),(.57,.51),(.65,.60),(.74,.49),(.80,.54),(.88,.40),(1,.63)],.015,27)
    front = rocky_profile([(0,.70),(.12,.65),(.29,.75),(.40,.82),(.53,.69),(.60,.71),(.81,.53),(1,.68)],.012,28)
    return [(base,0),(layer,-3),(alpine_face(far,30,("7e89ab","69779b","979db3"),False),6),
            (alpine_face(peak,31,("6e82aa","263e67","ded1d9"),True),15),
            (alpine_face(front,32,("365878","243851","718599"),False),25),
            (woodline(33,487,"182c47"),42)]


def dunes():
    base = sky("d9a574","f9d39b")
    draw = ImageDraw.Draw(base)
    disc(draw,PLATE*.33,113,39,rgb("ffdea5"))
    sky_streaks(base,23,"e7bd8c","eac391",22,147,210)
    rng = random.Random(41)
    layers=[(base,0)]
    x_axis = np.arange(PLATE)
    for i, (height,amp,period,offset,lit,shadow) in enumerate([
        (255,26,129,.9,"ddb287","b97f63"),(297,48,171,-.5,"e9b177","b97a53"),
        (360,62,126,1.9,"d99757","a95e43"),(425,80,191,-.2,"ecaa68","b46a49"),
        (500,54,123,1.0,"ba7752","92533f")
    ]):
        line=height+amp*np.sin(x_axis/period+offset)+amp*.22*np.sin(x_axis/(period*.42)+.7)
        film=silhouette(line,rgb(lit))
        draw=ImageDraw.Draw(film)
        # Windward faces collect a fine sweep of contour lines; downwind slopes
        # stay in solid shadow as they would on a two-colour print.
        for x in range(PLATE):
            slope = (line[min(x+3,PLATE-1)]-line[max(0,x-3)])/6
            strength = max(0,min(1, .20 + slope*1.32))
            draw.line((x,line[x],x,HEIGHT),fill=mix(rgb(lit),rgb(shadow),strength))
        for _ in range(920):
            x=rng.randrange(PLATE); y=round(line[x])+rng.randrange(3,71)
            length=rng.randrange(2,12); dx=length if i%2 else -length
            draw.line((x,y,x+dx,y+math.sin(x/period)*2), fill=mix(rgb(lit),rgb(shadow),rng.uniform(.29,.65)))
        layers.append((film,i*8+3))
    return layers


def coast():
    base=sky("8bbaac","f1cf98")
    draw=ImageDraw.Draw(base)
    sun_x=PLATE*.68
    disc(draw,sun_x,198,45,rgb("ffdf9f"))
    sky_streaks(base,45,"adc5ad","c6ccb0",20,122,204)
    horizon=246
    draw.rectangle((0,horizon,PLATE,HEIGHT),fill=rgb("5c9a93"))
    for y in range(horizon,HEIGHT):
        draw.line((0,y,PLATE,y),fill=mix(rgb("80aea0"),rgb("295763"),(y-horizon)/(HEIGHT-horizon)))
    rng=random.Random(49)
    for _ in range(4300):
        x=rng.randrange(PLATE);y=rng.randrange(horizon+1,HEIGHT)
        depth=(y-horizon)/(HEIGHT-horizon)
        width=1+int(depth*14*rng.random())
        base_color=mix(rgb("80aea0"),rgb("295763"),depth)
        tint=shade(base_color,rng.randint(-13,14))
        if abs(x-sun_x)<(9+depth*99)*rng.uniform(.35,1.2):
            tint=mix(tint,rgb("f5d198"),rng.uniform(.18,.77))
        draw.line((x,y,x+width,y),fill=tint)
    land=sheet(); draw=ImageDraw.Draw(land)
    for x,y,w,h in [(90,250,180,24),(271,248,72,13),(806,250,78,19),(920,252,122,22)]:
        draw.polygon([(x-w,y),(x-w*.39,y-h*.36),(x-w*.12,y-h),(x+w*.08,y-h*.95),(x+w*.31,y-h*.38),(x+w,y)],fill=rgb("678a86"))
    near=sheet();draw=ImageDraw.Draw(near)
    for idx in range(5):
        y0=355+idx*49
        shape=[(x,y0+15*math.sin(x/114+.9*idx)+4*math.sin(x/29+.75*idx)) for x in range(-5,PLATE+6,4)]
        deep=mix(rgb("488a85"),rgb("183e52"),idx*.19)
        draw.polygon(shape+[(PLATE,HEIGHT),(0,HEIGHT)],fill=deep)
        for k in range(1,len(shape)):
            if math.sin(k/12+idx)+.4*math.cos(k/4)>.02:
                draw.line((shape[k-1],shape[k]),fill=mix(deep,rgb("b7ceaa"),.58),width=2 if idx>1 else 1)
        for _ in range(230):
            x=rng.randrange(PLATE);y=y0+22+13*math.sin(x/114+.9*idx)+rng.randrange(0,23)
            draw.line((x,y,x+rng.uniform(3,17),y-.8),fill=shade(deep,rng.randint(2,11)))
    return [(base,0),(land,5),(near,33)]


def night():
    base=sky("292845","af8b9e");draw=ImageDraw.Draw(base);rng=random.Random(62)
    for _ in range(338):
        x=rng.randrange(PLATE); y=rng.randrange(0,293)
        shade_star=mix(rgb("ad9db3"),rgb("f4dcb6"),rng.random()*.75)
        draw.point((x,y),fill=shade_star)
        if rng.random()<.14: draw.line((x-1,y,x+1,y),fill=shade_star)
    # Draw the illuminated arc without painting over the original sky.
    moon=sheet(); d=ImageDraw.Draw(moon)
    disc(d,PLATE*.36,106,34,rgb("f8dbb1"))
    disc(d,PLATE*.36+16,97,33,(0,0,0,0))
    base.paste(moon,(0,0),moon)
    bounds=[(0,.63),(.13,.48),(.23,.57),(.31,.45),(.39,.55),(.54,.34),(.59,.46),(.68,.39),(.75,.57),(.89,.44),(1,.59)]
    far=rocky_profile(bounds,.018,66)
    closer=rocky_profile([(0,.50),(.16,.58),(.24,.67),(.37,.72),(.48,.64),(.60,.69),(.68,.6),(.81,.55),(.92,.50),(1,.56)],.01,67)
    return [(base,0),(alpine_face(far,68,("9b7e99","665a79","ba9dac"),False),10),
            (alpine_face(closer,69,("665b7b","494562","92849a"),False),20),
            (woodline(70,440,"38384e"),32),(woodline(71,510,"292b43"),49)]


def with_paper(image, grain):
    pixels = np.asarray(image).astype(np.int16)
    return Image.fromarray(np.clip(pixels + grain,0,255).astype(np.uint8))


def frame(layers, progress, grain):
    target = None
    for layer, drift in layers:
        left = BLEED + round((progress-.5)*drift)
        cropped = layer.crop((left,0,left+WIDTH,HEIGHT))
        if target is None: target=cropped
        else: target.paste(cropped,(0,0),cropped)
    return with_paper(target, grain)


def render(output, ffmpeg):
    grain=np.random.default_rng(712).integers(-4,5,(HEIGHT,WIDTH,1),dtype=np.int16)
    output.mkdir(parents=True,exist_ok=True)
    duration = STARTS[-1] / FPS
    cuts = [index/FPS for index in STARTS[1:-1]]
    data = {"title":"Four Horizons", "duration":duration, "cuts":cuts, "fps":FPS,
            "width":WIDTH, "height":HEIGHT,
            "shots":[{"title":name,"start":a/FPS,"end":b/FPS}
                     for name,a,b in zip(TITLES,STARTS,STARTS[1:])]}
    # Expose all final files together only after the encoder succeeds.
    with tempfile.TemporaryDirectory(dir=output) as tmp:
        scratch=Path(tmp)
        command=[ffmpeg,"-hide_banner","-loglevel","error","-y","-f","rawvideo",
                 "-pixel_format","rgb24","-video_size",f"{WIDTH}x{HEIGHT}",
                 "-framerate",str(FPS),"-i","pipe:0","-an","-c:v","libvpx-vp9",
                 "-pix_fmt","yuv420p","-crf","31","-b:v","0","-cpu-used","4",
                 "-threads","1","-g",str(FPS*4),"-force_key_frames",",".join(map(str,cuts)),
                 "-fflags","+bitexact","-flags:v","+bitexact",str(scratch/"demo.webm")]
        with subprocess.Popen(command,stdin=subprocess.PIPE) as writer:
            try:
                for shot,(make,start,end) in enumerate(zip((alpine,dunes,coast,night),STARTS,STARTS[1:])):
                    layers=make()
                    for position in range(end-start):
                        image=frame(layers,position/(end-start-1),grain)
                        if shot==0 and position==0:
                            image.save(scratch/"poster.jpg",quality=92,subsampling=0,optimize=True)
                        writer.stdin.write(image.tobytes())
            except BaseException:
                writer.kill()
                raise
            finally:
                writer.stdin.close()
            if writer.wait():
                raise RuntimeError("FFmpeg failed to encode the demo")
        (scratch/"demo.json").write_text(json.dumps(data,indent=2)+"\n",encoding="utf-8")
        for name in ("demo.webm","poster.jpg","demo.json"):
            (scratch/name).replace(output/name)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ffmpeg",default="ffmpeg",help="FFmpeg executable with libvpx-vp9")
    parser.add_argument("--output",type=Path,default=Path(__file__).resolve().parents[1]/"assets")
    arguments=parser.parse_args()
    render(arguments.output,arguments.ffmpeg)
