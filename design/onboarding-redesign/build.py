#!/usr/bin/env python3
"""Builds the onboarding redesign Pad screens from real.css + proposal.css.
Markup uses the real app's class names (welcome-*, set-btn) captured in _src/."""
import json, pathlib

HERE = pathlib.Path(__file__).parent

LOGO = '''<svg class="welcome-logo" viewBox="0 0 64 64" role="img" aria-label="Patch"><circle cx="32" cy="32" r="32" fill="#3a5e2c"/><text x="32" y="46" text-anchor="middle" font-family="Georgia, serif" font-style="italic" font-weight="500" font-size="44" fill="#ebe7dc">p</text></svg>'''
I = {
  'laptop': '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="11" rx="2"/><path d="M2 19h20"/></svg>',
  'server': '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="8" rx="2"/><rect x="3" y="13" width="18" height="8" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg>',
  'link': '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>',
  'chev': '<svg class="ob-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 6 6 6-6 6"/></svg>',
  'copy': '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  'check': '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6 9 17l-5-5"/></svg>',
  'bell': '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
  'android': '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M17.6 9.48 19.44 6.3a.38.38 0 0 0-.66-.38l-1.86 3.22a11.5 11.5 0 0 0-9.84 0L5.22 5.92a.38.38 0 0 0-.66.38L6.4 9.48A10.8 10.8 0 0 0 1 18h22a10.8 10.8 0 0 0-5.4-8.52M7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5m10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5"/></svg>',
  'folder': '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  'home': '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  'mic': '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4"/></svg>',
}
QR = '<img class="ob-qr" src="qr.svg" alt="Android app download">'

def page(body, title):
    return f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{body}</body></html>'''

def welcome(step, dots, done, inner, footer):
    lis = ''.join(f'<li class="{"done" if i < done else ""}"></li>' for i in range(dots))
    return f'''<div id="root"><div class="app-shell bare" style="min-height:100vh"><div class="welcome" data-step="{step}"><div class="welcome-drag"></div>
