def svg(p, s=18, c=''): return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" {c}>{p}</svg>'
BACK=svg('<path d="m15 18-6-6 6-6"/>',22); PHONE=svg('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z"/>',21)
SEARCH=svg('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',21); MORE=svg('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',21)
EYE=svg('<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',15)
TARGET=svg('<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',15)
LAYERS=svg('<path d="m12 2 10 5-10 5L2 7Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',15)
PAGE=svg('<rect width="18" height="7" x="3" y="3" rx="1"/><rect width="9" height="7" x="3" y="14" rx="1"/><rect width="5" height="7" x="16" y="14" rx="1"/>',18)
PAD=svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',18)
SPIN=svg('<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',16,'class="status-spinner"'); WAIT=svg('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',16)
def head(folder, title, icons=True):
    ic = f'<span class="ic">{PHONE}</span><span class="ic">{SEARCH}</span>' if icons else ''
    return f'<div class="p-head"><span class="back">{BACK}</span><div class="titles"><div class="folder">{folder}</div><div class="title">{title}</div></div>{ic}<span class="ic">{MORE}</span></div>'
STRIP=(f'<div class="ph-strip"><span class="ph-chip goal">{TARGET}<b>Working</b><span class="t">build this as you have it now…</span></span>'
  f'<span class="ph-chip">{EYE}<b>2</b></span><span class="ph-chip">{LAYERS}<b>5</b></span></div>')
AG=[('Offline core: plan','','1m 02s'),('Offline: web and desktop','','4m 40s'),('Offline: Pads','','6m 12s'),('Offline: mobile screens','','8m 03s'),('Patch offline refactor: offline acceptance','waiting','12m')]
def agents(where): return f'<div class="ph-agents {where}">' + ''.join(f'<div class="ph-agent {w}"><span class="st">{WAIT if w else SPIN}</span><span class="nm">{n}</span><span class="tm">{t}</span>' + ('<span class="sw">Needs your answer</span>' if w else '') + '</div>' for n,w,t in AG) + '</div>'
COMP='<div class="p-comp"><div class="p-input"><span class="ph">Message</span></div></div>'
STREAM=('<div class="p-stream"><div class="spacer"></div><div class="p-user"><div class="b">Split the offline work into agents and report back.</div></div>'
  '<div class="p-agent"><p>Started five agents: core plan, web and desktop, Pads, mobile screens and an acceptance check. I\'ll pull their results together when they report.</p></div></div>')
def page(t,b): return f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{t}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css"></head><body><div class="screen">{b}</div></body></html>'
H=head('patch · homeserver','Refactor Patch offline')
open('phone-a-top.html','w').write(page('Phone · A agents on top', H+STRIP+agents('top')+STREAM+COMP))
open('phone-b-bottom.html','w').write(page('Phone · B agents at the bottom', H+STRIP+STREAM+agents('bottom')+COMP))
open('phone-agent.html','w').write(page('Phone · one agent', head('Refactor Patch offline','Offline core: plan',False)+
  '<div class="p-stream"><div class="p-user"><div class="b">Plan the offline core: what the client keeps, how it marks things stale, and what each surface shows.</div></div>'
  '<div class="p-agent"><p>I\'ll read the client store and the sync code first, then write the plan as steps another agent can pick up.</p><p><b>Plan</b><br>1. One connection state in the client store.<br>2. Every surface reads it.<br>3. Calls and sending are disabled with a reason while offline.</p><p style="color:var(--ink3)">Reading packages/client/src/connection…</p></div></div>'+
  COMP))
items=''.join(f'<div class="ph-row"><span class="st">{ic}</span><span>{t}</span><span class="tm">{k}</span></div>' for ic,t,k in [(PAGE,'Marketplace audit','17:21'),(PAD,'Top bar redesign','17:12'),(PAGE,'Flow test report','16:50'),(PAD,'Offline banner','Yesterday')])
open('phone-pages.html','w').write(page('Phone · artifacts and pads', H+STRIP+STREAM+COMP+f'<div class="ph-sheet-scrim"></div><div class="ph-sheet"><div class="grab"></div><div class="ph-sec" style="padding-top:4px">Artifacts and pads</div><div class="ph-group">{items}</div></div>'))
SP=svg('<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',14,'class="status-spinner"'); WT=svg('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',14)
SHORT=[('Offline acceptance','waiting'),('Offline core: plan',''),('Web and desktop',''),('Pads',''),('Mobile screens','')]
def minis(where, lead=''): return f'<div class="ph-minis {where}">' + lead + ''.join(f'<span class="ph-mini {w}">{WT if w else SP}<span>{n}</span></span>' for n,w in SHORT) + '</div>'
open('phone-c1-under.html','w').write(page('Phone · 1 slim row under the bar', H+STRIP+minis('under')+STREAM+COMP))
open('phone-c3-above.html','w').write(page('Phone · 3 slim row above the message box', H+STRIP+STREAM+minis('above')+COMP))
# 2: one strip only; goal moves into the header's subtitle, refs lead the agents row
H2 = f'<div class="p-head"><span class="back">{BACK}</span><div class="titles"><div class="folder"><span class="ph-goal-sub">◎ Working</span> · build this as you have it…</div><div class="title">Refactor Patch offline</div></div><span class="ic">{PHONE}</span><span class="ic">{SEARCH}</span><span class="ic">{MORE}</span></div>'
lead = f'<span class="ph-chip">{EYE}<b>2</b></span><span class="ph-chip">{LAYERS}<b>5</b></span>'
open('phone-c2-inbar.html','w').write(page('Phone · 2 one strip, goal in the header', H2+minis('under', lead)+STREAM+COMP))
