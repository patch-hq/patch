# Builds the chat-page refactor Pad screens: python3 gen.py
import os
D = os.path.dirname(os.path.abspath(__file__))

I = {
 'clock': '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
 'pads': '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
 'zap': '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
 'gear': '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
 'triage': '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
 'eyeoff': '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
 'trash': '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
 'cl': '<path d="m15 18-6-6 6-6"/>', 'cr': '<path d="m9 18 6-6-6-6"/>',
 'cd': '<path d="m6 9 6 6 6-6"/>', 'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
 'plus': '<path d="M5 12h14"/><path d="M12 5v14"/>',
 'search': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
 'bell': '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
 'panel': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
 'compass': '<circle cx="12" cy="12" r="10"/><path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"/>',
 'mic': '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
 'phone': '<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
 'sort': '<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="M11 4h10"/><path d="M11 8h7"/><path d="M11 12h4"/>',
 'folder': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
 'globe': '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
 'term': '<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2"/>',
 'arc': '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
 'more': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
 'tgt': '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
 'spin': '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
 'art': '<rect width="18" height="7" x="3" y="3" rx="1"/><rect width="9" height="7" x="3" y="14" rx="1"/><rect width="5" height="7" x="16" y="14" rx="1"/>',
 'check': '<path d="M20 6 9 17l-5-5"/>',
 'ext': '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
 'send': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
}


def ic(n, size=16, cls=''):
    return f'<svg viewBox="0 0 24 24" class="{cls}" style="width:{size}px;height:{size}px">{I[n]}</svg>'


def page(title, css, body):
    return f'''<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<link rel="stylesheet" href="{css}"></head><body>{body}</body></html>'''


# ---------------- desktop ----------------
CHATS = [('furniture demo', 'ok', '3m'), ('provider context demo', 'ok', '12m'), ('system context demo', 'ok', '1h'),
         ('index-rebuild', 'wait', '2h'), ('long switch', 'ok', '3h'), ('kettle spares', 'ok', '1d'),
         ('overnight refactor', 'ok', '1d'), ('bus watch', 'wait', '2d')]


def sidebar(search_open=False, sort_open=False, views_open=False):
    rows = ''.join(f'<div class="crow"><span class="dot {s}"></span><span class="cn">{n}</span><span class="ct">{t}</span></div>' for n, s, t in CHATS)
    top = (f'<div class="sb-search">{ic("search",15)}<input placeholder="Search chats" value="kettle" autofocus>{ic("x",15)}</div>'
           if search_open else
           f'<div class="sb-new"><button class="newchat">{ic("plus",15)} New chat</button><button class="newmore">{ic("cd",15)}</button>'
           f'<button class="sqbtn" title="Search chats (⌘K)">{ic("search",17)}</button></div>')
    menu = ''
    if sort_open:
        g = ''.join(f'<div class="mi{" on" if x=="Project" else ""}">{ic("check",14) if x=="Project" else "<i></i>"}{x}</div>' for x in ['Project', 'Status', 'Tasks'])
        s = ''.join(f'<div class="mi{" on" if x=="Recent" else ""}">{ic("check",14) if x=="Recent" else "<i></i>"}{x}</div>' for x in ['Recent', 'Created', 'Name', 'Manual'])
        menu = f'<div class="menu sortmenu"><div class="mh">Group by</div>{g}<div class="msep"></div><div class="mh">Sort by</div>{s}</div>'
    return f'''<aside class="sb">
<div class="sb-brand"><span class="logo">patch<b></b></span><span class="hostchip"><span class="dot ok"></span>Local</span><span class="grow"></span>
<button class="ib">{ic("bell",17)}</button><button class="ib">{ic("panel",17)}</button></div>
{top}
<div class="mgr">{ic("compass",16)}<span>Manager</span><span class="grow"></span><button class="ib sm">{ic("mic",15)}</button><button class="ib sm">{ic("phone",15)}</button></div>
<div class="gs"><span>Getting started</span><span class="grow"></span><span class="muted">2 of 5</span><span class="bar"><i></i></span></div>
<div class="lh"><button class="filt">All chats {ic("cd",14)}</button>{viewsmenu(views_open)}<span class="grow"></span><button class="sortbtn">Project · Recent {ic("cd",14)}</button>{menu}</div>
<div class="list"><div class="grp">{ic("cd",13)} bus</div>{rows}</div>
{bottom()}
</aside>'''


