# Builds the search-redesign screens from Patch's real sidebar markup and
# stylesheet (captured from the dev harness into _sb.html / _main.html /
# real.css), with the proposed changes in search.css. Run: python3 build.py
import json, re

SB = open('_sb.html').read()
MAIN = open('_main.html').read()

def grab(pattern):
    m = re.search(pattern, SB, re.S)
    if not m:
        raise SystemExit(f'not found in _sb.html: {pattern}')
    return m.group(0)

def svg_in(testid):
    m = re.search(r'data-testid="' + re.escape(testid) + r'"[^>]*>.*?(<svg.*?</svg>)', SB, re.S)
    if not m:
        raise SystemExit(f'no svg for {testid}')
    return m.group(1)

HEADER = grab(r'<header class="sb-brand".*?</header>')
HEADER = re.sub(r'<span class="dev-source-badge".*?</span></span>', '', HEADER, flags=re.S)
NEWCHAT = grab(r'<span class="new-chat-row".*?</span>(?=<div class="sidebar-controls")')
MANAGER = grab(r'<a[^>]*class="sb-row special".*?</a>')

def lucide(body, size=16):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{body}</svg>')

I = {
  'search': lucide('<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>', 15),
  'view': lucide('<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>', 16),
  'x': lucide('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 14),
  'check': lucide('<path d="M20 6 9 17l-5-5"/>', 14),
  'down': lucide('<path d="m6 9 6 6 6-6"/>', 14),
  'chev': lucide('<path d="m6 9 6 6 6-6"/>', 12),
  'spin': lucide('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>', 13),
}
LIFE = [  # (testid, label, count)
  ('hidden-toggle', 'Hidden', '38'),
  ('archived-toggle', 'Archived', '2,148'),
  ('snoozed-toggle', 'Snoozed', '3'),
  ('deleted-toggle', 'Deleted', '61'),
  ('automations-toggle', 'Automations', '412'),
]
LIFE_SVG = {t: svg_in(t) for t, _, _ in LIFE}
NAV = [('nav-files', 'Files'), ('nav-pads', 'Pads'), ('nav-jobs', 'Jobs'), ('nav-settings', 'Settings')]
NAV_SVG = {t: svg_in(t) for t, _ in NAV}

# ---- chat rows (real .sb-row markup) ----
def row(name, badge='badge-done', when='', active=False):
    return (f'<a class="sb-row{" active" if active else ""}"><span class="badge {badge}"></span>'
            f'<span class="name">{name}</span><span class="row-when"><span class="when-time mono">{when}</span></span></a>')

FOLDERS = [
  ('portfolio', [('search redesign', 'badge-working', 'now', True), ('Life coach daily check-in', 'badge-done', '3h'),
                 ('Email report: past 24 hours', 'badge-done', '3h'), ('YouTube video summary', 'badge-done', '15h')]),
  ('patch', [('Diagnose night lock host blocking', 'badge-permission', '2h'), ('tabs rethink', 'badge-done', '1d')]),
  ('Unite', [('automation monitor', 'badge-working', '18h'), ('Resume Cadence delivery automation', 'badge-done', '9h')]),
  ('home', [('Cadence PR monitor setup', 'badge-done', '9h')]),
]

def folder(label, rows):
    head = (f'<div class="folder-head"><button class="folder-head-toggle" type="button">{I["chev"]}'
            f'<span class="folder-head-label">{label}</span></button></div>')
    return f'<section class="sb-folder">{head}{"".join(row(*r) for r in rows)}</section>'

def chat_list():
    return ''.join(folder(l, r) for l, r in FOLDERS)

# ---- find bar: the one search field, plus the view button ----
def find_bar(query='', placeholder='Search chats', view_open=False):
    clear = f'<button type="button" class="find-clear" aria-label="Clear search">{I["x"]}</button>' if query else '<kbd class="find-kbd">⌘K</kbd>'
    return (f'<div class="find-bar"><label class="find-field{" has-query" if query else ""}">{I["search"]}'
            f'<input type="search" placeholder="{placeholder}" value="{query}" aria-label="{placeholder}">{clear}</label>'
            f'<button type="button" class="find-view{" open" if view_open else ""}" aria-label="View options" title="View options">{I["view"]}</button></div>')

def scope_bar():
    return ('<div class="scope-bar">'
            '<div class="sidebar-sort-seg scope-seg"><button class="on">Titles</button><button>Full text</button></div>'
            '</div>')

# ---- bottom: single-select views, then a compact nav row ----
def life_bar(selected=None):
    btns = []
    for t, label, count in LIFE:
        on = label == selected
        btns.append(f'<button type="button" class="life-tab{" on" if on else ""}" aria-pressed="{str(on).lower()}" '
                    f'title="{label} · {count}">{LIFE_SVG[t]}</button>')
    return f'<div class="life-bar" role="radiogroup">{"".join(btns)}</div>'

def nav_bar():
    items = ''.join(f'<a class="nav-tab">{NAV_SVG[t]}<span>{label}</span></a>' for t, label in NAV)
    return f'<nav class="nav-bar">{items}</nav>'

def view_menu():
    def opt(label, on=False):
        return f'<button type="button" class="vm-opt{" on" if on else ""}"><span>{label}</span>{I["check"] if on else ""}</button>'
    return ('<div class="view-menu" role="menu">'
            '<div class="vm-group"><div class="vm-title">Show</div>'
            f'{opt("All chats", True)}{opt("Needs me")}{opt("Running")}</div>'
            '<div class="vm-group"><div class="vm-title">Group by</div>'
            f'{opt("Project", True)}{opt("Status")}{opt("None")}</div>'
            '<div class="vm-group"><div class="vm-title">Sort by</div>'
            f'{opt("Recent", True)}{opt("Created")}{opt("Name")}</div>'
            '</div>')

# ---- search results ----
def hit(name_html, snippet, meta, active=False):
    snip = f'<span class="hit-snippet">{snippet}</span>' if snippet else ''
    return (f'<a class="sb-row search-hit hit{" active" if active else ""}"><span class="hit-name">{name_html}</span>'
            f'{snip}<span class="hit-meta">{meta}</span></a>')

def results():
    rows = [
      hit('<mark>FreeAgent</mark> monthly admin', 'Reconcile the <mark>FreeAgent</mark> bank feed for October', 'Mac · Archived · 21:40 yesterday'),
      hit('Monthly <mark>FreeAgent</mark> review', None, 'Mac · Archived · 1 Oct'),
      hit('<mark>FreeAgent</mark> monthly review', None, 'Hetzner · Archived · 1 Oct'),
      hit('Company accounts year end', 'You: export the trial balance from <mark>FreeAgent</mark>', 'Mac · Active · 2 Oct'),
    ]
    status = (f'<div class="hit-hosts"><span class="hh done">Mac</span><span class="hh busy">{I["spin"]}Hetzner</span></div>')
    return f'<div class="sb-scroll hits">{status}{"".join(rows)}</div>'

def archived_list():
    rows = [('FreeAgent monthly admin', '21:40'), ('Find parking for massage', 'Tue'), ('Analyze bathroom humidity data', 'Tue'),
            ('Chat timeout issue complaint', 'Tue'), ('Add local admin privileges', 'Tue'), ('Summarize YouTube video', 'Tue'),
            ('Understanding YouTube demonetization', '27 Oct'), ('Fridge freezer shutdown', '26 Oct'),
            ('Clarify Claude full reset policy', '20 Oct'), ('Best oat milk mug cake', '9 Oct'),
            ('Patch Mac UI freezing', '7 Oct'), ('Monthly FreeAgent review', '1 Oct'), ('FreeAgent monthly review', '1 Oct')]
    head = (f'<div class="view-head"><span class="view-title">Archived</span><span class="view-count mono">2,148</span>'
            f'<button type="button" class="find-clear" aria-label="Back to chats">{I["x"]}</button></div>')
    body = ''.join(row(n, 'badge-done', w) for n, w in rows)
    return f'{head}<div class="sb-scroll">{body}</div>'

def sidebar(state):
    parts = [HEADER, NEWCHAT]
    if state == 'rest':
        parts += [find_bar(), MANAGER, f'<div class="sb-scroll">{chat_list()}</div>', life_bar(), nav_bar()]
    elif state == 'view':
        parts += [find_bar(view_open=True), view_menu(), MANAGER, f'<div class="sb-scroll">{chat_list()}</div>', life_bar(), nav_bar()]
    elif state == 'search':
        parts += [find_bar('freeagent'), scope_bar(), results(), life_bar(), nav_bar()]
    elif state == 'archived':
        parts += [find_bar(placeholder='Search archived'), archived_list(), life_bar('Archived'), nav_bar()]
    return f'<aside class="sb sb-v2" style="width: 280px;">{"".join(parts)}</aside>'

MAIN_PANE = re.sub(r'<div class="composer-readonly".*?</div>', '', MAIN.replace('>Speakers<', '>search redesign<'), flags=re.S)

DRAG = '''<script>
(() => {
  const d = document.querySelector('.col-divider'), sb = document.querySelector('.sb');
  d.addEventListener('pointerdown', e => {
    d.setPointerCapture(e.pointerId); d.classList.add('dragging');
    const move = ev => { const w = Math.min(560, Math.max(220, ev.clientX)); sb.style.width = w + 'px'; d.style.left = (w - 3) + 'px'; };
    const up = () => { d.classList.remove('dragging'); d.removeEventListener('pointermove', move); d.removeEventListener('pointerup', up); };
    d.addEventListener('pointermove', move); d.addEventListener('pointerup', up);
  });
  d.addEventListener('dblclick', () => { sb.style.width = '280px'; d.style.left = '277px'; });
})();
</script>'''

def page(title, state):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="search.css"></head>'
            f'<body><div id="root"><div class="three-col" style="height: 100vh;">{sidebar(state)}{MAIN_PANE}</div></div>{DRAG}</body></html>')

SCREENS = [('index', 'Sidebar', 'rest'), ('view', 'View options', 'view'),
           ('search', 'Searching', 'search'), ('archived', 'Archived', 'archived')]
for sid, name, state in SCREENS:
    open(f'{sid}.html', 'w').write(page(name, state))
json.dump({'screens': [{'id': s, 'name': n, 'path': f'{s}.html'} for s, n, _ in SCREENS]}, open('pad.json', 'w'), indent=2)
print('built', len(SCREENS), 'screens')
