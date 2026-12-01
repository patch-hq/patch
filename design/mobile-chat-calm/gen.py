import os, sys
D = os.path.dirname(os.path.abspath(__file__))
P = {
 'back':'<path d="m15 18-6-6 6-6"/>','search':'<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
 'more':'<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
 'tgt':'<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
 'cd':'<path d="m6 9 6 6 6-6"/>','cu':'<path d="m18 15-6-6-6 6"/>','cr':'<path d="m9 18 6-6-6-6"/>','cl':'<path d="m15 18-6-6 6-6"/>',
 'art':'<rect width="18" height="7" x="3" y="3" rx="1"/><rect width="9" height="7" x="3" y="14" rx="1"/><rect width="5" height="7" x="16" y="14" rx="1"/>',
 'list':'<path d="M11 6h10"/><path d="M11 12h10"/><path d="M11 18h10"/><path d="m3 6 1 1 2-2"/><path d="m3 12 1 1 2-2"/><path d="m3 18 1 1 2-2"/>',
 'clock':'<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
 'ok':'<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
 'term':'<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
 'bot':'<rect width="16" height="12" x="4" y="8" rx="2"/><path d="M12 8V4"/><path d="M9 14h.01"/><path d="M15 14h.01"/>',
 'phone':'<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
 'video':'<path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 11"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
 'plus':'<path d="M5 12h14"/><path d="M12 5v14"/>',
 'mic':'<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
 'shield':'<path d="m2 2 20 20"/><path d="M5 5a1 1 0 0 0-1 1v7c0 5 3.5 7.5 7.67 8.94a1 1 0 0 0 .67.01c2.35-.82 4.48-1.97 5.9-3.71"/><path d="M9.309 3.652A12.252 12.252 0 0 0 11.24 2.28a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1v7a9.784 9.784 0 0 1-.08 1.264"/>',
 'gauge':'<path d="M15.6 2.7a10 10 0 1 0 5.7 5.7"/><circle cx="12" cy="12" r="2"/><path d="M13.4 10.6 19 5"/>',
 'user':'<path d="M18 20a6 6 0 0 0-12 0"/><circle cx="12" cy="10" r="4"/><circle cx="12" cy="12" r="10"/>',
 'up':'<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
 'off':'<path d="M12 20h.01"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><path d="m2 2 20 20"/><path d="M5 12.9a10 10 0 0 1 5.2-2.7"/>',
}
def ic(n, s=20, c=''):
    return f'<svg viewBox="0 0 24 24" width="{s}" height="{s}" class="{c}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{P[n]}</svg>'

CSS = '''<style>
.st{background:var(--paper-raised);border-bottom:1px solid var(--line-soft)}
.st-row{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 14px;font-size:14px;color:var(--ink)}
.st-row .v{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.st-row .k{color:var(--ink3)}
.st-row .i{color:var(--ink3);display:flex}.st-row .i.run{color:var(--leaf)}.st-row .i.met{color:var(--leaf)}
.st-row .t{color:var(--ink3);font-variant-numeric:tabular-nums}
.st-row .a{color:var(--ink3);display:flex}
.st-row+.st-row{border-top:1px solid var(--line-soft)}
.cnt{display:inline-flex;align-items:center;gap:2px;border:1px solid var(--divider);border-radius:999px;padding:0 8px;font-weight:600;font-size:13px;line-height:22px;color:var(--ink2)}
.act{display:flex;align-items:center;gap:10px;min-height:40px;padding:0 14px;font-size:14px;color:var(--ink2);background:var(--paper-raised);border-top:1px solid var(--line-soft)}
.act .grow{flex:1}
.sheet{position:absolute;left:0;right:0;bottom:0;z-index:5;background:var(--bg-elevated);border-radius:16px 16px 0 0;padding:8px 0 20px;box-shadow:0 -10px 28px rgba(0,0,0,.35)}
.sheet .grab{width:36px;height:4px;border-radius:2px;background:var(--divider);margin:4px auto 10px}
.sheet h3{margin:6px 16px 4px;font-size:13px;font-weight:600;color:var(--ink3);text-transform:none}
.sheet .st-row{padding:0 16px}
.ban{display:flex;align-items:center;gap:10px;padding:10px 14px;font-size:14px;background:var(--bg-soft);border-bottom:1px solid var(--line-soft);color:var(--ink)}
.ban .btn{margin-left:auto;font-weight:600;color:var(--leaf)}
.navrow{display:flex !important;gap:8px !important;padding:6px !important}
.navrow span{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--divider);border-radius:8px;padding:9px 0;font-size:14px}
.screen{position:relative}
.note{font-size:12px;color:var(--ink3);padding:6px 14px}
</style>'''

