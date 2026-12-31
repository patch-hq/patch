#!/usr/bin/env python3
"""Builds the connected-app Pad from the real captured Settings page (_src)."""
import json, pathlib, re
H = pathlib.Path(__file__).parent
read = lambda n: re.sub(r'<!--.*?-->', '', (H / f'_src/{n}.html').read_text(), flags=re.S)
AS_YOU = 'Can send messages as you'
STARTS = 'Can start chats on your computers'

def switch(label, on):
    return ('<div class="set-row"><div class="set-row-text"><span class="set-row-title">' + label + '</span></div>'
            '<div class="set-row-ctrl"><label class="toggle"><input role="switch" class="toggle-input" type="checkbox"'
            f' aria-label="{label}"{" checked" if on else ""}><span class="toggle-track" aria-hidden="true">'
            '<span class="toggle-knob"></span></span></label></div></div>')

def form(on):
    s = read('form')
    a = s.index('<div class="set-row"><div class="set-row-text"><span class="set-row-title">' + AS_YOU)
    b = s.index('<div class="set-inline"><button type="button" class="btn">Cancel')
    return s[:a] + switch(AS_YOU, on) + switch(STARTS, on) + s[b:]

def connected():
    s = read('connected')
    i = s.index('data-testid="app-a1"')
    return s[:i] + s[i:].replace('Sends messages as you', 'Sends messages as you · Starts chats', 1)

SCREENS = [('index', 'Connect an app', form(False)), ('form-on', 'Both switched on', form(True)),
           ('connected', 'App connected', connected())]
for sid, name, body in SCREENS:
    (H / f'{sid}.html').write_text(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<title>{name}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{body}</body></html>')
(H / 'pad.json').write_text(json.dumps({'screens': [{'id': i, 'name': n, 'path': f'{i}.html'} for i, n, _ in SCREENS]}, indent=1) + '\n')
