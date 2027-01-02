"""Builds every screen, desktop from the captured real app and phone from the phone kit. Run: python3 _src/build.py"""
import json, re, html
from pathlib import Path
D = Path(__file__).resolve().parent.parent
S = D / '_src'
e = html.escape
def svg(p, n=16): return f'<svg width="{n}" height="{n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{p}</svg>'
SH='<path d="M20 13c0 5-3.5 7.500-7.660 8.950a1 1 0 0 1-.670-.010C7.500 20.500 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.500-1.200 6.240-2.720a1.170 1.170 0 0 1 1.520 0C14.510 3.810 17 5 19 5a1 1 0 0 1 1 1z"/>'
TICK='<path d="M20 6 9 17l-5-5"/>'
IC=dict(shield=SH+'<path d="m9 12 2 2 4-4"/>', shieldoff=SH, tick=TICK, right='<path d="m9 18 6-6-6-6"/>', down='<path d="m6 9 6 6 6-6"/>',
 plus='<path d="M5 12h14M12 5v14"/>', x='<path d="M18 6 6 18M6 6l12 12"/>', clip='<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>',
 trash='<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>',
 **{'in':'<path d="M21 5H11M21 12H11M21 19H11M3 8l4 4-4 4"/>','out':'<path d="M21 5H11M21 12H11M21 19H11M7 8l-4 4 4 4"/>'}, list='<path d="M13 5h8M13 12h8M13 19h8M3 17l2 2 4-4M3 7l2 2 4-4"/>', pause='<path d="M9 7v10M15 7v10"/>', spark='<path d="M12 3l1.900 5.800a2 2 0 0 0 1.300 1.300L21 12l-5.800 1.900a2 2 0 0 0-1.300 1.300L12 21l-1.900-5.800a2 2 0 0 0-1.300-1.300L3 12l5.800-1.900a2 2 0 0 0 1.300-1.300z"/>',
 back='<path d="m15 18-6-6 6-6"/>', phone='<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.600l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
 search='<circle cx="11" cy="11" r="8"/><path d="m21 21-4.300-4.300"/>', dots='<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
 cam='<path d="M14.500 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/>', img='<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.100-3.100a2 2 0 0 0-2.800 0L6 21"/>',
 mic='<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/>', up='<path d="m5 12 7-7 7 7M12 19V5"/>')
def i(k, n=16): return svg(IC[k], n)

NAMES = dict(todo='To do', now='Working on it', chk='Being reviewed', done='Done', wait='Waiting')
def mark(s):
    return f'<button type="button" class="pm {s if s != "todo" else ""}" aria-label="{NAMES[s]}">{i("tick", 11) if s == "done" else ""}</button>'
def node(t, s='todo', kids=(), note=None, caret=False):
    """One line of the outline: text, state, the lines under it, and what the review said."""
    cls = 'done' if s == 'done' else 'now' if s != 'todo' else ''
    o = f'<li class="{cls}"><div class="rw{" ed" if caret else ""}">{mark(s)}<div class="tx" contenteditable="plaintext-only" spellcheck="false"{" autofocus" if caret else ""} data-ph="{"What should get done?" if caret == "first" else ""}">{e(t)}</div></div>'
    if note:
        label, text, link = note
        o += f'<div class="nt"><b>{e(label)}</b> {e(text)}' + (f'<a>{link}</a>' if link else '') + '</div>'
    if kids: o += f'<ul class="ol">{"".join(node(**x) for x in kids)}</ul>'
    return o + '</li>'
