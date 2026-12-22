# Files, third design: four journeys, desktop and phone. Desktop is the real app shell (captured into _src/ and
# real.css from the dev harness); the sidebar switches between Chats and Files and files open as ordinary tabs.
# Phone screens use the kit's phone.css. Every editor is a real CodeMirror (cm.js, bundled from _cm/entry.js).
# Run: python3 build.py
import json, re, shutil

SHELL = re.sub(r'<script.*?</script>', '', open('_src/chat.html').read(), flags=re.S)
shutil.copy('../_kit/phone/phone.css', 'phone.css')


def ic(body, size=16, sw=2):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')


FILE = '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/>'
FOLDER = '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'
CHEV_R = '<path d="m9 18 6-6-6-6"/>'
CHEV_D = '<path d="m6 9 6 6 6-6"/>'
SEARCH = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>'
X = '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'
PLUS = '<path d="M5 12h14"/><path d="M12 5v14"/>'
DOTS = '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>'
BACK = '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>'
COLS = '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>'
SERVER = '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>'
CHATI = '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>'
FILES_P = '<path d="M15 2h-4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"/><path d="M5 7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 1.732-1"/>'
CHECK = '<path d="M20 6 9 17l-5-5"/>'
STAR = '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>'

SKILL_MD = '''---
name: buy
description: Find and compare products to buy using the purchasing workflow.
---

# Intent
Find the best place to buy something near home, with **real stock** and opening hours.

# Flow
1. Check the category notes in `stores/` for where this kind of thing is usually bought
2. Search each retailer for the item, recording price and delivery
3. Check stock at the nearest branches before suggesting a shop
4. Present the two best options with total cost

# Rules
- Never buy without asking first
- Prefer shops within a 20 minute walk
- See [category notes](stores/category-notes.md) for the usual places'''
SKILL_OLD = SKILL_MD.replace('- Prefer shops within a 20 minute walk', '- Prefer shops within a 20 minute walk')
SKILL_AGENT = SKILL_MD.replace('- Prefer shops within a 20 minute walk',
                               '- Prefer shops within a 15 minute walk\n- Skip anywhere that needs a car')

STOPS_HEAD = '''import type { Stop } from './types';

/** The next bus that has not left yet. */
export function nextBus(stops: Stop[]): Stop | undefined {
  const now = Date.now();
  return stops.find((s) => s.due > now);
}

export function late(stop: Stop): number {
  return Math.max(0, stop.expected - stop.due);
}
'''
STOPS_NOW = STOPS_HEAD.replace('not left yet.', 'not left yet, skipping cancelled ones.').replace(
    '  return stops.find((s) => s.due > now);', '  return stops\n    .filter((s) => !s.cancelled)\n    .find((s) => s.due > now);')

F = ic(FILE, 14)
D = ic(FOLDER, 14)
BADGE = '<span class="fx-badge"></span>'


# ---------- desktop pieces ----------
def mode_switch(on):
    return (f'<div class="fx-mode"><button class="{"on" if on == "chats" else ""}">{ic(CHATI, 15)}Chats</button>'
            f'<button class="{"on" if on == "files" else ""}">{ic(FILES_P, 15)}Files<kbd>⌘E</kbd></button></div>')


def trow(name, depth=0, d=False, open_=False, active=False, mark='', live=False):
    chev = ic(CHEV_D if open_ else CHEV_R, 12) if d else '<span class="sp12"></span>'
    m = f'<span class="fx-mark {mark}"></span>' if mark else ''
    lv = '<span class="fx-live" title="An agent is editing this"></span>' if live else ''
    return (f'<div class="fx-row{" on" if active else ""}" style="padding-left:{8 + depth * 14}px">{chev}'
            f'{ic(FOLDER if d else FILE, 14)}<span class="nm{" d" if d else ""}">{name}</span>{lv}{m}</div>')


def changed_row(name, where, who, when, live=False, active=False):
    lv = '<span class="fx-live"></span>' if live else ''
    return (f'<div class="fx-chg{" on" if active else ""}">{F}<div class="t"><div class="nm">{name}{lv}</div>'
            f'<div class="sub">{who} · {when}</div></div></div>')


