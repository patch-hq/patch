#!/usr/bin/env python3
"""Sign-in approval: phone (bottom sheet over the app) and desktop (dialog over the app).

Four states: your own network, a different network in a country you're in, a country
none of your devices are in, and the code shown after Allow. Run: python3 build.py
"""
import json
from pathlib import Path

HERE = Path(__file__).parent

ICON = {
    'home': '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/></svg>',
    'globe': '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18"/></svg>',
    'warn': '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17.5v.01"/></svg>',
}

STATES = {
    'home': dict(
        title='Sign in to the Patch app on a Mac?',
        icon='home', line='On your network', sub='Same network as your Mac · just now',
        deny='Deny', allow='Allow', warn=False),
    'away': dict(
        title='Sign in to the Patch app on a Mac?',
        icon='globe', line='Different network', sub='Vodafone · United Kingdom · just now',
        deny='Deny', allow='Allow', warn=False),
    'foreign': dict(
        title='Someone is trying to sign in from China',
        icon='warn', line='None of your devices are in China. If this isn\'t you, deny it.',
        sub='Chrome on Windows · China Telecom · just now',
        deny='Deny', allow='Allow anyway', warn=True),
}

NAMES = {
    'home': 'On your own network: the usual case',
    'away': 'A different network, in a country you are in',
    'foreign': 'A country none of your devices are in',
    'code': 'After Allow: the code to type on the new device',
}

PHONE_CSS = """
.screen{position:relative;overflow:hidden}
.bg{position:absolute;inset:0;background:url(reference/d-chat.png) top center/100% auto no-repeat var(--paper)}
.dim{position:absolute;inset:0;background:rgba(0,0,0,.55)}
.sheet{position:absolute;left:0;right:0;bottom:0;background:var(--bg-elevated);border-radius:18px 18px 0 0;
  padding:8px 20px 28px;box-shadow:0 -10px 28px rgba(0,0,0,.35)}
.grab{width:36px;height:4px;border-radius:2px;background:var(--divider);margin:4px auto 18px}
h2{margin:0 0 16px;font:500 22px/1.25 Fraunces,Georgia,serif}
.ctx{display:flex;gap:12px;align-items:flex-start;padding:14px 0;border-top:1px solid var(--line-soft);border-bottom:1px solid var(--line-soft);margin-bottom:20px}
.ctx .ic{color:var(--ink3);margin-top:1px}
.ctx .l{font-size:16px;color:var(--ink)}
.ctx .s{font-size:14px;color:var(--ink3);margin-top:2px}
.btns{display:flex;gap:10px}
.btns button{flex:1;height:48px;border-radius:12px;font-size:16px;font-weight:600}
.b-out{border:1px solid var(--divider) !important;color:var(--ink)}
.b-fill{background:var(--leaf) !important;color:var(--on-accent) !important}
.b-red{background:var(--red) !important;color:#fff !important}
.warn h2{color:var(--red)}
.warn .ctx .ic{color:var(--red)}
.code-p{font-size:16px;color:var(--ink2);margin:0 0 14px}
.code{font:600 40px/1 'JetBrains Mono',ui-monospace,monospace;letter-spacing:.18em;text-align:center;
  padding:22px 0;background:var(--bg-soft);border-radius:14px;margin-bottom:12px}
.code-s{font-size:14px;color:var(--ink3);text-align:center;margin-bottom:20px}
"""