<main class="welcome-card"><div class="welcome-top">{LOGO}<ol class="welcome-dots">{lis}</ol></div>
<section class="welcome-step">{inner}<div class="welcome-footer">{footer}</div></section></main></div></div></div>'''

BACK = '<button type="button" class="welcome-back">Back</button>'
def primary(t, disabled=False): return f'<button type="button" class="welcome-primary"{" disabled" if disabled else ""}>{t}</button>'
def secondary(t): return f'<button type="button" class="welcome-secondary">{t}</button>'
def copybox(text, copied=False):
    btn = f'<button class="ob-copy-btn copied">{I["check"]} Copied</button>' if copied else f'<button class="ob-copy-btn">{I["copy"]} Copy</button>'
    return f'<div class="ob-copy"><code>{text}</code>{btn}</div>'


screens = []
def add(id, name, html):
    (HERE / f'{id}.html').write_text(page(html, name)); screens.append({'id': id, 'name': name, 'path': f'{id}.html'})

def choice(icon, title, hint, hover=False):
    return f'<button class="ob-choice{" hover" if hover else ""}"><span class="ob-choice-icon">{I[icon]}</span><span><span class="ob-choice-title">{title}</span><span class="ob-choice-hint">{hint}</span></span>{I["chev"]}</button>'

def machine(icon, name, meta, right=''):
    return f'<div class="ob-found-row"><span class="ob-choice-icon">{I[icon]}</span><span><span class="ob-found-name">{name}</span><br><span class="ob-found-meta">{meta}</span></span>{right}</div>'

PLUS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>'
def chip(t): return f'<span class="ob-ok-chip">{I["check"]} {t}</span>'
def add_row(sub=True):
    meta = '<br><span class="ob-found-meta">Optional</span>' if sub else ''
    return f'<button class="ob-add-row"><span class="ob-choice-icon">{PLUS}</span><span><span class="ob-found-name">Add a computer or server</span>{meta}</span></button>'
THIS = machine('laptop', 'Tom’s Mac mini', 'This device', chip('Always'))

# 1. Fresh or join
add('index', '1 · Welcome', welcome('welcome', 0, 0,
  '<h1>Welcome to Patch</h1><div class="ob-choices">'
  + choice('laptop', 'Set up Patch', 'Start fresh on this device', True)
  + choice('link', 'Add to my Patch', 'I already use Patch on another device')
  + '</div>', '').replace('<div class="welcome-footer"></div>', ''))

# 2. Name this device
add('name', '2 · Name this device', welcome('name', 0, 0,
  '<h1>Name this device</h1><input class="ob-input" value="Tom’s Mac mini" aria-label="Device name">',
  BACK + primary('Continue')))

# 3. Fresh: where agents run
add('machines', '3 · Fresh: where agents run', welcome('machines', 0, 0,
  '<h1>Where should agents run?</h1><div class="ob-found">' + THIS + add_row() + '</div>',
  BACK + primary('Continue')))

# 3b. Add a machine: one command that calls back
add('add-machine', '3b · Add a computer or server', welcome('add-machine', 0, 0,
  '<h1>Add a computer or server</h1><ol class="ob-steps">'
  '<li><span class="ob-step-title">Run this on it</span><div class="ob-step-body">'
  + copybox('curl -fsSL https://github.com/patch-hq/patch/releases/latest/download/install.sh | sh -s -- --join 7KQM4X', True)
  + '<span class="ob-muted">Works once, for 15 minutes</span></div></li>'
  '<li><span class="ob-step-title">It appears here</span><div class="ob-step-body"><div class="ob-searching"><span class="ob-spin"></span>Waiting for it to connect</div></div></li></ol>',
  BACK + secondary('Skip')))
add('add-machine-installing', '3b2 · Installing (takes a minute or two)', welcome('add-machine', 0, 0,
  '<h1>Add a computer or server</h1><div class="ob-found">'
  + machine('server', 'patch-box', 'Linux · installing', '<span class="ob-searching"><span class="ob-spin"></span>Downloading 21 of 46 MB</span>')
  + '</div><ul class="ob-setup-steps"><li><span class="ob-tick">✓</span>Connected</li><li class="active"><span class="ob-spin" style="width:16px;height:16px;box-sizing:border-box"></span>Download Patch</li><li><span class="ob-dot"></span>Start agents</li></ul>',
  BACK + secondary('Continue in background')))
add('add-machine-done', '3c · Added', welcome('add-machine', 0, 0,
  '<h1>Where should agents run?</h1><div class="ob-found">' + THIS
  + machine('server', 'patch-box', 'Linux · just added', chip('Connected')) + add_row(False) + '</div>',
  BACK + primary('Continue')))

# 4. Join: type the short code the other device shows
def box(c): return f'<span class="ob-codebox{" filled" if c else ""}">{c}</span>'
code = ''.join(box(c) for c in '7KQ') + '<span class="ob-code-sep">–</span>' + ''.join(box(c) for c in ['M', '', ''])
add('join', '4 · Add to my Patch', welcome('join', 0, 0,
  '<h1>Add to my Patch</h1><ol class="ob-steps">'
  '<li><span class="ob-step-title">On a device already using Patch, open <span class="ob-path">Settings → Linked devices → Link a device</span></span></li>'
  f'<li><span class="ob-step-title">Type the code it shows</span><div class="ob-step-body"><div class="ob-code">{code}</div></div></li></ol>'
  '<button class="ob-link">Paste a full pairing code instead</button>',
  BACK + primary('Connect', True)))
add('join-other', '4b · Link a device (on the other device)',
  '<div class="ob-scrim" style="background:var(--bg-app)"><div class="ob-modal"><h2>Link a device</h2>'
  '<div class="ob-tabs"><span>Phone</span><span class="on">Computer</span></div>'
  '<p class="welcome-lead" style="margin:0">Type this on the new device</p><div class="ob-bigcode">7KQ – M4X</div>'
  '<div class="ob-searching"><span class="ob-spin"></span>Waiting · expires in 4:52</div>'
  '<div class="welcome-footer">' + secondary('Close') + '</div></div></div>')

# 5. Setting up
add('starting', '5 · Setting up',
  '<div class="ob-setup"><div class="ob-setup-inner">' + LOGO.replace('welcome-logo', 'ob-setup-logo')
  + '<h1>Setting up Patch</h1><div class="ob-bar"><span></span></div>'
  '<ul class="ob-setup-steps"><li><span class="ob-tick">✓</span>Start Patch</li><li><span class="ob-tick">✓</span>Create your account</li>'
  '<li class="active"><span class="ob-spin" style="width:16px;height:16px;box-sizing:border-box"></span>Set up this device</li><li><span class="ob-dot"></span>Connect</li></ul></div></div>')

D = 6
def prov(name, connected=None, primary_btn=False):
    company = {'Claude': 'Anthropic', 'ChatGPT': 'OpenAI'}[name]
    head = f'<div class="welcome-provider-head"><span class="welcome-provider-name">{company}</span>' + (f'<span class="welcome-ok">{connected}</span>' if connected else '') + '</div>'
    btns = '' if connected else f'<div class="set-inline"><button type="button" class="set-btn{" primary" if primary_btn else ""}">Sign in with {name}</button><button type="button" class="set-btn ghost">Add API key</button></div>'
    return f'<div class="welcome-provider">{head}{btns}</div>'
add('providers', '6 · Connect a provider', welcome('providers', D, 1,
  '<h1>Connect a provider</h1>' + prov('Claude', 'you@example.com') + prov('ChatGPT') + '<p class="welcome-note">Claude Code installed</p>',
  primary('Continue')))
add('providers-none', '6b · Connect a provider: nothing yet', welcome('providers', D, 1,
  '<h1>Connect a provider</h1>' + prov('Claude', primary_btn=True) + prov('ChatGPT'),
  secondary('Later') + primary('Continue', True)))

def opt(title, checked=False, tag=''):
    t = f' <span class="ob-tag">{tag}</span>' if tag else ''
    return f'<label class="welcome-option{" checked" if checked else ""}"><input type="radio"{" checked" if checked else ""}><span class="welcome-option-text"><span class="welcome-option-title">{title}{t}</span></span></label>'
add('model', '7 · Default model (Claude)', welcome('model', D, 3,
  '<h1>Default model</h1><div class="welcome-options scroll">'
  + opt('Sonnet 5.5', True) + opt('Opus 5.5') + opt('Fable 5.2') + opt('Haiku 5.5')
  + '</div><button class="welcome-skip" style="align-self:flex-start">More models</button>',
  BACK + primary('Continue')))
add('model-chatgpt', '7b · Default model (ChatGPT only)', welcome('model', D, 3,
  '<h1>Default model</h1><div class="welcome-options scroll">'
  + opt('GPT-6 Astra', True) + opt('GPT-5.6 Terra') + opt('GPT-5 Codex') + opt('GPT-5') + '</div>',
  BACK + primary('Continue')))
add('notifications', '8 · Notifications (done)', welcome('notifications', D, 4,
  f'<h1>Notifications</h1><div class="ob-status">{I["check"]} Set up</div>',
  BACK + primary('Continue')))
add('notifications-off', '8b · Notifications (not yet)', welcome('notifications', D, 4,
  '<h1>Notifications</h1><p class="welcome-lead">When a chat finishes or needs you.</p>',
  BACK + secondary('Later') + primary('Turn on')))
add('keep-running', '9 · Keep running', welcome('keep-running', D, 5,
  '<h1>Keep Patch running</h1><div class="ob-switches">'
  '<div class="ob-switch">Open at login<span class="ob-toggle on"></span></div>'
  '<div class="ob-switch">Stay awake when plugged in<span class="ob-toggle on"></span></div></div>',
  BACK + primary('Continue')))
add('phone', '10 · Phone app', welcome('phone', D, 6,
  '<h1>Get the phone app</h1><div class="ob-phone">' + QR
  + f'<div class="ob-phone-side"><span class="ob-muted">Scan with your phone’s camera, or</span><a class="ob-store" href="#">{I["android"]} Download for Android</a></div></div>',
  BACK + secondary('Later') + primary('I have the app')))
add('phone-pair', '10b · Pair the phone', welcome('phone', D, 6,
  '<h1>Pair your phone</h1><div class="ob-phone">' + QR.replace('Android app download', 'Pairing code')
  + '<div class="ob-phone-side"><ol class="ob-steps"><li><span class="ob-step-title">Open Patch on your phone</span></li><li><span class="ob-step-title">Point it at this code</span></li></ol>'
  '<span class="ob-searching"><span class="ob-spin"></span>Waiting for your phone</span></div></div>',
  BACK + secondary('Later')))

screens.append({'id': 'first-chat', 'name': '11 · First chat + getting started', 'path': 'first-chat.html'})
screens.append({'id': 'first-chat-downloads', 'name': '11b · Downloads in the bell', 'path': 'first-chat-downloads.html'})

def eng(title, hint, checked=False):
    return f'<label class="ob-radio2{" checked" if checked else ""}"><input type="radio"{" checked" if checked else ""}><span><span class="ob-choice-title">{title}</span><span class="ob-choice-hint">{hint}</span></span></label>'
add('dictation-setup', '12 · Dictation: first use',
  '<div class="ob-scrim"><div class="ob-modal"><span class="ob-choice-icon">' + I['mic'] + '</span><h2>Set up dictation</h2>'
  '<div class="ob-choices">'
  + eng('Parakeet on this computer', 'Downloads a 590 MB speech model. Private, works offline.', True)
  + eng('Whisper on Tom’s Mac mini', 'Downloads a 1.5 GB speech model to that host.')
  + eng('Deepgram', 'Online. Needs a Deepgram API key.')
  + eng('ElevenLabs Scribe', 'Online. Needs an ElevenLabs API key.')
  + '</div><div class="welcome-footer">' + secondary('Later') + primary('Download') + '</div></div></div>')

# Phone app first run
PH = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{t}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="proposal-phone.css"></head><body>{b}</body></html>'
def addp(id, name, body):
    (HERE / f'{id}.html').write_text(PH.format(t=name, b=body)); screens.append({'id': id, 'name': name, 'path': f'{id}.html'})
PLOGO = LOGO.replace('welcome-logo', 'pm-logo')
addp('phone-welcome', '13 · Phone app: first screen',
  '<div class="screen pm"><div class="pm-body">' + PLOGO + '<h1>Patch</h1><p class="pm-lead">AI agents that run on your computer. Follow and answer them from here.</p>'
  '<ol class="pm-steps"><li><span class="pm-n">1</span><span><b>Install Patch on your computer</b><br><span class="pm-muted">patchhq.dev</span></span></li>'
  '<li><span class="pm-n">2</span><span><b>Pair this phone</b><br><span class="pm-muted">Scan the code your computer shows</span></span></li></ol></div>'
  '<div class="pm-foot"><button class="pm-primary">Scan code</button><button class="pm-ghost">Share the link</button></div></div>')
addp('phone-scan', '13b · Phone app: scanning',
  '<div class="screen pm pm-dark"><div class="pm-cam"><div class="pm-frame"></div></div>'
  '<div class="pm-sheet"><b>On your computer</b><span>Settings → Linked devices → Link a device</span><button class="pm-ghost light">Paste a code instead</button></div></div>')

(HERE / 'pad.json').write_text(json.dumps({'screens': screens}, indent=2))
print(len(screens), 'screens')
