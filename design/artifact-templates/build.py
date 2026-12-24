# Artifacts and templates: built from Patch's real Pads page (captured into _src/) and stylesheet.
# Run: python3 build.py
import json, re
SRC = open('_src/pads.html').read()
def ic(b, s=16): return f'<svg xmlns="http://www.w3.org/2000/svg" width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{b}</svg>'
P = dict(
 page='<rect width="18" height="7" x="3" y="3" rx="1"/><rect width="9" height="7" x="3" y="14" rx="1"/><rect width="5" height="7" x="16" y="14" rx="1"/>',
 tpl='<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
 plus='<path d="M5 12h14"/><path d="M12 5v14"/>', more='<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
 back='<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', chat='<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>',
 pen='<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
 bin='<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
 arch='<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>')
ARTS = [('Sunday roast','meal','Kitchen','10 min ago'),('Lisbon, 4 days','trip','Lisbon trip','2h ago'),('Packing list','packing','Lisbon trip','2h ago'),('Strength, week 3','workout','Training plan','Yesterday'),('Birthday dinner','meal','Kitchen','8 Dec')]
TPLS = [('Meal','meal','2 artifacts'),('Trip','trip','1 artifact'),('Checklist','packing','1 artifact'),('Workout','workout','1 artifact')]
def between(h, a, b, new):
    i = h.index(a); s = h.rindex('<', 0, i); e = h.index(b, s) + len(b); return h[:s] + new + h[e:]
def shell(title, main, tab='Artifacts'):
    h = re.sub(r'<script.*?</script>', '', SRC, flags=re.S)
    h = between(h, 'data-testid="pads-route"', '</main>', main)
    h = h.replace('nav-row active', 'nav-row ').replace('data-testid="nav-pads" draggable="true">Pads</a>', 'data-testid="nav-pads" draggable="true">Pads</a><a class="nav-row active">Artifacts</a>')
    i = h.index('class="pane-tab active"'); j = h.index('<svg', i); k = h.index('</svg>', j) + 6
    h = h[:j] + ic(P['page']) + h[k:]
    h = h.replace('title="Pads">Pads<', f'title="{tab}">{tab}<')
    return f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{h}</body></html>'
def seg(on):
    b = lambda n, i: f'<button type="button" role="radio" aria-checked="{str(n==on).lower()}" class="{"on" if n==on else ""}">{ic(P[i],14)}{n}</button>'
    return f'<div class="sb-mode SEG art-seg" role="radiogroup" aria-label="Show">{b("Artifacts","page")}{b("Templates","tpl")}</div>'
def tile(name, img, a, b, icon, menu=''):
    return f'<div class="pads-tile art-tile{" menu-open" if menu else ""}"><div class="pads-thumb"><img src="{img}.png" alt=""></div><span class="pads-tile-body"><span class="pads-tile-row"><span class="pads-tile-title">{ic(P[icon],14)}<span class="pads-tile-name">{name}</span></span></span><span class="pads-tile-meta"><span class="pads-chat">{a}</span><span class="pads-when">{b}</span></span></span><button type="button" class="art-more" aria-label="More for {name}">{ic(P["more"])}</button>{menu}</div>'
item = lambda i, t: f'<button type="button" class="menu-item">{ic(P[i])}{t}</button>'
MENU = '<div class="menu context-menu art-menu">' + item('chat','Open chat') + item('tpl','Save as template') + item('arch','Archive') + '</div>'
TMENU = '<div class="menu context-menu art-menu">' + item('plus','Use template') + item('pen','Edit') + item('bin','Delete') + '</div>'
def listing(on, tiles, extra=''):
    return f'<main class="pads-route"><header class="route-head">{seg(on)}<div class="art-head-end"><input type="search" class="jobs-search" placeholder="Search {on.lower()}" aria-label="Search {on.lower()}">{extra}</div></header><div class="pads-grid art-pads">{tiles}</div></main>'
