"""Call audio: choose where you hear and which mic you speak into.

Builds phone.html (Android call strip + audio sheet + dictation) and index.html
(desktop call bar + audio menu) from call-bar-v2's real-app markup and styles.
Run: python3 build.py
"""
import json
import pathlib
import re

HERE = pathlib.Path(__file__).parent
V2 = HERE.parent / 'call-bar-v2'


def svg(paths, size=20):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" '
            'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" '
            f'aria-hidden="true">{paths}</svg>')


I = {
    'mic': '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
    'micoff': '<path d="M12 19v3"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M16.95 16.95A7 7 0 0 1 5 12v-2"/><path d="M18.89 13.23A7 7 0 0 0 19 12v-2"/><path d="m2 2 20 20"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/>',
    'speaker': '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
    'phone': '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
    'headphones': '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
    'bt': '<path d="m7 7 10 10-5 5V2l5 5L7 17"/>',
    'laptop': '<path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z"/><path d="M20.054 15.987H3.946"/>',
    'check': '<path d="M20 6 9 17l-5-5"/>',
    'pause': '<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>',
    'end': '<path d="M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2 18 18 0 0 1-12.728-5.272"/><path d="M22 2 2 22"/><path d="M4.76 13.582A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473"/>',
    'back': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    'chev': '<path d="m6 9 6 6 6-6"/>',
    'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    'cam': '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    'stop': '<rect x="6" y="6" width="12" height="12" rx="2"/>',
}
WAVE = '<span class="cb-wave" role="img" aria-label="Listening"><i></i><i></i><i></i><i></i><i></i></span>'
FLAT = '<span class="cb-wave idle" role="img" aria-label="No sound"><i></i><i></i><i></i><i></i><i></i></span>'
BUDS = 'Pixel Buds Pro'

# ---------------------------------------------------------------- phone

ROUTE_ICON = {'earpiece': 'phone', 'speaker': 'speaker', 'bt': 'bt'}
ROUTE_NAME = {'earpiece': 'Phone', 'speaker': 'Speaker', 'bt': BUDS}


def strip(route='earpiece', note=None, lead=WAVE, open_=False):
    time = f'<span class="cb-note warn">{note}</span>' if note else '<span class=ps-time>3:05</span>'
    audio_cls = 'pb aud' + (' open' if open_ else '') + (' warn' if note else '')
    return (
        '<div class="ps" data-state="listening" role="status">'
        f'<span class="cb-lead">{lead}</span>'
        '<span class="ps-chat here">Boiler diagnosis</span>'
        f'{time}<span class="ps-acts">'
        f'<button type="button" class="pb" aria-label="Mute">{svg(I["mic"])}</button>'
        f'<button type="button" class="{audio_cls}" aria-label="Audio: {ROUTE_NAME[route]}">{svg(I[ROUTE_ICON[route]])}</button>'
        f'<button type="button" class="pb" aria-label="Pause">{svg(I["pause"])}</button>'
        f'<button type="button" class="pb end" aria-label="End">{svg(I["end"])}</button>'
        '</span></div>')


def head(title='Boiler diagnosis'):
    return (f'<div class="p-head"><span class="back">{svg(I["back"], 22)}</span>'
            f'<div class="titles"><div class="folder">home</div><div class="title">{title}</div></div></div>')


STREAM = ('<div class="p-stream"><div class="p-user"><div class="b">The boiler is showing F28 again.</div></div>'
          '<div class="p-agent"><p>F28 is ignition failure — check the gas valve is open first.</p></div></div>')


def row(icon, name, on=False, meter=None, warn=None):
    tail = ''
    if meter:
        tail += f'<span class="ar-meter">{meter}</span>'
    if on:
        tail += f'<span class="ar-check">{svg(I["check"], 18)}</span>'
    sub = f'<span class="ar-sub">{warn}</span>' if warn else ''
    return (f'<button type="button" class="ar{" on" if on else ""}{" warn" if warn else ""}">'
            f'<span class="ar-ico">{svg(I[icon])}</span>'
            f'<span class="ar-name">{name}{sub}</span>{tail}</button>')


def sheet(hear, speak):
    return ('<div class="scrim"></div><div class="as" role="dialog" aria-label="Call audio"><div class="grip"></div>'
            f'<div class="as-h">Hear through</div>{"".join(hear)}'
            f'<div class="as-h">Speak into</div>{"".join(speak)}</div>')


def phone(title, body):
    return (f'<section class="state"><h2>{title}</h2><div class="phone tall">'
            f'<div class="sysbar"><span>9:41</span><span>◉ ▮</span></div>{body}</div></section>')


def dictation(chip_open=False):
    chip = (f'<button type="button" class="mic-chip{" open" if chip_open else ""}">{svg(I["bt"], 16)}'
            f'<span>{BUDS}</span>{svg(I["chev"], 14)}</button>')
    return (f'<div class="p-comp"><div class="p-dict"><div class="grip"></div>'
            f'<span class="cancel" aria-label="Cancel dictation">{svg(I["x"], 18)}</span>'
            '<div class="txt dshort">So the pressure gauge is reading about one bar and <span class="live">the pilot light</span></div>'
            f'<div class="bar">{chip}<span class="dwave">{WAVE}</span>'
            f'<span class="stop" aria-label="Stop">{svg(I["stop"], 16)}</span></div></div></div>')


