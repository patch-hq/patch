# Builds the Pad screens: desktop from the captured harness markup in _src, phone from the phone kit's styles.
import json, re, shutil
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
STATES = [
    ('one-away', 'One host offline'),
    ('all-away', 'Every host offline'),
    ('card-away', 'A chat on an offline host'),
    ('link-down', 'This device offline'),
    ('all-online', 'Every host online'),
]

raw = HERE / '_src/raw.css'
if raw.exists():
    def font(m):
        name = m.group(1)
        if '-latin-' not in name or '-ext-' in name:
            return 'url("data:,")'
        shutil.copy(ROOT / 'packages/web/build/harness/assets' / name, HERE / 'fonts' / name)
        return f'url("fonts/{name}")'
    (HERE / 'real.css').write_text(re.sub(r'url\("/app/assets/([^"]+\.woff2?)"\)', font, raw.read_text()))
    raw.unlink()
shutil.copy(HERE.parent / '_kit/phone/phone.css', HERE / 'phone.css')

def page(title, css, body):
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{title}</title>{links}</head><body>{body}</body></html>')

def icon(d, size=20):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
            f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{d}</svg>')

BACK = icon('<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', 22)
READ = icon('<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>')
OPEN = icon('<path d="M7 7h10v10"/><path d="M7 17 17 7"/>')
PLUS = icon('<path d="M5 12h14"/><path d="M12 5v14"/>')
MIC = icon('<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>')
SEND = icon('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>')
CLOUD = icon('<path d="m2 2 20 20"/><path d="M5.8 5.8A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.3-.2"/><path d="M21.5 16.5A4.5 4.5 0 0 0 17.5 10h-1.8A7 7 0 0 0 10 5.1"/>', 16)

def phone(lines=(), card=False, strip=''):
    count = '<span class="pr-count">1 of 1</span>' if card else ''
    body = ''.join(f'<p>{t}</p>' for t in lines)
    main = f'<div class="empty">{body}</div>'
    if card:
        main = (
            '<div class="seg"><span class="on">One at a time</span><span>All</span></div>'
            '<article class="card"><div class="head"><b>Fix the export</b><span class="when">4h ago</span>'
            f'<span class="ic">{READ}</span><span class="ic">{OPEN}</span></div>'
            '<div class="msg">The tests pass. Shall I open the pull request?</div>'
            '<div class="holds">Sends when MacBook is back</div>'
            f'<div class="comp"><span class="ic">{PLUS}</span><span class="ph">Message</span>'
            f'<span class="ic">{MIC}</span><span class="send">{SEND}</span></div></article>')
    return (f'<div class="screen">{strip}<div class="pr-head"><span class="back">{BACK}</span>'
            f'<span class="pr-title">Inbox</span>{count}</div>{main}</div>')

PHONES = {
    'one-away': phone(['Nothing waiting on hosts that are online.', 'MacBook is offline. Last seen 3h ago.']),
    'all-away': phone(['MacBook is offline. Last seen 3h ago.']),
    'card-away': phone(card=True),
    'link-down': phone(["Opens when you're back online"], strip=f'<div class="offline">{CLOUD}Offline</div>'),
    'all-online': phone(['Nothing waiting.']),
}

screens = []
for i, (state, name) in enumerate(STATES):
    desktop = 'index.html' if i == 0 else f'{state}.html'
    (HERE / desktop).write_text(page(name, ['real.css', 'proposal.css'], (HERE / f'_src/{state}.html').read_text()))
    (HERE / f'phone-{state}.html').write_text(page(f'Phone: {name}', ['phone.css', 'phone-inbox.css'], PHONES[state]))
    screens.append({'id': state, 'name': name, 'path': desktop})
screens += [{'id': f'phone-{s}', 'name': f'Phone: {n}', 'path': f'phone-{s}.html'} for s, n in STATES]
(HERE / 'pad.json').write_text(json.dumps({'screens': screens}, indent=1) + '\n')
