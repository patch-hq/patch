"""Build the tabs-top-level Pad screens from the captured real chat screen.

Run after `_kit/capture-web.mjs <this dir> chat "chat=chat_md"`.
"""
import re
from pathlib import Path

HERE = Path(__file__).parent
SRC = (HERE / '_src' / 'chat.html').read_text()


def element(html: str, start_marker: str) -> str:
    """Return the balanced element that starts at start_marker."""
    i = html.index(start_marker)
    tag = re.match(r'<([a-zA-Z0-9]+)', html[i:]).group(1)
    depth = 0
    for m in re.finditer(rf'<(/?){tag}\b[^>]*?(/?)>', html[i:]):
        if m.group(2):
            continue
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return html[i:i + m.end()]
    raise ValueError(start_marker)


SIDEBAR = element(SRC, '<aside class="sb')
DIVIDER = element(SRC, '<div class="col-divider')
ACTIONS = element(SRC, '<div class="chat-head-actions"')
ACTIONS = re.sub(r'<button[^>]*data-testid="group-tool-editor".*?</button>', '', ACTIONS, flags=re.S)
CHAT = element(SRC, '<main class="chat-main"')


def svg(body: str, size: int = 14) -> str:
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{body}</svg>')


ICON = {
    'jobs': svg('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
    'job': svg('<path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.2 16.2l2.8 2.8M2 12h4M18 12h4"/>'),
    'terminal': svg('<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2"/>'),
    'files': svg('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
    'browser': svg('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>'),
    'read': '<span class="badge badge-read">' + svg('<circle cx="12" cy="12" r="10"/>', 12) + '</span>',
    'working': '<span class="badge badge-working">' + svg('<circle cx="12" cy="12" r="10"/>', 12) + '</span>',
}
CLOSE = ('<button type="button" class="pane-tab-close" aria-label="Close tab">'
         + svg('<path d="M18 6 6 18M6 6l12 12"/>', 12) + '</button>')
NAV = ('<div class="nav-history tl-nav">'
       '<button type="button" class="nav-history-btn" aria-label="Back">' + svg('<path d="m15 18-6-6 6-6"/>', 16) + '</button>'
       '<button type="button" class="nav-history-btn" aria-label="Forward" disabled>' + svg('<path d="m9 18 6-6-6-6"/>', 16) + '</button>'
       '</div>')
PLUS = ('<button type="button" class="tl-plus-tab" aria-label="New tab">'
        + svg('<path d="M12 5v14M5 12h14"/>', 16) + '</button>')


def tab(title: str, icon: str, active: bool = False, extra: str = '') -> str:
    cls = 'pane-tab' + (' active' if active else '') + extra
    return f'<div role="tab" class="{cls}">{ICON[icon]}<span class="pane-tab-title">{title}</span>{CLOSE}</div>'


def strip(tabs: list[str], nav: bool, focused: bool = True, marker_at: int | None = None) -> str:
    items = list(tabs)
    if marker_at is not None:
        items.insert(marker_at, '<span class="tl-drop-marker"></span>')
    return (f'<div class="pane-tab-bar tl-strip{" tl-focused" if focused else ""}">'
            + (NAV if nav else '') + ''.join(items) + PLUS + '</div>')


def chat_tab() -> str:
    return ('<div class="tl-chat-bar"><span class="tl-chat-where">portfolio · dev-host</span>'
            + ACTIONS + '</div>' + CHAT)


def files_tab() -> str:
    rows = ['spec', 'packages', 'scripts', 'README.md', 'package.json', 'turbo.json']
    li = ''.join(f'<li>{ICON["files"] if "." not in r else ""}<span>{r}</span></li>' for r in rows)
    return f'<div class="tl-files"><div class="tl-files-path">projects/portfolio</div><ul>{li}</ul></div>'


def jobs_tab() -> str:
    jobs = [('Daily digest', 'Every day 07:00', 'Ran 3h ago'), ('Patch bug hunt', 'Every night 02:00', 'Ran 9h ago'),
            ('Meal planner', 'Mondays 08:15', 'Ran 2d ago'), ('Photo triage', 'Every 15 min', 'Running')]
    rows = ''.join(f'<li><span class="tl-job-name">{n}</span><span>{w}</span><span>{r}</span></li>' for n, w, r in jobs)
    return f'<div class="tl-jobs"><ul>{rows}</ul></div>'


def menu() -> str:
    items = ['Open', 'Open in new tab', 'Open to the side', 'Open in new window']
    return ('<div class="context-menu tl-menu" role="menu">'
            + ''.join(f'<button type="button" class="context-menu-item{" tl-hover" if i == 2 else ""}">{t}</button>'
                      for i, t in enumerate(items)) + '</div>')


def browser_tab() -> str:
    return ('<div class="tl-browser"><div class="tl-address">'
            '<input class="tl-address-input" placeholder="Search or type an address" autofocus></div>'
            '<div class="tl-browser-page"></div></div>')


def pane(strip_html: str, content: str, focused: bool, extra: str = '') -> str:
    return (f'<section class="tl-pane{" pane-focused" if focused else ""}{extra}">{strip_html}'
            f'<div class="tl-content">{content}</div></section>')


def page(title: str, body: str, zen: bool = False, boxed: bool = False, row: str | None = None) -> str:
    sidebar = '' if zen else SIDEBAR + DIVIDER
    if row:
        sidebar = sidebar.replace(f'class="sb-row" data-testid="chat-row-{row}"', f'class="sb-row active" data-testid="chat-row-{row}"')
    return f'''<!doctype html><html><head><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head>
<body><div id="root"><div class="three-col{' tl-zen' if zen else ''}">{sidebar}<div class="tl-main{' tl-boxed' if boxed else ''}">{body}</div></div></div></body></html>'''


CHAT_TABS = [
    tab('July Seasonal Food', 'read', active=True),
    tab('Bus timetable', 'working'),
    tab('Jobs', 'jobs'),
    tab('Daily digest', 'job'),
]

screens = {
    'index.html': page('Tabs at the top', pane(strip(CHAT_TABS, nav=True), chat_tab(), True)),
    'split.html': page('Split', '<div class="tl-row">'
                       + pane(strip([tab('July Seasonal Food', 'read', active=True), tab('Bus timetable', 'working')], nav=True, focused=False), chat_tab(), False)
                       + '<div class="tl-divider"></div>'
                       + pane(strip([tab('Jobs', 'jobs', active=True), tab('Files · July Seasonal Food', 'files')], nav=False), jobs_tab(), True)
                       + '</div>'),
    'drag.html': page('Dragging a tab', pane(
        strip([tab('July Seasonal Food', 'read', active=True), tab('Bus timetable', 'working'),
               tab('Daily digest', 'job'), tab('Jobs', 'jobs', extra=' tl-dragging')], nav=True, marker_at=2 + 1),
        chat_tab() + '<div class="tl-zone tl-zone-right">Split right</div>', True)),
    'open-menu.html': page('Open to the side', pane(strip(CHAT_TABS[:2], nav=True), chat_tab(), True) + menu()).replace(
        'class="nav-row " data-testid="nav-jobs"', 'class="nav-row active" data-testid="nav-jobs"'),
    'browser.html': page('Browser tab', pane(
        strip([tab('July Seasonal Food', 'read'), tab('New page', 'browser', active=True), tab('Jobs', 'jobs')], nav=True),
        browser_tab(), True)),
    'zen.html': page('Zen', pane('', CHAT, True), zen=True),
}
KETTLE = [tab('kettle spares', 'read', active=True), tab('Files · kettle spares', 'files'), tab('Jobs', 'jobs'), tab('Garden plan', 'job')]
OVERNIGHT = [tab('overnight refactor', 'working', active=True), tab('Terminal · overnight refactor', 'terminal')]
screens['switch-before.html'] = page('Working in kettle spares', '<div class="tl-row">' + pane(strip(KETTLE, nav=True), chat_tab(), True) + '</div>', boxed=True, row='chat_perm_mode')
screens['switch-after.html'] = page('Clicked overnight refactor', '<div class="tl-row">' + pane(strip(OVERNIGHT, nav=True), chat_tab(), True) + '</div>', boxed=True, row='chat_perm_mode_auto')
screens['boxed-split.html'] = page('Two groups, boxed', '<div class="tl-row">'
    + pane(strip([tab('kettle spares', 'read', active=True), tab('Files · kettle spares', 'files')], nav=True, focused=False), chat_tab(), False)
    + pane(strip([tab('overnight refactor', 'working', active=True), tab('Jobs', 'jobs')], nav=False), chat_tab(), True)
    + '</div>', boxed=True, row='chat_perm_mode_auto')

for name, html in screens.items():
    (HERE / name).write_text(html)
print('built', ', '.join(screens))
