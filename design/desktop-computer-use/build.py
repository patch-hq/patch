# Desktop computer use: screens built from Patch's real markup and stylesheet,
# captured from the web dev harness (_src/*.html, real.css). Run: python3 build.py
import re, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
S = lambda n: open(f'_src/{n}.html').read()


def clean(h, title):
    h = re.sub(r'<script\b.*?</script>', '', h, flags=re.S)
    h = re.sub(r'<!--.*?-->', '', h, flags=re.S)
    h = re.sub(r'<span class="dev-source-badge".*?</span></span>', '', h, flags=re.S)
    return ('<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css">'
            '<link rel="stylesheet" href="proposal.css"></head><body>' + h + '</body></html>')


def one(h, old, new):
    if h.count(old) != 1:
        raise SystemExit(f'expected exactly one: {old[:80]}')
    return h.replace(old, new)


def between(h, start, end, new):
    i = h.index(start); j = h.index(end, i)
    return h[:i] + new + h[j:]


MONITOR = ('<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" '
           'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
           '<rect width="20" height="14" x="2" y="3" rx="2"></rect><line x1="8" x2="16" y1="21" y2="21"></line>'
           '<line x1="12" x2="12" y1="17" y2="21"></line></svg>')
EYE = ('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
       'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 '
       '10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"></path><circle cx="12" cy="12" r="3"></circle></svg>')
X = ('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
     'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>')

MODES = ['Fully enabled', 'Ask when in use', 'Always ask', 'Disabled']


def select(label, on, disabled=False):
    opts = ''.join(f'<option{" selected" if m == on else ""}>{m}</option>' for m in MODES)
    return f'<select aria-label="{label}"{" disabled" if disabled else ""}>{opts}</select>'


def row(title, sub='', ctrl=''):
    s = f'<span class="set-sub">{sub}</span>' if sub else ''
    c = f'<div class="set-row-ctrl">{ctrl}</div>' if ctrl else ''
    return f'<div class="set-row"><div class="set-row-text"><span class="set-row-title">{title}</span>{s}</div>{c}</div>'


def host(name, os_, mode, ready, live=False, no_screen=False, sub=''):
    rows = []
    if live:
        rows.append('<div class="set-computer-live" role="status"><div class="set-computer-live-title">'
                    f'Patch is using {name} right now</div><p class="set-computer-live-copy">'
                    'Pressing Load unpacked. Touching the mouse or keyboard pauses it.</p>'
                    '<button type="button" class="btn btn-primary">Stop now</button></div>')
    if no_screen:
        rows.append(row('Screen control', 'No screen available'))
    else:
        rows.append(row('Screen control', sub, select(f'Screen control on {name}', mode)))
        if ready: rows.append(ready)
    dot = '<span class="online-dot" aria-label="online"></span> '
    return (f'<section class="set-group"><h2 class="set-label">{name} · {os_}</h2>'
            f'<div class="set-card">{"".join(rows)}</div></section>')


def settings(live):
    h = S('computer')
    ready_mac = row('Accessibility', '<span class="set-error">Needs enabling</span>',
                    '<button type="button" class="btn">Open System Settings</button>')
    if live:
        ready_mac = ''
    page = (host('Studio Mac', 'macOS', 'Ask when in use', ready_mac, live=live)
            + host('Office Mac', 'macOS', 'Fully enabled', '', sub='App controls only. Screenshots need a display.')
            + host('home-server', 'Linux', 'Disabled', '', no_screen=True))
    h = one(h, '<p class="set-intro" data-testid="settings-intro">Whether an agent is driving a host\'s browser right now, with a button to stop it.</p><p class="set-note">Checking…</p>',
            '<p class="set-intro" data-testid="settings-intro">What agents may do with the apps, screen, mouse and keyboard on each host.</p>' + page)
    return clean(h, 'Computer use')


MSG_U = ('<div class="msg msg-user" data-testid="msg"><div class="msg-content-row"><div class="content md" data-testid="msg-content">'
         '<p>{}</p></div></div></div>')
MSG_A = ('<div class="msg msg-assistant" data-testid="msg"><div class="msg-content-row"><div class="content md" data-testid="msg-content">'
         '<p>{}</p></div></div></div>')


def chat(stream, bar=''):
    h = S('chat')
    h = between(h, '<div class="chat-stream-content">', '</section>', '<div class="chat-stream-content">' + stream + '</div>')
    if bar:
        h = one(h, '<form class="composer"', bar + '<form class="composer"')
    return clean(h, 'Chat')


ASK = ('<div class="permission" role="group" aria-label="permission request" tabindex="0"><p><strong>Screen control</strong>'
       ' — Use the screen, mouse and keyboard on Studio Mac. Someone is using it right now.</p>'
       '<div class="permission-buttons"><button type="button">Approve <span class="kbd-hint">Y</span></button>'
       '<button type="button">Always allow on Studio Mac <span class="kbd-hint">A</span></button>'
       '<button type="button">Deny <span class="kbd-hint">N</span></button></div></div>')

BAR = ('<div class="browser-bar"><span class="bv-site-tile desk-tile" aria-hidden="true">' + MONITOR + '</span>'
       '<button type="button" class="browser-bar-what"><b>Agent driving</b> · Pressing Load unpacked</button>'
       '<span class="browser-bar-site">Studio Mac</span><span class="browser-bar-time">0:12</span>'
       '<span class="browser-bar-sep" aria-hidden="true"></span>'
       f'<button type="button" class="bv-icon" aria-label="Watch" title="Watch">{EYE}</button>'
       f'<button type="button" class="bv-icon" aria-label="Stop" title="Stop">{X}</button></div>')

ASKING = (MSG_U.format('install the Site Curfew extension in Chrome on the Mac')
          + MSG_A.format('Chrome only installs unpacked extensions through its own Extensions page, so I need to use the screen.')
          + ASK)
WORKING = (MSG_U.format('install the Site Curfew extension in Chrome on the Mac')
           + MSG_A.format('Opening chrome://extensions and turning on Developer mode.'))

open('index.html', 'w').write(settings(live=False))
open('settings-live.html', 'w').write(settings(live=True))
open('ask.html', 'w').write(chat(ASKING))
open('working.html', 'w').write(chat(WORKING, BAR))
print('built')
