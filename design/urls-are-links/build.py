# Builds the Pad's screens from the captured app markup (../_kit). Run: python3 build.py <captured body.html>
import re, sys, shutil
body = re.sub(r'<script.*?</script>', '', open(sys.argv[1]).read(), flags=re.S)
def icon(cls=''):
    return f'<svg{cls} xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>'
def once(pattern, new, s):
    s, n = re.subn(pattern, new, s, flags=re.S)
    assert n == 1, (pattern, n)
    return s
S, OLD, REL = 'https://staging.example.com/orders', 'https://example.com/orders-old', 'https://example.com/releases/42'
a = lambda u: f'<a class="url" href="{u}">{u}</a>'
body = once(rf'<code class="md-inline-code">{OLD}</code>',
            f'<a href="{OLD}"><code class="md-inline-code">{OLD}</code></a><a class="md-link-external" href="{OLD}">{icon()}</a>', body)
body = once(r'(<div class="md-code"><pre.*?</pre>)', lambda m: m[1].replace(S, a(S)), body)
body = once(rf'(<dd class="tool-field-value">){S}', lambda m: m[1] + a(S), body)
body = once(rf'(<span class="tool-field-scalar">[^<]*?){REL}', lambda m: m[1] + a(REL), body)
page = lambda title, css, b: f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="{css}"><link rel="stylesheet" href="proposal.css"></head><body>{b}</body></html>'
open('index.html', 'w').write(page('Desktop', 'real.css', body))

shutil.copy('../_kit/phone/phone.css', 'phone.css')
l = lambda u, t=None: f'<a>{t or u}{icon(chr(32)+"class=xl")}</a>'
u = lambda x: f'<a>{x}</a>'
svg = lambda d, s=24: f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{d}</svg>'
head = f'<div class="p-head"><span class="back">{svg("<path d=%sm15 18-6-6 6-6%s/>" % (chr(34), chr(34)))}</span><div class="titles"><div class="folder">shop · server</div><div class="title">New orders page</div></div></div>'
tool = lambda detail: f'<div class="tool"><div class="row"><span class="ok">{svg("<path d=%sM20 6 9 17l-5-5%s/>" % (chr(34), chr(34)), 16)}</span><div><div>Fetched {S}</div><div class="src">Web</div></div></div>{detail}</div>'
user = f'<div class="p-user"><div class="b">is {l(S)} the new page?</div></div>'
reply = f'<div class="p-agent"><p>Yes. The new page is {l(S)} and the old one is still at {l(OLD, f"<code>{OLD}</code>")}.</p><p>To check it yourself:</p><pre>curl -I {u(S)}</pre></div>'
detail = f'<pre class="detail">{{\n  "url": "{u(S)}",\n  "prompt": "Is the new header live?"\n}}</pre><pre class="detail res">"The new header is live. Release notes: {u(REL)}"</pre>'
comp = '<div class="p-comp"><div class="p-input"><span class="ph">Message</span></div></div>'
screen = lambda *b: f'<div class="screen">{head}<div class="p-stream"><div class="spacer"></div>{"".join(b)}</div>{comp}</div>'
open('phone.html', 'w').write(page('Phone', 'phone.css', screen(user, tool(''), reply)))
open('phone-tool.html', 'w').write(page('Phone, tool details open', 'phone.css', screen(user, tool(detail))))
