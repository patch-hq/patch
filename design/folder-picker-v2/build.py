# Folder picker v2 mockups. Web screens are the REAL new-chat page captured from
# the dev harness (_src/newchat.html + real.css) with the Project row and the
# pop-up swapped; phone screens use the kit's phone.css. Run: python3 build.py
import json, re

SRC = open('_src/newchat.html').read()

def svg(body, size=16, sw=2):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" '
            f'fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')
FOLDER = '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'
FOLDER_PLUS = FOLDER + '<path d="M12 10v6"/><path d="M9 13h6"/>'
CHEV_R = '<path d="m9 18 6-6-6-6"/>'
CHEV_L = '<path d="m15 18-6-6 6-6"/>'
CHEV_D = '<path d="m6 9 6 6 6-6"/>'
CHECK = '<path d="M20 6 9 17l-5-5"/>'
SEARCH = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>'

PROJECTS = [('bus', '~/projects/bus'), ('deploy-watch', '~/projects/deploy-watch'), ('patch', '~/projects/patch'),
            ('portfolio', '~/projects/portfolio'), ('garden', '~/projects/garden'), ('notes', '~/Documents/notes'),
            ('site', '~/projects/patch/site'), ('site', '~/projects/garden/site')]
SUBDIRS = ['apps', 'design', 'docs', 'packages', 'scripts', 'spec']

def rows(items, chosen=None, cls='fp'):
    out = []
    for name, path in items:
        on = path == chosen
        out.append(f'<button class="{cls}-row{" on" if on else ""}"><span class="{cls}-ico">{svg(FOLDER, 16)}</span>'
                   f'<span class="{cls}-txt"><span class="{cls}-name">{name}</span><span class="{cls}-path">{path}</span></span>'
                   f'{"<span class=" + chr(34) + cls + "-tick" + chr(34) + ">" + svg(CHECK, 16) + "</span>" if on else ""}</button>')
    return ''.join(out)

def dirs(names, cls='fp'):
    return ''.join(f'<button class="{cls}-row"><span class="{cls}-ico">{svg(FOLDER, 16)}</span>'
                   f'<span class="{cls}-txt"><span class="{cls}-name">{n}</span></span>'
                   f'<span class="{cls}-chev">{svg(CHEV_R, 16)}</span></button>' for n in names)

# ---------------- web ----------------
def web_popup(kind):
    if kind == 'list':
        field = '<input class="fp-field" placeholder="Search or type a path" autofocus>'
        body = rows(PROJECTS[:6], '~/projects/bus') + \
            f'<button class="fp-row fp-browse"><span class="fp-ico">{svg(SEARCH, 16)}</span><span class="fp-txt"><span class="fp-name">Browse folders…</span></span><span class="fp-chev">{svg(CHEV_R,16)}</span></button>'
        foot = ''
    elif kind == 'path':
        field = '<input class="fp-field" value="~/projects/pa">'
        body = (f'<button class="fp-row fp-use"><span class="fp-ico">{svg(FOLDER_PLUS, 16)}</span><span class="fp-txt"><span class="fp-name">Create ~/projects/pa</span></span></button>'
                + dirs(['patch', 'patch-folder-picker', 'patch-goals']))
        foot = ''
    else:
        field = ('<div class="fp-crumb"><button class="fp-back">' + svg(CHEV_L, 18) + '</button>'
                 '<span class="fp-txt"><span class="fp-name">patch</span><span class="fp-path">~/projects/patch</span></span>'
                 '<button class="fp-newdir" title="New folder">' + svg(FOLDER_PLUS, 18) + '</button></div>')
        body = dirs(SUBDIRS)
        foot = '<div class="fp-foot"><button class="fp-primary">Use patch</button></div>'
    return f'<div class="fp-pop">{field}<div class="fp-list">{body}</div>{foot}</div>'

