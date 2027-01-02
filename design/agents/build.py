#!/usr/bin/env python3
"""Builds the Pad for agents, and for connecting an app to them, from the real captured Jobs and Settings pages (_src)."""
import json, pathlib, re
H = pathlib.Path(__file__).parent
read = lambda n: re.sub(r'<!--.*?-->', '', (H / f'_src/{n}.html').read_text(), flags=re.S)
JOBS, JOB, SETTINGS = read('jobs'), read('job-more'), read('connected-apps')
SITE = 'https://patch.example.com/agents/'


def icon(d, size=16):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"'
            f' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{d}</svg>')


DOWN = icon('<path d="m6 9 6 6 6-6"/>')
DOTS = icon('<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>')
BACK = icon('<path d="m15 18-6-6 6-6"/>', 22)
COPY = icon('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>')

# One shape for every agent: what the page, the phone and the approval page show of it.
AGENTS = {
    'Developer': dict(about='Builds and fixes apps', skill='None', where=('projects', '~/projects', 'Home server'), model='Opus',
                      text='Plan the work, build it as the project’s rules say, test it, and follow it until it is live.',
                      mode='Never ask', n='1', now='1 working, 3 waiting', last='2m ago'),
    'Buyer': dict(about='Finds things to buy and compares them', skill='buy', where=('projects', '~/projects', 'Home server'), model='Opus',
                  text='', mode='Auto', n='1', now='1 needs you', last='1h ago'),
    'Admin': dict(about='Does errands and paperwork', skill='None', where=('projects', '~/projects', 'Laptop'), model='Opus',
                  text='Complete this task.', mode='Auto', n='1', now='', last='Yesterday'),
}


def shell(tab, main, nav='agents'):
    """The real app around `main`."""
    a, b = JOBS.index('<main'), JOBS.index('</main>') + 7
    html = JOBS[:a] + main + JOBS[b:]
    html = html.replace('class="nav-row active" data-testid="nav-jobs"', 'class="nav-row%s" data-testid="nav-jobs"' % (' active' if nav == 'jobs' else ''))
    html = html.replace('<a href="/app/settings" class="nav-row ', '<a href="#" class="nav-row%s">Agents</a><a href="/app/settings" class="nav-row ' % (' active' if nav == 'agents' else ''), 1)
    return html.replace('title="Jobs">Jobs</span>', f'title="{tab}">{tab}</span>', 1)


def field(label, ctl, extra=''):
    return f'<div class="jf-row"><label class="jf-label">{label}</label><div class="jf-ctl">{ctl}{extra}</div></div>'


def select(label, options, chosen=None):
    return (f'<span class="select"><select aria-label="{label}">' +
            ''.join(f'<option{" selected" if o == chosen else ""}>{o}</option>' for o in options) + f'</select>{DOWN}</span>')


def pick(name, grey='', side=''):
    return (f'<button type="button" class="jf-pick"><span class="jf-pick-name">{name}</span>'
            f'<span class="jf-pick-path">{grey}</span><span class="ag-side">{side}</span>{DOWN}</button>')


def prompt(text, values=False):
    a = JOB.index('<div class="prompt-editor"')
    box = JOB[a:JOB.index('</section>', a)].removesuffix('</div></div>').replace('Do the task you are given.', text)
    return box if values else re.sub(r'<div class="ivm">.*?</div>', '', box, flags=re.S)


def seg(names, on):
    return '<div class="jf-seg" role="group">' + ''.join(
        f'<button type="button"{" class=on" if n == on else ""}>{n}</button>' for n in names) + '</div>'


def section(title, body):
    return f'<section class="jf-section"><h2>{title}</h2>{body}</section>'


def bar(*left, delete=True):
    end = '<span class="je-bar-gap"></span><button type="button" class="btn btn-danger btn-lg">Delete</button>' if delete else ''
    return '<div class="je-bar">' + ''.join(left) + end + '</div></form>'


SAVE = '<button type="button" class="btn btn-primary btn-lg">Save</button>'
CREATE = '<button type="button" class="btn btn-primary btn-lg">Create</button>'
CHAT = '<button type="button" class="btn btn-lg">New chat</button>'


