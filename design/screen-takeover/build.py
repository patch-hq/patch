# Screens for taking over from an agent on the computer. The chat screens are Patch's real markup
# and stylesheet, captured from the web dev harness (_src/chat.html, real.css). Run: python3 build.py
import os, re
os.chdir(os.path.dirname(os.path.abspath(__file__)))
h = open('_src/chat.html').read()
h = re.sub(r'<script\b.*?</script>', '', h, flags=re.S)
h = re.sub(r'<span class="dev-source-badge".*?</span></span>', '', h, flags=re.S)
h = h.replace('dev-host', 'Studio Mac')
ICON = lambda d, s=14: (f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
                       f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{d}</svg>')
HAND = ICON('<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>')
PLAY = ICON('<polygon points="6 3 20 12 6 21 6 3"/>', 13)
STOP = ICON('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 16)
MON = ICON('<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>')
TAKE = f'<button type="button" class="chip">{HAND} Take over</button>'
BACK = f'<button type="button" class="chip selected">{PLAY} Hand back</button>'


def page(title, body, extra=''):
    return ('<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head>{extra or body}</html>')


def chat(what, action):
    i = h.index('<div class="browser-bar"'); j = h.index('<div class="mm-contents"', i)
    watch = re.search(r'<button[^>]*screen-control-watch.*?</button>', h[i:j], re.S).group(0).replace('disabled=""', '')
    stop = re.search(r'<button[^>]*screen-control-stop.*?</button>', h[i:j], re.S).group(0)
    bar = (f'<div class="browser-bar"><span class="bv-site-tile screen-tile" aria-hidden="true">{MON}</span>'
           f'<span class="browser-bar-what">{what}</span><span class="browser-bar-site">Studio Mac</span>'
           f'<span class="browser-bar-time">1:42</span><span class="browser-bar-sep" aria-hidden="true"></span>{action}{watch}{stop}</div>')
    return page('Chat', '', h[:i] + bar + h[j:])


def mac(state, text, action):
    return page('Mac', f'<body class="mac"><img src="reference/desktop-{state}.png" alt=""><div class="ring {state}"></div>'
                f'<div class="pill {state}" role="status">{MON}<span class="pill-text">{text}</span>{action}'
                f'<button type="button" class="chip">{STOP} Stop</button></div></body>')


W = lambda n, s: open(n, 'w').write(s)
W('chat-driving.html', chat('<b>Agent driving</b> · Clicking', TAKE))
W('chat-you.html', chat('<b>You have control</b> · Agent paused', BACK))
W('index.html', mac('agent', '<b>Patch is using this Mac</b><span>Install the extension</span>', TAKE))
W('mac-you.html', mac('you', '<b>You have control</b><span>Agent paused</span>', BACK))
W('pad.json', '''{ "screens": [
  { "id": "mac", "name": "Mac: agent driving", "path": "index.html" },
  { "id": "mac-you", "name": "Mac: you took over", "path": "mac-you.html" },
  { "id": "chat", "name": "Chat: agent driving", "path": "chat-driving.html" },
  { "id": "chat-you", "name": "Chat: you took over", "path": "chat-you.html" } ] }
''')
