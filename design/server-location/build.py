# Builds the "server location" Pad screens from Patch's REAL markup and stylesheets:
#   real.css + _src/settings.html  captured from the web dev harness (kit/capture-settings.spec.ts)
#   shell.css                      the desktop shell's own setup.html stylesheet, verbatim
#   phone.css                      the Android app's look (design/_kit/phone)
# New styles live in proposal.css / proposal-phone.css. Run: python3 build.py
import json, re

SET = open('_src/settings.html').read()
SET = re.sub(r'<style.*?</style>', '', SET, flags=re.S)
SET = re.sub(r'<script.*?</script>', '', SET, flags=re.S)
SET = re.sub(r'<!--.*?-->', '', SET, flags=re.S)
SET = re.sub(r'<span class="dev-source-badge".*?</span></span>', '', SET, flags=re.S)  # dev harness badge
NAV_HOSTS = '<button type="button" data-testid="settings-nav-hosts" class="on" aria-current="page"><span>Hosts</span></button>'
assert NAV_HOSTS in SET
NAV_NEW = ('<button type="button" data-testid="settings-nav-server" class="on" aria-current="page"><span>Server</span></button>'
           '<button type="button" data-testid="settings-nav-hosts"><span>Hosts</span></button>')
SET = SET.replace(NAV_HOSTS, NAV_NEW).replace('data-page="hosts"', 'data-page="server"')


def block(html, marker):
    i = html.index(marker)
    s = html.rindex('<', 0, i)
    depth = 0
    for m in re.finditer(r'<(/?)div\b[^>]*>', html[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return s, s + m.end()
    raise ValueError(marker)


def ic(body, size=22, sw=1.8, cls=''):
    return (f'<svg {f"class={chr(34)}{cls}{chr(34)} " if cls else ""}width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')


LAPTOP = ic('<rect x="4" y="4" width="16" height="11" rx="2"/><path d="M2 19h20"/>')
SERVER = ic('<rect x="3" y="3" width="18" height="8" rx="2"/><rect x="3" y="13" width="18" height="8" rx="2"/><path d="M7 7h.01M7 17h.01"/>')
LINK = ic('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>')
CHEV = ic('<path d="m9 6 6 6-6 6"/>', 16, 2, 'chev')
COPY = ic('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>', 13, 2)
CHECK = ic('<path d="M20 6 9 17l-5-5"/>', 11, 3)
BACKARROW = ic('<path d="M19 12H5M12 19l-7-7 7-7"/>', 22, 2)
LOGO = ('<svg class="logo" viewBox="0 0 64 64" role="img" aria-label="Patch"><circle cx="32" cy="32" r="32" fill="#3a5e2c"/>'
        '<text x="32" y="46" text-anchor="middle" font-family="Georgia, serif" font-style="italic" font-weight="500" '
        'font-size="44" fill="#ebe7dc">p</text></svg>')

screens = []


def out(fid, name, html):
    open(f'{fid}.html', 'w').write(html)
    screens.append({'id': fid, 'name': name, 'path': f'{fid}.html'})


# ------------------------------------------------------------------ first run (the shell's own window)
def shell_page(title, body):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="shell.css">'
            f'<link rel="stylesheet" href="proposal.css"></head><body>{body}</body></html>')


def card(inner, footer=''):
    f = f'<div class="footer">{footer}</div>' if footer else ''
    return f'<main class="card">{LOGO}<section class="step">{inner}{f}</section></main>'


def choice(icon, title, hint):
    return (f'<button type="button" class="choice"><span class="choice-icon">{icon}</span>'
            f'<span><span class="choice-title">{title}</span>' + (f'<span class="choice-hint">{hint}</span>' if hint else '') + f'</span>{CHEV}</button>')


BACK = '<button type="button" class="back">Back</button>'
CMD = 'curl -fsSL https://github.com/patch-hq/patch/releases/latest/download/install.sh | sh -s -- --pair 7KQM4X'

out('index', '1 · First run: where should your server live?', shell_page('Where should your server live?', card(
    '<h1>Where should your server live?</h1><div class="choices">'
    + choice(LAPTOP, 'This computer', '')
    + choice(SERVER, 'Another device', '')
    + '</div>')))

waiting = ('<ol class="numbered"><li><span class="what">Run this on it</span><div class="body">'
           f'<div class="cmd"><code>{CMD}</code><button type="button">{COPY} Copy</button></div>'
           '<span class="muted">Works once, for 15 minutes</span>'
           '<button type="button" class="link">Type a code it shows instead</button></div></li>'
           '<li><span class="what">It connects here</span><div class="body">'
           '<div class="waiting"><span class="spin"></span>Waiting for it to connect</div></div></li></ol>')
out('always-on', '2 · Always-on path: install there, wait for it', shell_page('Install on that computer', card(
    '<h1>Install on that computer</h1>' + waiting, BACK)))

installing = (f'<div class="found"><span class="choice-icon">{SERVER}</span><span><span class="name">patch-box</span>'
              '<span class="meta">Linux · installing</span></span></div>'
              '<ul class="stages"><li class="done"><span class="tick">' + CHECK + '</span>Connected</li>'
              '<li class="active"><span class="spin"></span>Download Patch<span class="size">21 of 46 MB</span></li>'
              '<li><span class="pend"></span>Start the server</li></ul>')
out('always-on-installing', '2b · Always-on path: it connected, installing', shell_page('Install on that computer', card(
    '<h1>Install on that computer</h1>' + installing, '<button type="button" class="secondary" style="margin-left:auto">Continue in background</button>')))


# ------------------------------------------------------------------ settings pages (real markup)
def row(title, ctrl='', sub='', extra=''):
    s = f'<span class="set-sub">{sub}</span>' if sub else ''
    c = f'<div class="set-row-ctrl">{ctrl}</div>' if ctrl else ''
    return f'<div class="set-row"{extra}><div class="set-row-text"><span class="set-row-title">{title}</span>{s}</div>{c}</div>'


def sgroup(rows, label=''):
    l = f'<h2 class="set-label">{label}</h2>' if label else ''
    return f'<section class="set-group">{l}<div class="set-card">{rows}</div></section>'


TOGGLE_ON = ('<label class="toggle"><input role="switch" class="toggle-input" type="checkbox" checked>'
             '<span class="toggle-track" aria-hidden="true"><span class="toggle-knob"></span></span></label>')
CHATS, AGENTS = '<span class="srv-chip">Chats</span>', '<span class="srv-chip plain">Agents</span>'


def machine_row(name, meta, chips, dot='', selected=False):
    return (f'<div class="set-row"><button type="button" class="set-row-text set-row-open"><span class="set-row-title">'
            f'<span class="set-dot {dot}" aria-label="status"></span> {name}</span><span class="set-sub">{meta}</span></button>'
            f'<div class="set-row-ctrl"><span class="srv-chips">{chips}</span><span class="set-chev" aria-hidden="true">›</span></div></div>')


def settings(body, page_id='server'):
    s, e = block(SET, 'class="set-page"')
    return SET[:s] + f'<div class="set-page" data-testid="settings-{page_id}">{body}</div>' + SET[e:]


def head(title, back=True, action=''):
    b = '<button type="button" class="set-back" aria-label="Back">←</button>'
    return f'<div class="set-head">{b}<h1 class="display">{title}</h1>{action}</div>'


def web_page(title, body):
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="real.css">'
            f'<link rel="stylesheet" href="proposal.css"></head><body>{body}</body></html>')


