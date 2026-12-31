"""Build the preview-arrows Pad from the captured web chat (_src/chat.html). Run here: python3 build.py"""
import json, pathlib, re
H = pathlib.Path(__file__).parent
CHAT = re.sub(r'<script.*?</script>', '', (H / '_src/chat.html').read_text(), flags=re.S)
P = {'left': '<path d="m15 18-6-6 6-6"/>', 'right': '<path d="m9 18 6-6-6-6"/>', 'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
     'copy': '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
     'down': '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
     'out': '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
     'file': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>'}
def ic(n, s): return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{P[n]}</svg>'
pic = lambda f: f'<img class="lightbox-img fit" src="img/{f}" alt="">'
DOC = '<div class="lightbox-page"><h1>Kitchen quote</h1><p>Prepared for the ground floor kitchen, December 2026.</p><h2>Work included</h2><p>Remove the existing units and worktop. Fit eleven new units, an oak worktop and a ceramic sink. Move two sockets and add one.</p><h2>Timing</h2><p>Eight working days, starting on 18 January. The water is off for the first morning only.</p><h2>Price</h2><p>£6,840 including VAT, with a quarter due on booking.</p></div>'
PDF = f'<div class="lightbox-file">{ic("file", 56)}<button class="open">Open PDF</button></div>'
ERR = '<div class="lightbox-error">This file is no longer on the server.</div>'
def view(name, body, i, n, image, phone=False):
    second = f'<button class="lightbox-close lightbox-copy" aria-label="Copy image">{ic("copy", 20)}</button>' if image else (
        f'<button class="lightbox-close lightbox-copy" aria-label="Open in browser">{ic("out", 20)}</button>')
    if body in (PDF, ERR): second = ''
    down = '' if body == ERR else f'<button class="lightbox-close lightbox-download" aria-label="Download">{ic("down", 20)}</button>'
    nav = '' if n == 1 else (
        f'<button class="lightbox-nav prev" aria-label="Previous"{" disabled" if i == 1 else ""}>{ic("left", 24)}</button>'
        f'<button class="lightbox-nav next" aria-label="Next"{" disabled" if i == n else ""}>{ic("right", 24)}</button>'
        f'<span class="lightbox-pos">{i} of {n}</span>')
    return (f'<div class="lightbox-backdrop{" no-open" if body == PDF else ""}"><div class="lightbox-name"><span>{name}</span></div>'
            f'<button class="lightbox-close" aria-label="Close">{ic("x", 22)}</button>{second}'
            f'{down}{nav}{body}</div>')
S = [('index', 'Desktop: picture, 2 of 5', ('machines.png', pic('machines-light.webp'), 2, 5, True)),
     ('desktop-document', 'Desktop: next is a document, 3 of 5', ('kitchen-quote.docx', DOC, 3, 5, False)),
     ('desktop-pdf', 'Desktop: a PDF, 4 of 5', ('floor-plan.pdf', PDF, 4, 5, False)),
     ('desktop-last', 'Desktop: last one, right arrow off', ('threads.png', pic('threads-light.webp'), 5, 5, True)),
     ('desktop-single', 'Desktop: only one in the chat, no arrows', ('machines.png', pic('machines-light.webp'), 1, 1, True)),
     ('desktop-missing', 'Desktop: a file that cannot load', ('old-draft.docx', ERR, 3, 5, False)),
     ('phone-picture', 'Phone: picture, arrows or swipe', ('status.png', pic('status-phone-light.webp'), 2, 5, True)),
     ('phone-document', 'Phone: document', ('kitchen-quote.docx', DOC, 3, 5, False)),
     ('phone-first', 'Phone: first one, left arrow off', ('machines.png', pic('machines-light.webp'), 1, 5, True))]
for sid, title, v in S:
    cls = 'phone' if sid.startswith('phone') else ''
    (H / f'{sid}.html').write_text(f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body class="{cls}">{CHAT}{view(*v)}</body></html>')
(H / 'pad.json').write_text(json.dumps({'screens': [{'id': s, 'name': t, 'path': f'{s}.html'} for s, t, _ in S]}, indent=1) + '\n')