phones = [
    phone('1 · On the phone’s earpiece — the old Speaker button becomes Audio, always there, its icon says where sound goes',
          strip('earpiece') + head() + STREAM),
    phone('2 · Bluetooth on — the button shows the buds instead of disappearing',
          strip('bt') + head() + STREAM),
    phone('3 · Tap Audio — pick where you hear and which mic you speak into; the live meter shows the mic is picking you up',
          strip('bt', open_=True) + head() + STREAM + sheet(
              [row('phone', 'Phone'), row('speaker', 'Speaker'), row('bt', BUDS, on=True)],
              [row('mic', 'Phone mic'), row('bt', f'{BUDS} mic', on=True, meter=WAVE)])),
    phone('4 · Speakerphone — hear on the speaker, speak into the phone mic',
          strip('speaker', open_=True) + head() + STREAM + sheet(
              [row('phone', 'Phone'), row('speaker', 'Speaker', on=True), row('bt', BUDS)],
              [row('mic', 'Phone mic', on=True, meter=WAVE), row('bt', f'{BUDS} mic')])),
    phone('5 · The chosen mic sends nothing — the strip says so and the Audio button turns amber',
          strip('bt', note='Mic silent', lead=FLAT) + head() + STREAM),
    phone('6 · Open Audio from there — the silent mic is marked, one tap moves to the other',
          strip('bt', note='Mic silent', lead=FLAT, open_=True) + head() + STREAM + sheet(
              [row('phone', 'Phone'), row('speaker', 'Speaker'), row('bt', BUDS, on=True)],
              [row('mic', 'Phone mic'), row('bt', f'{BUDS} mic', on=True, meter=FLAT, warn='No sound for 10 s')])),
    phone('7 · Dictation — the mic in use is named on the bar',
          head() + '<div class="p-stream"><div class="spacer"></div></div>' + dictation()),
    phone('8 · Tap it — same mic list as a call',
          head() + '<div class="p-stream"><div class="spacer"></div></div>' + dictation(True) + sheet(
              [], [row('mic', 'Phone mic'), row('bt', f'{BUDS} mic', on=True, meter=WAVE)]).replace(
              '<div class="as-h">Hear through</div>', '')),
]

PHONE_CSS = """
.phone.tall { height: 560px; }
.pb.aud.open { background: var(--accent-soft); color: var(--ink); }
.pb.aud.warn { color: var(--c-amber); }
.scrim { position: absolute; inset: 0; background: rgba(0,0,0,.32); z-index: 30; }
.as { position: absolute; left: 0; right: 0; bottom: 0; z-index: 31; background: var(--paper-raised);
  border-radius: 18px 18px 0 0; padding: 0 8px 18px; box-shadow: 0 -8px 28px rgba(0,0,0,.22); }
.as .grip { height: 20px; display: grid; place-items: center; }
.as .grip::before { content: ''; width: 40px; height: 4px; border-radius: 2px; background: var(--divider); }
.as-h { padding: 10px 12px 6px; font: 500 13px/1.2 Inter, system-ui, sans-serif; color: var(--ink3); }
.ar { all: unset; box-sizing: border-box; width: 100%; display: flex; align-items: center; gap: 14px; min-height: 52px;
  padding: 8px 12px; border-radius: 12px; color: var(--ink); font: 400 16px/1.25 Inter, system-ui, sans-serif; cursor: pointer; }
.ar.on { background: var(--accent-tint); }
.ar-ico { width: 24px; display: grid; place-items: center; color: var(--ink2); }
.ar.on .ar-ico { color: var(--leaf); }
.ar-name { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ar-sub { font-size: 13px; color: var(--c-amber); }
.ar-meter { display: inline-grid; place-items: center; }
.ar-meter .cb-wave { height: 18px; }
.ar.warn .ar-meter .cb-wave { color: var(--c-amber); }
.ar-check { color: var(--leaf); display: grid; place-items: center; }
.p-dict .txt.dshort { height: auto; min-height: 60px; }
.mic-chip { all: unset; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px; border-radius: 16px;
  border: 1px solid var(--divider); background: var(--bg-soft); color: var(--ink2); font: 500 14px/1 Inter, system-ui, sans-serif; cursor: pointer; }
.mic-chip.open { background: var(--accent-soft); color: var(--ink); }
.dwave { display: inline-grid; place-items: center; }
"""

(HERE / 'phone.html').write_text(
    '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Call audio — phone</title>'
    '<link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css">'
    f'<style>{PHONE_CSS}</style></head><body><main class="pgrid">{"".join(phones)}</main></body></html>')

# ---------------------------------------------------------------- desktop

