"""Builds the Chats tab mockups: python3 build.py (writes the .html and pad.json here)."""
import json
from pathlib import Path

HERE = Path(__file__).parent

# lucide-react-native glyphs, the set the app draws with
PATHS = {
    'file': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8M16 13H8M16 17H8"/>',
    'archive': '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
    'bell': '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    'search': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    'layers': '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    'more': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    'alarm': '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M22 6l-3-3M6.38 18.7 4 21M17.64 18.67 20 21"/>',
    'eyeoff': '<path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24M2 2l20 20"/>',
    'chat': '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    'clock': '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    'folder': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    'cog': '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
    'plus': '<path d="M5 12h14M12 5v14"/>',
    'x': '<path d="M18 6 6 18M6 6l12 12"/>',
    'zap': '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
    'bin': '<path d="M4 6.5h16"/><path d="M9.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v1.5"/><path d="M6 6.5l1.2 12a2 2 0 0 0 2 1.8h5.6a2 2 0 0 0 2-1.8l1.2-12"/><path d="M10 10.5l.3 6M14 10.5l-.3 6"/>',
    'sliders': '<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>',
    'back': '<path d="m12 19-7-7 7-7M19 12H5"/>',
    'bot': '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/>',
    'phone': '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z"/>',
    'ear': '<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/>',
}


def ic(name, size=20):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{PATHS[name]}</svg>')


# (badge, name, preview, time) per project, as in the screenshot
PROJECTS = [
    ('patch', 'homeserver', [
        ('ring', 'Clean up dead code in patch', "I'll keep the version-skew handling, so bu…", '01:44'),
        ('', 'Refactor messiest patch section', 'Going ahead. Step 1 first: lay the foundati…', '01:31'),
        ('', 'Refactor settings patch UI', "While Hosts builds, I'm turning the review…", '01:12'),
    ]),
    ('Unite', 'work mac', [
        ('', 'Synchronize repositories and enviro…', "While those two syncs run, I'm looking th…", '00:58'),
    ]),
    ('portfolio', 'homeserver', [
        ('', 'Fix bug in portfolio', "Reading the playback code now; next I'll …", '00:40'),
        ('read', 'Refactor patch CSS system', "Next I'm installing dependencies so I can …", 'Wed'),
    ]),
]
FULL_PATH = {'patch': None, 'Unite': '/Users/tomchambers/wpp/Unite', 'portfolio': '/home/claude-dev/projects/portfolio'}


def badge(kind):
    return f'<span class="badge {kind}">{"✓" if kind == "read" else ""}</span>'


def page(body):
    return ('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<link rel="stylesheet" href="style.css"><div class="screen">{body}</div>\n')


def tabs():
    return (f'<div class="tabs"><div class="on">{ic("chat", 24)}Chats</div><div>{ic("clock", 24)}Jobs</div>'
            f'<span class="fab">{ic("plus", 28)}</span><div>{ic("folder", 24)}Files</div>'
            f'<div>{ic("cog", 24)}Settings</div></div><div class="home"></div>')


def chips(bare=False):
    names = ['All', 'Unread', 'Ready', 'Working', 'Waiting on you', 'Failed']
    row = ''.join(f'<span class="chip{" on" if i == 0 else ""}">{n}</span>' for i, n in enumerate(names))
    return f'<div class="chips{" bare" if bare else ""}"><div class="row">{row}</div><span class="view">{ic("layers", 24)}</span></div>'


def before():
    head = (f'<div class="hd"><span class="word">patch</span><span class="dot"></span><span class="sp"></span>'
            f'<span class="ib">{ic("file")}<span class="n">1</span></span><span class="ib">{ic("archive")}</span>'
            f'<span class="ib">{ic("bell")}</span><span class="ib">{ic("search")}</span></div>')
    rows = ''
    for name, _, chats in PROJECTS:
        if FULL_PATH[name]:
            rows += f'<div class="sec">{FULL_PATH[name]}<span class="sp"></span>{ic("alarm", 16)}</div>'
        for b, nm, pv, _ in chats:
            rows += (f'<div class="card1">{badge(b or "")}<div class="tx"><div class="nm">{nm}</div>'
                     f'<div class="pv">{pv}</div></div><span class="kb">{ic("more")}</span></div>')
    cold = ''.join(f'<div class="cold">{k} ▸<span>{v}</span></div>'
                   for k, v in [('Hidden', '10017'), ('Snoozed', '12'), ('Archived', '1690')])
    return page(f'{head}{chips(True)}<div class="scroll">{rows}{cold}</div>{tabs()}')


def manager():
    return (f'<div class="mgr"><span class="av">{ic("bot", 22)}</span><div class="tx"><div class="nm">Manager</div>'
            f'<div class="pv">Two PRs merged; the deploy is still running.</div></div>'
            f'<span class="act">{ic("phone", 18)}</span><span class="act">{ic("ear", 18)}</span></div>')


