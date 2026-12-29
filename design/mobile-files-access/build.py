# Mobile Files: getting in, finding a file, keeping your place; and the chat top bar.
# Values are apps/mobile's theme tokens. Run from this folder: python3 build.py
import json, re, pathlib, shutil
FONTS = pathlib.Path('../../apps/mobile/node_modules/@expo-google-fonts')
for d in ('fonts', 'reference'): pathlib.Path(d).mkdir(exist_ok=True)
for f in ('inter/Inter_400Regular','inter/Inter_500Medium','inter/Inter_600SemiBold','fraunces/Fraunces_500Medium','jetbrains-mono/JetBrainsMono_400Regular'): shutil.copy(FONTS/f'{f}.ttf','fonts/')
for f in ('1a-files-top','1e-src','1f-stops-changed','3a-chat-in-project'): shutil.copy(f'../files-refactor/built/phone/{f}.png','reference/')
P = {
 'file':'<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/>',
 'folder':'<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
 'right':'<path d="m9 18 6-6-6-6"/>','down':'<path d="m6 9 6 6 6-6"/>','left':'<path d="m15 18-6-6 6-6"/>',
 'search':'<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>','x':'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
 'plus':'<path d="M5 12h14"/><path d="M12 5v14"/>','dots':'<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
 'server':'<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
 'chat':'<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>','clock':'<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
 'gear':'<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
 'phone':'<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
 'mic':'<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
 'tools':'<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
 'target':'<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/>','ear':'<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/>',
 'moon':'<path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="10"/>','box':'<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
 'send':'<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>'}
def ic(n, s=20, w=2): return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round">{P[n]}</svg>'
def btn(n, s=20): return f'<button class="hb">{ic(n,s)}</button>'
def head(title, line, acts, serif=True):
    return f'<header class="hd"><button class="hb back">{ic("left",22)}</button><div class="tt">{line[0]}<div class="t{"" if serif else " f"}">{title}</div>{line[1]}</div>{acts}</header>'
def row(icon, name, sub='', r='', live=False, mark=''):
    n = name if not mark else re.sub(re.escape(mark), f'<b>{mark}</b>', name, count=1)
    return f'<div class="row{" two" if sub else ""}">{ic(icon)}<div class="nm"><div class="n">{n}{"<i class=live></i>" if live else ""}</div>{f"<div class=s>{sub}</div>" if sub else ""}</div>{f"<span class=r>{r}</span>" if r else ""}</div>'
def sec(t, rows, a=''): return f'<section><h2>{t}{a}</h2><div class="card">{"".join(rows)}</div></section>'
def tabs(on='Files'):
    t=lambda n,l:f'<span class="{"on" if l==on else ""}">{ic(n,24)}<em>{l}</em></span>'
    return f'<nav>{t("chat","Chats")}{t("clock","Jobs")}<span class="new">{ic("plus",28)}</span>{t("folder","Files")}{t("gear","Settings")}</nav>'
def comp(model='Opus 5.6'): return f'<div class="comp"><div class="in">{ic("plus",22)}<span>Message</span>{ic("mic",22)}</div><div class="set">{ic("target",19)}<span>{model}</span><button class="snd">{ic("send",18)}</button></div></div>'
def menu(groups):
    o=''
    for i,(h,items) in enumerate(groups):
        o+=('<hr>' if i else '')+(f'<h3>{h}</h3>' if h else '')+''.join(f'<div class="mi">{ic(n,18)}{l}</div>' for n,l in items)
    return f'<div class="scrim"></div><div class="menu">{o}</div>'
def search(ph, q='', x=''): return f'<label class="q">{ic("search",18)}<span class="{"typed" if q else ""}">{q or ph}</span>{x}</label>'
def page(name, body): pathlib.Path(name+'.html').write_text(f'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{name}</title><link rel="stylesheet" href="style.css"><body><main>{body}</main></body></html>')

def strip(on, extra=True):
    items=[('chat','Fix the late bus'),('file','stops.ts'),('file','SKILL.md')]
    o=''.join(f'<span class="tb{" on" if i==on else ""}">{ic(k,16)}<em>{l}</em>{ic("x",15) if i==on and i else ""}</span>' for i,(k,l) in enumerate(items))
    return f'<div class="tw"><div class="tabs">{o}</div><button class="add">{ic("plus",20)}</button></div>'
live='<div class="stat"><i class="spin"></i>Running 2 <span>'+ic('target',16)+'1/2</span></div>'
talk='<div class="str"><div class="me">Why does the board show a bus that has already gone?</div><p>The feed keeps a departed bus for up to a minute. <code>nextBus</code> takes the first one without checking the time, so I’m changing that and adding a test.</p></div>'
crumb='<div class="c">bus-watch · home server</div>'
acts=btn('phone')+btn('dots',22)
chat=lambda m='':head('Fix the late bus on the board',(crumb,''),acts)+live+talk+comp()+m
page('index', chat())
page('chat-tabs', head('Fix the late bus on the board',(crumb,''),acts)+strip(0)+live+talk+comp())
page('chat-menu', chat(menu([('Open',[('folder','Open a file'),('search','Find in chat'),('plus','New chat'),('tools','Tools')]),
 ('This chat',[('file','What the agent received'),('target','Edit goal'),('clock','Loop or wake…'),('moon','Snooze…'),('box','Archive'),('right','Move to…'),('x','Delete')]),
 ('',[('left','Previous chat'),('right','Next chat')])])))