INTRO = '<p class="set-intro">Holds every chat, so you can read them when the computer running them is off.</p>'


def server_body(m):
    if m['asleep']:
        state = ''
        running = row('Running on', f'<span class="srv-val">{m["name"]}</span>', '<span class="set-dot bad"></span> Not reachable · last seen 14 minutes ago')
        move = row('Move server', '<button type="button" class="set-btn" disabled>Move</button>')
    else:
        state = ''
        running = row('Running on', f'<span class="srv-val">{m["name"]}</span>', '<span class="set-dot"></span> Online')
        move = row('Move server', '<button type="button" class="set-btn">Move</button>')
    return head('Server') + sgroup(state
        + row('Running on', f'<span class="srv-val">{m["name"]}</span>')
        + row('Version', '<span class="srv-val">0.9.412</span>')
        + row('Chat records', '<span class="srv-val">1.2 GB</span>', f'<span class="srv-mono">{m["path"]}</span>')
        + move)


MINI = dict(name='Mac mini', meta='macOS · Apple Silicon', path='~/Library/Application Support/Patch/server/data', asleep=False)
BOOK = dict(name='MacBook Pro', meta='macOS · Apple Silicon', path='~/Library/Application Support/Patch/server/data', asleep=True)

out('server', '3 · Settings → Server', web_page('Server', settings(server_body(MINI))))
out('server-asleep', '5 · Server on a laptop that is asleep (web width)', web_page('Server', settings(server_body(BOOK))))


# ---- move
def pick(title, sub, on=False, off=False, radio=True):
    cls = ' on' if on else ''
    cls += ' off' if off else ''
    inp = f'<input type="radio" name="t"{" checked" if on else ""}{" disabled" if off else ""}>'
    return f'<label class="srv-pick{cls}">{inp}<span><span class="t">{title}</span><span class="s">{sub}</span></span></label>'


move_choose = (head('Move server')
               + sgroup(pick('Mac mini', 'Current server', off=True)
                        + pick('patch-box', '', on=True)
                        + pick('MacBook Pro', '')
                        + pick('Another device', ''), 'Move it to')
               + '<div class="srv-actions"><button type="button" class="set-btn ghost">Cancel</button>'
                 '<button type="button" class="set-btn primary">Move server</button></div>')