def explorer(crumbs, rows, changed, menu='', host='home server'):
    path = ''.join(f'<button>{c}</button><i>/</i>' if c != '/' else '<button>/</button>' for c in crumbs[:-1])
    return f'''<div class="fx-exp">
  <div class="fx-exp-host"><button class="fx-host">{ic(SERVER, 14)}<span>{host}</span>{ic(CHEV_D, 13)}</button>
    <span class="sp"></span><button class="fx-ib" title="Find a file (⌘P)">{ic(SEARCH, 15)}</button></div>
  <div class="fx-exp-sec">Changed</div>
  {changed}
  <div class="fx-exp-root"><div class="fx-path">{path}<b>{crumbs[-1]}</b></div>
    <button class="fx-ib" title="Go to a folder or place">{ic(CHEV_D, 15)}</button></div>
  {menu}
  <div class="fx-rows">{"".join(rows)}</div>
</div>'''


def sidebar(mode, exp=''):
    s = SHELL.index('<aside')
    e = SHELL.index('</aside>', s) + len('</aside>')
    a = SHELL[s:e]
    a = a.replace('<div class="sb-new"', mode_switch(mode) + '<div class="sb-new"', 1)
    if mode == 'files':
        i = a.index('<div class="sb-new"')
        j = a.index('<nav class="sb-bottom"')
        a = a[:i] + exp + a[j:]
    a = re.sub(r'<a href="/app/files"[^>]*>Files</a>', '', a)
    return SHELL[:s] + a + SHELL[e:]


def tabs(items):
    out = []
    for icon, title, active, tip in items:
        out.append(f'<div role="tab" class="pane-tab{" active" if active else ""}" title="{tip or title}">{icon}'
                   f'<span class="pane-tab-title">{title}</span>'
                   f'<button class="icon-btn pane-tab-close">{ic(X, 12, 2.5)}</button></div>')
    return (f'<div class="tab-row tab-row-focused tab-row-origin"><div class="tab-scroll" role="tablist">{"".join(out)}</div>'
            f'<button class="tab-plus">{ic(PLUS)}</button><button class="new-group-btn">{ic(COLS)}</button></div>')


def group(tab_items, content, focused=True):
    return (f'<section class="group-view{"" if focused else " unfocused"}" data-focused="{str(focused).lower()}">{tabs(tab_items)}'
            f'<div class="group-content fx-content">{content}</div></section>')


N = [0]


def editor(crumbs, lang, doc, original=None, wrap=False, note='', lang_name='', scroll=None, phone=False):
    N[0] += 1
    eid = f'ed{N[0]}'
    cfg = {'lang': lang, 'doc': doc, 'wrap': wrap, 'status': eid}
    if original is not None:
        cfg['original'] = original
    if scroll:
        cfg['scrollTo'] = scroll
    crumb = ''.join(f'<span>{c}</span>{ic(CHEV_R, 12)}' for c in crumbs[:-1]) + f'<b>{crumbs[-1]}</b>'
    head = '' if phone else f'<div class="fx-crumbs">{crumb}</div>'
    nt = f'<span class="fx-note"><span class="fx-live"></span>{note}</span>' if note else '<span id="' + eid + '-save">Saved</span>'
    return (f'{head}<div class="fx-cm" id="{eid}"></div>'
            f'<div class="fx-status">{nt}<span class="sp"></span><span id="{eid}-pos">Ln 1, Col 1</span><span>{lang_name}</span></div>'
            f'<script>mountCM(document.getElementById("{eid}"), {json.dumps(cfg)})</script>')


