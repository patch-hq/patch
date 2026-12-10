import json,os
OUT=os.path.join(os.path.dirname(__file__),'..')
HEAD='''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>@@T@@</title><link rel="stylesheet" href="patch-tablet.css">
<script>function th(){var h=location.hash,d=new Date().getHours();document.documentElement.dataset.theme=/night/.test(h)?"dark":/day/.test(h)?"light":(d>=19||d<7?"dark":"light")}th();addEventListener("hashchange",th)</script></head><body>'''
EDGE='<button class="edge"><span class="bd">1</span><span class="v">Chats</span></button>'
GC=[('Next','Dentist','15:30 · Park Street'),('Weather','11° and rain','Clears by 4'),('Patch','2 chats working','1 needs you')]
def gcs(cls='card gc'): return ''.join(f'<div class="{cls}"><span class="k">{k}</span><span class="t">{t}</span><span class="d">{d}</span></div>' for k,t,d in GC)
TIME='<div class="time num">14:32</div><div class="day">Tuesday 1 December</div>'
pages={}
def P(name,title,body): pages[name]=HEAD.replace('@@T@@',title)+body+'</body></html>'

# IDLE
P('idle-a','Idle · Centred',f'<div class="fill i-a">{TIME}<div class="gl">{gcs()}</div></div><div class="call-dock"><button class="btn quiet">Call Patch</button></div>{EDGE}')
P('idle-b','Idle · Split',f'<div class="fill i-b"><div>{TIME}</div><div class="lst">{gcs("gc")}</div></div><div class="call-dock"><button class="btn tint">Call Patch</button></div>{EDGE}')
pills=''.join(f'<div class="pill"><b>{k}</b>{t}</div>' for k,t,d in GC)
P('idle-c','Idle · Green wash',f'<div class="fill i-c">{TIME}<div class="gl">{pills}</div></div><div class="call-dock"><button class="btn quiet" style="border-color:var(--accent);color:var(--accent-strong)">Call Patch</button></div>{EDGE}')

# CALL
TX='''<div class="turn pa"><div class="s">Patch</div><div class="w">Morning. The delivery plan is waiting on your answer, and two chats are still running.</div></div>
<div class="turn you"><div class="s">You</div><div class="w">Hold the merge until the tests finish.</div></div>
<div class="turn pa now"><div class="s">Patch</div><div class="w">Understood. I'll hold it and tell you when the run is green<span class="caret"></span></div></div>'''
CT='<div class="ctrls"><button class="btn">Mute</button><button class="btn end">End</button></div>'
P('call-a','Call · Poster',f'<div class="fill c-a pad"><div class="left"><div class="hdr"><div class="who"><div class="nm">Patch</div><div class="wi"><span class="dot live"></span>Manager</div></div><div class="meter"><span class="big num">04:12</span><span class="cost num">$0.31</span></div></div>{CT}</div><div class="tx">{TX}</div></div>')
P('call-b','Call · Captions',f'<div class="fill c-b"><div class="top"><span class="dot live"></span><span class="nm">Patch · Manager</span><span class="cs num">$0.31</span><span class="tm num">04:12</span></div><div class="tx">{TX}</div><div class="dock"><button class="btn">Mute</button><button class="btn end">End</button></div></div>')
P('call-c','Call · Orb',f'<div class="fill c-c"><div class="orb"><i></i><i></i><i></i></div><div class="nm">Patch</div><div class="mt num">Manager · 04:12 · $0.31</div><div class="tx"><div class="turn you"><div class="w">Hold the merge until the tests finish.</div></div><div class="turn pa now"><div class="w">Understood. I\'ll hold it and tell you when the run is green<span class="caret"></span></div></div></div>{CT}</div>')