def groups(snoozed_line=True):
    out = ''
    for name, host, chats in PROJECTS:
        rs = ''.join(
            f'<div class="r{" dim" if b == "read" else ""}">{badge(b or "")}<div class="tx"><div class="nm">{nm}</div>'
            f'<div class="pv">{pv}</div></div><span class="tm">{tm}</span></div>' for b, nm, pv, tm in chats)
        if snoozed_line and name == 'portfolio':
            rs += f'<div class="snz">{ic("alarm", 16)}3 snoozed · back 09:00</div>'
        out += (f'<div class="ph"><span class="pn">{name}</span>'
                f'<span class="sp"></span><span class="ck">{ic("alarm", 16)}</span></div><div class="grp">{rs}</div>')
    return out


def head(icons):
    return (f'<div class="hd"><span class="word">patch</span><span class="dot"></span><span class="sp"></span>'
            + ''.join(f'<span class="ib{" on" if i.endswith("-on") else ""}">{ic(i.replace("-on", ""))}</span>' for i in icons)
            + '</div>')


def drafts():
    rows = [('Work out why the tablet drops off wifi overnight', 'home-assistant'),
            ('Draft the release notes for 0.9', 'patch')]
    rs = ''.join(f'<div class="r draft"><span class="dg">{ic("file", 16)}</span><div class="tx"><div class="nm">{t}</div>'
                 f'<div class="pv">{f}</div></div><span class="x">{ic("x", 16)}</span></div>' for t, f in rows)
    return f'<div class="ph"><span class="pn">Drafts</span></div><div class="grp">{rs}</div>'


# Desktop's lifecycle row, in its order and with its glyphs (Sidebar.tsx .sb-lifecycle-icons)
LIFECYCLE = [('eyeoff', 'Hidden'), ('archive', 'Archived'), ('clock', 'Snoozed'), ('bin', 'Deleted'), ('zap', 'Automations')]


def home(menu_open):
    body = head(['more-on' if menu_open else 'more', 'bell', 'search']) + chips()
    body += '<div class="scroll">' + drafts() + groups() + '</div>' + tabs()
    if menu_open:
        tiles = ''.join(f'<div class="sq">{ic(i, 22)}<span>{l}</span></div>' for i, l in LIFECYCLE)
        body += f'<div class="scrim"></div><div class="sqmenu">{tiles}</div>'
    return page(body)


def row(b, nm, pv, tm, sel=None):
    lead = badge(b) if sel is None else f'<span class="tick{" on" if sel else ""}">{"✓" if sel else ""}</span>'
    return (f'<div class="r{" dim" if b == "read" else ""}{" picked" if sel else ""}">{lead}<div class="tx">'
            f'<div class="nm">{nm}</div><div class="pv">{pv}</div></div><span class="tm">{tm}</span></div>')


def back(title, right=''):
    return f'<div class="bk"><span class="ib">{ic("back", 22)}</span><h1>{title}</h1><span class="sp"></span>{right}</div>'


ARCHIVED = [
    ('December', [('read', 'Book the boiler service', 'portfolio · Booked for the 18th, 8–12', '9 Dec'),
                  ('read', 'Fix the sync loop on reconnect', 'patch · Merged in #1912', '4 Dec'),
                  ('read', 'Timesheet for week 48', 'Unite · Filed, 37.5h', '1 Dec')]),
    ('November', [('read', 'Plan the Lisbon weekend', 'portfolio · Flights held until Friday', '28 Nov'),
                  ('read', 'Spike: OTA channel switching', 'patch · Works; written up in spec/11', '21 Nov'),
                  ('read', 'Replace the fridge seal', 'portfolio · Ordered the Bosch part', '14 Nov')]),
]


# Every field a chat row carries that is worth narrowing or ordering by
FILTERS = [('Project', 'patch'), ('Host', 'Any'), ('Archived', '1 Nov – 9 Dec'), ('Last activity', 'Any'),
           ('Created', 'Any'), ('Status', 'Any'), ('Automation', 'Any'), ('Messages', 'Any'), ('Pinned', 'Any')]
SORTS = ['Archived', 'Last activity', 'Created', 'Name', 'Messages', 'Project']


def sheet(title, inner):
    return (f'<div class="scrim"></div><div class="bsheet"><div class="grab"></div>'
            f'<div class="shd"><span class="st">{title}</span><span class="sp"></span><span class="txtbtn">Done</span></div>{inner}</div>')