CLEAR = f'<button type="button" class="ib" aria-label="Clear goal">{i("trash", 16)}</button>'
def plan(items, count=None, phone=False, keys=False):
    done = sum(x.get('s') == 'done' for x in items)
    n = count or (f'{done} of {len(items)} done' if len(items) > 1 else '')
    clear = CLEAR if any(x['t'] for x in items) else ''
    head = f'<div class="plan-head"><h2>Goal</h2><span class="n">{n}</span>{clear}</div>' if phone else ''
    bar = f'<div class="kb"><button type="button" aria-label="Move left">{i("out", 20)}</button><button type="button" aria-label="Move right">{i("in", 20)}</button></div>' if phone and keys else ''
    return (f'<div class="plan">{head}<ul class="ol">{"".join(node(**x) for x in items)}</ul>'
            f'{bar}</div>')

def chip(frac, title, state=None, tone=None):
    s = f'<span class="goal-state {tone}">{state}</span>' if state else ''
    return f'<button type="button" class="goal-row{" empty" if tone == "empty" else ""}"{f" data-tone={tone}" if tone and tone != "empty" else ""}><span class="goal-dot"></span>{f'<span class="goal-pos">{frac}</span>' if frac else ''}<span class="goal-title">{e(title)}</span>{s}</button>'
def pchip(frac, state=None, tone=None):
    return f'<span class="p-chip">{i("list",14)}{frac or "Goal"}' + (f'<span class="goal-state {tone}">{state}</span>' if state else '') + '</span>'

# transcript pieces
say = lambda t: ('a', t)
me = lambda t: ('m', t)
def lines(ms, phone):
    o = ''
    for k, v in ms:
        if k == 'a': o += f'<div class="p-agent"><p>{e(v)}</p></div>' if phone else f'<p class="say">{e(v)}</p>'
        elif k == 'm': o += f'<div class="p-user"><div class="b">{e(v)}</div></div>' if phone else f'<p class="say me">{e(v)}</p>'
        elif k == 'q': o += f'<div class="quiet">{i("list",17)}<span>{e(v)}</span></div>'
        elif k == 'start': o += f'<div class="goal-start"><span class="goal-start-n">{v[0]}</span><span>{e(v[1])}</span></div>'
        elif k == 'check': o += f'<div class="goal-check-line"><span class="goal-lab">{v[0]}</span><span>{e(v[1])}</span><button type="button" class="goal-open">View review</button></div>'
        elif k == 'done': o += f'<div class="goal-event"><div class="goal-event-head"><span class="goal-tick">{i("tick",14)}</span>{e(v[0])}</div><div class="goal-event-sub">{e(v[1])}</div></div>'
    return o

base = re.sub(r'<script.*?</script>|<!--.*?-->', '', (S/'ember.html').read_text(), flags=re.S)
a = base.index('<button type="button" class="goal-row"'); b = base.index('</button>', a) + 9
L, R = base[:a], base[b:]
m = re.search(r'<div class="chat-stream-content[^>]*>', R); c0 = m.end(); c1 = R.index('<div class="chat-foot">')
R1, R2 = R[:c0], '</div></section>' + R[c1:]
HEAD = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{t}</title>{css}</head>'
def desktop(name, title, ch, ms, pl, foot=None, chat='Ember widget sync'):
    r2 = R2
    if foot: r2 = r2.replace('<div class="chat-foot">', '<div class="chat-foot" style="position:relative">' + foot, 1)
    top = re.sub(r'(<span class="goal-pos">.*?</span>)?<span class="goal-title">.*?</span>', r'<span class="goal-title">Goal</span>\1', ch)
    pop = f'<div class="menu popover chip-popover plan-pop" role="dialog" aria-label="Goal" style="position:fixed;left:304px;top:70.5px"><div class="plan-top">{top}{CLEAR if name != "empty" else ""}</div>{pl}</div>' if pl else ''
    css = ''.join(f'<link rel="stylesheet" href="{x}">' for x in ('real.css','proposal.css'))
    (D/f'{name}.html').write_text(HEAD.format(t=e(title), css=css) + f'<body>{L}{ch}{R1}{lines(ms,False)}{r2}{pop}<script src="outline.js"></script></body></html>'.replace('Ember widget sync', chat))
