import json, re, pathlib
here = pathlib.Path(__file__).parent
src = (here/'_src/chat.html').read_text()
src = re.sub(r'<script.*?</script>', '', src, flags=re.S)
i = src.index('<div class="modal-overlay" data-testid="feature-setup-overlay">')
j = src.index('Download</button></div></div></div>', i) + len('Download</button></div></div></div>')
KV = ['Heart (American F)','Bella (American F)','Sky (American F)','Sarah (American F)','Nicole (American F)','Adam (American M)','Michael (American M)','Emma (British F)','Isabella (British F)','George (British M)','Lewis (British M)']
KH = 'Free and private. Speech is made on work mac, where this chat runs. Downloads the Kokoro voice model once (340 MB), with 11 voices.'
def online(n, voices): return (n, 'Ready. Online, billed to your %s key.' % n, voices, None)
def locked(n): return (n, 'Online. Needs %s %s API key.' % ('an' if n[0] in 'AEIOU' else 'a', n), [], n + ' API key')
KOK = ('Kokoro', KH, KV, None)
keys = [KOK, online('ElevenLabs',['George','Sarah','Alice','Daniel']), online('OpenAI',['marin','cedar','coral']), online('Gemini',['Fenrir','Kore','Puck']), online('Deepgram',['Thalia','Draco']), online('DeepInfra',['Heart (American F)']), locked('Cartesia'), locked('Google Cloud')]
none = [KOK] + [locked(n) for n in ['ElevenLabs','OpenAI','Gemini','Deepgram','DeepInfra','Cartesia','Google Cloud']]
TITLE, INTRO = 'Choose a voice', 'Reads messages, spoken alerts and chat calls. Change it any time in Settings → Voice.'
def sel(v, cls): return f'<select class="{cls}" aria-label="Voice">' + ''.join(f'<option{" selected" if x.startswith("Emma") else ""}>{x}</option>' for x in v) + '</select>'
def web(opts, on):
    rows = ''
    for n, h, v, k in opts:
        c = n == on
        extra = '' if not c else (f'<input type="password" class="fs-key" placeholder="{k}">' if k else sel(v, 'fs-voice'))
        rows += f'<label class="fs-choice{" checked" if c else ""}"><input type="radio" name="v"{" checked" if c else ""}><span><span class="fs-choice-title">{n}</span><span class="fs-hint">{h}</span>{extra}</span></label>'
    cta = 'Download and read' if on == 'Kokoro' else 'Read aloud'
    m = f'<div class="modal-overlay"><div class="modal-backdrop"></div><div class="fs-modal" role="dialog" aria-label="{TITLE}"><h2>{TITLE}</h2><p class="fs-intro">{INTRO}</p><div class="fs-choices">{rows}</div><div class="fs-footer"><button type="button" class="fs-later">Cancel</button><button type="button" class="welcome-primary">{cta}</button></div></div></div>'
    body = (src[:i] + m + src[j:]).replace('dev-host', 'work mac')
    return f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{TITLE}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{body}</body></html>'
def phone(opts, on):
    rows = ''
    for n, h, v, k in opts:
        c = n == on
        rows += f'<label class="opt{" on" if c else ""}"><input type="radio" name="v"{" checked" if c else ""}><span><b>{n}</b><small>{h}</small>{sel(v, "") if c else ""}</span></label>'
    cta = 'Download and read' if on == 'Kokoro' else 'Read aloud'
    chat = '<div class="screen"><div class="p-head"><span class="back"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m15 18-6-6 6-6"/></svg></span><div class="titles"><div class="folder">portfolio · work mac</div><div class="title">Workshop plugs</div></div></div><div class="p-stream"><div class="p-user"><div class="b">When should I use the 30 mil plugs?</div></div><div class="p-agent"><p>Use them where the fixing carries weight, such as shelves and wall cabinets.</p></div></div></div>'
    return f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{TITLE}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css"></head><body>{chat}<div class="scrim"><div class="sheet"><h2>{TITLE}</h2><p class="intro">{INTRO}</p><div class="opts">{rows}</div><button class="go">{cta}</button></div></div></body></html>'
S = [('index','Desktop: free voice picked',web(keys,'Kokoro')),('online','Desktop: online voice picked',web(keys,'ElevenLabs')),('no-keys','Desktop: new user, no keys',web(none,'ElevenLabs')),('phone','Phone: free voice picked',phone(keys,'Kokoro')),('phone-online','Phone: online voice picked',phone(keys,'ElevenLabs'))]
for id, _, h in S: (here/f'{id}.html').write_text(h)
(here/'pad.json').write_text(json.dumps({'screens':[{'id':a,'name':b,'path':a+'.html'} for a,b,_ in S]}, indent=2))
