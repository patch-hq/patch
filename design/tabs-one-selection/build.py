"""One-selection group model screens, built with the tabs-top-level kit."""
import importlib.util, json
from pathlib import Path

HERE = Path(__file__).parent
spec = importlib.util.spec_from_file_location('kit', HERE.parent / 'tabs-top-level' / 'build.py')
kit = importlib.util.module_from_spec(spec)
kit.HERE = HERE
src = (HERE.parent / 'tabs-top-level' / 'build.py').read_text()
src = src.split("CHAT_TABS = [")[0]
exec(compile(src.replace("HERE = Path(__file__).parent", f"HERE = Path({str(HERE.parent / 'tabs-top-level')!r})"), 'kit', 'exec'), kit.__dict__)
tab, strip, pane, page, chat_tab = kit.tab, kit.strip, kit.pane, kit.page, kit.chat_tab


HL = ' tl-hl'


def kettle(active='chat', jobs=False, hl_jobs=False):
    tabs = [tab('kettle spares', 'read', active=active == 'chat'), tab('Files · kettle spares', 'files'),
            tab('Garden plan', 'job')]
    if jobs:
        tabs.append(tab('Jobs', 'jobs', active=active == 'jobs', extra=HL if hl_jobs else ''))
    return tabs


def overnight():
    return [tab('overnight refactor', 'working', active=True), tab('Terminal · overnight refactor', 'terminal')]


def longswitch():
    return [tab('long switch', 'read', active=True)]


COMPOSER = kit.element(kit.SRC, '<form class="composer"')
SBNAV = ('<div class="tl-sbnav">' + kit.NAV
         + '<button type="button" class="tl-newgroup">' + kit.svg('<rect x="3" y="4" width="7" height="16" rx="2"/><rect x="14" y="4" width="7" height="16" rx="2"/>', 14)
         + '<span>New group</span></button></div>')


def boxes(*groups, focus=0, hl_box=None):
    parts = []
    for i, (tabs, content) in enumerate(groups):
        parts.append(pane(strip(tabs, nav=False, focused=i == focus), content, i == focus, extra=HL if i == hl_box else ''))
    return '<div class="tl-row">' + ''.join(parts) + '</div>'


def menu(items, pick, cls):
    return (f'<div class="context-menu tl-menu {cls}" role="menu">'
            + ''.join(f'<button type="button" class="context-menu-item{HL + " tl-hover" if t == pick else ""}">{t}</button>' for t in items) + '</div>')


ROWS = {'kettle': 'chat_perm_mode', 'overnight': 'chat_perm_mode_auto', 'long': 'chat_handoff'}


def screen(body, row=None, nav_lit=None, hl_nav=None, hl_sbnav=None):
    html = page('', body, boxed=True, row=ROWS[row] if row else None)
    nav = SBNAV
    if hl_sbnav == 'arrows':
        nav = nav.replace('tl-nav', 'tl-nav' + HL, 1)
    if hl_sbnav == 'group':
        nav = nav.replace('tl-newgroup', 'tl-newgroup' + HL)
    html = html.replace('<span class="new-chat-row"', nav + '<span class="new-chat-row"', 1)
    if nav_lit:
        html = html.replace(f'class="nav-row " data-testid="nav-{nav_lit}"', f'class="nav-row active" data-testid="nav-{nav_lit}"')
    if hl_nav:
        html = html.replace(f'class="nav-row " data-testid="nav-{hl_nav}"', f'class="nav-row{HL}" data-testid="nav-{hl_nav}"')
    return html


CHAT = chat_tab()
KETTLE = (kettle(), CHAT)
OVERNIGHT = (overnight(), CHAT)
LONG = (longswitch(), CHAT)
JOBS_ONLY = ([tab('Jobs', 'jobs', active=True)], kit.jobs_tab())
KETTLE_JOBS = (kettle('jobs', jobs=True, hl_jobs=True), kit.jobs_tab())
NEW = ([tab('New chat', 'read', active=True)], '<div class="tl-newchat">' + COMPOSER + '</div>')
JOBS_MENU = menu(['Open', 'Add to this group', 'Open in new group', 'Open in new window'], 'Add to this group', 'tl-menu-jobs')

states = {
    'you-are-here': screen(boxes(KETTLE, OVERNIGHT, focus=0), 'kettle', hl_sbnav='arrows'),
    'chat-before': screen(boxes(KETTLE, OVERNIGHT, focus=0), 'kettle'),
    'chat-after': screen(boxes(LONG, OVERNIGHT, focus=0, hl_box=0), 'long'),
    'jobs-before': screen(boxes(KETTLE, OVERNIGHT, focus=0), 'kettle', hl_nav='jobs'),
    'jobs-after': screen(boxes(JOBS_ONLY, OVERNIGHT, focus=0, hl_box=0), nav_lit='jobs'),
    'addtab-before': screen(boxes(KETTLE, OVERNIGHT, focus=0) + JOBS_MENU, 'kettle', nav_lit='jobs'),
    'addtab-after': screen(boxes(KETTLE_JOBS, OVERNIGHT, focus=0), 'kettle'),
    'group-before': screen(boxes(KETTLE, OVERNIGHT, focus=0), 'kettle', hl_sbnav='group'),
    'group-after': screen(boxes(KETTLE, OVERNIGHT, NEW, focus=2, hl_box=2)),
    'back-before': screen(boxes(LONG, OVERNIGHT, focus=0), 'long'),
    'back-after': screen(boxes(KETTLE, OVERNIGHT, focus=0, hl_box=0), 'kettle', hl_sbnav='arrows'),
}
for old in HERE.glob('*.html'):
    old.unlink()
for name, html in states.items():
    (HERE / f'{name}.html').write_text(html)
print('built', len(states))
