# Call bar v2 — desktop title-bar bar + phone strip, six-plus states.
# Desktop: real markup + stylesheet (real.css, captured from the web harness, via ../manager-call-redesign/_src/call.html);
# only the voice bar is swapped; new styles in proposal.css. Phone: the Android look (phone.css) + phone-proposal.css.
# Icons are the real lucide paths from node_modules. Run: python3 build.py
import re, json, glob

LUC = glob.glob('../../node_modules/.pnpm/lucide-react@*/node_modules/lucide-react/dist/esm/icons')[0]

def icon(name, size=18, sw=2, cls=''):
    src = open(f'{LUC}/{name}.mjs').read()
    body = ''
    for tag, attrs in re.findall(r'\[\s*"(\w+)",\s*\{(.*?)\}\s*\]', src, flags=re.S):
        a = ''.join(f' {k}="{v}"' for k, v in re.findall(r'(\w+):\s*"([^"]*)"', attrs) if k != 'key')
        body += f'<{tag}{a}/>'
    return (f'<svg class="{cls}" xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{body}</svg>')

def wave(n=5, idle=False):
    return '<span class="cb-wave%s" role="img" aria-label="Listening">%s</span>' % (' idle' if idle else '', '<i></i>' * n)

CHATS = {'call': 'Release notes review', 'other': 'Boiler diagnosis'}

def status(kind, size=18):
    return {
        'listening': wave(),
        'idle': wave(idle=True),
        'working': f'<span class="cb-ico pulse" role="img" aria-label="Agent working">{icon("bot", size)}</span>',
        'speaking': f'<span class="cb-ico speak" role="img" aria-label="Speaking">{icon("volume-2", size)}</span>',
        'paused': f'<span class="cb-ico dim" role="img" aria-label="Paused">{icon("pause", size)}</span>',
        'reconnecting': f'<span class="cb-ico warn pulse" role="img" aria-label="Reconnecting">{icon("wifi-off", size)}</span>',
        'lost': f'<span class="cb-ico bad" role="img" aria-label="Connection lost">{icon("wifi-off", size)}</span>',
    }[kind]

# ------------------------------------------------------------------ desktop
SRC = open('../manager-call-redesign/_src/call.html').read()
SRC = re.sub(r'(<i style="[^"]*"></i>)+', '', SRC)
s = SRC.index('<div class="three-col')
e = SRC.index('</div></div><script') if '</div></div><script' in SRC else None
# the three-col block: find matching close
depth = 0
for m in re.finditer(r'<(/?)div\b[^>]*>', SRC[s:]):
    depth += -1 if m.group(1) else 1
    if depth == 0:
        THREE = SRC[s:s + m.end()]
        break
THREE = THREE[:THREE.index('<div class="error-toasts"')]
_stack = []
for m in re.finditer(r'<(/?)(div|section|main|aside|header|nav|form|button|span|a|ul|li|h1|p)\b[^>]*?(/?)>', THREE):
    if m.group(3): continue
    if m.group(1):
        if m.group(2) in _stack: _stack.reverse(); _stack.remove(m.group(2)); _stack.reverse()
    else: _stack.append(m.group(2))
THREE += ''.join(f'</{t}>' for t in reversed(_stack))
THREE = re.sub(r'data-testid="[^"]*"', '', THREE)
THREE = re.sub(r' style="flex: 1 1 auto; min-height: 0px;"', '', THREE, count=1)
STYLES = ''.join(re.findall(r'<style[^>]*>.*?</style>', SRC, flags=re.S))  # harness-injected, e.g. fonts

def btn(ic, label, cls='', pressed=None):
    p = '' if pressed is None else f' aria-pressed="{str(pressed).lower()}"'
    return f'<button type="button" class="cb-btn {cls}" aria-label="{label}" title="{label}"{p}>{icon(ic, 16)}</button>'

DETAIL = ('<div class="cb-detail" role="tooltip">'
          '<div><span>Hearing</span>Groq Whisper</div><div><span>Voice</span>Chatterbox Turbo (DeepInfra)</div>'
          '<div><span>Mode</span>Direct call</div><div><span>Cost</span><b>≈ $0.0031</b></div></div>')