def page(title, body):
    return f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="phone.css">{CSS}<title>{title}</title></head><body><div class="screen">{body}</div></body></html>'

def head(title='Refactor the mobile chat screen', crumb='patch · Mac'):
    return f'''<div class="p-head"><button class="back">{ic('back',22)}</button>
<div class="titles"><div class="folder">{crumb}</div><div class="title">{title}</div></div>
<button class="ic">{ic('search')}</button><button class="ic">{ic('more')}</button></div>'''

STREAM = '''<div class="p-stream"><div class="spacer"></div>
<div class="p-work" data-done="true"><div class="h">✓ Checked offline patch design versions <span class="tm">16:55</span></div></div>
<div class="p-work" data-done="true"><div class="h">✓ Design: host offline &amp; restart states <span class="tm">16:55</span></div></div>
<div class="p-agent"><p>The first design attempt didn't produce anything usable. The tablet only shows Patch's wall-clock screen, so it can't show the chat list or a chat.</p>
<p>A new design agent is running on the routes I've picked, so you don't need to do anything.</p>
<p>The other three agents are still building: the test setup, server restart and host restart.</p></div></div>'''

COMPOSER = f'''<div class="p-comp"><div class="p-input">{ic('plus')}<span class="ph">Message</span>{ic('mic')}</div>
<div class="p-tools"><span style="color:var(--red)">{ic('shield')}</span><span class="p-model">Opus 5.5 ⌄</span>{ic('gauge')}{ic('user')}<span class="p-send">{ic('up',18)}</span></div></div>'''


def w(name, html):
    open(os.path.join(D, name), 'w').write(html)

P.update({
 'run':'<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
 'hand':'<path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
 'warn':'<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
})
CSS2 = """<style>
.dock{display:flex;align-items:center;gap:16px;height:34px;padding:0 16px;background:var(--paper-raised);border-bottom:1px solid var(--line-soft);color:var(--ink3);font-size:13px;font-variant-numeric:tabular-nums}
.dock span{display:inline-flex;align-items:center;gap:4px}
.dock .run{color:var(--leaf)}
.dock .grow{flex:1}
.aware{display:flex;align-items:center;gap:10px;min-height:40px;padding:6px 14px;font-size:14px;border-bottom:1px solid var(--line-soft)}
.aware .btn{margin-left:auto;font-weight:600}
.aware.wait{background:color-mix(in srgb,#d9a441 18%,var(--paper))}
.aware.wait .btn{color:#d9a441}
.aware.bad{background:color-mix(in srgb,var(--red) 16%,var(--paper))}
.aware.bad .btn{color:var(--red)}
.p-head .sub{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--ink3);white-space:nowrap}
.p-head .sub .f{overflow:hidden;text-overflow:ellipsis;min-width:0}
.p-head .sub span.i{display:inline-flex;align-items:center;gap:3px;flex:none}
.p-head .sub .run{color:var(--leaf)}
.sheet{position:absolute;left:0;right:0;bottom:0;z-index:5;background:var(--bg-elevated);border-radius:16px 16px 0 0;padding:8px 0 20px;box-shadow:0 -10px 28px rgba(0,0,0,.35)}
.sheet .grab{width:36px;height:4px;border-radius:2px;background:var(--divider);margin:4px auto 8px}
.sheet h3{margin:10px 16px 2px;font-size:13px;font-weight:600;color:var(--ink3)}
.r{display:flex;align-items:center;gap:10px;min-height:42px;padding:0 16px;font-size:14px}
.r .v{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.r .k{color:var(--ink3);font-size:12px}
.r .t{color:var(--ink3);font-variant-numeric:tabular-nums}
.r .i{color:var(--ink3);display:flex}.r .i.g{color:var(--leaf)}
.screen{position:relative}
</style>"""
def page2(title, body):
    return page(title, body).replace('</head>', CSS2 + '</head>')