W = [('Step done',1),('Running late',1),('Ingredient ticked',0),('Guests changed',1)]
tog = lambda on, n: f'<label class="toggle" title="{n}"><input type="checkbox" role="switch" class="toggle-input" aria-label="{n}" {"checked" if on else ""}><span class="toggle-track"><span class="toggle-knob"></span></span></label>'
new = f'<button type="button" class="btn btn-lg btn-primary">{ic(P["plus"])} New template</button>'
detail = f'''<main class="pads-route"><header class="route-head"><div class="tpl-name"><button type="button" class="icon-btn" aria-label="Back to templates">{ic(P["back"],18)}</button><h1>Meal</h1></div><div class="art-head-end"><button type="button" class="icon-btn" aria-label="Delete template" title="Delete">{ic(P["bin"],18)}</button><button type="button" class="btn btn-lg">{ic(P["pen"])} Edit</button><button type="button" class="btn btn-lg btn-primary">{ic(P["plus"])} Use template</button></div></header>
<div class="tpl"><div class="tpl-shot"><img src="meal.png" alt="The meal template"></div><div><section><h2>Wakes the agent</h2>{"".join(f'<div class="tpl-row"><span>{n}</span>{tog(o,n)}</div>' for n,o in W)}</section><section><h2>Made from this</h2><div class="tpl-row"><span>Sunday roast</span><span class="when">10 min ago</span></div><div class="tpl-row"><span>Birthday dinner</span><span class="when">8 Dec</span></div></section></div></div></main>'''
CONFIRM = '<div class="modal-overlay"><div class="modal-backdrop"></div><div class="modal-card confirm-modal" role="dialog" aria-label="Delete Meal?"><h2 class="modal-title">Delete Meal?</h2><p class="modal-message">The 2 artifacts made from it stay.</p><div class="modal-actions"><button type="button" class="btn btn-lg">Cancel</button><button type="button" class="btn btn-lg btn-danger">Delete</button></div></div></div>'
NEW = re.sub(r'<script.*?</script>', '', open('_src/newchat.html').read(), flags=re.S)
NEW = between(NEW, 'data-testid="new-chat-setup"', '</section>', '</div></div></section>').replace('nav-row active', 'nav-row ')
NEW = NEW.replace('data-testid="nav-pads" draggable="true">Pads</a>', 'data-testid="nav-pads" draggable="true">Pads</a><a class="nav-row">Artifacts</a>')
NEW = NEW.replace('placeholder="Type a message"', 'placeholder="What should change?"').replace('title="New chat">New chat<', 'title="Edit Meal">Edit Meal<')
NEW = re.sub(r'(<form class="composer"[^>]*>)', lambda m: m.group(1) + '<div class="tpl-att"><img src="meal.png" alt=""><span>Meal template</span></div>', NEW)
def phone(title, body): return f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css"></head><body><div class="screen">{body}</div></body></html>'
def plist(on, rows):
    s = ''.join(f'<button class="{"on" if n==on else ""}">{n}</button>' for n in ('Artifacts','Templates'))
    act = f'<button aria-label="New template">{ic(P["plus"],22)}</button>' if on == 'Templates' else ''
    r = ''.join(f'<div class="ph-row"><img src="{i}.png" alt=""><span class="t"><b>{n}</b><span class="m">{m}</span></span><button class="more" aria-label="More for {n}">{ic(P["more"],20)}</button></div>' for n,i,m in rows)
    return f'<div class="ph-head"><button aria-label="Back">{ic(P["back"],22)}</button><span class="ph-title">Artifacts</span>{act}</div><div class="ph-seg">{s}</div><div class="ph-search">Search {on.lower()}</div><div class="ph-list">{r}</div>'
pdetail = f'<div class="ph-head"><button aria-label="Back">{ic(P["back"],22)}</button><span class="ph-title">Meal</span><button aria-label="Edit template">{ic(P["pen"],21)}</button><button aria-label="Delete template" class="ph-gap">{ic(P["bin"],21)}</button></div><div class="ph-body"><img class="ph-shot" src="meal.png" alt="The meal template"><h2>Wakes the agent</h2>' + ''.join(f'<div class="ph-item"><span>{n}</span><span class="ph-sw{" on" if o else ""}" role="switch" aria-checked="{str(bool(o)).lower()}" aria-label="{n}"></span></div>' for n,o in W) + f'<h2>Made from this</h2><div class="ph-item"><span>Sunday roast</span><span class="m">10 min ago</span></div><div class="ph-item"><span>Birthday dinner</span><span class="m">8 Dec</span></div></div><div class="ph-foot"><button class="ph-go">{ic(P["plus"],18)} Use template</button></div>'
m = re.search(r'class="([^"]*)" role="radiogroup"', SRC); SEG = m.group(1) if m else ''
S = {
 'index': ('Artifacts', shell('Artifacts', listing('Artifacts', ''.join(tile(n,i,c,w,'page', MENU if k==2 else '') for k,(n,i,c,w) in enumerate(ARTS))))),
 'templates': ('Templates', shell('Templates', listing('Templates', ''.join(tile(n,i,u,'','tpl', TMENU if k==1 else '') for k,(n,i,u) in enumerate(TPLS)), new))),
 'template': ('One template', shell('Meal template', detail, 'Meal')),
 'edit': ('Edit: a new chat', f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Edit Meal</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>{NEW}</body></html>'),
 'delete': ('Delete', shell('Delete template', detail, 'Meal').replace('</body>', CONFIRM + '</body>')),
 'phone-artifacts': ('Phone: Artifacts', phone('Artifacts', plist('Artifacts', [(n,i,f'{c} · {w}') for n,i,c,w in ARTS]))),
 'phone-templates': ('Phone: Templates', phone('Templates', plist('Templates', TPLS))),
 'phone-template': ('Phone: One template', phone('Meal template', pdetail)),
 'phone-edit': ('Phone: Edit', phone('Edit Meal', f'<div class="ph-head"><button aria-label="Back">{ic(P["back"],22)}</button><span class="ph-title">Edit Meal</span></div><div class="ph-body"></div><div class="ph-foot"><div class="ph-att"><img src="meal.png" alt=""><b>Meal template</b></div><div class="ph-say">What should change?</div></div>')),
}
for k,(n,h) in S.items(): open(f'{k}.html','w').write(h.replace('sb-mode SEG', SEG))
json.dump({'screens':[{'id':k,'name':n,'path':f'{k}.html'} for k,(n,_) in S.items()]}, open('pad.json','w'), indent=2)
print('segment class:', SEG)