def bar(kind, on_chat, *, muted=False, cam=False, open_detail=False):
    title = CHATS['call'] if on_chat else CHATS['other']
    if on_chat:
        chat = f'<span class="cb-chat here" title="You are in this chat">{title}</span>'
    else:
        chat = f'<button type="button" class="cb-chat" title="Go to {title}">{title}</button>'
    stat = kind
    if kind == 'working' and on_chat:
        stat = 'idle'   # the chat already shows the agent working
    if muted:
        stat = 'idle'
    time = '3:05'
    extra = ''
    if kind == 'reconnecting':
        extra = '<span class="cb-note warn">Reconnecting…</span>'
    if kind == 'lost':
        extra = '<span class="cb-note bad">Connection lost</span>'
    if kind == 'paused':
        acts = btn('play', 'Resume') + btn('phone-off', 'End call', 'end')
    elif kind == 'lost':
        acts = btn('rotate-cw', 'Retry') + btn('phone-off', 'End call', 'end')
    elif kind == 'reconnecting':
        acts = btn('phone-off', 'End call', 'end')
    else:
        acts = (btn('mic-off' if muted else 'mic', 'Unmute' if muted else 'Mute', 'on' if muted else '', muted)
                + btn('video', 'Camera', 'on' if cam else '', cam) + btn('monitor-up', 'Share screen')
                + btn('pause', 'Pause') + btn('phone-off', 'End call', 'end'))
    shown_time = f'<span class="cb-time{" open" if open_detail else ""}">{time}{DETAIL}</span>'
    return (f'<div class="cb" data-state="{kind}" role="status"><span class="cb-lead">{status(stat)}</span>{chat}'
            f'{shown_time}{extra}<span class="cb-acts">{acts}</span></div>')

LIGHTS = '<span class="lights"><i></i><i></i><i></i></span>'

def window(kind, on_chat, **kw):
    chat = CHATS['call'] if on_chat else CHATS['other']
    body = THREE.replace('voice-fixture', chat)
    return f'<div class="win">{LIGHTS}{bar(kind, on_chat, **kw)}{body}</div>'

D_STATES = [
    ('Listening — you are in another chat; the chat name is a link', 'listening', False, {}),
    ('Agent working — not on the call’s chat: Bot shows', 'working', False, {}),
    ('Agent working — on the call’s chat: Bot hidden (the chat shows it), name not a link', 'working', True, {}),
    ('Speaking — stays visible on the call’s chat', 'speaking', True, {'cam': True}),
    ('Paused', 'paused', False, {}),
    ('Reconnecting', 'reconnecting', False, {}),
    ('Connection lost', 'lost', False, {}),
    ('Muted', 'listening', True, {'muted': True}),
    ('Detail on hover of the timer — engines and cost live here', 'listening', False, {'open_detail': True}),
]

HEAD = '''<!doctype html><html lang="en" class="overlay-titlebar"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>%s</title>
<link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css">%s</head><body>'''

def page(title, items, css_extra=''):
    return (HEAD % (title, STYLES) + '<main class="stack">' + ''.join(
        f'<section class="state"><h2>{t}</h2>{w}</section>' for t, w in items) + '</main></body></html>')

open('index.html', 'w').write(page('Call bar v2 — desktop', [(t, window(k, oc, **kw)) for t, k, oc, kw in D_STATES]))

# alt: a floating pill in the title row, not a full bar
def pill(kind, on_chat, muted=False):
    title = CHATS['call'] if on_chat else CHATS['other']
    stat = 'idle' if (kind == 'working' and on_chat) else kind
    chat = (f'<span class="cb-chat here">{title}</span>' if on_chat else f'<button type="button" class="cb-chat">{title}</button>')
    acts = (btn('play', 'Resume') if kind == 'paused' else btn('mic', 'Mute') + btn('pause', 'Pause')) + btn('phone-off', 'End call', 'end')
    return (f'<div class="pill" data-state="{kind}" role="status">{status(stat)}{chat}<span class="cb-time">3:05{DETAIL}</span>'
            f'<span class="pill-acts">{acts}</span></div>')

def awindow(kind, on_chat):
    chat = CHATS['call'] if on_chat else CHATS['other']
    return f'<div class="win win-alt">{LIGHTS}<div class="alt-row">{pill(kind, on_chat)}</div>{THREE.replace("voice-fixture", chat)}</div>'

A_STATES = [('Listening', 'listening', False), ('Agent working — other chat', 'working', False),
            ('Agent working — on the call’s chat', 'working', True), ('Speaking', 'speaking', True), ('Paused', 'paused', False)]