def phone(name, title, chat, ch, ms, pl, comp=None):
    css = ''.join(f'<link rel="stylesheet" href="{x}">' for x in ('phone.css','proposal.css'))
    body = (f'<div class="screen"><div class="p-head"><span class="back">{i("back",24)}</span><div class="titles"><div class="folder">bus · homeserver</div><div class="title">{e(chat)}</div></div>'
      f'<span class="ic">{i("phone",21)}</span><span class="ic">{i("search",21)}</span><span class="ic">{i("dots",21)}</span></div>'
      f'<div class="p-strip2">{ch}</div><div class="p-stream"><span class="spacer"></span>{lines(ms,True)}</div>'
      f'<div class="p-comp" style="position:relative">{comp[0] if comp else ""}<div class="p-input"><span class="ph"{" style=color:var(--ink)" if comp else ""}>{comp[1] if comp else "Message"}</span></div><div class="p-tools">{i("cam",20)}{i("img",20)}{i("clip",20)}{i("mic",20)}<span class="p-model" style="margin-left:auto">Opus 5.6</span><span class="p-send" style="margin-left:0;background:var(--divider);color:#fff">{i("up",18)}</span></div></div></div>'
      + (f'<div class="p-scrim"></div><div class="p-sheet"><div class="grab"></div>{pl}</div>' if pl else ''))
    (D/f'{name}.html').write_text(HEAD.format(t=e(title), css=css) + f'<body class="p-body">{body}<script src="outline.js"></script></body></html>')

I = lambda t, **k: dict(t=t, **k)
T = 'Android part done'
K = [I('Read the retry code', s='done'), I('Move the store to numbered states', s='done'), I('Remove the retry timer', s='now'), I('Split Widgets.kt')]
KD = [I(x['t'], s='done') for x in K]
HEAD2 = [I('Plan the sync refactor in parts', s='done'), I('Server part done', s='done')]
TAIL = [I('Update the changelog'), I('Installed and working on my phone')]
mid = lambda **k: HEAD2 + [I(T, **{'s': 'now', 'kids': K, **k})] + TAIL
IDX = lambda s: [I('Read the current indexer', s='done'), I('Rebuild the index', s=s), I('Schedule it nightly'), I('Watch the first run')]
base_ms = [say('The server part is finished: numbered states, one change rule, and every push is logged.'), ('done', ('Step 2 of 5 done', 'Server part done')), ('start', ('Step 3 of 5', T)), say('Reading the Android store first, then the timers.')]
SC = []
def both(id_, title, ch, ms, items, chat='Ember widget sync', dfoot=None, pcomp=None, keys=False, **k):
    desktop(id_, title, chip(*ch), ms, plan(items, **k) if items else None, dfoot, chat)
    if id_ != 'edit': phone('p-' + id_, title, chat, pchip(ch[0], *ch[2:]), ms, plan(items, phone=True, keys=keys, **k) if items else None, pcomp)
    SC.append((id_, title))

both('index', 'Working through the goal', ('2/5', T), base_ms, mid())
LONG = 'Installed and working on my phone. Leave it running overnight, then open the widget in the morning and compare it with the server.\nIf it is more than a minute behind, find out why before calling this done.'
both('edit', 'Editing: type, Enter for a new line, Tab to move it under', ('2/5', T), base_ms,
     HEAD2 + [I(T, s='now', kids=K), I('Update the changelog', kids=[I('What changed for people using the widget'), I('Thank the testers', caret=True)]), I(LONG)], keys=True)
KEYS = ('qwertyuiop', 'asdfghjkl', 'zxcvbnm')
KB = '<div class="keys">' + ''.join('<div>' + ('<i class="w">&#8679;</i>' if n == 2 else '') + ''.join(f'<i>{c}</i>' for c in row) + ('<i class="w">&#9003;</i>' if n == 2 else '') + '</div>' for n, row in enumerate(KEYS)) + '<div><i class="w">?123</i><i>,</i><i class="sp"></i><i>.</i><i class="w ret">&#8629;</i></div></div>'
def typing(id_, title, items):
    phone(id_, title, 'Ember widget sync', pchip('2/5'), base_ms, plan(items, phone=True, keys=True) + KB)
    EDITS.append((id_, title))
