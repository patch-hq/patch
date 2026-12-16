"""Regenerate Patch Voice's icons (spec/07 § Voice-only app): the phone app's green
disc with a sound-wave mark where the "p" is.

Writes assets/voice/* (the 1024px sources) and the rasters for the `voice` flavour:
plugins/res-voice/mipmap-* (launcher, round, adaptive foreground, monochrome) and
drawable-* (the splash logo). plugins/withVoiceFlavor.js copies them into
android/app/src/voice/res. The notification's small icon is the launcher icon
(VoiceAudioService reads applicationInfo.icon), so it follows.
"""
from PIL import Image, ImageDraw
import os

ROOT = os.path.join(os.path.dirname(__file__), '..')
ASSETS = os.path.join(ROOT, 'assets/voice')
RES = os.path.join(ROOT, 'plugins/res-voice')
DISC = 0.68    # disc diameter / canvas: the 72dp adaptive visible area of 108dp
SS = 4         # supersampling
N = 1024
GREEN = (58, 94, 44, 255)       # the phone app's tile green
PAPER = (242, 239, 230, 255)    # the "p"'s ink
# Relative bar heights, left to right: a symmetric wave.
BARS = [0.30, 0.55, 0.85, 0.55, 0.30]


def wave(size, ink, width_frac):
    """The wave mark on a transparent square, `width_frac` of `size` wide."""
    d = size * SS
    img = Image.new('RGBA', (d, d), (0, 0, 0, 0))
    dr = ImageDraw.Draw(img)
    total = d * width_frac
    n = len(BARS)
    bar = total / (n * 1.8 - 0.8)   # bar width; the gap is 0.8 of a bar
    gap = bar * 0.8
    x = (d - total) / 2
    for h in BARS:
        bh = d * width_frac * 0.9 * h
        dr.rounded_rectangle([x, (d - bh) / 2, x + bar, (d + bh) / 2], radius=bar / 2, fill=ink)
        x += bar + gap
    return img.resize((size, size), Image.LANCZOS)


def disc_mask(size, frac):
    d = size * SS
    mask = Image.new('L', (d, d), 0)
    off = d * (1 - frac) / 2
    ImageDraw.Draw(mask).ellipse([off, off, d - off, d - off], fill=255)
    return mask.resize((size, size), Image.LANCZOS)


os.makedirs(ASSETS, exist_ok=True)

# adaptive-icon.png: the full-bleed green square with the mark (the splash source).
square = Image.new('RGBA', (N, N), GREEN)
square.alpha_composite(wave(N, PAPER, 0.46))
square.save(os.path.join(ASSETS, 'adaptive-icon.png'))

# launcher-icon.png: green disc on transparent, the adaptive foreground.
disc = square.copy()
disc.putalpha(disc_mask(N, DISC))
disc.save(os.path.join(ASSETS, 'launcher-icon.png'))

# monochrome: the mark alone (themed icons tint it), inside the adaptive safe zone.
mono = wave(N, (0, 0, 0, 255), 0.46 * DISC / 0.68 * 0.9)
mono.save(os.path.join(ASSETS, 'adaptive-icon-monochrome.png'))

for dens, mult in [('mdpi', 1), ('hdpi', 1.5), ('xhdpi', 2), ('xxhdpi', 3), ('xxxhdpi', 4)]:
    out = os.path.join(RES, f'mipmap-{dens}')
    os.makedirs(out, exist_ok=True)
    disc.resize((int(108 * mult),) * 2, Image.LANCZOS).save(os.path.join(out, 'ic_launcher_foreground.png'))
    mono.resize((int(108 * mult),) * 2, Image.LANCZOS).save(os.path.join(out, 'ic_launcher_monochrome.png'))
    box = int(N * (1 - DISC) / 2)
    legacy = disc.crop((box, box, N - box, N - box)).resize((int(48 * mult),) * 2, Image.LANCZOS)
    legacy.save(os.path.join(out, 'ic_launcher.png'))
    legacy.save(os.path.join(out, 'ic_launcher_round.png'))
    # Splash logo: a 288dp canvas (Android masks it to a 192dp circle) with the disc at 150dp.
    sdir = os.path.join(RES, f'drawable-{dens}')
    os.makedirs(sdir, exist_ok=True)
    size = int(288 * mult)
    splash = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    inner = int(150 * mult)
    splash.alpha_composite(disc.crop((box, box, N - box, N - box)).resize((inner, inner), Image.LANCZOS),
                           ((size - inner) // 2, (size - inner) // 2))
    splash.save(os.path.join(sdir, 'splashscreen_logo.png'))