def viewsmenu(open_):
    if not open_:
        return ''
    f = ''.join(f'<div class="mi{" on" if x=="All chats" else ""}">{ic("check",14) if x=="All chats" else "<i></i>"}{x}</div>' for x in ['All chats', 'Unread', 'Needs you', 'Working', 'Batch'])
    v = ''.join(f'<div class="mi">{ic(i,14)}<span class="grow">{x}</span><span class="muted">{n}</span></div>' for i, x, n in [('clock','Snoozed','3'),('arc','Archived','128'),('eyeoff','Hidden','4'),('zap','Automations','12'),('trash','Deleted','9')])
    return f'<div class="menu viewsmenu"><div class="mh">Show</div>{f}<div class="msep"></div><div class="mh">Put away</div>{v}</div>'


def bottom():
    items = [('clock','Waiting','2'),('pads','Pads',''),('zap','Jobs',''),('folder','Files','')]
    b = ''.join(f'<button class="nb{" on" if l=="Pads" else ""}">{ic(i,18)}<span>{l}</span>{f"<b>{n}</b>" if n else ""}</button>' for i,l,n in items)
    return f'<nav class="sbb">{b}<span class="grow"></span><button class="nb gear" title="Settings">{ic("gear",18)}</button></nav>'


def chatbar(agents_open=False, arts_open=False, split=False):
    pop = ''
    if agents_open:
        pop = f'''<div class="menu pop agents">{''.join(f'<div class="prow">{ic("spin",14,"spin")}<span class="pn">{n}</span><span class="pt">{t}</span><button class="ib sm">{ic("x",14)}</button></div>' for n,t in [('OpenNext review and repair','19m'),('Check PR 412 against the Unite rules','6m'),('Draft the release notes','1m')])}
<div class="msep"></div><div class="prow muted"><span class="pn">Stop all</span></div></div>'''
    if arts_open:
        pop = f'''<div class="menu pop arts">{''.join(f'<div class="prow">{ic("art",14)}<span class="pn">{n}</span><span class="pt">{t}</span></div>' for n,t in [('Marketplace audit','10:42'),('Flow test report','10:31'),('Cadence: two products, one platform','09:58')])}</div>'''
    compact = ' compact' if split else ''
    return f'''<div class="cbar{compact}"><div class="chips">
<button class="chip goal">{ic("tgt",14)}<b>Working</b><span class="gt">build this as you have it now, but it should all actually work</span></button>
<button class="chip run{' on' if agents_open else ''}">{ic("spin",14,"spin")}3 agents {ic("cd",13)}</button>
<span class="vsep"></span>
<button class="chip art{' open' if split else ''}">{ic("art",14)}Marketplace audit</button>
<button class="chip art">{ic("art",14)}Flow test report</button>
<button class="chip more{' on' if arts_open else ''}">+1</button></div>
<button class="ib" title="Files">{ic("folder",17)}</button><button class="ib" title="Browser">{ic("globe",17)}</button><button class="ib" title="Terminal">{ic("term",17)}</button>
<span class="vsep"></span><button class="ib" title="Archive">{ic("arc",17)}</button><button class="ib" title="More">{ic("more",17)}</button>
{pop}</div>'''


TRANSCRIPT = '''<div class="tx"><div class="msg">I've split the work into three agents. The first two are still running; the release notes draft is nearly done.</div>
<div class="acard">{art}<b>Cadence: two products, one platform</b><span>out/art-0.html</span></div>
<div class="acard">{art}<b>Flow test report</b><span>out/art-1.html</span></div>
<div class="acard">{art}<b>Marketplace audit</b><span>out/art-2.html</span></div></div>
<div class="composer"><div class="cin">{plus}<span>Type a message</span></div></div>'''.format(art=ic('art', 16), plus=ic('plus', 16))


def chatpane(title, **kw):
    return f'''<section class="pane"><div class="tabs"><span class="nav">{ic("cl",15)}{ic("cr",15)}</span>
<span class="tab on" title="bus · dev-host"><span class="dot ok"></span>{title}{ic("x",13)}</span><span class="tab">kettle spares{ic("x",13)}</span><span class="tplus">{ic("plus",15)}</span></div>
{chatbar(**kw)}{TRANSCRIPT}</section>'''


def artpane():
    return f'''<section class="pane art-pane"><div class="tabs"><span class="tab on">{ic("art",14)}Marketplace audit{ic("x",13)}</span><span class="tplus">{ic("plus",15)}</span></div>
<div class="artbody"><h2>Marketplace audit</h2><p>14 listings checked · 3 need fixes</p><div class="fake"></div><div class="fake s"></div><div class="fake"></div></div></section>'''


def desktop(body):
    return page('Chat', 'desk.css', f'<div class="app">{body}</div>')