SRC = (V2 / 'index.html').read_text()
_i = SRC.find('<section class="state">')
_j = SRC.find('<section class="state">', _i + 5)
first = SRC[_i:_j]
win = first[first.find('<div class="win">'):first.rfind('</section>')]
MUTE = re.search(r'<button type="button" class="cb-btn " aria-label="Mute".*?</button>', win, flags=re.S).group(0)


def dbtn(route_icon, open_=False, warn=False):
    cls = 'cb-btn aud' + (' open' if open_ else '') + (' warn' if warn else '')
    return (f'<button type="button" class="{cls}" aria-label="Audio" title="Audio">'
            f'{svg(I[route_icon], 16)}{svg(I["chev"], 12)}</button>')


def drow(icon, name, on=False, meter=None, warn=None):
    return row(icon, name, on, meter, warn)


def menu(mics, outs):
    return ('<div class="am" role="menu" aria-label="Call audio">'
            f'<div class="as-h">Microphone</div>{"".join(mics)}'
            f'<div class="as-h">Output</div>{"".join(outs)}</div>')


def dwin(title, route_icon, open_=False, warn=False, mics=None, outs=None, note=None):
    w = win.replace(MUTE, MUTE + dbtn(route_icon, open_, warn))
    if note:
        w = re.sub(r'<span class="cb-time">3:05', f'<span class="cb-note warn">{note}</span><span class="cb-time" hidden>3:05', w, count=1)
        w = w.replace('<span class="cb-wave" role="img" aria-label="Listening"><i></i><i></i><i></i><i></i><i></i></span>', FLAT, 1)
    if open_:
        w = w.replace('<span class="cb-acts">', '<span class="cb-acts">' + menu(mics, outs), 1)
    return f'<section class="state"><h2>{title}</h2>{w}</section>'


MAC_MIC = 'MacBook Pro Microphone'
desk = [
    dwin('1 · Call bar — new Audio button next to Mute; its icon is the output in use', 'laptop'),
    dwin('2 · Open — mic and output chosen for this call; the meter shows the mic is live', 'headphones', open_=True,
         mics=[drow('laptop', MAC_MIC), drow('bt', BUDS, on=True, meter=WAVE)],
         outs=[drow('laptop', 'MacBook Pro Speakers'), drow('bt', BUDS, on=True)]),
    dwin('3 · Mic sending nothing — amber, and marked in the menu', 'headphones', open_=True, warn=True, note='Mic silent',
         mics=[drow('laptop', MAC_MIC), drow('bt', BUDS, on=True, meter=FLAT, warn='No sound for 10 s')],
         outs=[drow('laptop', 'MacBook Pro Speakers'), drow('bt', BUDS, on=True)]),
]

DESK_CSS = """
.win { height: 420px; }
.cb-acts { position: relative; }
.cb-btn.aud { width: 40px; gap: 0; display: inline-flex; justify-content: center; }
.cb-btn.aud.open { background: var(--accent-soft); }
.cb-btn.aud.warn { color: var(--amber); }
.cb-note.warn { font: 500 14px/24px 'Figtree Variable', Inter, system-ui, sans-serif; }
.am { text-align: left; white-space: nowrap; line-height: 1.25; position: absolute; top: 32px; right: 0; z-index: 30; width: 300px; padding: 4px 6px 8px; background: var(--bg-elevated);
  border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 10px 28px rgba(0,0,0,.28); -webkit-app-region: no-drag; }
.am .as-h { padding: 10px 10px 4px; font: 500 12px/1.2 'Figtree Variable', Inter, system-ui, sans-serif; color: var(--ink-3); }
.ar { all: unset; box-sizing: border-box; width: 100%; display: flex; align-items: center; gap: 10px; min-height: 34px;
  padding: 6px 10px; border-radius: 6px; color: var(--ink); font: 400 14px/1.25 'Figtree Variable', Inter, system-ui, sans-serif; cursor: pointer; }
.ar:hover { background: rgba(127,127,127,.12); }
.ar.on { background: var(--accent-tint); }
.ar-ico { width: 18px; display: grid; place-items: center; color: var(--ink-3); }
.ar-ico svg { width: 16px; height: 16px; }
.ar.on .ar-ico, .ar-check { color: var(--c-accent); display: grid; place-items: center; }
.ar-check svg { width: 15px; height: 15px; }
.am .ar-name { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: left; }
.am .ar-ico, .am .ar-meter, .am .ar-check { flex: none; }
.ar-sub { font-size: 12px; color: var(--amber); }
.ar.warn .cb-wave { color: var(--amber); }
.ar-meter { display: inline-grid; place-items: center; }
"""

(HERE / 'index.html').write_text(
    '<!doctype html><html lang="en" class="overlay-titlebar"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Call audio — desktop</title>'
    '<link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css">'
    f'<style>{DESK_CSS}</style></head><body><main class="stack">{"".join(desk)}</main></body></html>')

(HERE / 'pad.json').write_text(json.dumps({'screens': [
    {'id': 'phone', 'name': 'Phone — call audio and mic', 'path': 'phone.html'},
    {'id': 'desktop', 'name': 'Desktop — call audio menu', 'path': 'index.html'},
]}, indent=1))
print('built')