def editor(name, a, new=False, tools='All on'):
    slug = name.lower()
    address = ('' if new else field('Address', f'<div class="ag-copy"><input class="jf-input jf-mono" aria-label="Address" readonly value="{SITE}{slug}">'
                                    f'<button type="button" class="btn btn-lg">{COPY}Copy</button></div>'))
    top = '' if new else f'<div class="ag-head">{seg(["Settings", "Tasks"], "Settings")}</div>'
    where = pick(a['where'][0], a['where'][1], a['where'][2]) if a['where'] else pick('Choose a folder')
    body = (f'<div class="jf-title"><input class="jf-name" placeholder="Name" aria-label="Name" value="{name}"></div>{top}'
            + '<section class="jf-section">' + field('What it does', f'<input class="jf-input" aria-label="What it does" value="{a["about"]}">') + address + '</section>'
            + section('Work', field('Folder', where) + field('Model', pick(a['model']))
                      + field('Permissions', select('Permissions', ['Auto', 'Ask first', 'Allow edits', 'Never ask', 'Plan only'], a['mode']))
                      + field('Tools', pick(tools))
                      + field('Tasks', f'<div class="jf-inline"><span class="jf-unit">Run</span><input class="jf-input jf-num" aria-label="Tasks at a time" type="number" min="1" placeholder="Any" value="{a["n"]}"><span class="jf-unit">at a time</span></div>'))
            + section('Instructions', field('Skill', select('Skill', ['None', 'buy', 'review'], a['skill'])) + f'<div class="jf-row jf-wide"><div class="jf-ctl">{prompt(a["text"])}</div></div>'))
    return ('<main class="je"><form><header class="je-head"></header><div class="je-body jf">' + body + '</div>' +
            (bar(CREATE, delete=False) if new else bar(SAVE, CHAT)))+ '</main>'


def toolbar(button):
    return ('<header class="jl-toolbar"><input class="jl-search" placeholder="Search agents" aria-label="Search agents" type="search">'
            f'<a class="btn btn-primary btn-lg jl-new" href="#">{icon("<path d=%sM12 5v14M5 12h14%s/>" % (chr(34), chr(34)))}<span class="jl-new-label">{button}</span></a></header>')


def agent_rows():
    out = ''
    for name, a in AGENTS.items():
        tone = ' wait' if 'needs' in a['now'] else ''
        out += (f'<li class="jr"><span class="jr-name"><a class="jr-link" href="#">{name}</a></span><span class="jr-what">{a["about"]}</span>'
                f'<span class="jr-when ag-state{tone}">{a["now"]}</span><span class="jr-last">{a["last"]}</span>'
                f'<button type="button" class="icon-btn jr-more" aria-label="Agent actions">{DOTS}</button></li>')
    return f'<ul class="jl ag-list">{out}</ul>'


AGENT_LIST = f'<main class="jl-page">{toolbar("New agent")}<section>{agent_rows()}</section></main>'
EMPTY = ('<main class="jl-page"><div class="ag-empty"><span>No agents</span>'
         '<a class="btn btn-primary btn-lg" href="#">New agent</a></div></main>')

TASKS = [('Fix the login page on phones', 'Planner', 'Working', '', '2m ago'), ('Add dark mode to the reader', 'Planner', 'Waiting', '', '5m ago'),
         ('Update the map tiles', 'Notes', 'Waiting', '', '9m ago'), ('Speed up search', 'Planner', 'Needs you', 'wait', '1h ago'),
         ('Export to CSV', 'Planner', 'Done', '', '3h ago'), ('Move the photos', 'Notes', 'Failed', 'bad', 'Yesterday'), ('Rename the tabs', 'Planner', 'Stopped', '', 'Yesterday')]


def tasks_page():
    rows = ''.join(f'<li class="jr"><span class="jr-name"><a class="jr-link" href="#">{t}</a></span><span class="jr-what ag-app">{app}</span>'
                   f'<span class="jr-when ag-state {tone}">{state}</span><span class="jr-last">{at}</span></li>' for t, app, state, tone, at in TASKS)
    return ('<main class="je"><header class="je-head"></header><div class="je-body jf ag-body"><div class="jf-title"><div class="jf-name">Developer</div></div>'
            f'<div class="ag-head">{seg(["Settings", "Tasks"], "Tasks")}</div><ul class="jl ag-tasks" style="margin-top:18px">{rows}</ul></div></main>')


