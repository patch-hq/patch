#!/usr/bin/env python3
"""Builds the permissions-v2 Pad from the real captured web app (_src) and the phone kit."""
import json, pathlib, re
from permission_requests import ALL, FROM_JOB, REQUESTS, only
H = pathlib.Path(__file__).parent
CHAT, SET = (H/'_src/chat-dock.html').read_text(), (H/'_src/settings-agent.html').read_text()
strip = lambda s: re.sub(r'<script.*?</script>', '', s, flags=re.S)
CHAT, SET = strip(CHAT), strip(SET)
svg = lambda d, n=16: f'<svg width="{n}" height="{n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{d}</svg>'
I = dict(check='<path d="M20 6 9 17l-5-5"/>', x='<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', down='<path d="m6 9 6 6 6-6"/>',
  gear='<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>', hook='<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  shield='<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  right='<path d="m9 18 6-6-6-6"/>', back='<path d="m15 18-6-6 6-6"/>', dots='<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>')
def page(n, body, css): (H/f'{n}.html').write_text('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + ''.join(f'<link rel="stylesheet" href="{c}">' for c in css) + f'</head><body>{body}</body></html>')
LONG = '\n'.join(f'gh pr view {n} --json title,reviews,checks >> sweep.json' for n in range(3201, 3241))
CMD = ('Run a command', [('code', 'pnpm test --filter=web')])
LONGC = ('Run a command', [('code', LONG)])
JOB = ('Create a hidden job', [('kv', [('Job', 'Nightly PR sweep'), ('Runs', 'Every day at 02:00'), ('Folder', '~/projects/shop')])])
SEE = ('Change a job', [('kv', [('Job', 'Weekly shop'), ('Runs', 'Every Friday at 17:00')])])
SINCE = 'Paused until you answer'
TRUST = ('Trust this folder?', [('kv', [('Folder', '~/projects/shop'), ('Loads', 'Settings, hooks, tools and skills')])])
KEY = ('Change a provider key', [('kv', [('Provider', 'OpenAI'), ('Key', 'Ends in 41f2')])])
def body(parts, code, more, kv):
    o = ''
    for k, v in parts:
        if k == 'kv': o += kv(v)
        else:
            n = v.count('\n') + 1
            o += f'<pre class="{code}"{" data-cut" if n > 5 else ""}>{v}</pre>' + (f'<button class="{more}">Show all {n} lines</button>' if n > 5 else '')
    return o
def web_card(ask, answers, pos='', src='', since=SINCE, opened=False):
    t, parts = ask
    kv = lambda v: '<dl class="pr-kv">' + ''.join(f'<dt>{a}</dt><dd>{b}</dd>' for a, b in v) + '</dl>'
    btn = with_levels(answers, lambda a: f'<button type="button" class="{a[1]}">{svg(I[a[2]])}<span>{a[0]}</span></button>', opened)
    left = (f'<span class="dc-pos dc-pos-trigger">{pos}{svg(I["down"],14)}</span>' if pos else '') + (f'<span class="pr-from">{svg(I["hook"],14)}{src}</span>' if src else '') + (f'<span class="pr-since">{since}</span>' if since else '')
    return (f'<div class="dc-dock"><div class="dc-card" role="group" aria-label="Permission"><div class="dc-head">{left}<span class="dc-spacer"></span>'
      f'<button class="icon-btn dc-icon" aria-label="Agent access settings" title="Agent access settings">{svg(I["gear"])}</button><button class="icon-btn dc-icon" aria-label="Fold" title="Fold">{svg(I["down"])}</button></div>'
      f'<div class="dc-body"><h3 class="dc-title">{t}</h3>{body(parts, "pr-code", "pr-more", kv)}</div><div class="dc-foot"><div class="dc-verdict">{btn}</div></div></div></div>')
def record(t, answer, note=''): return (f'<div class="dc-record"><div class="r-head"><span class="r-kind">Permission</span><span class="r-title">{t}</span></div><div class="r-answer">{answer}</div>'
  + (f'<div class="r-note">{note}</div>' if note else '') + '</div>')
RECORDS = [('Create a hidden job', 'Allowed once · 14:02'), ('Change a job', 'All agents can control Patch · 14:04 · <button class="jf-link">Change</button>'), ('Change a provider key', 'Denied · 14:05', 'Use the key in 1Password'), ('Run a command', 'Not run · 14:09', 'You stopped the agent')]
def web_chat(card, lines='', user=None, agent=None, chip=''):
    a = CHAT.index('<div class="dc-dock"'); b = CHAT.index('</section>', a)
    s = CHAT[:a] + lines + card + '</div>' + CHAT[b:]
    if not card:
        i = s.index('<section class="sb-folder" data-testid="status-section-needs-you">'); s = s[:i] + s[s.index('</section>', i) + 10:]
        s = s.replace('--dock-h: 203px', '--dock-h: 0px')
    s = s.replace('Type another answer', 'Deny with a reason' if card else 'Type a message')
    if chip:
        i = s.index('</header><div class="mm-contents">'); h = s.rindex('<header', 0, i); j = s.index('>', h) + 1
        s = s[:j] + f'<span class="chat-chip trust-chip">{svg(I["shield"],14)}{chip} not trusted<button type="button">Trust</button></span>' + s[j:]
    if user: s = s.replace('Run the PR sweep every night and keep it out of my list', user).replace('I have read the open pull requests. Next I will set up the nightly job.', agent)
    return s
ONCE, DENY = ('Allow once', 'yes', 'check'), ('Deny', 'no', 'x')
four = lambda scope: [ONCE, DENY, scope]
def with_levels(answers, button, opened):
    """The buttons. One that can be allowed more widely is a split button, whose menu names each wider level."""
    if not isinstance(answers[-1][1], list): return ''.join(button(a) for a in answers)
    once, deny, (what, who) = answers
    menu = ''.join(f'<button type="button" class="menu-item" role="menuitem">Let {w} {what}</button>' for w in who)
    return f'<div class="pr-split">{button(once)}<details{" open" if opened else ""}><summary class="yes" aria-label="More ways to allow" title="More ways to allow">{svg(I["down"])}</summary><div class="menu" role="menu">{menu}</div></details></div>' + button(deny)
def row(t, ctrl, sub='', bad=False, mono=False):
    s = f'<span class="set-sub{" set-error" if bad else ""}">{sub}</span>' if sub else ''
    return f'<div class="set-entry"><div class="set-row"><div class="set-row-text"><span class="set-row-title{" mono" if mono else ""}">{t}</span>{s}</div><div class="set-row-ctrl">{ctrl}</div></div></div>'
grp = lambda l, r: f'<section class="set-group"><h2 class="set-label">{l}</h2><div class="set-card">{"".join(r)}</div></section>'
sel = lambda opts, on: '<span class="select"><select>' + ''.join(f'<option{" selected" if o == on else ""}>{o}</option>' for o in opts) + f'</select>{svg(I["down"])}</span>'
OFF, AS, AL, USE = 'Off', 'Ask', 'Allow', 'Ask when in use'
CAN = [('Control Patch', AL, 'Extra permission still required for accounts, keys and devices'), ('Change accounts, keys and devices', AS, ''), ('Use my signed-in browser', AS, ''), ('Use my phone, speakers and TV', AS, '')]
SCREENS = [('Laptop', USE), ('Home server', OFF)]
SW = re.search(r'<label class="toggle">.*?</label>', SET, re.S).group(0)
FOLD = [('~/projects/shop', 'Laptop'), ('~/projects/photos', 'Home server'), ('~/projects/garden', 'Home server'), ('~/work', 'Laptop'), ('~/notes', 'Laptop')]
ASK, EDIT, PLAN, NEVER = 'Ask first', 'Allow edits', 'Plan only', 'Never ask'
MODES = [('Claude', [ASK, EDIT, 'Auto', PLAN, NEVER], 'Auto'), ('ChatGPT', [ASK, EDIT, PLAN, NEVER], ASK), ('ACP agent', [ASK, EDIT, NEVER], ASK)]
def web_set(modal=''):
    a = SET.index('<div class="set-page"'); a2 = SET.index('<section class="set-group">', a)
    last = SET.rindex('</section>') + len('</section>')
    tail = SET[last:]
    main = (SET[:a2].replace('<h1 class="display">Agent</h1>', '<h1 class="display">Agent access</h1>').replace('What every new chat starts with, and how agents ask, wait and carry on.', '')
      .replace('class="on" aria-current="page" data-testid="settings-nav-agent"><span>Agent</span></button>', 'data-testid="settings-nav-agent"><span>Agent</span></button><button type="button" class="on" aria-current="page"><span>Agent access</span></button>'))
    return main + grp('Agents can', [row(t, sel([OFF, AS, AL], v), h) for t, v, h in CAN]) \
      + grp('Use the screen, mouse and keyboard', [row(c, sel([OFF, AS, USE, AL], v)) for c, v in SCREENS]) \
      + grp('Files and commands in new chats', [row(n, sel(o, v)) for n, o, v in MODES]) \
      + grp('Trusted folders', [row(f, '<button type="button" class="btn">Remove</button>', h, mono=True) for f, h in FOLD[:3]] + [row('<button type="button" class="jf-link">Show all 14</button>', '<button type="button" class="btn">Add folder</button>')]) + tail + modal
WARN = 'Any agent could sign you out, replace keys or add a device, by mistake or because something it read told it to.'
MODAL = f'<div class="pr-back"><div class="modal-card confirm-modal" role="dialog"><h2 class="modal-title">Let agents change accounts, keys and devices without asking?</h2><p class="modal-message">{WARN}</p><div class="modal-actions"><button class="btn btn-lg">Cancel</button><button class="btn btn-lg btn-danger">Allow</button></div></div></div>'
# Phone
def ph_chat(ask, answers, pos='', src='', since=SINCE, opened=False, records='', user='Run the PR sweep every night and keep it out of my list', agent='I have read the open pull requests. Next I will set up the nightly job.'):
    t, parts = ask
    kv = lambda v: '<div class="kv">' + ''.join(f'<span>{a}</span><div>{b}</div>' for a, b in v) + '</div>'
    btn = with_levels(answers, lambda a: f'<button class="{a[1]}">{a[0]}</button>', opened) if answers else ''
    dock = '' if records else (f'<div class="pd"><div class="pd-head"><span>{" · ".join(x for x in (pos, src or since) if x)}</span><span class="x"><button class="b" aria-label="Agent access settings">{svg(I["gear"],20)}</button><button class="b" aria-label="Fold">{svg(I["down"],20)}</button></span></div><div class="pd-body"><div class="pd-title">{t}</div>{f"<div class=since>{since}</div>" if src else ""}{body(parts, "code", "more", kv)}</div><div class="pd-foot">{btn}</div></div>')
    return (f'<div class="screen"><div class="p-head"><div class="back">{svg(I["back"],24)}</div><div class="titles"><div class="folder">shop · laptop</div><div class="title">Nightly PR sweep</div></div><div class="ic">{svg(I["dots"],22)}</div></div>'
      f'<div class="p-stream"><div class="spacer"></div><div class="p-user"><div class="b">{user}</div></div><div class="p-agent"><p>{agent}</p></div>{records}</div>'
      f'{dock}'
      f'<div class="p-comp"><div class="p-input"><span class="ph">{"Type a message" if records else "Deny with a reason"}</span></div></div></div>')
def ph_set():
    r = lambda t, c, s='': f'<div class="p-row inline"><div><div class="rt">{t}</div>{f"<div class=s>{s}</div>" if s else ""}</div>{c}</div>'
    v = lambda x: f'<span class="s go">{x}{svg(I["down"],18)}</span>'
    card = lambda l, rows: f'<div class="p-label">{l}</div><div class="p-card">{"".join(rows)}</div>'
    return (f'<div class="screen"><div class="p-set"><div class="p-set-head">{svg(I["back"],24)}<h1>Agent access</h1></div>' + card('Agents can', [r(t, v(x), h) for t, x, h in CAN])
      + card('Use the screen, mouse and keyboard', [r(c, v(x)) for c, x in SCREENS]) + card('Files and commands in new chats', [r(n, v(x)) for n, _, x in MODES])
      + card('Trusted folders', [r(f, '<button class="rm">Remove</button>', h) for f, h in FOLD[:3]] + [r('<button class="add">Show all 14</button>', '<button class="add">Add folder</button>')]) + '</div></div>')
JOBP = strip((H/'_src/job.html').read_text()).replace('<option value="todoist">', '<option value="todoist" selected>')
def web_job(on):
    i = JOBP.index('<label class="jf-label">Outside content</label>'); j = JOBP.index('<div class="jf-row">', i)
    seg = ''.join(f'<button type="button" class="{"on" if o == on else ""}" aria-pressed="{str(o == on).lower()}">{l}</button>' for o, l in ((False, 'Always ask'), (True, 'Use my settings')))
    return JOBP[:i] + f'<label class="jf-label">Agent access</label><div class="jf-ctl"><div class="pr-job"><div class="jf-seg" role="group" aria-label="Agent access">{seg}</div><button type="button" class="jf-link">Settings</button></div></div></div>' + JOBP[j:]

W, P = ('real.css', 'proposal.css'), ('phone.css', 'proposal-phone.css')
HOOK = dict(user='Move the weekly shop to Fridays', agent='I will change the day the shopping job runs.')
def gallery(title, asks):
    cards = ''.join(web_card((t, parts), scope if isinstance(scope, list) else four(scope) if scope else [ONCE, DENY], since='').replace('class="dc-dock"', 'class="pr-one"') for t, parts, scope in asks)
    return f'<main class="pr-gallery"><h1 class="display">{title}</h1><div class="pr-grid">{cards}</div></main>'
LATE = (record('See your jobs', 'Allowed once · 15:24').replace('class="dc-record"', 'class="dc-record"', 1)
  + f'<div class="system-context-group"><div class="system-context"><div class="pr-got">{svg(I["down"],12)}What the agent received</div><div class="tool-detail"><p class="system-context-text">[Permission] See your jobs: allowed once\n\nNightly PR sweep, every day at 02:00\nWeekly shop, every Thursday at 17:00</p></div></div></div>')

S = [
 ('index', 'Agent asks', web_chat(web_card(JOB, four(ALL), '1 of 2')), W),
 ('levels', 'Agent asks: menu open', web_chat(web_card(JOB, four(ALL), '1 of 2', opened=True)), W),
 ('ended', 'After you answer', web_chat('', ''.join(record(*x) for x in RECORDS)), W),
 ('late', 'Answered after the agent moved on', web_chat('', LATE), W),
 ('long', 'Long command', web_chat(web_card(LONGC, four(only('run commands')))), W),
 ('sensitive', 'Accounts and keys', web_chat(web_card(KEY, [ONCE, DENY])), W),
 ('job', 'From a job set to Always ask', web_chat(web_card(SEE, four((ALL[0], FROM_JOB)), opened=True), **HOOK), W),
 ('job-asks', 'Job page: always ask', web_job(False), W), ('job-settings', 'Job page: uses my settings', web_job(True), W),
 ('folder', 'New folder, asked once', web_chat(web_card(TRUST, [('Trust', 'yes', 'check'), ('Not now', 'no', 'x')])).replace('Deny with a reason', 'Type a message'), W),
 ('settings', 'Settings: Agent access', web_set(), W), ('warning', 'Warning for accounts and keys', web_set(MODAL), W),
 ('phone-ask', 'Phone: agent asks', ph_chat(JOB, four(ALL), '1 of 2'), P),
 ('phone-levels', 'Phone: menu open', ph_chat(JOB, four(ALL), '1 of 2', opened=True), P),
 ('phone-job', 'Phone: from a job set to Always ask', ph_chat(SEE, four((ALL[0], FROM_JOB)), opened=True, **HOOK), P),
 ('phone-ended', 'Phone: after you answer', ph_chat(JOB, [], records=''.join(record(*x) for x in RECORDS)), P),
 ('phone-settings', 'Phone: settings', ph_set(), P)]
S[1:1] = [(f'all-{i}', f'Every request: {t}', gallery(t, a), W) for i, t, a in REQUESTS]
for i, n, b, c in S: page(i, b.replace('Nightly PR sweep', 'Shopping queue') if i in ('job', 'phone-job') else b, c)
(H/'pad.json').write_text(json.dumps({'screens': [dict(id=i, name=n, path=f'{i}.html') for i, n, _, _ in S]}, indent=1))
