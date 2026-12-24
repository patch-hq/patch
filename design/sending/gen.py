import os,re
D=os.path.dirname(os.path.abspath(__file__))
src=open(os.path.join(D,'icons.txt')).read(); P=dict(re.findall(r"'(\w+)':'(<[^']+)'",src))
P.update(copy='<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',retry='<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',pencil='<path d="M21.17 6.81a1 1 0 0 0-3.98-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/>',fork='<circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/>',sel='<path d="M5 3a2 2 0 0 0-2 2"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M21 19a2 2 0 0 1-2 2"/><path d="M5 21a2 2 0 0 1-2-2"/><path d="M9 3h1M9 21h1M14 3h1M14 21h1M3 9v1M21 9v1M3 14v1M21 14v1M7 8h8M7 12h10M7 16h6"/>')
def ic(n,s=20): return f'<svg viewBox="0 0 24 24" width="{s}" height="{s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{P[n]}</svg>'
CSS='''<style>.screen{position:relative}
.p-user.pale .b{opacity:.62}
.dl{align-self:flex-end;display:flex;align-items:center;gap:14px;font-size:14px;color:var(--ink3);margin-top:-8px}
.dl .s{display:inline-flex;align-items:center;gap:5px}.dl b{font-weight:600;color:var(--ink)}.dl.bad{color:var(--red)}.dl.bad b{color:var(--red)}
.pic{width:190px;height:130px;border-radius:10px;background:linear-gradient(160deg,#8fa07a,#c9b48a 60%,#7b6a4f);display:block}
.line{display:flex;padding:7px 16px;font-size:14px;color:var(--ink3);border-top:1px solid var(--line-soft)}.line .n{margin-left:auto}
.sheet{position:absolute;left:0;right:0;bottom:0;z-index:5;background:var(--bg-elevated);border-radius:16px 16px 0 0;padding:8px 0 20px}
.sheet .grab{width:36px;height:4px;border-radius:2px;background:var(--divider);margin:4px auto 8px}
.sheet .r{display:flex;align-items:center;gap:14px;min-height:48px;padding:0 20px;font-size:16px}.sheet .r svg{color:var(--ink3)}
.slow{display:flex;flex-direction:column;align-items:center;gap:10px;margin:auto;color:var(--ink3);font-size:15px}.slow b{color:var(--ink);font-weight:600}
.p-stream:has(.slow) .spacer{display:none}
.q{border:1px solid var(--divider);border-radius:14px;background:var(--paper-raised);padding:14px}.q .o{border:1px solid var(--divider);border-radius:10px;padding:10px 12px;margin-top:8px;font-size:15px;color:var(--ink3)}.q .o.on{border-color:var(--leaf);background:var(--accent-tint);color:var(--ink)}
.q .dl{justify-content:flex-end;margin-top:10px}</style>'''
HEAD=f'<div class="p-head"><button class="back">{ic("back",22)}</button><div class="titles"><div class="folder">portfolio · Mac</div><div class="title">Christmas shopping</div></div><button class="ic">{ic("search")}</button><button class="ic">{ic("more")}</button></div>'
COMP=f'<div class="p-comp"><div class="p-input">{ic("plus")}<span class="ph">Message</span>{ic("mic")}</div><div class="p-tools"><span style="color:var(--red)">{ic("shield")}</span><span class="p-model">Opus 5.6</span>{ic("gauge")}{ic("user")}<span class="p-send">{ic("up",18)}</span></div></div>'
AG='<div class="p-agent"><p>Three gift shops are open near Great Torrington tomorrow. The farm shop is the closest and has the widest choice.</p></div>'
def u(t,pale=False): return f'<div class="p-user{" pale" if pale else ""}"><div class="b">{t}</div></div>'
def dl(t,*acts,bad=False,clock=False): return f'<div class="dl{" bad" if bad else ""}"><span class="s">{ic("clock",14) if clock else ""}{t}</span>'+''.join(f'<b>{a}</b>' for a in acts)+'</div>'
def page(name,title,stream,line='',over=''):
    ln=f'<div class="line"><span>{line[0]}</span><span class="n">{line[1]}</span></div>' if line else ''
    open(os.path.join(D,name),'w').write(f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="phone.css">{CSS}</head><body><div class="screen">{HEAD}<div class="p-stream"><div class="spacer"></div>{stream}</div>{ln}{COMP}{over}</div></body></html>')
M='Martin likes chutney'; N='And something for Jane'
page('index.html','Slow connection',AG+u(M)+u(N,1)+dl('Sending…','Retry'))
page('waiting.html','Connection lost',AG+u(M,1)+dl('Sends when you’re back online','Retry',clock=1)+u(N,1)+dl('Sends when you’re back online','Retry',clock=1),('Can’t reach Patch','2 waiting to send'))
page('upload.html','Photo on a slow connection',AG+u('<span class="pic"></span>',1)+dl('Uploading 40%','Retry'))
page('not-sent.html','Not sent',AG+u(M,1)+dl('Not sent: Folder not found','Send again','Discard',bad=1))
page('answer.html','Answer on a slow connection',AG+'<div class="q">Which shop should I plan for?<div class="o on">Farm shop</div><div class="o">Craft market</div>'+dl('Sending…','Retry')+'</div>')
page('voice.html','Voice note on a slow connection',AG+u(f'<span style="display:flex;align-items:center;gap:8px">{ic("mic",16)}Voice note 0:42</span>',1)+dl('Sending…','Retry'))
page('loading.html','A chat that is slow to load','<div class="slow">Still loading<b>Retry</b></div>')
menu='<div class="p-scrim"></div><div class="sheet"><div class="grab"></div>'+''.join(f'<div class="r">{ic(i)}{t}</div>' for i,t in [('copy','Copy text'),('sel','Select text'),('pencil','Edit'),('retry','Retry'),('fork','Open side thread')])+'</div>'
page('menu.html','Long-press a sent message',AG+u(M),over=menu)
page('before.html','Before (today)',AG+u(M)+'<div class="p-user" ><div class="b" style="opacity:.72">'+N+'</div></div>')