# CHATS
CH=[('Delivery plan review','wait','Waiting on you','Merge or hold the release?','2m'),('Voice call fixes','work','Working','Running tests, 41 of 60','just now'),('Tablet screen design','work','Working','Writing the night styles','6m'),('Meal plan','idle','Idle','Plan sent for Monday','1h'),('Garden notes','idle','Idle','Bed layout agreed','Yesterday'),('Bike lane response','idle','Idle','Draft ready to read','3d')]
def chip(s,l): return f'<span class="chip {"wait" if s=="wait" else "idle" if s=="idle" else ""}"><span class="dot {"wait" if s=="wait" else "idle" if s=="idle" else "work"}"></span>{l}</span>'
HD=lambda:'<div class="hd"><button class="back">Clock</button><h1>Chats</h1><button class="btn quiet">Call Patch</button></div>'
rows=''.join(f'<div class="card row {"wait" if s=="wait" else ""}" style="grid-template-columns:1fr auto"><div><div class="tt">{t}</div><div class="st">{sn}</div></div><div class="rcol">{chip(s,l)}<span class="ago">{ago}</span></div></div>' for t,s,l,sn,ago in CH)
P('chats-a','Chats · Rows',f'<div class="fill">{HD()}<div class="lst2 two">{rows}</div></div>')
w=CH[0];work=CH[1:3];idle=CH[3:]
g='<div class="grp">Waiting on you</div><div class="card big-row" style="grid-column:1/-1;border-color:var(--permission)"><div style="flex:1"><div class="disp" style="font-size:5.4vmin">%s</div><div class="st" style="font-size:3.2vmin;color:var(--ink-3);margin-top:.8vmin">%s</div></div><button class="btn pri" style="background:var(--permission);border-color:var(--permission);color:var(--bg-app)">Open</button></div>'%(w[0],w[3])
g+='<div class="grp">Working</div>'+''.join(f'<div class="card row" style="grid-template-columns:1fr auto"><div><div class="tt">{t}</div><div class="st">{sn}</div></div><div class="rcol">{chip(s,l)}<span class="ago">{ago}</span></div></div>' for t,s,l,sn,ago in work)
g+='<div class="grp">Idle</div><div class="card" style="grid-column:1/-1">'+''.join(f'<div class="min-row"><span class="dot idle"></span>{t}<span class="ago">{ago}</span></div>' for t,s,l,sn,ago in idle)+'</div>'
P('chats-b','Chats · Grouped',f'<div class="fill">{HD()}<div class="lst2 two">{g}</div></div>')
tiles=''.join(f'<div class="card tile {"wait" if s=="wait" else ""}"><div style="display:flex;justify-content:space-between;align-items:center">{chip(s,l)}<span class="ago" style="font-size:2.6vmin;color:var(--ink-faint)">{ago}</span></div><div class="tt">{t}</div><div class="sn">{sn}</div></div>' for t,s,l,sn,ago in CH)
P('chats-c','Chats · Tiles',f'<div class="fill">{HD()}<div class="lst2 three">{tiles}</div></div>')

# CHAT DETAIL
MS='''<div class="m me">Can you check why the release is stuck?</div>
<div class="m ag"><div class="s">Delivery plan</div>The build is green but the review flagged one change to the host restart path. I've left it for you to decide.</div>
<div class="m tool">Ran 41 tests</div>
<div class="m ag">Merge now, or hold until the run finishes?</div>'''
DH='<div class="hd"><button class="back">Chats</button><h1>Delivery plan review</h1><span class="chip wait"><span class="dot wait"></span>Waiting on you</span></div>'
PR='<div class="card prog"><div class="l"><span>Reviewing changes</span><span class="num">41 of 60 checks</span></div><div class="bar"><i style="width:68%"></i></div></div>'
ACTS='<div class="acts"><button class="btn pri">Call this chat</button><button class="btn tint">Dictate</button></div>'
P('chat-a','Chat · Thread',f'<div class="fill cd">{DH}{PR}<div class="msgs">{MS}</div>{ACTS}</div>')
side=''.join(f'<div class="it {"on" if i==0 else ""}"><div class="a"><span class="dot {"wait" if s=="wait" else "idle" if s=="idle" else "work"}"></span>{t}</div><div class="b">{ago}</div></div>' for i,(t,s,l,sn,ago) in enumerate(CH))
chipb='<div class="chipbar">'+''.join(f'<div class="tab {"on" if i==0 else ""}">{t}</div>' for i,(t,*_) in enumerate(CH[:4]))+'</div>'
P('chat-b','Chat · With list',f'<div class="fill md"><div class="side"><h2>Chats</h2>{side}</div>{chipb}<div class="cd" style="position:relative">{DH}{PR}<div class="msgs">{MS}</div>{ACTS}</div></div>')
DICT='<div class="dict"><div class="tp"><div class="wave"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>Listening<span class="num">0:08</span></div><div class="w">Merge it once the last twenty tests pass, and tell me if anything fails<span class="caret"></span></div></div>'
HOLD='<div class="acts" style="align-items:center"><button class="btn">Cancel</button><div class="holdbig" style="flex:none"><div class="ring">Dictate</div></div><button class="btn pri">Send</button></div>'
P('chat-c','Chat · Dictating',f'<div class="fill cd">{DH}{PR}<div class="msgs">{MS}</div><div>{DICT}{HOLD}</div></div>')