EDITS = []
E0 = HEAD2 + [I(T, s='now')]
C = 'Update the changelog'
typing('p-edit', 'Phone editing 1: tap any step and type', E0 + [I(C + ' for the widget', caret=True), I('Installed and working on my phone')])
typing('p-edit-2', 'Phone editing 2: return adds a step', E0 + [I(C + ' for the widget'), I('', caret=True), I('Installed and working on my phone')])
typing('p-edit-3', 'Phone editing 3: the arrow moves it under the step above', E0 + [I(C + ' for the widget', kids=[I('Thank the testers', caret=True)]), I('Installed and working on my phone')])
typing('p-edit-4', 'Phone editing 4: a step can be as long as you like', E0 + [I(C + ' for the widget', kids=[I('Thank the testers')]), I(LONG, caret=True)])
both('empty', 'A new goal', (None, 'Goal', None, 'empty'), [], [I('', caret='first')])
both('own', 'A goal the agent set for itself', ('1/4', 'Rebuild the index'), [me('Get the search index rebuilding every night'), ('q', 'Goal set: 4 steps'), say('The current indexer only runs by hand. Rebuilding it so it can run unattended.')], IDX('now'))
both('reviewing', 'Being reviewed', ('2/5', T, 'Reviewing', 'wait'), base_ms + [say('Widgets.kt is split and the retry timer is gone. All 25 widget tests pass.')], mid(s='chk', kids=KD))
both('not-done', 'The review found something missing', ('2/5', T), base_ms[2:] + [say('The Android part is finished. All 25 widget tests pass.'), ('check', ('Changes needed', 'WidgetSync still keeps a retry timer. Remove it.')), say('Removing the timer now.')],
     mid(note=('Changes needed:', 'WidgetSync still keeps a retry timer.', 'View review')))
both('waiting', 'Waiting for something', ('2/5', T, 'Waiting', 'you'), base_ms[2:] + [say('The release is building. I will install it at 15:00.')], mid(s='wait', kids=KD, note=('Waiting', 'until 15:00 to install the release', None)))
both('waiting-you', 'Waiting for you', ('1/4', 'Rebuild the index', 'Waiting for you', 'you'), [('q', 'Goal set: 4 steps'), say('The index needs about 40 GB while it rebuilds, and the disk has 31 GB free. Shall I clear the old snapshots?')], IDX('wait'))
both('complete', 'Goal complete', ('5/5', TAIL[1]['t'], 'Complete', 'ok'), [say('The widget tracks the server through a restart on your phone.'), ('done', ('Goal complete', '5 steps, 6 h 12 m'))], HEAD2 + [I(x, s='done') for x in (T, TAIL[0]['t'], TAIL[1]['t'])])
both('long', 'A long goal opens at the current step', ('31/60', 'Move the billing screens'), base_ms[:1],
     [I(f'Move the {n} screens', s='done') for n in ('sign-in', 'profile')] + [I('Move the billing screens', s='now', kids=[I('Invoices', s='done'), I('Refunds', s='now')])] + [I(f'Move the {n} screens') for n in 'invoice team search report export alert audit history usage limits webhook token device'.split()], count='31 of 60 done')
slash = f'<div style="display:flex;gap:10px;align-items:center;padding:10px 14px;font-size:14px"><span style="color:var(--ink-3);display:grid">{i("list", 16)}</span><span><b>/goal</b>&ensp;Add to the goal and start</span></div>'
both('slash', 'Typing /goal', ('2/5', T), base_ms, None, dfoot=f'<div class="slash">{slash}</div>', pcomp=(f'<div class="slash" style="left:12px;right:12px">{slash}</div>', '/goal The release is live in the store'))
p = D/'slash.html'; p.write_text(re.sub(r'(<textarea[^>]*>)(</textarea>)', r'\1/goal The release is live in the store\2', p.read_text(), count=1))