TOOLS = [('Built-in tools', [('Read', 'Reads a file', 1), ('Edit', 'Changes a file', 1), ('Bash', 'Runs a command', 1), ('WebSearch', 'Searches the web', 1)]),
         ('Patch tools', [('patch_spawn', 'Starts a chat', 0), ('patch_send_to', 'Sends a message to another chat', 0), ('patch_decide', 'Asks you with a card', 1)])]


def toggle(label, on, off=''):
    return (f'<label class="toggle"><input role="switch" class="toggle-input" type="checkbox" aria-label="{label}"{" checked" if on else ""}{off}>'
            '<span class="toggle-track" aria-hidden="true"><span class="toggle-knob"></span></span></label>')


def tools_panel():
    groups = ''
    for title, rows in TOOLS:
        groups += f'<section class="tools-group"><h3 class="tools-group-title">{title}</h3><ul class="tools-list">' + ''.join(
            f'<li class="tool-row"><div class="tool-row-main"><div class="tool-row-head"><code class="tool-row-name">{n}</code>{toggle(n, on)}</div>'
            f'<p class="tool-row-desc">{d}</p></div></li>' for n, d, on in rows) + '</ul></section>'
    return ('<section class="tools-sidebar" style="width:340px" aria-label="Tools"><div class="tools-sidebar-head"><h2 class="tools-sidebar-title">Tools</h2>'
            f'<button type="button" class="icon-btn tools-sidebar-close" aria-label="Close Tools">{icon("<path d=%sM18 6 6 18M6 6l12 12%s/>" % (chr(34), chr(34)))}</button></div>'
            f'<div class="tools-scroll">{groups}</div></section>')


def job_form():
    """The real job form with an agent doing the work: what the agent already says is not asked again."""
    a, b = JOB.index('<main'), JOB.index('</main>') + 7
    main = JOB[a:b].replace('value="Weekly spend"', 'value="Package updates"')
    i = main.index('data-testid="group-action"')
    s = main.rindex('<section', 0, i)
    e = main.index('data-testid="job-more"')
    e = main.rindex('<section', 0, e)
    what = section('What', field('Do', seg(['Agent', 'Chat', 'Script'], 'Agent')) + field('Agent', select('Agent', list(AGENTS)))
                   + field('Chat', select('Chat', ['New chat each run', 'Same chat every run'])))
    ask = section('Message', f'<div class="jf-row jf-wide"><div class="jf-ctl">{prompt("Check for updates to the packages and make them.", True)}</div></div>')
    main = main[:s] + what + ask + main[e:]
    more = main.index('<div data-testid="more-body">')
    end = main.index('</section>', more)
    main = main[:more] + main[end:]
    return main.replace('aria-expanded="true" data-testid="job-more-toggle"', 'aria-expanded="false" data-testid="job-more-toggle"')


def jobs_menu():
    a, b = JOBS.index('<main'), JOBS.index('</main>') + 7
    main = JOBS[a:b].replace('<li class="jr" data-testid="job-j1">', '<li class="jr ag-menuwrap" data-testid="job-j1">', 1)
    i = main.index('</li>')
    menu = '<div class="menu" role="menu">' + ''.join(f'<button type="button" class="menu-item">{t}</button>' for t in ('Edit', 'Run now', 'Make an agent', 'Duplicate', 'Archive')) + '</div>'
    return main[:i] + menu + main[i:]


# --- an app and the agents it may use ---
SCOPES = [('read', 'Read', ''), ('start', 'Start new ones', ''),
          ('send', 'Send messages', 'They count as yours, so a yes from the app is your approval'), ('stop', 'Stop', '')]
ALL = ('read', 'start', 'send', 'stop')


def row(title, ctrl, sub=''):
    under = f'<span class="set-sub">{sub}</span>' if sub else ''
    return f'<div class="set-row"><div class="set-row-text"><span class="set-row-title">{title}</span>{under}</div><div class="set-row-ctrl">{ctrl}</div></div>'