open('alt.html', 'w').write(page('Call bar v2 — alternative: pill', [(t, awindow(k, oc)) for t, k, oc in A_STATES]))

# ------------------------------------------------------------------ phone
def pbtn(ic, label, cls=''):
    return f'<button type="button" class="pb {cls}" aria-label="{label}">{icon(ic, 20)}</button>'

def strip(kind, on_chat, *, video=False, muted=False, detail=False):
    title = CHATS['call'] if on_chat else CHATS['other']
    stat = 'idle' if (kind == 'working' and on_chat) or muted else kind
    name = f'<span class="ps-chat here">{title}</span>' if on_chat else f'<button type="button" class="ps-chat">{title}</button>'
    note = {'reconnecting': '<span class="cb-note warn">Reconnecting…</span>',
            'lost': '<span class="cb-note bad">Connection lost</span>'}.get(kind, '')
    if kind == 'paused':
        acts = pbtn('play', 'Resume') + pbtn('phone-off', 'End', 'end')
    elif kind == 'lost':
        acts = pbtn('rotate-cw', 'Retry') + pbtn('phone-off', 'End', 'end')
    elif kind == 'reconnecting':
        acts = pbtn('phone-off', 'End', 'end')
    else:
        acts = (pbtn('mic-off' if muted else 'mic', 'Mute', 'on' if muted else '') + pbtn('volume-2', 'Speaker')
                + (pbtn('video', 'Camera', 'on') if video else '') + pbtn('pause', 'Pause') + pbtn('phone-off', 'End', 'end'))
    det = ('<div class="ps-detail"><div><span>Hearing</span>Groq Whisper</div><div><span>Voice</span>Chatterbox Turbo (DeepInfra)</div>'
           '<div><span>Mode</span>Direct call</div><div><span>Cost</span><b>≈ $0.0031</b></div></div>') if detail else ''
    return (f'<div class="ps" data-state="{kind}" role="status"><span class="cb-lead">{status(stat, 20)}</span>{name}{note}'
            f'{"" if note else "<span class=ps-time>3:05</span>"}<span class="ps-acts">{acts}</span>{det}</div>')

def phone(kind, on_chat, **kw):
    chat = CHATS['call'] if on_chat else CHATS['other']
    work = ('<div class="p-work"><div class="h"><span class="p-spin"></span>Agent working<span class="tm">0:42</span></div></div>'
            if kind == 'working' and on_chat else '')
    return (f'<div class="phone"><div class="sysbar"><span>9:41</span><span>◉ ▮</span></div>{strip(kind, on_chat, **kw)}'
            f'<div class="p-head"><span class="back">{icon("arrow-left", 22)}</span><div class="titles"><div class="folder">patch</div>'
            f'<div class="title">{chat}</div></div></div><div class="p-stream"><div class="p-user"><div class="b">Can you check the release notes?</div></div>'
            f'<div class="p-agent"><p>Reading them now — three items still need a date.</p></div>{work}</div></div>')

P_STATES = [
    ('Listening — in another chat; name is a link', 'listening', False, {}),
    ('Agent working — not on the call’s chat', 'working', False, {}),
    ('Agent working — on the call’s chat: Bot hidden', 'working', True, {}),
    ('Speaking', 'speaking', True, {}),
    ('Paused', 'paused', False, {}),
    ('Reconnecting', 'reconnecting', False, {}),
    ('Connection lost', 'lost', False, {}),
    ('Muted', 'listening', True, {'muted': True}),
    ('With camera on — the one case where the title squeezes', 'listening', False, {'video': True}),
    ('Detail on tap of the timer', 'listening', False, {'detail': True}),
]
mob = ((HEAD % ('Call bar v2 — phone', '')).replace('real.css', 'phone.css').replace('proposal.css', 'phone-proposal.css')
       .replace(' class="overlay-titlebar"', '') +
       '<main class="pgrid">' + ''.join(f'<section class="state"><h2>{t}</h2>{phone(k, oc, **kw)}</section>' for t, k, oc, kw in P_STATES) + '</main></body></html>')
open('mobile.html', 'w').write(mob)

open('pad.json', 'w').write(json.dumps({'screens': [
    {'id': 'desktop', 'name': 'Desktop call bar', 'path': 'index.html'},
    {'id': 'phone', 'name': 'Phone call strip', 'path': 'mobile.html'},
    {'id': 'alt', 'name': 'Desktop alternative — pill', 'path': 'alt.html'}]}, indent=1))