screens = {
    'index.html': desktop(sidebar() + chatpane('status-list-fixture')),
    'd-agents.html': desktop(sidebar() + chatpane('status-list-fixture', agents_open=True)),
    'd-artifacts.html': desktop(sidebar() + chatpane('status-list-fixture', arts_open=True)),
    'd-artifact-open.html': desktop(sidebar() + chatpane('status-list-fixture', split=True) + artpane()),
    'd-search.html': desktop(sidebar(search_open=True) + chatpane('status-list-fixture')),
    'd-sort.html': desktop(sidebar(sort_open=True) + chatpane('status-list-fixture')),
    'd-views.html': desktop(sidebar(views_open=True) + chatpane('status-list-fixture')),
}

# ---------------- phone ----------------
PH_TX = '''<div class="ptx"><p><b>Repo notes are wrong about styling:</b> they say Cadence uses Tailwind and shadcn, but it doesn't. It styles inline with shared colour variables throughout, so the refactor keeps that approach.</p>
<p><b>Plan for the remaining phases, once the split lands:</b></p><ol><li><b>Simplify saving.</b> Every field writes straight into the workflow as you type.</li><li><b>Tidy each group in parallel.</b> One agent per group of step types.</li></ol>
<div class="pcard">{art}<b>Settings panel before</b></div></div>'''.format(art=ic('art', 16))


def phone_head():
    return f'''<div class="phead"><span class="pb">{ic("cl",22)}</span><div class="pt"><small>Unite · work mac</small><h1>Refactor messiest cadence code</h1></div>
<span class="pb">{ic("search",20)}</span><span class="pb">{ic("more",20)}</span></div>'''


def strip():
    return f'''<div class="pstrip"><button class="pchip run">{ic("spin",14,"spin")}2 agents</button>
<button class="pchip">{ic("tgt",14)}Goal</button>
<button class="pchip art">{ic("art",14)}Settings panel before</button>
<button class="pchip art">{ic("art",14)}Saving flow</button>
<button class="pchip art">{ic("art",14)}Baseline</button></div>'''


def composer():
    return f'''<div class="pcomp"><div class="pin">{ic("plus",18)}<span>Message</span>{ic("mic",18)}</div>
<div class="prow2"><span class="mchip">Opus 5.5 {ic("cd",13)}</span><span class="grow"></span><span class="psend">{ic("send",18)}</span></div></div>'''


def phone(body):
    return page('Chat', 'phone.css', f'<div class="phone">{body}</div>')


sheet = f'''<div class="scrim"></div><div class="sheet"><div class="grab"></div>
<div class="sh">Agents</div>
<div class="srow">{ic("spin",16,"spin")}<div><b>Phase A: split DetailPanel into folder</b><small>active 18s ago</small></div><span>17m</span>{ic("x",16)}</div>
<div class="srow">{ic("spin",16,"spin")}<div><b>Baseline screenshots of settings panel</b><small>active 35s ago</small></div><span>18m</span>{ic("x",16)}</div>
<div class="sh">Artifacts</div>
<div class="srow">{ic("art",16)}<div><b>Settings panel before</b></div><span>02:31</span></div>
<div class="srow">{ic("art",16)}<div><b>Saving flow</b></div><span>02:12</span></div>
<div class="srow">{ic("art",16)}<div><b>Baseline</b></div><span>01:58</span></div>
<div class="sh">Goal</div><div class="srow">{ic("tgt",16)}<div><b>complete the node settings panel refactor</b></div></div></div>'''

art_view = f'''<div class="phead"><span class="pb">{ic("x",22)}</span><div class="pt"><small>Refactor messiest cadence code</small><h1>Settings panel before</h1></div><span class="pb">{ic("ext",20)}</span></div>
<div class="partswitch"><span class="on">Settings panel before</span><span>Saving flow</span><span>Baseline</span></div>
<div class="artbody"><h2>Settings panel — before</h2><p>12 screenshots</p><div class="fake"></div><div class="fake s"></div><div class="fake"></div></div>'''

screens.update({
    'p-chat.html': phone(phone_head() + strip() + PH_TX + composer()),
    'p-sheet.html': phone(phone_head() + strip() + PH_TX + composer() + sheet),
    'p-artifact.html': phone(art_view),
})

for name, html in screens.items():
    open(os.path.join(D, name), 'w').write(html)

open(os.path.join(D, 'before.html'), 'w').write(page('Before', 'desk.css', '<div class="before"><img src="before-desktop.png"><img src="before-phone.png"><img src="before-phone-sheet.png"></div>'))
print('ok', len(screens) + 1)