out('move', '4 · Move server: choose where', web_page('Move server', settings(move_choose, 'server-move')))

new_computer = (head('Move server')
                + sgroup(pick('Mac mini', 'Current server', off=True) + pick('patch-box', '')
                         + pick('MacBook Pro', '')
                         + pick('Another device', '', on=True), 'Move it to')
                + sgroup('<div class="srv-block"><span class="set-row-title">Run this on it</span>'
                         f'<div class="srv-cmd"><code>{CMD}</code><button type="button" class="set-btn">Copy</button></div>'
                         '<span class="set-sub">Works once, for 15 minutes</span>'
                         '<span class="srv-wait"><span class="srv-spin"></span>Waiting for it to connect</span></div>'))
out('move-new', '4a · Move server: another device', web_page('Move server', settings(new_computer, 'server-move')))


def step(state, label, right=''):
    mark = {'done': f'<span class="srv-tick">{CHECK}</span>', 'active': '<span class="srv-spin"></span>',
            'todo': '<span class="srv-pend"></span>'}[state]
    return f'<li class="{state}">{mark}<span>{label}</span><span class="n">{right}</span></li>'


moving = (head('Moving to patch-box')
          + sgroup('<div class="srv-state">Chats are unavailable until this finishes</div>'
                   '<ul class="srv-steps">'
                   + step('done', 'Stop the server')
                   + step('active', 'Copy the data folder', '812 MB of 1.2 GB')
                   + step('todo', 'Install the server')
                   + step('todo', 'Start it')
                   + step('todo', 'Reconnect hosts and devices')
                   + '</ul><div class="srv-bar"><span style="width:66%"></span></div><div style="height:16px"></div>'))
out('move-progress', '4b · Move server: progress', web_page('Moving server', settings(moving, 'server-move')))

moved = (head('Server moved')
         + sgroup('<ul class="srv-steps">'
                  + step('done', 'Stop the server') + step('done', 'Copy the data folder', '1.2 GB')
                  + step('done', 'Install the server') + step('done', 'Start it')
                  + step('done', 'Reconnect hosts and devices', '3 hosts · 2 devices') + '</ul>')
         + '<div class="srv-actions"><button type="button" class="set-btn primary">Done</button></div>')
out('move-done', '4c · Move server: done', web_page('Server moved', settings(moved, 'server-move')))


# ------------------------------------------------------------------ phone (Android app look)
def phone_page(title, body):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="phone.css">'
            f'<link rel="stylesheet" href="proposal-phone.css"></head><body><div class="screen">{body}</div></body></html>')


def pcard(label, rows):
    return f'<div class="p-label">{label}</div><div class="p-card">{rows}</div>'


def prow(t, val='', sub=''):
    v = f'<div class="p-val">{val}</div>' if val else ''
    s = f'<div class="sub">{sub}</div>' if sub else ''
    return f'<div class="p-row"><div class="rt">{t}</div>{v}{s}</div>'


def pmachine(name, meta, chips, dot=''):
    return (f'<div class="p-row"><div class="rt"><span class="p-dot {dot}"></span>{name}</div><div class="sub">{meta}</div>'
            f'<div class="p-chips">{chips}</div></div>')


PC, PA = '<span class="p-chip">Chats</span>', '<span class="p-chip plain">Agents</span>'
SW_ON = '<span class="p-switch on"></span>'


def phone_server(m):
    if m['asleep']:
        rows = prow('Running on', 'MacBook Pro')
        go = '<span class="go off">Move</span>'
        banner = '<div class="p-banner">Server unreachable</div>'
    else:
        rows = prow('Running on', 'Mac mini')
        go = '<span class="go">Move</span>'
        banner = ''
    rows += (prow('Version', '0.9.412') + prow('Chat records', '1.2 GB', m['path'])
             + f'<div class="p-row act"><div class="rt">Move server</div>{go}</div>')
    back = ic('<path d="M19 12H5M12 19l-7-7 7-7"/>', 24)
    return (f'{banner}<div class="p-set"><div class="p-set-head">{back}<h1>Server</h1></div>'
            + pcard('', rows).replace('<div class="p-label"></div>', '') + '</div>')


MINI_P = dict(MINI, path='~/Library/Application Support/Patch/server/data')
out('phone-server', '3p · Phone app: Settings → Server', phone_page('Server', phone_server(MINI_P)))
out('phone-server-asleep', '5p · Phone app: server on a laptop that is asleep', phone_page('Server', phone_server(BOOK)))

order = ['index', 'always-on', 'always-on-installing', 'server', 'phone-server', 'move', 'move-new', 'move-progress',
         'move-done', 'phone-server-asleep', 'server-asleep']
by = {s['id']: s for s in screens}
json.dump({'screens': [by[i] for i in order]}, open('pad.json', 'w'), indent=1)
print('built', len(order))