# Moving across: the real screen today, then the same chat after the update.
t = re.sub(r'<script.*?</script>|<!--.*?-->', '', (S/'tasks.html').read_text(), flags=re.S)
(D/'move-before.html').write_text(HEAD.format(t='Today', css='<link rel="stylesheet" href="real.css">') + f'<body>{t}</body></html>')
G = 'Get the search index rebuilding nightly'
both('move-after', 'The same chat after the update', (None, G), [], [I(G, s='now', kids=[I('Nightly job scheduled'), I('Test run passes'), I('read the current indexer', s='done'), I('rebuild the index', s='now'), I('schedule it nightly')])], chat='index-rebuild')
both('move-goals', 'A chat with several goals after the update', ('2/4', T), base_ms[2:3],
     [I('Plan the Ember sync refactor in parts', s='done'), I('Server part done', s='done'), I(T, s='now', note=('Changes needed:', 'Widgets.kt is still one file.', 'View review'), kids=[I('Highest-number-wins store', s='done'), I('Widget tests pass', s='done'), I('Fewer timers'), I('Widgets.kt split')]), I('Verified for real and cleaned up')])

ST = [('To do', None, I('Update the changelog')), ('Working', ('2/5', T), I(T, s='now')), ('Being reviewed', ('2/5', T, 'Reviewing', 'wait'), I(T, s='chk')),
 ('Changes needed', ('2/5', T), I(T, s='now', note=('Changes needed:', 'WidgetSync still keeps a retry timer.', 'View review'))), ('Waiting', ('2/5', T, 'Waiting', 'you'), I(T, s='wait', note=('Waiting', 'until 15:00 to install the release', None))),
 ('Waiting for you', ('1/4', 'Rebuild the index', 'Waiting for you', 'you'), I('Rebuild the index', s='wait')),
 ('Done', None, I('Server part done', s='done')), ('Complete', ('5/5', TAIL[1]['t'], 'Complete', 'ok'), I(TAIL[1]['t'], s='done'))]
css = ''.join(f'<link rel="stylesheet" href="{x}">' for x in ('real.css', 'proposal.css'))
ul = lambda x: f'<ul class="ol">{node(**x)}</ul>'
(D/'states.html').write_text(HEAD.format(t='Every state', css=css) + '<body style="background:var(--bg-elevated)"><div class="states" style="font-size:14px"><table>' + ''.join(f'<tr><td>{n}</td><td>{chip(*c) if c else ""}</td><td>{ul(x)}</td></tr>' for n, c, x in ST) + '</table></div></body></html>')
css = css.replace('real.css', 'phone.css')
(D/'p-states.html').write_text(HEAD.format(t='Every state', css=css) + '<body class="p-body"><div class="p-states">' + ''.join(f'<div>{(pchip(c[0], *c[2:]) if c else "")}{ul(x)}</div>' for n, c, x in ST) + '</div></body></html>')

order = ['index', 'edit', 'empty', 'own', 'slash', 'reviewing', 'not-done', 'waiting', 'waiting-you', 'complete', 'long', 'states', 'move-before', 'move-after', 'move-goals']
names = {**dict(SC), 'states': 'Every state: header button and step', 'move-before': 'Today: a goal and a separate task list'}
scr = [dict(id=x, name=names[x], path=x+'.html') for x in order] + [dict(id='p-'+x, name='Phone: '+names[x][0].lower()+names[x][1:], path=f'p-{x}.html') for x in order if x not in ('move-before', 'edit')]
scr[len(order)+1:len(order)+1] = [dict(id=x, name=n, path=x+'.html') for x, n in EDITS]
(D/'pad.json').write_text(json.dumps(dict(screens=scr), indent=1))
print(len(scr), 'screens')
