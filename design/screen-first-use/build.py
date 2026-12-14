# First use of Screen control: one card in the chat carries the person from "may I?" to
# "ready", from any surface. Built from Patch's real markup and stylesheet (_src, real.css).
# Run: python3 build.py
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


def icon(paths, size=16):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{paths}</svg>')


MONITOR = icon('<rect width="20" height="14" x="2" y="3" rx="2"></rect><line x1="8" x2="16" y1="21" y2="21"></line>'
               '<line x1="12" x2="12" y1="17" y2="21"></line>', 14)
EYE = icon('<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"></path>'
           '<circle cx="12" cy="12" r="3"></circle>')
X = icon('<path d="M18 6 6 18"></path><path d="m6 6 12 12"></path>')
CHECK = icon('<path d="M20 6 9 17l-5-5"></path>')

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


def step(state, title, sub='', right=''):
    mark = {'done': CHECK, 'now': '<span class="setup-dot"></span>', 'later': '<span class="setup-ring"></span>'}[state]
    s = f'<span class="setup-sub">{sub}</span>' if sub else ''
    return (f'<li class="setup-step {state}"><span class="setup-mark">{mark}</span>'
            f'<div><span class="setup-title">{title}</span>{s}</div>{right}</li>')


HEAD = '<p><strong>Screen control</strong> — Use the apps, screen, mouse and keyboard on Mac.</p>'

# 1. The agent's first screen call: the usual approval card, saying what the Mac still needs.
ASK = ('<div class="permission" role="group" aria-label="permission request" tabindex="0">' + HEAD +
       '<p class="setup-need">First use on Mac: Patch Host needs <b>Accessibility</b> there. Approving opens the switch on Mac.</p>'
       '<div class="permission-buttons"><button type="button">Approve <span class="kbd-hint">Y</span></button>'
       '<button type="button">Always allow on Mac <span class="kbd-hint">A</span></button>'
       '<button type="button">Deny <span class="kbd-hint">N</span></button></div></div>')

# 2. Approved: the card waits on the Mac, and ticks itself off when the switch is on.
SETUP = ('<div class="permission" role="group" aria-label="setting up screen control" tabindex="0">' + HEAD +
         '<ul class="setup-steps">'
         + step('done', 'Approved')
         + step('now', 'Accessibility on Mac', 'Turn on Patch Host in the window that opened on Mac.',
                '<span class="setup-state">Waiting</span>')
         + step('later', 'Screen Recording on Mac', 'Asked only if a screenshot is needed.')
         + '</ul><div class="permission-buttons"><button type="button">Open on Mac again</button>'
         '<button type="button">Cancel</button></div></div>')

# 4. Done: the card settles into one line and the agent carries on by itself.
DONE = ('<div class="permission resolved" role="group" aria-label="screen control ready">'
        f'<p><strong>Screen control</strong> — Mac is ready.</p></div>')

BAR = ('<div class="browser-bar"><span class="bv-site-tile desk-tile" aria-hidden="true">' + MONITOR + '</span>'
       '<button type="button" class="browser-bar-what"><b>Agent driving</b> · Opening Google Chrome</button>'
       '<span class="browser-bar-site">Mac</span><span class="browser-bar-time">0:04</span>'
       '<span class="browser-bar-sep" aria-hidden="true"></span>'
       f'<button type="button" class="bv-icon" aria-label="Watch" title="Watch">{EYE}</button>'
       f'<button type="button" class="bv-icon" aria-label="Stop" title="Stop">{X}</button></div>')

ASKED = MSG_U.format('install the Site Curfew extension in Chrome on the Mac') + \
    MSG_A.format('Chrome only installs unpacked extensions from its own Extensions page, so I need the screen.')

MAC = ('<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">'
       '<title>On the Mac</title><link rel="stylesheet" href="proposal.css"></head><body style="margin:0">'
       '<div class="mac-desk"><div class="mac-alert" role="alertdialog"><div class="mac-icon">P</div>'
       '<h1>“Patch Host” would like to control this computer using accessibility features.</h1>'
       '<p>Grant access to this application in Privacy &amp; Security settings, located in System Settings.</p>'
       '<button type="button" class="primary">Open System Settings</button><button type="button">Deny</button>'
       '</div></div></body></html>')

open('index.html', 'w').write(chat(ASKED + ASK))
open('setup.html', 'w').write(chat(ASKED + SETUP))
open('mac.html', 'w').write(MAC)
open('ready.html', 'w').write(chat(ASKED + DONE + MSG_A.format('Opening Chrome’s Extensions page.'), BAR))
print('built')
