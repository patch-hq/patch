import re
src = open('_src/real-chat.html').read()
i = src.find('<header class="chat-bar"'); j = src.find('</header>', i) + 9
actions = src[i:j][src[i:j].find('<div class="chat-bar-actions"'):]
def svg(p, s=14, cls=''): return f'<svg xmlns="http://www.w3.org/2000/svg" width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" {cls} aria-hidden="true">{p}</svg>'
BOT=svg('<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>')
EYE=svg('<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>')
TARGET=svg('<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>')
LAYERS=svg('<path d="m12 2 10 5-10 5L2 7Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>')
PAGE=svg('<rect width="18" height="7" x="3" y="3" rx="1"/><rect width="9" height="7" x="3" y="14" rx="1"/><rect width="5" height="7" x="16" y="14" rx="1"/>')
PAD=svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>')
X=svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',16)
SPIN=svg('<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',14,'class="status-spinner"')
WAIT=svg('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>')
AG=[('Offline core: plan','','1m 02s'),('Offline: web and desktop','','4m 40s'),('Offline: Pads','','6m 12s'),('Offline: mobile screens','','8m 03s'),('Patch offline refactor: offline acceptance','waiting','12m')]
def agents(where):
    return f'<div class="agents {where}">' + ''.join(
      f'<div class="agent {w}"><span class="st">{WAIT if w else SPIN}</span><span class="nm">{n}</span><span class="tm">{t}</span>'
      + ('<span class="sw">Needs your answer</span>' if w else '') + '</div>' for n,w,t in AG) + '</div>'
def bar(pages_open=False, extra=''):
    menu = ('<div class="pages-menu">' + ''.join(f'<div class="prow"><button class="prow-main">{ic}<span class="pn">{t}</span><span class="pt">{tm}</span></button><button class="prow-action">{X}</button></div>'
      for ic,t,tm in [(PAGE,'Marketplace audit','17:21'),(PAD,'Top bar redesign','17:12'),(PAGE,'Flow test report','16:50'),(PAGE,'Cadence: two products, one platform','15:03'),(PAD,'Offline banner','Yesterday')]) + '</div>') if pages_open else ''
    return ('<header class="chat-bar" data-testid="chat-head"><div class="chips">'
      f'<button class="chat-chip chip-goal">{TARGET}<b>Working</b><span class="chip-text">build this as you have it now, but it should all actually work</span></button></div>'
      f'<button class="chat-chip chip-ref" title="2 watches">{EYE}<b>2</b></button>'
      f'<button class="chat-chip chip-ref" aria-expanded="{str(pages_open).lower()}" title="Artifacts and pads">{LAYERS}<b>5</b></button>'
      + menu + actions + extra)
def page(t, b): return f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{t}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{b}</body></html>'
def swap_bar(b, after=''): return src[:i] + b + after + src[j:]
open('before.html','w').write(page('Before', src))
open('a-top.html','w').write(page('A · agents on top', swap_bar(bar(), agents('top'))))
b = swap_bar(bar())
k = b.find('<form class="composer"'); b = b[:k] + agents('bottom') + b[k:]
open('b-bottom.html','w').write(page('B · agents at the bottom', b))
open('pages.html','w').write(page('Artifacts and pads', swap_bar(bar(pages_open=True))))
# agent opened in its own tab
t = src
tab_i = t.find('<div role="tab"'); tab_j = t.find('</div>', tab_i) + 6
old_tab = t[tab_i:tab_j].replace('aria-selected="true"','aria-selected="false"').replace('pane-tab active','pane-tab')
new_tab = (f'<div role="tab" aria-selected="true" class="pane-tab active"><span class="tab-agent-ic">{BOT}</span><span class="pane-tab-title">Offline core: plan</span>'
  f'<button class="pane-tab-close">{X}</button></div>')
t = t[:tab_i] + old_tab + new_tab + t[tab_j:]
mi = t.find('<main class="chat-main"'); me = t.find('</main>', mi) + 7
orig = src[src.find('<main class="chat-main"'):src.find('</main>', src.find('<main class="chat-main"'))+7]
comp = orig[orig.find('<form class="composer"'):orig.rfind('</form>')+7]
agent_main = ('<main class="chat-main"><header class="chat-bar"><div class="chips"></div>' + actions +
  '<div class="agent-stream"><div class="u">Plan the offline core: what the client keeps, how it marks things stale, and what each surface shows.</div>'
  '<div>I\'ll read the client store and the sync code first, then write the plan as steps another agent can pick up.</div>'
  '<div>The client already caches the last transcript page per chat. What is missing is a single place that says whether the connection is up.</div>'
  '<div><b>Plan</b><br>1. One connection state in the client store.<br>2. Every surface reads it rather than checking the socket itself.<br>3. Calls and sending are disabled with a reason while offline.</div>'
  '<div class="muted">Reading packages/client/src/connection…</div></div>' + comp + '</main>')
t = t[:mi] + agent_main + t[me:]
open('agent-tab.html','w').write(page('Agent in its own tab', t))
SP=svg('<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',13,'class="status-spinner"'); WT=svg('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',13)
SHORT=[('Offline acceptance','waiting'),('Offline core: plan',''),('Web and desktop',''),('Pads',''),('Mobile screens','')]
def minis(where): return f'<div class="mini-row {where}">' + ''.join(f'<span class="mini {w}" title="{n}">{WT if w else SP}<span>{n}</span></span>' for n,w in SHORT) + '</div>'
open('c1-under.html','w').write(page('1 · slim row under the bar', swap_bar(bar(), minis('under'))))
b = swap_bar(bar()); k = b.find('<form class="composer"'); b = b[:k] + minis('above') + b[k:]
open('c3-above.html','w').write(page('3 · slim row above the message box', b))
inbar = ('<header class="chat-bar" data-testid="chat-head">' + minis('inbar') +
  f'<button class="chat-chip chip-ref" title="2 watches">{EYE}<b>2</b></button>'
  f'<button class="chat-chip chip-ref" title="Artifacts and pads">{LAYERS}<b>5</b></button>' + actions)
goal_line = f'<div class="goal-line">{TARGET}<b>Working</b><span>build this as you have it now, but it should all actually work</span></div>'
x = src[:i] + inbar + src[j:]
mi = x.find('<main class="chat-main"'); me = x.find('>', mi) + 1
x = x[:me] + goal_line + x[me:]
open('c2-inbar.html','w').write(page('2 · agents in the bar, goal above', x))