def chat_group(focused=False, extra_tabs=None, active_chat=True, link=False):
    s = SHELL.index('<section class="group-view"')
    depth = 0
    for m in re.finditer(r'<(/?)section\b[^>]*>', SHELL[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            g = SHELL[s:s + m.end()]
            break
    if link:
        card = (f'<div class="fx-filecard">{ic(FILE, 18)}<div><div class="nm">SKILL.md</div>'
                f'<div class="sub">~/.claude/skills/buy · changed 2 lines</div></div><span class="open">Open</span></div>')
        g = g.replace('<p>Peak sunlight', '<p>I tightened the walking rule in the buy skill to 15 minutes, and added one about cars:</p>' + card + '<p>Peak sunlight', 1)
    if not focused:
        g = g.replace('data-focused="true"', 'data-focused="false"').replace('tab-row-focused', '')
    if extra_tabs:
        i = g.index('</div></div><button type="button" class="tab-plus"')
        g = g[:i] + '</div>' + extra_tabs + g[i + 6:]
        if not active_chat:
            g = g.replace('class="pane-tab active"', 'class="pane-tab"', 1)
    return g


def desktop(title, mode, panes, exp='', overlay=''):
    body = sidebar(mode, exp)
    s = body.index('<div class="pane-area"')
    depth = 0
    for m in re.finditer(r'<(/?)div\b[^>]*>', body[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            j = s + m.end()
            break
    body = body[:s] + f'<div class="pane-area">{panes}</div>' + overlay + body[j:]
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css">'
            f'<script src="cm.js"></script></head><body>{body}</body></html>')


SKILLS_TREE = [trow('buy', 0, True, True), trow('stores', 1, True), trow('SKILL.md', 1, mark='mod', live=False),
               trow('calendar', 0, True), trow('deploy', 0, True), trow('gmail', 0, True),
               trow('meal-plan', 0, True), trow('patch-review', 0, True), trow('whatsapp', 0, True)]
SKILLS_TREE_OPEN = SKILLS_TREE[:2] + [trow('SKILL.md', 1, active=True, mark='mod')] + SKILLS_TREE[3:]
BUS_TREE = [trow('assets', 0, True), trow('src', 0, True, True), trow('stops.ts', 1, mark='mod', live=True),
            trow('types.ts', 1), trow('watch.ts', 1), trow('package.json', 0), trow('README.md', 0)]
BUS_TREE_OPEN = BUS_TREE[:2] + [trow('stops.ts', 1, active=True, mark='mod', live=True)] + BUS_TREE[3:]
CHANGED = (changed_row('stops.ts', 'bus/src', 'bus-watch', 'editing now', live=True)
           + changed_row('SKILL.md', 'skills/buy', 'buy skill tweaks', '2 min ago'))
CHANGED_OPEN_SKILL = (changed_row('stops.ts', 'bus/src', 'bus-watch', 'editing now', live=True)
                      + changed_row('SKILL.md', 'skills/buy', 'buy skill tweaks', '2 min ago', active=True))

screens = {}
TAB_SKILL = (F, 'SKILL.md', True, '~/.claude/skills/buy/SKILL.md')
SKILL_ED = lambda **k: editor(['home server', '~/.claude/skills', 'buy', 'SKILL.md'], 'md', SKILL_MD, wrap=True, lang_name='Markdown', **k)

# ---- Journey A: no chat at all ----
screens['a1'] = ('A1 · No chat: press Files (or ⌘E)', desktop('Files', 'files', chat_group(focused=True),
    explorer(['/', '~', '.claude', 'skills'], SKILLS_TREE, CHANGED)))
screens['a2'] = ('A2 · No chat: click the file, it opens as a tab', desktop('SKILL.md', 'files',
    group([TAB_SKILL, (F, 'settings.json', False, '~/.claude/settings.json')], SKILL_ED()),
    explorer(['/', '~', '.claude', 'skills'], SKILLS_TREE_OPEN, CHANGED)))

# ---- Journey B: a link in a chat ----
screens['b1'] = ('B1 · From a link: the agent points at a file', desktop('July Seasonal Food', 'chats', chat_group(focused=True, link=True)))
screens['b2'] = ('B2 · From a link: it opens beside the chat, showing what changed', desktop('SKILL.md', 'chats',
    chat_group(link=True) + '<div class="fx-divider"></div>' + group([TAB_SKILL], editor(
        ['home server', '~/.claude/skills', 'buy', 'SKILL.md'], 'md', SKILL_AGENT, original=SKILL_MD, wrap=True,
        lang_name='Markdown', note='July Seasonal Food changed 2 lines · 2 min ago', scroll=16))))

# ---- Journey C: a file in this chat's project ----
screens['c1'] = ('C1 · This project: the chat\'s Files button shows its folder', desktop('bus-watch', 'files',
    chat_group(focused=True), explorer(['/', '~', 'projects', 'bus'], BUS_TREE, CHANGED)))
TAB_STOPS = (F, 'stops.ts', True, '~/projects/bus/src/stops.ts')
screens['c2'] = ('C2 · This project: the file opens as a tab next to the chat', desktop('stops.ts', 'files',
    group([(BADGE, 'bus-watch', False, ''), TAB_STOPS], editor(
            ['home server', '~/projects/bus', 'src', 'stops.ts'], 'ts', STOPS_NOW, original=STOPS_HEAD,
            lang_name='TypeScript', note='bus-watch is editing this file')),
    explorer(['/', '~', 'projects', 'bus'], BUS_TREE_OPEN, CHANGED)))

# ---- Journey D: somewhere else entirely ----
PLACES = f'''<div class="fx-menu">
  <div class="fx-goto">{ic(SEARCH, 14)}<span>/etc/ng</span><span class="caret"></span></div>
  <div class="it on">{D}<span>/etc/<b>ng</b>inx</span></div>
  <div class="it">{D}<span>/etc/<b>ng</b>htcp</span></div>
  <div class="fx-menu-sec">This chat</div><div class="it">{D}bus<span class="p">~/projects/bus</span></div>
  <div class="fx-menu-sec">Places</div>
  <div class="it">{ic(STAR, 14)}Skills<span class="p">~/.claude/skills</span></div>
  <div class="it">{ic(STAR, 14)}Claude settings<span class="p">~/.claude</span></div>
  <div class="it">{D}portfolio<span class="p">~/projects/portfolio</span></div>
  <div class="it">{D}patch<span class="p">~/projects/patch</span></div>
  <div class="it">{D}Home<span class="p">~</span></div>
  <div class="it">{D}Whole disk<span class="p">/</span></div>
  <div class="it add">{ic(PLUS, 14)}Add this folder to places</div>
  <div class="fx-menu-sec">Hosts</div>
  <div class="it on">{ic(SERVER, 14)}home server{ic(CHECK, 14)}</div>
  <div class="it">{ic(SERVER, 14)}work mac</div>
  <div class="it off">{ic(SERVER, 14)}laptop<span class="p">offline</span></div>
</div>'''
screens['d1'] = ('D1 · Elsewhere: the folder menu: type any path, or pick a place or host', desktop('Files', 'files',
    group([(BADGE, 'bus-watch', False, ''), TAB_STOPS], editor(['home server', '~/projects/bus', 'src', 'stops.ts'], 'ts', STOPS_NOW, original=STOPS_HEAD, lang_name='TypeScript', note='bus-watch is editing this file')),
    explorer(['/', '~', 'projects', 'bus'], BUS_TREE_OPEN, CHANGED, menu=PLACES)))
screens['d3'] = ('D3 · Elsewhere: or click / in the path to start from the top of the disk', desktop('Files', 'files',
    group([TAB_SKILL], SKILL_ED()), explorer(['/'], [trow(n, 0, True) for n in ['bin', 'boot', 'etc', 'home', 'opt', 'root', 'srv', 'usr', 'var']], CHANGED)))
PALETTE = f'''<div class="fx-scrim"></div><div class="fx-pal">
  <div class="fx-pal-in">{ic(SEARCH, 18)}<span class="q">~/.config/git/ign</span><span class="caret"></span><span class="sp"></span><span class="scope">{ic(SERVER, 12)}home server</span></div>
  <div class="fx-pal-sec">On home server</div>
  <div class="fx-pal-row on">{F}<span>~/.config/git/<b>ign</b>ore</span></div>
  <div class="fx-pal-row">{D}<span>~/.config/git/</span></div>
  <div class="fx-pal-sec">Recent</div>
  <div class="fx-pal-row">{F}<span>SKILL.md</span><span class="sub">~/.claude/skills/buy</span></div>
  <div class="fx-pal-row">{F}<span>settings.json</span><span class="sub">~/.claude</span></div>
</div>'''
screens['d2'] = ('D2 · Elsewhere: ⌘P takes a name, a line of text, or a path', desktop('Files', 'files',
    group([TAB_SKILL], SKILL_ED()), explorer(['/', '~', '.claude', 'skills'], SKILLS_TREE_OPEN, CHANGED), overlay=PALETTE))


# ---------- phone ----------
def phone(title, body, cm=False):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="proposal.css">'
            f'{"<script src=cm.js></script>" if cm else ""}</head><body class="ph"><div class="screen">{body}</div></body></html>')


def tabbar(on):
    items = [('Chats', CHATI), ('Jobs', '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'), ('+', PLUS), ('Files', FILES_P),
             ('Settings', '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>')]
    out = []
    for name, path in items:
        if name == '+':
            out.append(f'<span class="new">{ic(PLUS, 26, 2.5)}</span>')
        else:
            out.append(f'<span class="{"on" if name == on else ""}">{ic(path, 24)}<em>{name}</em></span>')
    return f'<nav class="pf-tabs">{"".join(out)}</nav>'


def prow(name, d=False, sub='', mark='', live=False):
    lv = '<span class="fx-live"></span>' if live else ''
    m = f'<span class="fx-mark {mark}"></span>' if mark else ''
    return (f'<div class="pf-row">{ic(FOLDER if d else FILE, 20)}<span class="nm">{name}{lv}</span>'
            f'<span class="sub">{sub}</span>{m}{ic(CHEV_R, 18) if d else ""}</div>')


def chg(name, who, when, live=False):
    lv = '<span class="fx-live"></span>' if live else ''
    return (f'<div class="pf-row tall">{ic(FILE, 20)}<div class="nm"><div>{name}{lv}</div><div class="sub">{who} · {when}</div></div></div>')


PHEAD = f'''<div class="pf-top"><button class="pf-host">{ic(SERVER, 15)}home server{ic(CHEV_D, 14)}</button></div>
<div class="pf-searchrow"><label class="pf-search">{ic(SEARCH, 18)}<span class="ph">Find a file or a line</span></label></div>'''

screens['p-a1'] = ('Phone A1 · No chat: the Files tab', phone('Files', PHEAD + f'''<div class="pf-scroll">
<div class="pf-sec">Changed</div><div class="pf-list">{chg('stops.ts', 'bus-watch', 'editing now', True)}{chg('SKILL.md', 'buy skill tweaks', '2 min ago')}</div>
<div class="pf-sec">Recent</div><div class="pf-list">{prow('SKILL.md', sub='skills/buy')}{prow('settings.json', sub='~/.claude')}{prow('deploy.md', sub='projects/patch')}</div>
<div class="pf-sec">Places</div><div class="pf-list">{prow('Skills', True, '~/.claude/skills')}{prow('Claude settings', True, '~/.claude')}{prow('portfolio', True, '~/projects')}{prow('patch', True, '~/projects')}{prow('Home', True, '~')}</div>
</div>{tabbar('Files')}'''))


def phone_editor(title, folder, lang, doc, original=None, note='', back='', scroll=None):
    N[0] += 1
    eid = f'ed{N[0]}'
    cfg = {'lang': lang, 'doc': doc, 'wrap': True, 'status': eid}
    if original is not None:
        cfg['original'] = original
    if scroll:
        cfg['scrollTo'] = scroll
    nt = f'<span class="fx-note"><span class="fx-live"></span>{note}</span>' if note else f'<span id="{eid}-save">Saved</span>'
    return (f'<div class="p-head"><button class="back">{ic(BACK, 22)}</button><div class="titles"><div class="title">{title}</div>'
            f'<div class="folder">{folder}</div></div><button class="ic">{ic(SEARCH, 21)}</button><button class="ic">{ic(DOTS, 22)}</button></div>'
            f'<div class="fx-cm" id="{eid}"></div><div class="fx-status pf">{nt}<span class="sp"></span><span id="{eid}-pos"></span></div>'
            f'<script>mountCM(document.getElementById("{eid}"), {json.dumps(cfg)})</script>')


screens['p-a2'] = ('Phone A2 · No chat: tap Recent → straight into the file', phone('SKILL.md', phone_editor(
    'SKILL.md', '~/.claude/skills/buy', 'md', SKILL_MD), cm=True))

CHAT_HEAD = f'''<div class="p-head"><button class="back">{ic(BACK, 22)}</button><div class="titles"><div class="folder">portfolio</div>
<div class="title">buy skill tweaks</div></div><button class="ic">{ic(FOLDER, 21)}</button><button class="ic">{ic(DOTS, 22)}</button></div>'''
screens['p-b1'] = ('Phone B1 · From a link: tap the file card', phone('Chat', CHAT_HEAD + f'''
<div class="p-stream"><div class="spacer"></div>
<div class="p-user"><div class="b">Make the walking rule stricter</div></div>
<div class="p-agent"><p>Done — tightened it to 15 minutes and added one about cars:</p>
<div class="pf-link">{ic(FILE, 20)}<div><div class="nm">SKILL.md</div><div class="sub">~/.claude/skills/buy · changed 2 lines</div></div>{ic(CHEV_R, 18)}</div>
</div></div>
<div class="p-comp"><div class="p-input"><span class="ph" style="color:var(--ink3)">Message</span></div></div>'''))
screens['p-b2'] = ('Phone B2 · From a link: the file, at the change', phone('SKILL.md', phone_editor(
    'SKILL.md', '~/.claude/skills/buy', 'md', SKILL_AGENT, original=SKILL_MD, note='This chat changed 2 lines', scroll=16), cm=True))

BUS_HEAD = f'''<div class="p-head"><button class="back">{ic(BACK, 22)}</button><div class="titles"><div class="folder">bus-watch · home server</div>
<div class="title">bus</div></div><button class="ic">{ic(SEARCH, 21)}</button></div>'''
screens['p-c1'] = ('Phone C1 · This project: the chat\'s folder button', phone('bus', BUS_HEAD + f'''<div class="pf-crumb"><u>/</u> <u>~</u> / <u>projects</u> / <b>bus</b></div>
<div class="pf-scroll"><div class="pf-list">{prow('assets', True)}{prow('src', True, mark='mod')}{prow('package.json')}{prow('README.md')}</div></div>'''))
screens['p-c2'] = ('Phone C2 · This project: into src, then the file', phone('stops.ts', phone_editor(
    'stops.ts', '~/projects/bus/src', 'ts', STOPS_NOW, original=STOPS_HEAD, note='bus-watch is editing this file'), cm=True))

SHEET = f'''<div class="p-scrim" style="z-index:3"></div><div class="pf-sheet">
<div class="grip"></div>
<div class="pf-sec">Hosts</div><div class="pf-list"><div class="pf-row">{ic(SERVER, 20)}<span class="nm">home server</span>{ic(CHECK, 18)}</div><div class="pf-row">{ic(SERVER, 20)}<span class="nm">work mac</span></div><div class="pf-row off">{ic(SERVER, 20)}<span class="nm">laptop</span><span class="sub">offline</span></div></div>
<div class="pf-sec">Places on home server</div><div class="pf-list">{prow('Skills', True, '~/.claude/skills')}{prow('Claude settings', True, '~/.claude')}{prow('Home', True, '~')}{prow('Whole disk', True, '/')}</div>
<div class="pf-pathin">{ic(FOLDER, 16)}<span>Go to a folder, e.g. /etc</span></div>
</div>'''
screens['p-d1'] = ('Phone D1 · Elsewhere: tap the host to switch host or place', phone('Files', PHEAD + f'''<div class="pf-scroll">
<div class="pf-sec">Changed</div><div class="pf-list">{chg('stops.ts', 'bus-watch', 'editing now', True)}</div></div>{SHEET}{tabbar('Files')}'''))
screens['p-d2'] = ('Phone D2 · Elsewhere: search takes a name, a line or a path', phone('Search', f'''<div class="pf-top"><button class="pf-host">{ic(SERVER, 15)}home server{ic(CHEV_D, 14)}</button></div>
<div class="pf-searchrow"><label class="pf-search">{ic(SEARCH, 18)}<span class="q">walk</span></label></div><div class="pf-scroll">
<div class="pf-sec">Files</div><div class="pf-list">{prow('<b>walk</b>-routes.md', sub='projects/network-planner')}</div>
<div class="pf-sec">Inside files</div><div class="pf-list">
 <div class="pf-hit"><div class="f">buy/SKILL.md</div><div class="l"><span>18</span>Prefer shops within a 15 minute <b>walk</b></div></div>
 <div class="pf-hit"><div class="f">plan-weekend/SKILL.md</div><div class="l"><span>22</span>Mornings: a <b>walk</b> before anything booked</div></div>
</div></div>{tabbar('Files')}'''))

screens['p-d3'] = ('Phone D3 · Elsewhere: tap / in any path for the whole disk', phone('/', f'''<div class="p-head"><button class="back">{ic(BACK, 22)}</button><div class="titles"><div class="folder">home server</div>
<div class="title">/</div></div><button class="ic">{ic(SEARCH, 21)}</button></div>
<div class="pf-scroll" style="padding-top:12px"><div class="pf-list">{''.join(prow(n, True) for n in ['bin', 'boot', 'etc', 'home', 'opt', 'root', 'srv', 'usr', 'var'])}</div></div>'''))

for sid, (name, html) in screens.items():
    open(f'{sid}.html', 'w').write(html)
for old in ['index', 'folder', 'find', 'changes', 'chat', 'phone', 'phone-find', 'phone-editor', 'phone-chat']:
    import os
    if os.path.exists(f'{old}.html'):
        os.remove(f'{old}.html')
shutil.copy('a1.html', 'index.html')
json.dump({'screens': [{'id': k, 'name': v[0], 'path': f'{k}.html'} for k, v in screens.items()]},
          open('pad.json', 'w'), indent=1)
print('built', len(screens))
