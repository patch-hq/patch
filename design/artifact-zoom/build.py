import html, pathlib, re
here = pathlib.Path(__file__).parent
src = (here / '_src/artifact.html').read_text()
src = re.sub(r'<script.*?</script>', '', src, flags=re.S)
page = html.escape((here / '_src/page.html').read_text(), quote=True)
def icon(extra): return f'<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" x2="16.65" y1="21" y2="16.65"/>{extra}<line x1="8" x2="14" y1="11" y2="11"/></svg>'
def btn(name, i): return f'<button type="button" class="icon-btn artifact-pane-btn" aria-label="{name}" title="{name}">{i}</button>'
controls = ('<div class="artifact-zoom">' + btn('Zoom out', icon('')) +
  '<button type="button" class="artifact-zoom-level" aria-label="Reset zoom" title="Reset zoom"></button>' +
  btn('Zoom in', icon('<line x1="11" x2="11" y1="8" y2="14"/>')) + '</div>')
address_end = re.search(r'data-testid="artifact-pane-address".*?</div>', src, re.S).end()
body = src[:address_end] + controls + src[address_end:]
body, n = re.subn(r'<iframe[^>]*data-testid="artifact-pane-frame"[^>]*></iframe>',
  lambda m: f'<div class="artifact-zoom-stage"><iframe class="artifact-pane-frame" sandbox="allow-scripts" srcdoc="{page}"></iframe></div>', body)
assert n == 1, n
for name, zoom in (('index', 1), ('zoomed-in', 2), ('zoomed-out', 0.67)):
    (here / f'{name}.html').write_text(f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body data-zoom="{zoom}">{body}<script src="zoom.js"></script></body></html>')
