"""Writes the image card's states as phone screens. Run from this folder."""
import json
import pathlib

HERE = pathlib.Path(__file__).parent


def ic(d, s=20):
    return (
        f'<svg viewBox="0 0 24 24" width="{s}" height="{s}" fill="none" stroke="currentColor" '
        f'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{d}</svg>'
    )


BACK = ic('<path d="m15 18-6-6 6-6"/>', 22)
SEARCH = ic('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>')
MORE = ic('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>')
PLUS = ic('<path d="M5 12h14"/><path d="M12 5v14"/>')
MIC = ic('<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>')
SPIN = f'<span class="spin">{ic("<path d=&quot;M21 12a9 9 0 1 1-6.219-8.56&quot;/>".replace("&quot;", chr(34)), 24)}</span>'
SCENE = (
    '<svg class="scene" viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice">'
    '<rect width="300" height="400" fill="#b9cbd0"/><circle cx="220" cy="80" r="26" fill="#f3e6bf"/>'
    '<path d="M0 190 70 130l60 45 70-70 100 85v220H0z" fill="#8fa38b"/>'
    '<path d="M0 240q90-50 170-10t130-10v180H0z" fill="#67804f"/>'
    '<path d="M130 400q10-90 45-165l12 2q-10 80 25 163z" fill="#d3bd93"/></svg>'
)

CSS = """
.g{background:var(--paper-raised);border-radius:14px;overflow:hidden;padding:12px 14px}
.g .n{font-weight:500;font-size:15px;line-height:21px}
.box{margin-top:8px;aspect-ratio:3/4;border-radius:8px;overflow:hidden;background:var(--paper);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:0;text-align:center;font-size:15px;color:var(--ink3)}
.box.blank{background:none}.box.bad{color:var(--red)}.box b{color:var(--ink);font-weight:600}
.scene{width:100%;height:100%;display:block}
.spin{display:inline-flex;color:var(--ink2);animation:pspin 1s linear infinite}
"""

STATES = [
    ('loading', 'Loading', 'index.html', f'<div class="box">{SPIN}</div>'),
    ('slow', 'Slow (after 8 seconds)', 'slow.html', '<div class="box"><span>Still loading</span><b>Retry</b></div>'),
    ('failed', 'Failed', 'failed.html', '<div class="box bad"><span>Could not load this image</span><b>Retry</b></div>'),
    ('offline', 'Phone offline', 'offline.html', "<div class=\"box\"><span>Opens when you're back online</span></div>"),
    ('loaded', 'Loaded', 'loaded.html', f'<div class="box">{SCENE}</div>'),
    ('before', 'Before (today)', 'before.html', '<div class="box blank"></div>'),
]

for _, name, path, box in STATES:
    (HERE / path).write_text(
        '<!doctype html><html><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<title>{name}</title><link rel="stylesheet" href="phone.css"><style>{CSS}</style></head>'
        f'<body><div class="screen"><div class="p-head"><button class="back">{BACK}</button>'
        '<div class="titles"><div class="folder">walks · server</div><div class="title">Walk photos</div></div>'
        f'<button class="ic">{SEARCH}</button><button class="ic">{MORE}</button></div>'
        '<div class="p-stream"><div class="spacer"></div>'
        '<div class="p-user"><div class="b">Show me the photo from the hill</div></div>'
        f'<div class="g"><div class="n">hill-path.jpg</div>{box}</div></div>'
        f'<div class="p-comp"><div class="p-input">{PLUS}<span class="ph">Message</span>{MIC}</div></div>'
        '</div></body></html>\n'
    )

(HERE / 'pad.json').write_text(
    json.dumps({'screens': [{'id': i, 'name': n, 'path': p} for i, n, p, _ in STATES]}, indent=1) + '\n'
)