def archived(mode=None):
    selecting = mode == 'select'
    if selecting:
        top = (f'<div class="bk"><span class="ib">{ic("x", 22)}</span><h1>2 selected</h1><span class="sp"></span>'
               f'<span class="txtbtn">Select all 214</span></div>')
    else:
        top = back('Archived')
    body = top + f'<div class="field">{ic("search", 18)}<span>Search archived chats</span></div>'
    body += (f'<div class="fbar"><span class="chip">{ic("sliders", 16)}Filter</span>'
             f'<span class="chip on">patch {ic("x", 14)}</span><span class="chip on">1 Nov – 9 Dec {ic("x", 14)}</span>'
             '</div>')
    body += '<div class="meta"><span>214 chats</span><span class="sortb">Archived, newest ▾</span></div><div class="scroll">'
    picked = {'Fix the sync loop on reconnect', 'Ship the OTA channel switch'}
    groups_ = [('December', [('read', 'Fix the sync loop on reconnect', 'patch · Merged in #1912', '4 Dec'),
                             ('read', 'Ship the OTA channel switch', 'patch · Released in 0.9.402', '2 Dec')]),
               ('November', [('read', 'Spike: OTA channel switching', 'patch · Written up in spec/11', '21 Nov'),
                             ('read', 'Tidy the settings screen', 'patch · Merged in #1840', '12 Nov'),
                             ('read', 'Flaky e2e on reconnect', 'patch · Root cause: stale cursor', '3 Nov')])]
    for month, rows in groups_:
        body += f'<div class="ph"><span class="pn">{month}</span></div><div class="grp">'
        body += ''.join(row(b, nm, pv, tm, (nm in picked) if selecting else None) for b, nm, pv, tm in rows)
        body += '</div>'
    body += '</div>'
    if selecting:
        body += (f'<div class="selbar"><span>{ic("archive", 20)}Unarchive</span><span>{ic("bin", 20)}Delete</span></div>'
                 '<div class="home"></div>')
    else:
        body += tabs()
    if mode == 'filter':
        rows = ''.join(f'<div class="srow"><span>{k}</span><span class="v{" set" if v != "Any" else ""}">{v}</span></div>'
                       for k, v in FILTERS)
        body += sheet('Filter', rows + '<div class="clear">Clear all</div>')
    if mode == 'range':
        quick = ''.join(f'<span class="chip{" on" if q == "Custom" else ""}">{q}</span>'
                        for q in ['Today', 'Last 7 days', 'Last 30 days', 'This year', 'Custom'])
        inner = (f'<div class="qrow">{quick}</div><div class="range"><div class="rf"><label>From</label><b>1 Nov 2026</b></div>'
                 f'<div class="rf"><label>To</label><b>9 Dec 2026</b></div></div>')
        body += sheet('Archived between', inner)
    if mode == 'sort':
        rows = ''.join(f'<div class="srow"><span>{k}</span>'
                       + ('<span class="dir"><span class="on">Newest</span><span>Oldest</span></span>' if k == 'Archived' else '')
                       + '</div>' for k in SORTS)
        body += sheet('Sort by', rows)
    return page(body)


def snoozed():
    groups_ = [('Today', [('read', 'Renew passport', 'portfolio · Form filled, needs a photo', '14:00')]),
               ('Tomorrow', [('', 'Check the deploy soaked', 'patch · Release 0.9 went out', '09:00')]),
               ('Later', [('', 'Plan the garden beds', 'portfolio · Waiting on the soil test', 'Fri'),
                          ('', 'Look at boiler quotes', 'portfolio · Third quote due', '22 Dec')]),
               ('Until done', [('', 'Wait for CI on #1931', 'patch · Running the e2e suite', '')])]
    body = back('Snoozed') + '<div class="scroll" style="padding-top:4px">'
    for g, rows in groups_:
        body += f'<div class="ph"><span class="pn">{g}</span></div><div class="grp">'
        body += ''.join(row(*r) for r in rows) + '</div>'
    return page(body + '</div>' + tabs())


SCREENS = [
    ('index', 'Now', before()),
    ('home', 'Chats', home(False)),
    ('menu', '⋯ tapped', home(True)),
    ('archived', 'Archived · filtered to one project and a date range', archived()),
    ('filter', 'Filter · any field', archived('filter')),
    ('range', 'A date field · quick picks or a custom range', archived('range')),
    ('sort', 'Sort · any field, either direction', archived('sort')),
    ('archived-select', 'Long-press to select; Select all takes every match', archived('select')),
    ('snoozed', 'Snoozed · by when it wakes', snoozed()),
]
for f in HERE.glob('*.html'):
    f.unlink()
for sid, _, html in SCREENS:
    (HERE / f'{sid}.html').write_text(html)
(HERE / 'pad.json').write_text(json.dumps(
    {'screens': [{'id': s, 'name': n, 'path': f'{s}.html', 'width': 412} for s, n, _ in SCREENS]}, indent=1))
