"""Builds the Pad's screens from the captures in _src. Usage: python3 build.py <lucide icons dir>"""
import json, re, sys
from pathlib import Path

HERE = Path(__file__).parent
ICONS = Path(sys.argv[1])

def icon(name, size=18, stroke=2):
    nodes = json.loads(re.sub(r'(\w+):', r'"\1":', re.search(r'__iconNode = (\[.*?\]);', (ICONS / f'{name}.mjs').read_text(), re.S).group(1)))
    body = ''.join(f'<{t} ' + ' '.join(f'{k}="{v}"' for k, v in a.items() if k != 'key') + '/>' for t, a in nodes)
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{body}</svg>')

def swap(text, old, new):
    assert text.count(old) == 1, (text.count(old), old[:90])
    return text.replace(old, new)

CONTROL = [('off', 'Off', 'Its own folder and the chats it started'),
           ('others', 'Other chats', 'Any chat, folder or computer'),
           ('patch', 'Patch', 'Anything you can change in Patch')]
MARK = {'others': 'messages-square', 'patch': 'sliders-horizontal'}
OUTSIDE = 'Outside content is running this chat'

def page(css, body):
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1">{links}</head><body>{body}</body></html>')

# Desktop
def clean(name):
    raw = (HERE / '_src' / f'{name}.html').read_text()
    return re.sub(r'<script.*?</script>|<!--.*?-->', '', raw, flags=re.S)

chat, settings = clean('chat'), clean('settings')
popup = re.search(r'<div class="[^"]*popup-select-list[^"]*".*?</button></div>', chat, re.S).group(0)

def option(label, desc, on=False, danger=False, disabled=False):
    return (f'<button type="button" role="option" class="menu-item model-option{" selected" if on else ""}{" danger" if danger else ""}"'
            f'{" disabled" if disabled else ""}><span class="model-option-name">{label}<span class="model-option-desc">{desc}</span></span>'
            + ('<span class="model-option-check" aria-hidden="true">✓</span>' if on else '') + '</button>')

def desktop_chat(level, open_, outside=False):
    out = chat
    if open_:
        rows = ''.join(option(l, OUTSIDE if outside and v == 'off' else d, v == level, v == 'patch', outside and v != 'off') for v, l, d in CONTROL)
        out = swap(out, popup, popup[:-len('</div>')] + f'<hr class="menu-rule"><div class="menu-heading">Control</div>{rows}</div>')
    else:
        out = swap(out, popup, '')
    if level in MARK:
        word = '<span class="setting-word" data-collapsible="">Auto</span>'
        out = swap(out, word, word + f'<span class="control-mark{" danger" if level == "patch" else ""}">{icon(MARK[level])}</span>')
    return page(['real.css', 'proposal.css'], out)

ROW = re.search(r'<div class="set-row" data-testid="agents-control-chats-toggle-row">.*?</label></div></div>', settings, re.S).group(0)
HINT = 'Full control: agents can change anything you can. A chat can have its own setting.'
HINT3 = 'A chat can have its own setting.'

def desktop_settings(title, options, chosen, hint):
    opts = ''.join(f'<option{" selected" if o == chosen else ""}>{o}</option>' for o in options)
    row = (f'<div class="set-row"><div class="set-row-text"><span class="set-row-title">{title}</span>'
           f'<span class="set-sub">{hint}</span></div><div class="set-row-ctrl"><select aria-label="{title}">{opts}</select></div></div>')
    return page(['real.css', 'proposal.css'], swap(settings, ROW, row))

# Phone
MODES = ['Ask first', 'Allow edits', 'Auto', 'Plan only', 'Never ask']

def item(label, desc='', on=False, cls=''):
    return (f'<div class="it {cls}"><span class="tx">{label}{f"<small>{desc}</small>" if desc else ""}</span>'
            + (icon('check', 16) if on else '') + '</div>')