def allowed(agents, can):
    return ('<div class="scopes"><div class="scope-head set-row-title">Agents</div>' + ''.join(row(n, toggle(n, n in agents), a['about']) for n, a in AGENTS.items())
            + '<div class="scope-head set-row-title">The app’s own tasks</div>' + ''.join(row(t, toggle(t, k in can), s) for k, t, s in SCOPES) + '</div>')


def ask(app, site, agents, can, moving=False):
    existing = ('<div class="ask-existing">' + row('Connect as', f'<select aria-label="Connect as"><option>{app}, already connected</option><option>New app</option></select>') + '</div>') if moving else ''
    ok = agents and can
    return (f'<div class="ask-screen"><div class="signin-card ask"><h1 class="ask-title">Connect {app}?</h1><span class="set-sub">{site}</span>{existing}{allowed(agents, can)}'
            '<div class="ask-actions"><button type="button" class="btn btn-lg">Don’t allow</button>'
            f'<button type="button" class="btn btn-primary btn-lg"{"" if ok else " disabled"}>Allow</button></div></div></div>')


def apps(card):
    a = SETTINGS.index('<h2 class="set-label">Apps</h2>')
    b = SETTINGS.index('</section>', a)
    html = SETTINGS[:a] + '<h2 class="set-label">Apps</h2><div class="set-card">' + card + '</div>' + SETTINGS[b:]
    html = html.replace('<a href="/app/settings" class="nav-row ', '<a href="#" class="nav-row">Agents</a><a href="/app/settings" class="nav-row ', 1)
    return re.sub(r'(data-testid="settings-intro">)[^<]*', r'\1Apps that can send your agents tasks.', html)


CHANGE = '<button type="button" class="btn btn-ghost">Change</button>'
TODO = row('Planner', CHANGE, 'Developer, Buyer, Admin · Read, start, send, stop · Used 2m ago')
NOTES = row('Notes', CHANGE, 'Developer · Read, start · Used yesterday')


def changing(old_key=False):
    key = '<div class="scopes">' + row('Old key', '<button type="button" class="btn btn-ghost btn-danger">Remove</button>', 'Used 2m ago') + '</div>' if old_key else ''
    return ('<div class="set-row stack set-form"><span class="set-row-title">Planner</span>' + allowed(list(AGENTS), ALL) + key +
            '<div class="set-inline"><button type="button" class="btn btn-ghost btn-danger">Disconnect</button><span class="scope-gap"></span>'
            '<button type="button" class="btn">Cancel</button><button type="button" class="btn btn-primary">Save</button></div></div>')


# --- somebody else's app ---
OTHER_ADD = (f'<div class="o"><h1>Add an agent</h1><label for="u">Agent address</label><input id="u" value="{SITE}developer">'
             '<div class="card"><b>Developer</b><div class="sub">Builds and fixes apps</div></div><div class="r"><button type="button">Sign in</button></div></div>')
OTHER_SEND = ('<div class="o"><h1>Developer</h1><div class="msg me">Fix the login page on phones</div><p class="st">Working</p>'
              '<div class="msg">The login page now fits a phone. The button was wider than the screen.</div><p class="st">Completed</p>'
              '<div class="r"><input aria-label="Message" placeholder="Message"><button type="button">Send</button></div></div>')


# --- the phone app ---
def phone(body):
    return f'<div class="screen">{body}</div>'


def phone_list():
    rows = ''.join(f'<div class="pg-row"><div class="t"><span>{n}</span><span>{a["last"]}</span></div><div class="s">{a["about"]}</div>'
                   + (f'<div class="s{" wait" if "needs" in a["now"] else ""}">{a["now"]}</div>' if a['now'] else '') + '</div>' for n, a in AGENTS.items())
    return phone(f'<div class="pg-head"><button class="pg-back" aria-label="Back">{BACK}</button><h1>Agents</h1><button class="pg-new">New</button></div><div class="pg-body">{rows}</div>')


