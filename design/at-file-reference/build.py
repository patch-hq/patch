#!/usr/bin/env python3
"""Builds the '@ a file' Pad. Desktop screens are the captured chat (_src, from capture.mjs) with the
menu, draft and message swapped; phone screens use the phone kit. Run here: python3 build.py"""
import html, json, pathlib, re

HERE = pathlib.Path(__file__).parent
strip = lambda s: re.sub(r'<script[\s\S]*?</script>', '', s)
MENU, CHIP = (strip((HERE / '_src' / f'{n}.html').read_text()) for n in ('menu', 'chip'))

P = {
    'file': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    'dir': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    'back': '<path d="m15 18-6-6 6-6"/>', 'search': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    'more': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    'plus': '<path d="M5 12h14"/><path d="M12 5v14"/>', 'up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    'mic': '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
    'shield': '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    'gauge': '<path d="M15.6 2.7a10 10 0 1 0 5.7 5.7"/><circle cx="12" cy="12" r="2"/><path d="M13.4 10.6 19 5"/>',
    'user': '<path d="M18 20a6 6 0 0 0-12 0"/><circle cx="12" cy="10" r="4"/><circle cx="12" cy="12" r="10"/>',
}
def ic(n, s=16):
    return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{P[n]}</svg>'

RECENT = [('file', 'Header.tsx', 'src/components'), ('file', 'plants.json', 'data'), ('file', 'README.md', ''), ('file', 'theme.css', 'src/styles')]
FOUND = [('file', 'Header.tsx', 'src/components'), ('file', 'Header.test.tsx', 'src/components/__tests__'), ('dir', 'headers', 'src/assets'), ('file', 'page-header-with-seasonal-planting-calendar.md', 'docs/design')]
PATH, NAME, QUERY = '@src/components/Header.tsx', 'Header.tsx', 'head'
NONE, OFFLINE = 'No matching file', 'studio-mac is offline'

def marked(name, q):
    i = name.lower().find(q) if q else -1
    return html.escape(name) if i < 0 else f'{name[:i]}<b>{name[i:i+len(q)]}</b>{name[i+len(q):]}'

def d_rows(rows, q=''):
    return ''.join(f'<button type="button" role="option" class="composer-file-row{" active" if i == 0 else ""}">{ic(k)}<span class="nm">{marked(n, q)}</span><span class="dir">{d}</span></button>' for i, (k, n, d) in enumerate(rows))

def desktop(name, title, body):
    body = body.replace('skill-call-fixture', 'Seasonal planner').replace('Used the plant skill', 'Edited calendar.tsx').replace('>Skills<', '>Files<')
    body = body.replace('style="height: 46px; overflow-y: hidden;"', '')
    (HERE / name).write_text(f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{body}</body></html>')

def once(pattern, repl, s):
    out, n = re.subn(pattern, lambda _m: repl, s, count=1)
    assert n == 1, pattern
    return out

def d_menu(name, title, draft, inner):
    s = once(r'(?<=role="listbox">)<button[\s\S]*?</button>(?=</div></div>)', inner, MENU)
    desktop(name, title, once(r'(?<=overflow-y: hidden;">)</textarea>', f'{draft}</textarea>', s))

def d_mirror(spans, s):
    return once(r'<span>Tidy up </span>[\s\S]*?<span> then stop</span>', spans, s)

chip = lambda t: f'<span class="composer-chip">{t}</span>'
d_menu('index.html', 'Type @', 'Make the logo bigger in @', d_rows(RECENT))
d_menu('d-search.html', 'Searching', f'Make the logo bigger in @{QUERY}', d_rows(FOUND, QUERY))
d_menu('d-none.html', 'No match', 'Make the logo bigger in @hedr', f'<p class="composer-skill-empty">{NONE}</p>')
d_menu('d-offline.html', 'Computer offline', f'Make the logo bigger in @{QUERY}', f'<p class="composer-skill-error">{OFFLINE}</p>')
desktop('d-picked.html', 'Picked', once(r'(?<=data-chips="true">)</textarea>', f'Make the logo bigger in {PATH} and tidy the spacing</textarea>', d_mirror(f'<span>Make the logo bigger in </span>{chip(PATH)}<span> and tidy the spacing</span>', CHIP)))

SENT = (f'<div class="msg msg-user"><div class="content"><p>Make the logo bigger in <button type="button" class="msg-skill-chip" title="src/components/Header.tsx">{ic("file", 15)}{NAME}</button> and tidy the spacing</p></div></div>')
s = d_mirror('', CHIP).replace(' data-chips="true"', '')
desktop('d-sent.html', 'Sent', once(r'(?=<div class="tool-call tool-call-skill")', SENT, s).replace('Used the plant skill', 'Edited Header.tsx'))

def phone(name, title, field, menu='', stream=''):
    top = f'<div class="p-head"><button class="back">{ic("back", 22)}</button><div class="titles"><div class="folder">garden-app · studio-mac</div><div class="title">Seasonal planner</div></div><button class="ic">{ic("search", 20)}</button><button class="ic">{ic("more", 20)}</button></div>'
    comp = f'<div class="p-comp">{menu}<div class="p-input">{ic("plus", 20)}{field}{ic("mic", 20)}</div><div class="p-tools">{ic("shield", 20)}<span class="p-model">Opus 5.6</span>{ic("gauge", 20)}{ic("user", 20)}<span class="p-send">{ic("up", 18)}</span></div></div>'
    (HERE / name).write_text(f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css"></head><body><div class="screen">{top}<div class="p-stream"><div class="spacer"></div><div class="p-agent"><p>The planting calendar now shows this month first.</p></div>{stream}</div>{comp}</div></body></html>')

def p_menu(rows, q=''):
    return '<div class="f-menu">' + ''.join(f'<div class="f-row">{ic(k, 20)}<div class="tx"><div class="nm">{marked(n, q)}</div>{f"""<div class="dir">{d}</div>""" if d else ""}</div></div>' for k, n, d in rows) + '</div>'

typed = lambda t: f'<span class="txt">{t}<span class="caret"></span></span>'
phone('p-recent.html', 'Phone: type @', typed('Make the logo bigger in @'), p_menu(RECENT))
phone('p-search.html', 'Phone: searching', typed(f'Make the logo bigger in @{QUERY}'), p_menu(FOUND, QUERY))
phone('p-none.html', 'Phone: no match', typed('Make the logo bigger in @hedr'), f'<div class="f-menu"><div class="f-note">{NONE}</div></div>')
phone('p-offline.html', 'Phone: computer offline', typed(f'Make the logo bigger in @{QUERY}'), f'<div class="f-menu"><div class="f-note bad">{OFFLINE}</div></div>')
phone('p-picked.html', 'Phone: picked', typed(f'Make the logo bigger in <span class="f-chip">{PATH}</span> and tidy the spacing'))
phone('p-sent.html', 'Phone: sent', '<span class="ph">Message</span>', stream=f'<div class="p-user"><div class="b">Make the logo bigger in <span class="f-pill">{ic("file", 15)}{NAME}</span> and tidy the spacing</div></div>')

names = ['index', 'd-search', 'd-picked', 'd-sent', 'd-none', 'd-offline', 'p-recent', 'p-search', 'p-picked', 'p-sent', 'p-none', 'p-offline']
title = lambda n: re.search(r'<title>(.*?)</title>', (HERE / f'{n}.html').read_text())[1]
(HERE / 'pad.json').write_text(json.dumps({'screens': [{'id': n, 'name': title(n), 'path': f'{n}.html'} for n in names]}, indent=1) + '\n')