pill=f'<button class="pill">{ic("folder",14)}bus-watch · home server{ic("down",14)}</button>'
page('new-chat', head('New chat',('',pill),acts)+'<div class="str"></div>'+comp()+menu([('',[('folder','Open a file'),('ear','Start hands-free')])]))

host=f'<button class="host">{ic("server",15)}home server{ic("down",14)}</button>'
top=f'<div class="top">{host}{search("Find a file, a line or a path")}</div>'
page('files', top+'<div class="sc">'+
 sec('Recent',[row('file','stops.ts','bus-watch/src',live=True),row('file','SKILL.md','skills/buy'),row('file','deploy.md','garden-planner')])+
 sec('Projects',[row('folder','bus-watch','~/projects/bus-watch'),row('folder','garden-planner','~/projects/garden-planner'),row('folder','notes','~/notes')])+
 sec('Other places',[row('folder','Skills','~/.claude/skills'),row('folder','Claude settings','~/.claude'),row('folder','Home','~'),row('folder','Whole disk','/')])+'</div>'+tabs())
clear=f'<button class="clr">{ic("x",18)}</button>'
page('find', f'<div class="fh"><button class="hb back">{ic("left",22)}</button>{search("","stops",clear)}</div><div class="sc">'+
 sec('In bus-watch',[row('file','stops.ts','src',mark='stops'),row('file','stops.test.ts','test',mark='stops'),row('folder','stops','data',mark='stops')])+
 sec('Other projects',[row('file','bus-stops.json','garden-planner/data/import/2026/october',mark='stops')])+
 sec('Inside files',[f'<div class="hit"><div class="n">src/board.ts</div><pre><i>14</i> const next = nextBus(<b>stops</b>);</pre></div>',f'<div class="hit"><div class="n">README.md</div><pre><i>31</i> Which <b>stops</b> to show is set in config.json</pre></div>'])+'</div>')
page('open', f'<div class="fh"><button class="hb back">{ic("left",22)}</button>{search("Find a file, a line or a path")}</div><div class="sc">'+
 sec('Edited in this chat',[row('file','stops.ts','src',live=True),row('file','stops.test.ts','test'),row('file','board.ts','src')])+
 sec('Recent',[row('file','SKILL.md','skills/buy'),row('file','deploy.md','garden-planner')])+
 sec('Browse',[row('folder','bus-watch','~/projects/bus-watch'),row('folder','Skills','~/.claude/skills'),row('folder','All files','home server')])+'</div>')
cr='<div class="cr"><u>~</u> / <u>projects</u> / <u>bus-watch</u> / <b>src</b></div>'
page('folder', head('src',('<div class="c">home server</div>',''),btn('search')+btn('dots',22))+cr+'<div class="sc pad"><div class="card">'+''.join([row('folder','board'),row('folder','feeds'),row('file','board.ts',r='4.2 KB'),row('file','clock.ts',r='812 B'),row('file','config.ts',r='1.1 KB'),row('file','stops.ts',r='257 B',live=True),row('file','types.ts',r='640 B')])+'</div></div>'+tabs())
code=["import type { Stop } from './types';","","/** The next bus that has not left yet. */","export function nextBus(stops: Stop[]) {","  const now = Date.now();","  return stops.find((s) => s.due > now);","}"]
page('file', head('stops.ts',('',f'<button class="pill">{ic("folder",14)}~/projects/bus-watch/src</button>'),btn('search')+btn('dots',22))+strip(1)+'<div class="ed">'+''.join(f'<div><i>{i+1}</i>{l.replace("<","&lt;")}</div>' for i,l in enumerate(code))+'</div><div class="sb">Saved</div>')
page('before', '<div class="bf">'+''.join(f'<figure><img src="reference/{f}.png" alt=""><figcaption>{c}</figcaption></figure>' for f,c in [('3a-chat-in-project','Chat'),('1a-files-top','Files'),('1e-src','Folder'),('1f-stops-changed','File')])+'</div>')
json.dump({'screens':[{'id':i,'name':n,'path':p+'.html'} for i,n,p in [('chat','Chat, no files open','index'),('chat-tabs','Chat with files open','chat-tabs'),('file','A file, chat one tap away','file'),('open','Open a file, from + or the menu','open'),('chat-menu','Chat: the full menu','chat-menu'),('new-chat','New chat: the menu','new-chat'),('files','Files tab','files'),('find','Find, from anywhere','find'),('folder','Folder, tabs stay','folder'),('before','Before (today)','before')]]},open('pad.json','w'),indent=1)