def web_row(open_kind=None, chosen='bus', extra_chip=None):
    chips = ['bus', 'deploy-watch', 'patch', 'portfolio']
    btns = ''.join(f'<button type="button" class="folder-quick{" selected" if c == chosen else ""}">{c}</button>' for c in chips)
    if extra_chip:
        btns += f'<button type="button" class="folder-quick selected">{extra_chip}</button>'
    more = f'<button type="button" class="folder-pill fp-more">{svg(SEARCH, 14)}<span>More</span></button>'
    pop = web_popup(open_kind) if open_kind else ''
    return (f'<div class="new-chat-project-cell"><div class="new-chat-setup-row"><div class="new-chat-quick">{btns}</div>'
            f'<div class="folder-picker">{more}{pop}</div></div></div>')

def web_page(title, open_kind=None, extra_chip=None):
    h = SRC
    s = h.index('<div class="new-chat-project-cell">')
    # find end of the project cell div
    depth = 0
    for m in re.finditer(r'<(/?)div\b[^>]*>', h[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            e = s + m.end(); break
    chosen = None if extra_chip else 'bus'
    h = h[:s] + web_row(open_kind, chosen or '', extra_chip) + h[e:]
    h = re.sub(r'<script.*?</script>', '', h, flags=re.S)
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{h}</body></html>')

# ---------------- phone ----------------
def phone(title, sheet):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="proposal-phone.css"></head><body>'
            f'<div class="screen pf-screen"><div class="p-head"><button class="back">{svg(CHEV_L, 22)}</button>'
            f'<div class="titles"><div class="title">New chat</div></div></div><div class="pf-dim"></div>'
            f'<div class="pf-sheet"><div class="pf-grab"></div>{sheet}</div></div></body></html>')

HOST = f'<button class="pf-host">Mac mini {svg(CHEV_D, 16)}</button>'

def phone_list():
    return (f'<div class="pf-top"><div class="pf-title">Project</div>{HOST}</div>'
            f'<div class="pf-search">{svg(SEARCH, 18)}<input placeholder="Search or type a path"></div>'
            f'<div class="pf-list">{rows(PROJECTS, "~/projects/bus", "pf")}'
            f'<button class="pf-row pf-browse"><span class="pf-ico">{svg(SEARCH, 18)}</span><span class="pf-txt"><span class="pf-name">Browse folders…</span></span><span class="pf-chev">{svg(CHEV_R, 18)}</span></button></div>')

def phone_path():
    return (f'<div class="pf-top"><div class="pf-title">Project</div>{HOST}</div>'
            f'<div class="pf-search">{svg(SEARCH, 18)}<input value="~/projects/pa"></div>'
            f'<div class="pf-list"><button class="pf-row pf-use"><span class="pf-ico">{svg(FOLDER_PLUS, 18)}</span><span class="pf-txt"><span class="pf-name">Create ~/projects/pa</span></span></button>'
            f'{dirs(["patch", "patch-folder-picker", "patch-goals"], "pf")}</div>')

def phone_browse():
    return (f'<div class="pf-top pf-crumb"><button class="pf-back">{svg(CHEV_L, 22)}</button>'
            f'<div class="pf-txt"><div class="pf-title">patch</div><div class="pf-path">~/projects/patch</div></div>'
            f'<button class="pf-iconbtn" title="New folder">{svg(FOLDER_PLUS, 20)}</button></div>'
            f'<div class="pf-list">{dirs(SUBDIRS, "pf")}</div>'
            f'<div class="pf-foot"><button class="pf-primary">Use patch</button></div>')

screens = [
    ('web-list', 'Web · picker', web_page('Web · picker', 'list')),
    ('web-path', 'Web · typing a path', web_page('Web · typing a path', 'path')),
    ('web-browse', 'Web · browsing', web_page('Web · browsing', 'browse')),
    ('web-chosen', 'Web · picked from More', web_page('Web · picked from More', None, 'garden')),
    ('phone-list', 'Phone · picker', phone('Phone · picker', phone_list())),
    ('phone-path', 'Phone · typing a path', phone('Phone · typing a path', phone_path())),
    ('phone-browse', 'Phone · browsing', phone('Phone · browsing', phone_browse())),
]
for sid, _, html in screens:
    open(f'{sid}.html', 'w').write(html)
json.dump({'screens': [{'id': s, 'name': n, 'path': f'{s}.html'} for s, n, _ in screens]}, open('pad.json', 'w'))
print('built', len(screens))