# AGENT PAGE
REC='''<div class="rec"><h2>Roast tomato soup</h2><div class="meta">Serves 4 · 45 minutes</div><div class="cols"><div><h3>Ingredients</h3><ul><li>1 kg tomatoes</li><li>1 red onion</li><li>4 cloves garlic</li><li>500 ml stock</li></ul></div><div><h3>Method</h3><ol><li>Roast tomatoes, onion and garlic for 30 minutes.</li><li>Blend with the stock until smooth.</li><li>Simmer for 10 minutes and season.</li></ol></div></div></div>'''
BUB='<div class="bub {c}" style="top:{t};right:{r}"><span class="n">Soup</span><span class="tm num">12:40</span><span class="x">×</span></div>'
tabs=lambda:'<div class="tabs"><div class="tab on">Soup</div><div class="tab">Weather</div><div class="tab">Photos</div><div class="tab">Notes</div><span class="sp"></span><button class="btn quiet">Call Patch</button></div>'
P('page-a','Page · Top tabs',f'<div class="fill">{tabs()}<div class="pg">{REC}</div><div class="strip">{gcs()}</div></div>{BUB.format(c="pa",t="23vmin",r="9vmin")}{EDGE}')
rail='<div class="rail"><div class="tab on">Soup</div><div class="tab">Weather</div><div class="tab">Photos</div><div class="tab">Notes</div><button class="btn quiet">Call Patch</button></div>'
P('page-b','Page · Side rail',f'<div class="fill">{rail}<div class="pgfull r">{REC}</div></div>{BUB.format(c="pb",t="4vmin",r="9vmin")}{EDGE}')
P('page-c','Page · Full page',f'<div class="fill"><div class="pgfull" style="padding-top:16vmin">{REC}</div><div class="handle"><b>Soup</b><span class="d"><i class="on"></i><i></i><i></i><i></i></span></div></div>{BUB.format(c="pc",t="3vmin",r="5vmin")}{EDGE}')

# TIMER
def ring(p): return f'<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="none" stroke="var(--bg-soft)" stroke-width="3.2"/><circle cx="50" cy="50" r="45" fill="none" stroke="var(--accent)" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="{282.7*p:.1f} 282.7"/></svg>'
TB='<div class="trow"><button class="btn">+1 min</button><button class="btn">Pause</button><button class="btn quiet">Cancel</button></div>'
P('timer-a','Timer · Ring',f'<div class="fill tm-a"><div class="tl">Pasta</div><div class="rg">{ring(.62)}<div class="in"><div class="rn num">06:12</div><div class="rs">of 10 min</div></div></div>{TB}</div>{EDGE}')
P('timer-b','Timer · Big digits',f'<div class="fill tm-b"><div class="tl">Pasta</div><div class="big num">06:12</div><div class="pr"><i style="width:62%"></i></div>{TB}</div>{EDGE}')

# ALARM
AB='<div class="row"><button class="btn g">Snooze 5 min</button><button class="btn pri">Stop</button></div>'
P('alarm-a','Alarm · Solid',f'<div class="fill al al-a"><div class="l">Timer done</div><div class="w">Pasta</div>{AB.replace("btn pri","btn")}</div>')
P('alarm-b','Alarm · Inverse',f'<div class="fill al al-b"><div class="l">Timer done</div><div class="w">Pasta</div>{AB}</div>')
P('alarm-c','Alarm · Pulse',f'<div class="fill al al-c"><div class="pulse"><div class="w">Pasta</div></div><div class="l" style="color:var(--ink-3)">Timer done</div>{AB.replace("btn g","btn")}</div>')

groups=[('idle','Idle'),('call','Call'),('chats','Chats'),('chat','Chat detail'),('page','Agent page'),('timer','Timer'),('alarm','Alarm')]
screens=[]
for f,t in pages.items():
    open(os.path.join(OUT,f+'.html'),'w').write(t)
names={k:re for k,re in [(n,pages[n].split('<title>')[1].split('</title>')[0]) for n in pages]}
for g,_ in groups:
    for n in pages:
        if n.split('-')[0]==g:
            for m,l in (('day','Day'),('night','Night')):
                screens.append({'id':f'{n}-{m}','name':f'{names[n]} · {l}','path':f'{n}.html#{m}'})
json.dump({'screens':screens},open(os.path.join(OUT,'pad.json'),'w'),indent=1)
print(len(pages),len(screens))