def head2(title='Refactor the mobile chat screen', crumb='patch · Mac', icons=''):
    sub = f'<div class="sub"><span class="f">{crumb}</span>{icons}</div>' if icons else f'<div class="folder">{crumb}</div>'
    return f"""<div class="p-head"><button class="back">{ic('back',22)}</button>
<div class="titles">{sub}<div class="title">{title}</div></div>
<button class="ic">{ic('search')}</button><button class="ic">{ic('more')}</button></div>"""

def dock(items):
    return '<div class="dock">' + ''.join(items) + f'<span class="grow"></span>{ic("cd",16)}</div>'
def it(icon, n='', cls=''):
    return f'<span class="{cls}">{ic(icon,16)}{n}</span>'
BUSY = [it('run','5','run'), it('tgt'), it('list','2/5'), it('art','1'), it('clock')]

w('index.html', page2('Busy chat', head2() + dock(BUSY) + STREAM + COMPOSER))
w('quiet.html', page2('Ordinary chat', head2('Fix the flaky upload test','Unite · Mac') + """<div class="p-stream"><div class="spacer"></div>
<div class="p-user"><div class="b">Can you look at why the upload test fails on CI?</div></div>
<div class="p-agent"><p>It fails because the fixture file is read before the temp directory exists. I've moved the setup into beforeAll and it passes 20 runs in a row.</p></div></div>""" + COMPOSER))
w('needs-you.html', page2('Needs you', head2() + f'<div class="aware wait">{ic("hand",18)}<span>Wants to run <b>git push</b></span><span class="btn">Review</span></div>' + dock(BUSY) + STREAM + COMPOSER))
w('offline.html', page2('Something wrong', head2() + f'<div class="aware bad">{ic("off",18)}<span>Mac is offline. Messages wait until it\'s back.</span></div>' + dock(BUSY) + STREAM + COMPOSER))

sheet = f"""<div class="p-scrim"></div><div class="sheet"><div class="grab"></div>
<h3>Running · 5</h3>
<div class="r"><span class="i g"><span class="p-spin"></span></span><span class="v">Test setup <span class="k">agent</span></span><span class="t">12m</span></div>
<div class="r"><span class="i g"><span class="p-spin"></span></span><span class="v">Server restart <span class="k">agent</span></span><span class="t">9m</span></div>
<div class="r"><span class="i g"><span class="p-spin"></span></span><span class="v">Host restart <span class="k">agent</span></span><span class="t">9m</span></div>
<div class="r"><span class="i g"><span class="p-spin"></span></span><span class="v">pnpm verify <span class="k">command</span></span><span class="t">4m</span></div>
<div class="r"><span class="i g"><span class="p-spin"></span></span><span class="v">Browser · github.com <span class="k">browser</span></span><span class="t">1m</span></div>
<h3>About this chat</h3>
<div class="r"><span class="i">{ic('tgt',18)}</span><span class="v">The restarts-and-offline slice of the Patch refactor</span></div>
<div class="r"><span class="i">{ic('list',18)}</span><span class="v">2 of 5 done · Wire the offline banner</span></div>
<div class="r"><span class="i">{ic('art',18)}</span><span class="v">Host offline and restart states</span><span class="t">16:58</span></div>
<div class="r"><span class="i">{ic('clock',18)}</span><span class="v">Check the deploy</span><span class="t">19:00</span></div>
</div>"""
w('opened.html', page2('Line opened', head2() + dock(BUSY) + STREAM + COMPOSER + sheet))

hicons = ''.join(f'<span class="i {c}">{ic(n,14)}{t}</span>' for n,t,c in [('run','5','run'),('list','2/5',''),('art','1','')])
w('in-header.html', page2('Option: icons in the header, no line', head2(icons=hicons) + STREAM + COMPOSER))

menu = f"""<div class="p-scrim"></div><div class="p-menu" style="right:8px;top:56px;width:260px">
<div class="navrow"><span>{ic('cl',16)} Previous</span><span>Next {ic('cr',16)}</span></div><hr>
<div>{ic('phone',18)} Call</div><div>{ic('video',18)} Video call</div><hr>
<div>New chat</div><div>Read everything aloud</div><div>Tools</div><div>Documents</div><div>Add tasks</div><div>Loop or wake…</div><hr>
<div>Pin chat</div><div>Snooze chat</div><div>Archive chat</div><div>Move to…</div><div style="color:var(--red)">Delete chat</div></div>"""
w('menu.html', page2('Menu', head2() + dock(BUSY) + STREAM + COMPOSER + menu))