def phone_editor(name):
    a = AGENTS[name]
    f = lambda l, c: f'<div class="pg-f"><div class="l">{l}</div>{c}</div>'
    p = lambda t, g='': f'<div class="pg-c"><span>{t}</span><span class="g">{g}</span>{DOWN}</div>'
    segs = '<div class="pg-seg"><button class="on">Settings</button><button>Tasks</button></div>'
    return phone(f'<div class="pg-head"><button class="pg-back" aria-label="Back">{BACK}</button><h1>{name}</h1></div>{segs}<div class="pg-body">'
                 + f('What it does', f'<div class="pg-c">{a["about"]}</div>') + f('Address', f'<div class="pg-c"><span class="mono">{SITE}{name.lower()}</span>{COPY}</div>')
                 + '<h2>Work</h2>' + f('Folder', p(a['where'][1], a['where'][2])) + f('Model', p(a['model'])) + f('Permissions', p(a['mode'])) + f('Tools', p('All on')) + f('Tasks at a time', f'<div class="pg-c">{a["n"]}</div>')
                 + '<h2>Instructions</h2>' + f('Skill', p(a['skill'])) + f('Prompt', f'<div class="pg-c tall">{a["text"]}</div>')
                 + '</div><div class="pg-foot"><button class="go">Save</button><button>New chat</button></div>')


def phone_tasks():
    rows = ''.join(f'<div class="pg-row"><div class="t"><span>{t}</span><span>{at}</span></div><div class="s {tone}">{state}</div></div>' for t, _, state, tone, at in TASKS)
    return phone(f'<div class="pg-head"><button class="pg-back" aria-label="Back">{BACK}</button><h1>Developer</h1></div><div class="pg-seg"><button>Settings</button><button class="on">Tasks</button></div><div class="pg-body">{rows}</div>')


BLANK = dict(about='', skill='None', where=None, model='Default', text='', mode='Auto', n='')
DEV = AGENTS['Developer']
WEB, OTHER, PHONE = ('real.css', 'proposal.css'), ('other.css',), ('phone.css', 'phone-proposal.css')
SCREENS = [
    ('index', 'Agents', WEB, shell('Agents', AGENT_LIST)),
    ('developer', 'Developer', WEB, shell('Developer', editor('Developer', DEV))),
    ('buyer', 'Buyer', WEB, shell('Buyer', editor('Buyer', AGENTS['Buyer']))),
    ('admin', 'Admin', WEB, shell('Admin', editor('Admin', AGENTS['Admin']))),
    ('tasks', 'Tasks sent to an agent', WEB, shell('Developer', tasks_page())),
    ('tools', 'Choosing an agent’s tools', WEB, shell('Developer', f'<div class="ag-pair">{editor("Developer", DEV, tools="2 off")}{tools_panel()}</div>')),
    ('new', 'New agent', WEB, shell('New agent', editor('', BLANK, new=True))),
    ('empty', 'No agents', WEB, shell('Agents', EMPTY)),
    ('first-1', 'First time 1: another app, add the address', OTHER, OTHER_ADD),
    ('first-2', 'First time 2: Patch asks you', WEB, ask('Notes', 'notes.example.com', ['Developer'], ALL)),
    ('first-3', 'First time 3: another app, send a task', OTHER, OTHER_SEND),
    ('job-agent', 'A job that runs an agent', WEB, shell('Package updates', job_form(), 'jobs')),
    ('job-menu', 'Making an agent from a job', WEB, shell('Jobs', jobs_menu(), 'jobs')),
    ('moving', 'An app moving off its old key', WEB, ask('Planner', 'planner.example.com', list(AGENTS), ALL, True)),
    ('apps', 'Connected apps', WEB, apps(TODO + NOTES)),
    ('change', 'Changing or disconnecting an app', WEB, apps(changing(True) + NOTES)),
    ('no-apps', 'No apps connected', WEB, apps('<div class="set-row"><span class="set-sub">No apps connected</span></div>')),
    ('phone-agents', 'Phone: agents', PHONE, phone_list()),
    ('phone-developer', 'Phone: an agent', PHONE, phone_editor('Developer')),
    ('phone-tasks', 'Phone: tasks', PHONE, phone_tasks()),
]
for sid, name, css, body in SCREENS:
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    (H / f'{sid}.html').write_text('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
                                   f'<title>{name}</title>{links}</head><body>{body}</body></html>')
(H / 'pad.json').write_text(json.dumps({'screens': [{'id': i, 'name': n, 'path': f'{i}.html'} for i, n, *_ in SCREENS]}, indent=1, ensure_ascii=False) + '\n')
