"""Writes one phone screen per state of the audio card, and pad.json."""
import json
from pathlib import Path

HERE = Path(__file__).parent


def icon(body, size=20, fill="none"):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="{fill}" stroke="currentColor" '
            f'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')


PLAY = icon('<path d="M6 3l14 9-14 9z"/>', fill="currentColor")
PAUSE = icon('<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>', fill="currentColor")
RETRY = icon('<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>')
SPIN = '<span class="p-spin"></span>'
BACK = icon('<path d="m15 18-6-6 6-6"/>', 22)
PHONE = icon('<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>')
SEARCH = icon('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>')
MORE = icon('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>')
MIC = icon('<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/>')
CLIP = icon('<path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>')
SEND = icon('<path d="m5 12 7-7 7 7M12 19V5"/>', 18)

NAME = "fish-together-11.mp3"


def line(at=None, times=""):
    progress = "" if at is None else f'<span class="a-fill" style="width:{at}%"></span><span class="a-knob" style="left:{at}%"></span>'
    label = f'<span class="a-time">{times}</span>' if times else ""
    return f'<div class="a-line"><div class="a-track">{progress}</div>{label}</div>'


def card(button, second, label, name=NAME):
    return (f'<div class="a-card"><button class="a-btn" aria-label="{label}">{button}</button>'
            f'<div class="a-main"><div class="a-name">{name}</div>{second}</div></div>')


SCREENS = [
    ("index", "Ready", card(PLAY, line(), "Play")),
    ("loading", "Loading", card(SPIN, line(), "Loading")),
    ("playing", "Playing", card(PAUSE, line(38, "1:12 / 3:08"), "Pause")),
    ("paused", "Paused", card(PLAY, line(38, "1:12 / 3:08"), "Play")),
    ("failed", "Could not play", card(RETRY, '<div class="a-err">Couldn’t play this file</div>', "Try again")),
    ("long", "Long name, two files",
     card(PAUSE, line(71, "44:51 / 1:02:40"), "Pause", "bristol-harbour-field-recording-final-mix-v4.wav")
     + card(PLAY, line(), "Play", "fish-together-12.mp3")),
]

PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="proposal.css"></head><body><div class="screen">
<div class="p-head"><span class="back">{back}</span><div class="titles"><div class="folder">fish-sleep</div><div class="title">Fish together</div></div>
<span class="ic">{phone}</span><span class="ic">{search}</span><span class="ic">{more}</span></div>
<div class="p-stream"><div class="spacer"></div><div class="p-user"><div class="b">Make the ending softer and play it to me</div></div>
<div class="p-agent"><p>The last eight bars now fade out.</p></div>{card}</div>
<div class="p-comp"><div class="p-input"><span class="ph">Message</span></div><div class="p-tools">{clip}{mic}<span class="p-send">{send}</span></div></div>
</div></body></html>"""

for sid, title, body in SCREENS:
    (HERE / f"{sid}.html").write_text(PAGE.format(title=title, card=body, back=BACK, phone=PHONE, search=SEARCH, more=MORE, clip=CLIP, mic=MIC, send=SEND))
(HERE / "pad.json").write_text(json.dumps({"screens": [{"id": s, "name": t, "path": f"{s}.html"} for s, t, _ in SCREENS]}, indent=2) + "\n")
