# Thinking model, cleaned up: one dropdown, grouped by provider, every model.
# Desktop from Patch's real markup (real.css + shell); phone from the app's look (phone.css).
# Run: python3 build.py
import json, re

SHELL = open('_src/shell.html').read()

def block(html, marker):
    i = html.index(marker); s = html.rindex('<', 0, i); depth = 0
    for m in re.finditer(r'<(/?)div\b[^>]*>', html[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0: return s, s + m.end()

def page(title, body, *css):
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{title}</title>{links}</head><body>{body}</body></html>')

CHEV = ('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
        'stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>')
TICK = ('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" '
        'stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>')

# Every model each provider lists; the recommended ones first. A provider whose list
# could not be read, or that has no key, is one line with what to do.
GROUPS = [
    ('Claude subscription', 'slower to start', ['Claude Haiku 5.5', 'Claude Sonnet 5.5', 'Claude Opus 5.5', 'Claude Fable 5.2'], None),
    ('Anthropic', None, ['Claude Haiku 5.5', 'Claude Sonnet 5.5', 'Claude Opus 5.5', 'Claude Fable 5.2', 'Claude Haiku 4.5', 'Claude Sonnet 4.5'], None),
    ('OpenAI', None, ['GPT-6 Luna', 'GPT-5.4 Mini', 'GPT-5.4 Nano', 'GPT-6', 'GPT-5.4', 'GPT-5.2', 'GPT-5 Mini', 'GPT-4.1', 'GPT-4.1 Mini', 'GPT-4o', '+ 19 more'], None),
    ('Gemini', None, ['Gemini 3.5 Flash-Lite', 'Gemini 3.5 Flash', 'Gemini 3.5 Pro', 'Gemini 3 Flash', '+ 9 more'], None),
    ('Groq', None, ['GPT-OSS 20B', 'GPT-OSS 120B', 'Llama 4 Scout', 'Qwen 3 32B'], None),
]
CHOSEN = ('Claude subscription', 'Claude Sonnet 5.5')
WORKSPACE = 'Choose a workspace for your Anthropic key'

def chosen_label(): return f'{CHOSEN[1]} <span class="tm-dim">· {CHOSEN[0]}</span>'

def d_list():
    out = ['<div class="tm-panel" role="listbox"><div class="tm-search"><input type="text" placeholder="Search models" aria-label="Search models"></div><div class="tm-scroll">']
    for name, note, models, _ in GROUPS:
        out.append(f'<div class="tm-group">{name}{f" <span class=\"tm-dim\">· {note}</span>" if note else ""}</div>')
        for m in models:
            if m.startswith('+'):
                out.append(f'<div class="tm-opt tm-dim">{m}</div>'); continue
            on = (name, m) == CHOSEN
            out.append(f'<div class="tm-opt{" on" if on else ""}">{m}{TICK if on else ""}</div>')
    out.append('</div></div>')
    return ''.join(out)

def d_rows(open_):
    row = lambda t, ctrl, extra='': (f'<div class="set-row{extra}"><div class="set-row-text"><span class="set-row-title">{t}</span></div>'
                                     f'<div class="set-row-ctrl">{ctrl}</div></div>')
    pills = lambda opts, on: '<div class="set-pills">' + ''.join(
        f'<button type="button"{" class=\"on\"" if o == on else ""}>{o}</button>' for o in opts) + '</div>'
    sel = f'<button type="button" class="tm-select">{chosen_label()}{CHEV}</button>'
    tm = (f'<div class="set-row tm-row"><div class="set-row-text"><span class="set-row-title">Thinking model</span></div>'
          f'<div class="set-row-ctrl tm-ctrl">{sel}{d_list() if open_ else ""}</div></div>')
    return ''.join([
        row('Call with', pills(["Chat's agent", 'Voice agent'], 'Voice agent')),
        row('Voice agent', pills(['Local', 'Gemini', 'OpenAI', 'ElevenLabs'], 'Local')),
        row('Speech to text', '<select><option>Groq Whisper</option></select>'),
        tm,
        row('Text to speech', '<select><option>ElevenLabs</option></select>'),
        row('Model', '<select><option>Eleven Flash v2.5</option></select>'),
        row('Voice', '<select><option>Sarah - Mature, Reassuring, Confident</option></select>'),
    ])

def desktop(title, open_):
    s, e = block(SHELL, 'class="set-page"')
    body = ('<div class="set-page"><div class="set-head"><button type="button" class="set-back">←</button>'
            '<h1 class="display">Voice calls</h1></div><section class="set-group"><h2 class="set-label">Calls</h2>'
            f'<div class="set-card">{d_rows(open_)}</div></section></div>')
    h = SHELL[:s] + body + SHELL[e:]
    h = re.sub(r'<!--.*?-->', '', h, flags=re.S); h = re.sub(r'<script.*?</script>', '', h, flags=re.S)
    return page(title, h, 'real.css', 'proposal.css', 'tm.css')

def p_rows():
    r = lambda t, v: f'<div class="p-row inline"><div class="rt">{t}</div><span class="p-select">{v}{CHEV}</span></div>'
    return ''.join([
        r('Call with', 'Voice agent'), r('Voice agent', 'Local'), r('Speech to text', 'Groq Whisper'),
        r('Thinking model', CHOSEN[1]),
        r('Text to speech', 'ElevenLabs'), r('Model', 'Eleven Flash v2.5'), r('Voice', 'Sarah'),
    ])

def p_sheet():
    out = ['<div class="tm-scrim"></div><div class="tm-sheet"><div class="tm-sheet-h">Thinking model</div>'
           '<div class="tm-search"><input type="text" placeholder="Search models"></div><div class="tm-scroll">']
    for name, note, models, _ in GROUPS:
        out.append(f'<div class="tm-group">{name}{f" <span class=\"tm-dim\">· {note}</span>" if note else ""}</div>')
        for m in models:
            if m.startswith('+'): out.append(f'<div class="tm-opt tm-dim">{m}</div>'); continue
            on = (name, m) == CHOSEN
            out.append(f'<div class="tm-opt{" on" if on else ""}">{m}{TICK if on else ""}</div>')
    out.append('</div></div>')
    return ''.join(out)

BACK = ('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
        'stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>')

def phone(title, open_):
    inner = (f'<div class="p-set"><div class="p-set-head">{BACK}<h1>Voice calls</h1></div>'
             f'<div class="p-label">Calls</div><div class="p-card">{p_rows()}</div></div>')
    return page(title, f'<div class="screen">{inner}{p_sheet() if open_ else ""}</div>', 'phone.css', 'phone-extra.css', 'tm.css')

screens = []
for key, label, fn, arg in [('d-closed', 'Desktop · Thinking model', desktop, False),
                            ('d-open', 'Desktop · Thinking model, list open', desktop, True),
                            ('p-closed', 'Phone · Thinking model', phone, False),
                            ('p-open', 'Phone · Thinking model, list open', phone, True)]:
    open(f'{key}.html', 'w').write(fn(label, arg))
    screens.append({'id': key, 'name': label, 'path': f'{key}.html'})
open('index.html', 'w').write(open('d-closed.html').read())
json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