def phone_chat(level, open_, outside=False):
    menu = ''
    if open_:
        modes = ''.join(item(m, on=m == 'Auto', cls='danger' if m == 'Never ask' else '') for m in MODES)
        rows = ''.join(item(l, OUTSIDE if outside and v == 'off' else d, v == level, 'off' if outside and v != 'off' else 'danger' if v == 'patch' else '') for v, l, d in CONTROL)
        menu = f'<div class="p-menu mode">{modes}<hr><div class="hd">Control</div>{rows}</div>'
    mark = f'<span class="b{" danger" if level == "patch" else ""}">{icon(MARK[level], 20, 1.75)}</span>' if level in MARK else ''
    body = (f'<div class="screen"><div class="p-head"><span class="back">{icon("chevron-left", 24)}</span><div class="titles">'
            '<div class="folder">home · home server</div><div class="title">Tidy up my jobs</div></div>'
            f'<span class="ic">{icon("phone", 22)}</span><span class="ic">{icon("search", 22)}</span><span class="ic">{icon("ellipsis", 22)}</span></div>'
            '<div class="p-stream"><div class="spacer"></div><div class="p-user"><div class="b">Pause the jobs that failed this week</div></div>'
            '<div class="p-agent"><p>Three jobs failed this week. I’ll pause them now.</p></div></div>'
            f'<div class="p-comp"><div class="p-input">{icon("plus", 20)}<span class="ph">Message</span>{icon("mic", 20)}</div>'
            f'<div class="p-tools"><span class="b">{icon("sparkles", 20, 1.75)}</span>{mark}<span class="p-model">Opus 5.6 {icon("chevron-down", 14)}</span>'
            f'<span class="b">{icon("brain", 20, 1.75)}</span><span class="b">{icon("user-round", 20, 1.75)}</span>'
            f'<span class="p-send">{icon("arrow-up", 20)}</span></div></div>{menu}</div>')
    return page(['phone.css', 'phone-proposal.css'], body)

def phone_settings(title, options, chosen, hint):
    pills = ''.join(f'<span class="{"on" if o == chosen else ""}">{o}</span>' for o in options)
    body = (f'<div class="screen"><div class="p-set"><div class="p-set-head">{icon("arrow-left", 24)}<h1>Agent</h1></div>'
            '<div class="p-label">Defaults</div><div class="p-card"><div class="p-row inline"><span class="rt">Model for new chats</span>'
            f'<span class="p-seld">Opus 5.6 {icon("chevron-down", 14)}</span></div><div class="p-row"><div class="rt">Permission mode</div>'
            '<div class="p-pills"><span>Ask first</span><span>Allow edits</span><span class="on">Auto</span><span>Plan only</span><span>Never ask</span></div></div></div>'
            '<div class="p-label">Questions</div><div class="p-card"><div class="p-row inline"><span class="rt">Expire unanswered questions</span><span class="p-switch on"></span></div></div>'
            f'<div class="p-label">Control</div><div class="p-card"><div class="p-row"><div class="rt">{title}</div><div class="rs">{hint}</div><div class="p-pills">{pills}</div></div></div>'
            '</div></div>')
    return page(['phone.css', 'phone-proposal.css'], body)

TWO, THREE = ['Off', 'Full control'], ['Off', 'Other chats', 'Patch']
SCREENS = [
    ('index', 'Chat: choose control', desktop_chat('off', True)),
    ('chat-patch', 'Chat: controls Patch', desktop_chat('patch', False)),
    ('chat-others', 'Chat: controls other chats', desktop_chat('others', False)),
    ('chat-outside', 'Chat: outside content', desktop_chat('off', True, True)),
    ('settings', 'Settings: all agents', desktop_settings('Agents control Patch', TWO, 'Full control', HINT)),
    ('settings-three', 'Settings: with Other chats', desktop_settings('Agents can control', THREE, 'Other chats', HINT3)),
    ('phone-chat', 'Phone: choose control', phone_chat('off', True)),
    ('phone-chat-patch', 'Phone: controls Patch', phone_chat('patch', False)),
    ('phone-chat-others', 'Phone: controls other chats', phone_chat('others', False)),
    ('phone-chat-outside', 'Phone: outside content', phone_chat('off', True, True)),
    ('phone-settings', 'Phone settings: all agents', phone_settings('Agents control Patch', TWO, 'Full control', HINT)),
    ('phone-settings-three', 'Phone settings: with Other chats', phone_settings('Agents can control', THREE, 'Other chats', HINT3)),
]
for id_, _, markup in SCREENS:
    (HERE / f'{id_}.html').write_text(markup)
(HERE / 'pad.json').write_text(json.dumps({'screens': [{'id': i, 'name': n, 'path': f'{i}.html'} for i, n, _ in SCREENS]}, indent=1) + '\n')
