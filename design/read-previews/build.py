#!/usr/bin/env python3
"""Builds the 'files the agent read' Pad: the captured web chat (_src, from capture.mjs) and the phone kit. Run here."""
import html, json, pathlib, re, shutil

HERE = pathlib.Path(__file__).parent
SRC = re.sub(r'<script[\s\S]*?</script>', '', (HERE / '_src/chat.html').read_text())
SRC = SRC.replace('tools-fixture', 'Header redesign').replace('-fixture', '').replace('57y', '2h')
shutil.copy(HERE / 'reference/web-now.png', HERE / 'shot-desktop.png')
shutil.copy(HERE / '../_kit/phone/reference/chat.png', HERE / 'shot-phone.png')

P = {
    'check': '<path d="M20 6 9 17l-5-5"/>',
    'alert': '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    'file': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    'back': '<path d="m15 18-6-6 6-6"/>', 'right': '<path d="m9 18 6-6-6-6"/>',
    'search': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    'more': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    'plus': '<path d="M5 12h14"/><path d="M12 5v14"/>', 'up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    'mic': '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
}
def ic(n, s=16):
    return (f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
            f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{P[n]}</svg>')

CODE = '''import { Logo } from './Logo';
import { Nav } from './Nav';

export function Header() {
  const { user } = useSession();
  return (
    <header className="top">
      <Logo size={32} />
      <Nav items={links} />
    </header>'''
CSS = ''':root {
  --leaf: #46802f;
  --paper: #f2f0ea;
  --ink: #1b1813;
}
.top {
  display: flex;
  gap: 16px;
  padding: 12px 20px;'''
MD = '''# Header brief

The header should feel calm.
Logo on the left, links on
the right, no more than five.

## Phone
- One menu button
- Logo stays visible'''

def tile(name, inner, cls=''):
    return (f'<button type="button" class="read-tile" title="{name}"><span class="read-thumb {cls}">{inner}</span>'
            f'<span class="read-name">{name}</span></button>')
image = lambda n, src: tile(n, f'<img src="{src}" alt="">')
text = lambda n, body: tile(n, f'<pre>{html.escape(body)}</pre>')
DESK, PHONE_SHOT = image('desktop.png', 'shot-desktop.png'), image('phone.png', 'shot-phone.png')
TSX, THEME, BRIEF = text('Header.tsx', CODE), text('theme.css', CSS), text('brief.md', MD)
PDF = tile('brand.pdf', ic('file', 26), 'icon')
LOADING = tile('phone.png', '', 'loading')
more = lambda n: tile('', f'+{n}', 'more').replace('title=""', f'aria-label="{n} more files"').replace('<span class="read-name"></span>', '')
strip = lambda *t: f'<div class="read-strip">{"".join(t)}</div>'

FAIL = "File does not exist: header-old.png"
# id, title, desktop tiles, phone tiles, summary, source, state, reply
STATES = [
    ('done', 'Files read', [DESK, PHONE_SHOT, TSX, BRIEF, PDF], [DESK, TSX, more(3)], 'Looked over the current header', 'Files', 'done',
     'The logo is lost on the phone. I would make it 32px and fold the links into a menu.'),
    ('reading', 'Reading now', [DESK, LOADING], [DESK, LOADING], 'Looking at the screenshots…', 'Reading phone.png', 'working', None),
    ('many', 'More than fit', [DESK, PHONE_SHOT, TSX, THEME, more(14)], [DESK, PHONE_SHOT, more(16)], 'Read the header and everything that uses it', 'Files, Terminal', 'done',
     'Six pages use this header, all through one component.'),
    ('one', 'One file', [DESK], [DESK], 'Read desktop.png', 'Files', 'done', 'That is the current desktop header.'),
    ('failed', 'File missing', [], [], 'Read header-old.png', 'Files', 'failed', 'That file is not there any more.'),
]

def d_box(tiles, summary, source, state):
    icon = {'done': ic('check'), 'failed': ic('alert'), 'working': '<span class="tool-icon-dot"></span>'}[state]
    right = ('<span class="tool-running"><span>0:12</span></span>' if state == 'working' else '<span class="tool-time">22:13</span>')
    extra = strip(*tiles) if tiles else f'<div class="tool-call-failure">{FAIL}</div>'
    return (f'<div class="tool-call" data-state="{state}"><button type="button" class="tool-summary"><span class="tool-icon" data-state="{state}">{icon}</span>'
            f'<span class="tool-text"><span class="tool-summary-text">{summary}</span><span class="tool-source">{source}</span></span>{right}</button>{extra}</div>')

def desktop(name, title, box, reply):
    msg = f'<div class="msg msg-assistant"><div class="msg-content-row"><div class="content md"><p>{reply}</p></div></div></div>' if reply else ''
    body = SRC.replace('<p>bump the timeout</p>', '<p>What would you change about the header?</p>')
    body, n = re.subn(r'<div class="tool-call tool-group"[\s\S]*<p>Done — 5s to 30s\.</p></div></div>[\s\S]*?</div></div>(?=</div>)', lambda _m: box + msg, body, count=1)
    assert n == 1
    page(name, title, body, 'real.css', 'proposal.css')

def page(name, title, body, *css):
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    (HERE / name).write_text(f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>{links}</head><body>{body}</body></html>')

def phone(name, title, tiles, summary, source, state, reply):
    lead = {'done': f'<span class="lead">{ic("check")}</span>', 'failed': f'<span class="lead bad">{ic("alert")}</span>',
            'working': '<span class="lead"><span class="p-spin"></span></span>'}[state]
    extra = strip(*tiles) if tiles else ''
    box = (f'<div class="t-group"><div class="t-row">{lead}<div class="tx"><div class="tt">{summary}</div><div class="st">{source}</div></div>'
           f'<span class="tm">{"0:12" if state == "working" else "22:13"}</span></div>{extra}</div>')
    msg = f'<div class="p-agent"><p>{reply}</p></div>' if reply else ''
    body = (f'<div class="screen"><div class="p-head"><button class="back">{ic("back", 22)}</button><div class="titles"><div class="folder">garden-app · studio-mac</div>'
            f'<div class="title">Header redesign</div></div><button class="ic">{ic("search", 20)}</button><button class="ic">{ic("more", 20)}</button></div>'
            f'<div class="p-stream"><div class="spacer"></div><div class="p-user"><div class="b">What would you change about the header?</div></div>{box}{msg}</div>'
            f'<div class="p-comp"><div class="p-input">{ic("plus", 20)}<span class="ph">Message</span>{ic("mic", 20)}</div><div class="p-tools"><span class="p-model">Opus 5.6</span><span class="p-send">{ic("up", 18)}</span></div></div></div>')
    page(name, title, body, 'phone.css', 'phone-proposal.css')

screens = []
for i, (sid, title, d, p, summary, source, state, reply) in enumerate(STATES):
    f = 'index.html' if i == 0 else f'd-{sid}.html'
    desktop(f, title, d_box(d, summary, source, state), reply)
    screens.append({'id': f'd-{sid}', 'name': f'Desktop: {title.lower()}', 'path': f})
for sid, title, d, p, summary, source, state, reply in STATES:
    phone(f'p-{sid}.html', f'Phone: {title.lower()}', p, summary, source, state, reply)
    screens.append({'id': f'p-{sid}', 'name': f'Phone: {title.lower()}', 'path': f'p-{sid}.html'})
(HERE / 'pad.json').write_text(json.dumps({'screens': screens}, indent=2) + '\n')
