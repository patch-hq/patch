import re, pathlib
here = pathlib.Path(__file__).parent
src = (here / '_src/artifact.html').read_text()
src = re.sub(r'<div class="error-toasts".*?</section>|<div class="error-toasts".*$', '', src, flags=re.S) if False else src
LINK = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>'
PAGE = "<body style='font:15px system-ui;margin:24px;color:#222'><h2>Bus times</h2><p>36 to Temple Meads: 4, 12, 19 min</p><p>2 to Centre: 7, 22 min</p></body>"
def toggle(on): return f'<label class="toggle"><input type="checkbox" class="toggle-input" {"checked" if on else ""}><span class="toggle-track" aria-hidden="true"><span class="toggle-knob"></span></span><span>Anyone with the link</span></label>'
def screen(name, shared, pop, copied=False):
    btn = f'<button type="button" class="artifact-pane-btn artifact-share-btn{" shared" if shared else ""}" aria-label="Share" title="Share">{LINK}</button>'
    body = src.replace('<button type="button" class="artifact-pane-btn" aria-label="Open in new window"', btn + '<button type="button" class="artifact-pane-btn" aria-label="Open in new window"', 1)
    if pop:
        inner = '<h3>Share</h3>' + toggle(shared)
        if shared:
            inner += f'<div class="artifact-share-link"><input readonly value="https://patch.example.com/api/chats/c_81f2/artifact/9a3e?share=4b1c…"><button>{"Copied" if copied else "Copy"}</button></div>'
        body = body.replace('</div><iframe class="artifact-pane-frame"', f'<div class="artifact-share-pop">{inner}</div></div><iframe class="artifact-pane-frame"', 1)
    body = re.sub(r'<iframe class="artifact-pane-frame"[^>]*>', '<iframe class="artifact-pane-frame" srcdoc="' + PAGE.replace('"','&quot;') + '">', body)
    html = f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{body}</body></html>'
    (here / f'{name}.html').write_text(html)
screen('1-private', False, False)
screen('2-share-open', False, True)
screen('3-shared', True, True)
screen('4-copied', True, True, copied=True)
screen('5-shared-closed', True, False)
