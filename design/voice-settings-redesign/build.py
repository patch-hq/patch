# Builds the Voice settings redesign screens. Desktop screens reuse Patch's real
# markup and stylesheet (real.css, captured from the web dev harness into
# _src/shell.html); phone screens use the Android app's look (phone.css, from
# design/_kit/phone). One content model per screen is rendered in both skins.
# Run: python3 build.py
import json, re

SHELL = open('_src/shell.html').read()


def block(html, marker):
    i = html.index(marker)
    s = html.rindex('<', 0, i)
    depth = 0
    for m in re.finditer(r'<(/?)div\b[^>]*>', html[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return s, s + m.end()
    raise ValueError(marker)


# ---- content model -------------------------------------------------------
# Row kinds: pills, select, toggle, value, open (disclosure, collapsed), btn,
# input, stepper, device, person, heard, note-less. Section = (label, [rows]).
def pills(t, opts, on): return dict(k='pills', t=t, opts=opts, on=on)
def select(t, v): return dict(k='select', t=t, v=v)
def toggle(t, on=True): return dict(k='toggle', t=t, on=on)
def value(t, v): return dict(k='value', t=t, v=v)
def more(t, v='', open_=False, kids=None): return dict(k='more', t=t, v=v, open=open_, kids=kids or [])
def btn(t, primary=False): return dict(k='btn', t=t, primary=primary)
def inp(t, ph): return dict(k='input', t=t, ph=ph)
def stepper(t, v): return dict(k='stepper', t=t, v=v)
def device(name, state): return dict(k='device', t=name, state=state)
def person(name, access, samples): return dict(k='person', t=name, access=access, samples=samples)
def heard(when, who, score, matched): return dict(k='heard', when=when, who=who, score=score, matched=matched)
def secret(t, v): return dict(k='secret', t=t, v=v)
def steps(t, n): return dict(k='step', t=t, n=n)


CALL_MODE = pills('Call with', ["Chat's agent", 'Voice agent'], None)


def call_mode(on): return pills('Call with', ["Chat's agent", 'Voice agent'], on)


COLLAPSED = [
    more('Voice devices', '2'),
    more('Who is speaking', '3 people'),
    more('Agents calling you', 'On'),
    more('Instructions', 'Default'),
    more('Usage', '171 calls this month'),
]

SCREENS = {}

# 1. Direct call
SCREENS['direct'] = ('Voice calls · chat\'s agent', 'Voice calls', [
    ('Call', [call_mode("Chat's agent")]),
    ('Speech to text', [
        pills('Hear me with', ['This device · Android speech', 'Groq Whisper', 'ElevenLabs Scribe'], 'Groq Whisper'),
        select('Model', 'whisper-large-v3-turbo'),
    ]),
    ('Text to speech', [
        pills('Speak with', ['This device · Android voice', 'ElevenLabs', 'OpenAI'], 'ElevenLabs'),
        select('Model', 'Flash v2.5'),
        select('Voice', 'Rachel'),
    ]),
    ('More', COLLAPSED),
])

# 2. Proxy, hosted voice agent
SCREENS['proxy'] = ('Voice calls · voice agent, Gemini', 'Voice calls', [
    ('Call', [
        call_mode('Voice agent'),
        pills('Voice agent', ['Local', 'Gemini', 'OpenAI', 'ElevenLabs'], 'Gemini'),
        select('Model', 'Gemini 3.8 Live'),
        select('Voice', 'Puck'),
        more('How it sounds', 'Default'),
    ]),
    ('More', COLLAPSED),
])

# 3. Proxy, local pipeline
SCREENS['local'] = ('Voice calls · voice agent, Local', 'Voice calls', [
    ('Call', [
        call_mode('Voice agent'),
        pills('Voice agent', ['Local', 'Gemini', 'OpenAI', 'ElevenLabs'], 'Local'),
    ]),
    ('Speech to text', [
        pills('Hear me with', ['Parakeet on host', 'Whisper on host', 'Groq Whisper', 'ElevenLabs Scribe'], 'Parakeet on host'),
    ]),
    ('Model', [
        select('Answers with', 'Claude Haiku 4.5'),
    ]),
    ('Text to speech', [
        pills('Speak with', ['Kokoro on host', 'ElevenLabs', 'OpenAI'], 'Kokoro on host'),
        select('Voice', 'Emma (British F)'),
    ]),
    ('More', COLLAPSED),
])

# 4. Devices and speakers, opened
SCREENS['devices'] = ('Voice devices and speakers', 'Voice calls', [
    ('Voice devices', [
        device('Voice PE', 'Online'),
        device('Office', 'Offline'),
        btn('Add device'),
    ]),
    ('Who is speaking', [
        person('Sam', 'Owner', 4),
        person('Jo', 'Household', 2),
        person('Guest', 'Guest', 0),
        btn('Add person'),
        stepper('Match when at least', '75% similar'),
        more('Recent voices', '3', open_=True, kids=[
            heard('2 min ago', 'Jo', '82%', True),
            heard('14 min ago', 'Sam', '91%', True),
            heard('1 h ago', 'No match', '61%', False),
        ]),
    ]),
    ('More', [
        more('Agents calling you', 'On'),
        more('Instructions', 'Default'),
        more('Usage', '171 calls this month'),
    ]),
])

# 4b. Who is speaking where the provider does not identify speakers
SCREENS['speakers-gemini'] = ('Who is speaking, voice agent not identifying', 'Voice calls', [
    ('Who is speaking', [
        person('Sam', 'Owner', 4),
        person('Jo', 'Household', 2),
        btn('Add person'),
        value('Match when at least', 'Not used with Gemini'),
    ]),
])

# 5. Dictation
SCREENS['dictation'] = ('Dictation', 'Dictation', [
    ('Dictate with', [
        pills('This device', ['Parakeet on this computer', 'Deepgram', 'ElevenLabs Scribe', 'Parakeet on host', 'Whisper on host'],
              'Deepgram'),
        pills('Tidy up each phrase with', ['Off', 'Groq Whisper', 'Whisper on host', 'Parakeet on host'], 'Whisper on host'),
        more('Other devices', '5 active'),
        btn('Remove 11 not used for 30 days'),
    ]),
    ('When to send', [
        toggle("Detect when I've finished"),
        pills('Send anyway after a pause of', ['2s', '3s', '5s', '8s', '10s', '15s'], '5s'),
    ]),
    ('Shortcut', [value('Dictate', '⌘⇧D')]),
])

# 5b. Dictation, other devices open
SCREENS['dictation-others'] = ('Dictation · other devices', 'Dictation', [
    ('Dictate with', [
        pills('This device', ['Parakeet on this computer', 'Deepgram', 'ElevenLabs Scribe', 'Parakeet on host', 'Whisper on host'],
              'Deepgram'),
        more('Other devices', '5 active', open_=True, kids=[
            select('Pixel (phone)', 'Android speech'),
            select('Work Mac (desktop)', 'Parakeet on this computer'),
            select('Chrome on Mac', 'Deepgram'),
            select('Safari on Mac', 'Deepgram'),
            select('Chrome on Android', 'Whisper on host'),
        ]),
        btn('Remove 11 not used for 30 days'),
    ]),
])

# 6. Add device, name
SCREENS['add-name'] = ('Add a voice device · name', 'Voice calls', [
    ('Voice devices', [
        device('Voice PE', 'Online'),
        device('Office', 'Offline'),
        inp('Name', 'Kitchen'),
        btn('Add device', primary=True),
    ]),
])

# 7. Add device, connect (device already in the list, waiting)
SCREENS['add-connect'] = ('Add a voice device · connect', 'Voice calls', [
    ('Voice devices', [
        device('Voice PE', 'Online'),
        device('Office', 'Offline'),
        device('Kitchen', 'Waiting for device'),
    ]),
    ('Connect Kitchen', [
        steps('Open the setup page', 1),
        secret('Server address', 'https://patch.example'),
        secret('Token', 'pd_9fk2…x81q'),
        btn('Done'),
    ]),
])

SCREENS['add-online'] = ('Add a voice device · connected', 'Voice calls', [
    ('Voice devices', [
        device('Voice PE', 'Online'),
        device('Office', 'Offline'),
        device('Kitchen', 'Online'),
        btn('Add device'),
    ]),
])

PH = ['Android speech', 'Deepgram', 'ElevenLabs Scribe', 'Parakeet on host', 'Whisper on host']
SCREENS['dictation-phone'] = ('Dictation', 'Dictation', [
    ('Dictate with', [
        pills('This device', PH, 'Android speech'),
        more('Other devices', '5 active'),
        btn('Remove 11 not used for 30 days'),
    ]),
    ('When to send', [
        toggle("Detect when I've finished"),
        pills('Send anyway after a pause of', ['2s', '3s', '5s', '8s', '10s', '15s'], '5s'),
    ]),
])
SCREENS['dictation-others-phone'] = ('Dictation · other devices', 'Dictation', [
    ('Dictate with', [
        pills('This device', PH, 'Android speech'),
        more('Other devices', '5 active', open_=True, kids=[
            select('Work Mac (desktop)', 'Parakeet on this computer'),
            select('Chrome on Mac', 'Deepgram'),
            select('Safari on Mac', 'Deepgram'),
            select('Chrome on Android', 'Whisper on host'),
            select('Old phone', 'Android speech'),
        ]),
        btn('Remove 11 not used for 30 days'),
    ]),
])

ORDER = [
    ('direct', 'Calls · chat’s agent (direct)'),
    ('proxy', 'Calls · voice agent (proxy)'),
    ('local', 'Calls · voice agent → Local'),
    ('devices', 'Voice devices and Who is speaking'),
    ('speakers-gemini', 'Who is speaking · agent does not identify'),
    ('dictation', 'Dictation'),
    ('dictation-others', 'Dictation · other devices'),
    ('add-name', 'Add device · name'),
    ('add-connect', 'Add device · connect'),
    ('add-online', 'Add device · online'),
]

# ---- desktop skin ----------------------------------------------------------
CHEV_R = '<svg class="vs-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>'
CHEV_D = CHEV_R.replace('m9 18 6-6-6-6', 'm6 9 6 6 6-6')
TOGGLE_ON = ('<label class="toggle"><input role="switch" class="toggle-input" type="checkbox" checked>'
             '<span class="toggle-track" aria-hidden="true"><span class="toggle-knob"></span></span></label>')


def d_pills(opts, on):
    return ('<div class="set-pills" role="group">' + ''.join(
        f'<button type="button"{" class=\"on\" aria-pressed=\"true\"" if o == on else " aria-pressed=\"false\""}>{o}</button>'
        for o in opts) + '</div>')


def d_row(title, ctrl, stack=False, cls=''):
    return (f'<div class="set-row{" stack" if stack else ""}{cls}"><div class="set-row-text"><span class="set-row-title">'
            f'{title}</span></div><div class="set-row-ctrl">{ctrl}</div></div>')


def d_chip(state):
    on = state == 'Online'
    cls = 'vs-chip on' if on else ('vs-chip wait' if state.startswith('Waiting') else 'vs-chip')
    return f'<span class="{cls}">{state}</span>'


def d_render(r):
    k = r['k']
    if k == 'pills': return d_row(r['t'], d_pills(r['opts'], r['on']), stack=True)
    if k == 'select':
        return d_row(r['t'], f'<select aria-label="{r["t"]}"><option>{r["v"]}</option></select>')
    if k == 'toggle': return d_row(r['t'], TOGGLE_ON)
    if k == 'value': return d_row(r['t'], f'<span class="set-sub">{r["v"]}</span>')
    if k == 'btn':
        return d_row('', f'<button type="button" class="set-btn{" primary" if r["primary"] else ""}">{r["t"]}</button>', cls=' vs-btnrow')
    if k == 'input':
        return d_row(r['t'], f'<input type="text" placeholder="{r["ph"]}" aria-label="{r["t"]}" value="">')
    if k == 'stepper':
        return d_row(r['t'], '<span class="vs-step"><button type="button" class="set-btn">−</button>'
                             f'<span class="vs-val">{r["v"]}</span><button type="button" class="set-btn">+</button></span>')
    if k == 'device':
        return d_row(r['t'], d_chip(r['state']) + ('<button type="button" class="set-btn ghost">Revoke</button>'))
    if k == 'person':
        return d_row(f'{r["t"]}', f'<span class="set-sub">{r["samples"]} samples</span>' + d_pills(['Owner', 'Household', 'Guest'], r['access']))
    if k == 'heard':
        return d_row(f'{r["who"]}', f'<span class="set-sub">{r["when"]}</span><span class="vs-score{" ok" if r["matched"] else ""}">{r["score"]}</span>', cls=' vs-kid')
    if k == 'secret':
        return d_row(r['t'], f'<code class="set-code">{r["v"]}</code><button type="button" class="set-btn">Copy</button>')
    if k == 'step':
        return d_row(r['t'], '<a class="set-btn" href="#">Open</a>')
    if k == 'more':
        head = (f'<div class="set-row vs-more"><div class="set-row-text"><span class="set-row-title">{r["t"]}</span></div>'
                f'<div class="set-row-ctrl"><span class="set-sub">{r["v"]}</span>{CHEV_D if r["open"] else CHEV_R}</div></div>')
        kids = ''.join(d_render(x).replace('class="set-row', 'class="set-row vs-kid', 1) for x in r['kids'])
        return head + kids
    raise ValueError(k)


def d_group(label, rows):
    return (f'<section class="set-group"><h2 class="set-label">{label}</h2><div class="set-card">'
            + ''.join(d_render(r) for r in rows) + '</div></section>')


def desktop(title, nav, secs):
    s, e = block(SHELL, 'class="set-page"')
    body = ('<div class="set-page" data-testid="settings-voice"><div class="set-head"><button type="button" class="set-back" '
            f'aria-label="Back">←</button><h1 class="display">{nav}</h1></div>'
            + ''.join(d_group(l, rows) for l, rows in secs) + '</div>')
    h = SHELL[:s] + body + SHELL[e:]
    # nav highlight: Voice calls / Dictation both live under the Voice group
    h = re.sub(r'<!--.*?-->', '', h, flags=re.S)
    h = re.sub(r'<script.*?</script>', '', h, flags=re.S)
    return page(title, h, 'real.css', 'proposal.css')


def page(title, body, *css):
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>{links}</head>'
            f'<body>{body}</body></html>')


# ---- phone skin ------------------------------------------------------------
BACK = ('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
        'stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>')
PCH = lambda d: (f'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
                 f'stroke-linecap="round" stroke-linejoin="round"><path d="{d}"/></svg>')
P_CHEV_R, P_CHEV_D = PCH('m9 18 6-6-6-6'), PCH('m6 9 6 6 6-6')


def p_pills(opts, on):
    return '<div class="p-pills">' + ''.join(f'<span{" class=\"on\"" if o == on else ""}>{o}</span>' for o in opts) + '</div>'


def p_chip(state):
    cls = 'vs-chip on' if state == 'Online' else ('vs-chip wait' if state.startswith('Waiting') else 'vs-chip')
    return f'<span class="{cls}">{state}</span>'


def p_render(r, kid=False):
    k = r['k']
    c = ' vs-kid' if kid else ''
    if k == 'pills': return f'<div class="p-row{c}"><div class="rt">{r["t"]}</div>{p_pills(r["opts"], r["on"])}</div>'
    if k == 'select':
        return f'<div class="p-row inline{c}"><div class="rt">{r["t"]}</div><span class="p-select">{r["v"]}{P_CHEV_D}</span></div>'
    if k == 'toggle': return f'<div class="p-row inline{c}"><div class="rt">{r["t"]}</div><span class="p-switch on"></span></div>'
    if k == 'value': return f'<div class="p-row inline{c}"><div class="rt">{r["t"]}</div><span class="vs-muted">{r["v"]}</span></div>'
    if k == 'btn':
        return f'<div class="p-row{c}"><span class="p-btn{" pri" if r["primary"] else ""}">{r["t"]}</span></div>'
    if k == 'input':
        return f'<div class="p-row{c}"><div class="rt">{r["t"]}</div><div class="p-input">{r["ph"]}</div></div>'
    if k == 'stepper':
        return (f'<div class="p-row inline{c}"><div class="rt">{r["t"]}</div><span class="vs-step"><span class="p-btn sm">−</span>'
                f'<span class="vs-val">{r["v"]}</span><span class="p-btn sm">+</span></span></div>')
    if k == 'device':
        return f'<div class="p-row inline{c}"><div class="rt">{r["t"]}</div>{p_chip(r["state"])}<span class="p-btn ghost sm">Revoke</span></div>'
    if k == 'person':
        return (f'<div class="p-row{c}"><div class="p-split"><div class="rt">{r["t"]}</div><span class="vs-muted">{r["samples"]} samples</span></div>'
                f'{p_pills(["Owner", "Household", "Guest"], r["access"])}</div>')
    if k == 'heard':
        return (f'<div class="p-row inline{c}"><div class="rt">{r["who"]}</div><span class="vs-muted">{r["when"]}</span>'
                f'<span class="vs-score{" ok" if r["matched"] else ""}">{r["score"]}</span></div>')
    if k == 'secret':
        return (f'<div class="p-row{c}"><div class="p-split"><div class="rt">{r["t"]}</div><span class="p-btn sm">Copy</span></div>'
                f'<div class="p-code">{r["v"]}</div></div>')
    if k == 'step':
        return f'<div class="p-row inline{c}"><div class="rt">{r["t"]}</div><span class="p-btn sm">Open</span></div>'
    if k == 'more':
        head = (f'<div class="p-row inline vs-more"><div class="rt">{r["t"]}</div><span class="vs-muted">{r["v"]}</span>'
                f'{P_CHEV_D if r["open"] else P_CHEV_R}</div>')
        return head + ''.join(p_render(x, True) for x in r['kids'])
    raise ValueError(k)


def phone(title, nav, secs):
    body = ''.join(f'<div class="p-label">{l}</div><div class="p-card">' + ''.join(p_render(r) for r in rows) + '</div>'
                   for l, rows in secs)
    inner = (f'<div class="p-set"><div class="p-set-head">{BACK}<h1>{nav}</h1></div>{body}</div>')
    return page(title, f'<div class="screen">{inner}</div>', 'phone.css', 'phone-extra.css')


def current(title, img, narrow):
    return page(title, f'<div class="cur{" narrow" if narrow else ""}"><img src="current/{img}" alt="{title}"></div>', 'cur.css')


screens = []
for key, label in ORDER:
    title, nav, secs = SCREENS[key]
    open(f'd-{key}.html', 'w').write(desktop(title, nav, secs))
    pt, pn, ps = SCREENS.get(key + '-phone', SCREENS[key])
    open(f'p-{key}.html', 'w').write(phone(pt, pn, ps))
    screens.append({'id': f'd-{key}', 'name': f'Desktop · {label}', 'path': f'd-{key}.html'})
    screens.append({'id': f'p-{key}', 'name': f'Phone · {label}', 'path': f'p-{key}.html'})
for img, label, narrow in [('web-voice.png', 'Now · Voice calls (web)', False), ('phone-voice.png', 'Now · Voice calls (phone)', True),
                           ('web-dictation.png', 'Now · Dictation (web)', False), ('phone-dictation.png', 'Now · Dictation (phone)', True),
                           ('web-add-result.png', 'Now · Add device result (web)', False)]:
    cid = 'now-' + img.split('.')[0]
    open(f'{cid}.html', 'w').write(current(label, img, narrow))
    screens.append({'id': cid, 'name': label, 'path': f'{cid}.html'})

json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
print('built', len(screens))