DESK_CSS = """
html,body{height:100%}
.app{position:fixed;inset:0;background:url(reference/desktop.png) top left/cover no-repeat var(--paper)}
.dim{position:fixed;inset:0;background:rgba(0,0,0,.45)}
.dlg{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:420px;max-width:calc(100vw - 32px);
  background:var(--bg-elevated);border:1px solid var(--divider);border-radius:16px;padding:24px 24px 20px;
  box-shadow:0 14px 32px rgba(0,0,0,.25)}
h2{margin:0 0 16px;font:500 21px/1.25 Fraunces,Georgia,serif}
.ctx{display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-top:1px solid var(--line-soft);border-bottom:1px solid var(--line-soft);margin-bottom:20px}
.ctx .ic{color:var(--ink3);margin-top:1px}
.ctx .l{font-size:15px;color:var(--ink)}
.ctx .s{font-size:13px;color:var(--ink3);margin-top:2px}
.btns{display:flex;gap:10px;justify-content:flex-end}
.btns button{height:38px;padding:0 18px;border-radius:10px;font-size:15px;font-weight:600;cursor:pointer}
.b-out{border:1px solid var(--divider) !important;color:var(--ink)}
.b-fill{background:var(--leaf) !important;color:var(--on-accent) !important}
.b-red{background:var(--red) !important;color:#fff !important}
.warn h2{color:var(--red)}
.warn .ctx .ic{color:var(--red)}
.code-p{font-size:15px;color:var(--ink2);margin:0 0 14px}
.code{font:600 36px/1 'JetBrains Mono',ui-monospace,monospace;letter-spacing:.18em;text-align:center;
  padding:20px 0;background:var(--bg-soft);border-radius:12px;margin-bottom:10px}
.code-s{font-size:13px;color:var(--ink3);text-align:center;margin-bottom:18px}
"""

FONTS_EXTRA = "@font-face{font-family:'JetBrains Mono';font-weight:100 900;src:url(fonts/jetbrains-mono-latin-wght-normal.woff2) format('woff2')}"


def body(key: str) -> str:
    if key == 'code':
        return ('<h2>Sign in to the Patch app on a Mac</h2>'
                '<p class="code-p">Type this code in the Patch app on the Mac.</p>'
                '<div class="code">482 913</div>'
                '<div class="btns"><button class="b-out">Cancel sign-in</button><button class="b-fill">Done</button></div>')
    s = STATES[key]
    if s['warn']:
        btns = f'<button class="b-red">{s["deny"]}</button><button class="b-out">{s["allow"]}</button>'
    else:
        btns = f'<button class="b-out">{s["deny"]}</button><button class="b-fill">{s["allow"]}</button>'
    return (f'<h2>{s["title"]}</h2>'
            f'<div class="ctx"><span class="ic">{ICON[s["icon"]]}</span>'
            f'<div><div class="l">{s["line"]}</div><div class="s">{s["sub"]}</div></div></div>'
            f'<div class="btns">{btns}</div>')


def page(title: str, css: str, inner: str) -> str:
    return ('<!doctype html><html><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<link rel="stylesheet" href="phone.css"><style>{FONTS_EXTRA}{css}</style>'
            f'<title>{title}</title></head><body>{inner}</body></html>\n')


screens = []
for i, key in enumerate(['home', 'away', 'foreign', 'code'], 1):
    warn = ' warn' if key in STATES and STATES[key]['warn'] else ''
    phone = page(NAMES[key], PHONE_CSS,
                 f'<div class="screen"><div class="bg"></div><div class="dim"></div>'
                 f'<div class="sheet{warn}"><div class="grab"></div>{body(key)}</div></div>')
    desk = page(NAMES[key], DESK_CSS,
                f'<div class="app"></div><div class="dim"></div><div class="dlg{warn}">{body(key)}</div>')
    (HERE / f'phone-{key}.html').write_text(phone)
    (HERE / f'desktop-{key}.html').write_text(desk)
    screens.append({'id': f'phone-{key}', 'name': f'{i} · Phone · {NAMES[key]}', 'path': f'phone-{key}.html'})
    screens.append({'id': f'desktop-{key}', 'name': f'{i} · Desktop · {NAMES[key]}', 'path': f'desktop-{key}.html'})

(HERE / 'index.html').write_text((HERE / 'phone-home.html').read_text())
screens.insert(0, {'id': 'index', 'name': 'Sign-in approval', 'path': 'index.html'})
screens = [s for s in screens if s['id'] != 'phone-home']
screens[0]['name'] = '1 · Phone · ' + NAMES['home']
(HERE / 'pad.json').write_text(json.dumps({'screens': screens}, indent=1))
print('\n'.join(s['path'] for s in screens))
