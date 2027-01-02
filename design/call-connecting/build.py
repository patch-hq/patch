# The phone's call strip from the press (spec/15 § Voice states). Values are CallStrip.tsx's own. Run: python3 build.py
import glob, json, re
LUC = glob.glob('../../node_modules/.pnpm/lucide-react@*/node_modules/lucide-react/dist/esm/icons')[0]
def icon(name, size=20):
    src = open(f'{LUC}/{name}.mjs').read(); body = ''
    for tag, attrs in re.findall(r'\[\s*"(\w+)",\s*\{(.*?)\}\s*\]', src, flags=re.S):
        body += '<' + tag + ''.join(f' {k}="{v}"' for k, v in re.findall(r'(\w+):\s*"([^"]*)"', attrs) if k != 'key') + '/>'
    return f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{body}</svg>'
def strip(link=False, live=False):
    acts = ''.join(f'<span class="round">{icon(i, 18)}</span>' for i in ('mic', 'volume-2', 'pause')) if live else ''
    status = '<span class="wave live">' + '<i></i>' * 5 + '</span>' if live else f'<span class="dial" role="img" aria-label="Connecting"></span>'
    time = '<span class="time">0:04</span>' if live else ''
    return (f'<div class="strip">{status}<span class="name{" link" if link else ""}">{"New chat" if link else ""}</span>'
            f'{time}<span class="acts">{acts}<button class="round end" aria-label="End call">{icon("phone-off", 18)}</button></span></div>')
def remote():
    return f'<div class="pill">{icon("phone", 18)}<span>Call on Patch Voice · New chat</span><button>Switch here</button><button>End call</button></div>'
def updates():
    row = lambda t, sub, right='': f'<div class="row"><div><b>{t}</b><small>{sub}</small></div>{right}</div>'
    return (f'<div class="p-head"><span class="back">{icon("chevron-left", 24)}</span><div class="titles"><div class="title">Updates</div></div></div><div class="rows">'
            + row('Laptop', 'Waiting for the call on Patch Voice', '<button class="endcall">End call</button>') + row('Server', 'Up to date') + row('This phone', 'Updated 2 Jan 2027, 10:53') + '</div>')
def chat(top='', on_call=False, toast=''):
    return (f'{top}<div class="p-head"><span class="back">{icon("chevron-left", 24)}</span><div class="titles"><div class="folder">website · Laptop</div><div class="title">New chat</div></div>'
            f'{"" if on_call else f"""<span class="ic">{icon("phone")}</span>"""}<span class="ic">{icon("ellipsis")}</span></div><div class="empty"></div>'
            f'<div class="comp"><div class="box">{icon("plus")}<span>Message</span>{icon("mic")}</div><span class="send">{icon("send")}</span></div>{toast}')
chats = '<div class="p-head"><div class="titles" style="padding-left:12px"><div class="title">Chats</div></div><span class="ic">' + icon('search') + '</span></div><div class="list">' + ''.join(f'<div>{t}<small>{s}</small></div>' for t, s in (('New chat', 'website · Laptop'), ('Trip planning', 'website · Laptop'), ('Release notes review', 'docs · Server'))) + '</div>'
toast = f'<div class="toast"><span style="color:var(--red);display:grid">{icon("circle-alert")}</span><div class="t"><b>Couldn’t start call</b><small>Patch could not be reached in 15s</small></div>{icon("x", 18)}</div>'
SCREENS = [('index', 'Connecting, in its chat', chat(strip(), on_call=True)), ('elsewhere', 'Connecting, on another screen', strip(link=True) + chats),
           ('live', 'Connected, in its chat', chat(strip(live=True), on_call=True)), ('live-elsewhere', 'Connected, on another screen', strip(link=True, live=True) + chats), ('not-started', 'Could not start (as now)', chat(toast=toast)),
           ('other-device', 'Call on another device (as now)', remote() + chats), ('update', 'Update waiting for a call', updates())]
for id, name, body in SCREENS:
    open(f'{id}.html', 'w').write(f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{name}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="strip.css"></head><body><div class="screen"><div class="sys">10:15</div>{body}</div></body></html>')
json.dump({'screens': [{'id': i, 'name': n, 'path': f'{i}.html'} for i, n, _ in SCREENS]}, open('pad.json', 'w'), indent=1, ensure_ascii=False)
