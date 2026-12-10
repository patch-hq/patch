# Builds the Tasks view screens from Patch's REAL markup and stylesheet,
# captured from the web dev harness into _src/ (sidebar, menu, new).
# Only the sidebar list, the grouping switch, the row menu and the new-chat
# setup grid are swapped; proposal.css holds the new bits.
# Run: python3 build.py
import json, re

SRC = {k: open(f'_src/{k}.html').read() for k in ['sidebar', 'menu', 'new']}


def lucide(body, size=14, sw=2, cls=''):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" '
            f'fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" '
            f'stroke-linejoin="round" class="{cls}" aria-hidden="true">{body}</svg>')


PLUS = lucide('<path d="M5 12h14"/><path d="M12 5v14"/>', 13)
CHEV_D = lucide('<path d="m6 9 6 6 6-6"/>', 13, cls='folder-head-chev')
CHEV_R = lucide('<path d="m9 18 6-6-6-6"/>', 13, cls='folder-head-chev')
CHECK = lucide('<path d="M20 6 9 17l-5-5"/>', 11, 3)
LIST_TODO = lucide('<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/>'
                   '<path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>', 14)
MORE = lucide('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>', 13)


def block(html, start_marker, tag='div'):
    i = html.index(start_marker)
    s = html.rindex('<', 0, i)
    depth = 0
    for m in re.finditer(rf'<(/?){tag}\b[^>]*>', html[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return s, s + m.end()
    raise ValueError(start_marker)


def page(title, body):
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    body = re.sub(r'<script.*?</script>', '', body, flags=re.S)
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>'
            f'<link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head>'
            f'<body>{body}</body></html>')


# ---- a real chat row, re-labelled ----
base = SRC['sidebar']
s, e = block(base, 'data-testid="chat-row-chat_furniture"', 'a')
ROW = base[s:e]


def row(name, badge='done', sub=None, active=False, extra=''):
    r = ROW.replace('furniture demo', name).replace('chat_furniture', name.replace(' ', '_'))
    r = r.replace('badge badge-done', f'badge badge-{badge}').replace('20797d', '2h')
    cls = 'sb-row' + (' active' if active else '') + (' is-read' if badge == 'read' else '') + extra
    r = r.replace('class="sb-row"', f'class="{cls}"', 1)
    if sub:
        r = r.replace('</span><span class="row-when"', f'</span><span class="preview">{sub}</span><span class="row-when"', 1)
    return r


def task(name, chats, done=False, empty_hint=False, hover=False):
    """A task: a tick circle in the badge column, its name, then its chats."""
    cls = 'task-row' + (' is-done' if done else '') + (' is-hover' if hover else '')
    slot = ('<span class="row-when"><button type="button" class="undo-chip">Undo</button></span>' if done else
            f'<span class="row-when task-count">{len(chats) if chats else ""}</span>')
    tools = ('' if done else
             f'<span class="row-tools"><button type="button" class="pin-btn" title="New chat in this task" '
             f'aria-label="New chat in {name}">{PLUS}</button><button type="button" class="pin-btn" '
             f'title="More" aria-label="Task actions">{MORE}</button></span>')
    head = (f'<div class="{cls}" role="listitem"><button type="button" class="task-tick" '
            f'aria-label="Tick off {name}">{CHECK}</button><span class="name">{name}</span>{slot}{tools}</div>')
    body = ''.join(chats)
    if empty_hint:
        body = (f'<button type="button" class="task-empty">{PLUS}<span>New chat</span></button>')
    return f'<div class="task{" is-done" if done else ""}">{head}<div class="task-chats">{body}</div></div>'


def area(name, tasks, collapsed=False, count=0, adding=None):
    chev = CHEV_R if collapsed else CHEV_D
    cnt = f'<span class="folder-head-count">{count}</span>' if collapsed else ''
    actions = (f'<span class="folder-head-actions"><button type="button" class="folder-archive-btn" '
               f'title="New task in {name}" aria-label="New task in {name}">{PLUS}</button></span>')
    add = ''
    if adding is not None:
        add = (f'<div class="task-row task-new"><span class="task-tick" aria-hidden="true"></span>'
               f'<input class="task-input" value="{adding}" placeholder="New task" autofocus></div>')
    inner = '' if collapsed else ''.join(tasks) + add
    return (f'<section class="sb-folder task-area"><div class="folder-head"><button type="button" '
            f'class="folder-head-toggle" aria-expanded="{str(not collapsed).lower()}">{chev}'
            f'<span class="folder-head-label">{name}</span></button>{cnt}{actions}</div>{inner}</section>')


def unsorted(rows):
    return (f'<section class="sb-folder task-area"><div class="folder-head"><button type="button" '
            f'class="folder-head-toggle" aria-expanded="true">{CHEV_D}<span class="folder-head-label">Unsorted'
            f'</span></button></div>{"".join(rows)}</section>')


ADD_AREA = f'<button type="button" class="add-area">{PLUS}<span>New area</span></button>'


def tasks_list(state='index'):
    veg_done = state == 'ticked'
    home = area('Home', [
        task('Plan the veg patch', [
            row('July Seasonal Food', 'read', active=state != 'new-chat'),
            row('Raised bed timber', 'done'),
        ], done=veg_done),
        task('Get the boiler serviced', [row('Boiler quotes', 'permission')]),
    ], adding='Book the chimney sweep' if state == 'adding' else None)
    work = area('Work', [
        task('Cadence PR review flow', [
            row('pr-monitor merge rules', 'working'),
            row('review agent criteria', 'read'),
        ], hover=state == 'hover'),
        task('Timesheet for November', [], empty_hint=True),
    ])
    patch = area('Patch', [], collapsed=True, count=2)
    loose = unsorted([
        row('kettle spares', 'done', sub='portfolio'),
        row('furniture demo', 'read', sub='bus'),
        row('index-rebuild', 'working', sub='bus'),
        row('what year was the severn bridge built', 'read', sub='portfolio'),
    ])
    return home + work + patch + ADD_AREA + loose


def with_tasks(html, state='index'):
    # Third grouping option, chosen.
    html = html.replace('aria-checked="true" class="on" data-testid="sidebar-grouping-project"',
                        'aria-checked="false" class="" data-testid="sidebar-grouping-project"')
    html = html.replace('data-testid="sidebar-grouping-status">Status</button>',
                        'data-testid="sidebar-grouping-status">Status</button><button type="button" role="radio" '
                        'aria-checked="true" class="on" data-testid="sidebar-grouping-tasks">Tasks</button>')
    # Tom has finished getting started; it is not part of this design.
    try:
        s, e = block(html, 'class="gs-card"')
        html = html[:s] + html[e:]
    except ValueError:
        pass
    s, e = block(html, 'class="sb-scroll"')
    head = html[s:html.index('>', s) + 1]
    html = html[:s] + head + tasks_list(state) + '</div>' + html[e:]
    html = html.replace('July Seasonal Food</', 'July Seasonal Food</', 1)
    html = re.sub(r'<div class="error-toasts".*?</div>', '<div class="error-toasts"></div>', html, flags=re.S)
    return html


screens = []


def out(fid, name, html):
    open(fid + '.html', 'w').write(html)
    screens.append({'id': fid, 'name': name, 'path': fid + '.html'})


out('index', 'Tasks view', page('Tasks view', with_tasks(SRC['sidebar'])))
out('hover', 'Task – hovered', page('Task hovered', with_tasks(SRC['sidebar'], 'hover')))
out('ticked', 'Task – just ticked off (undo)', page('Task ticked', with_tasks(SRC['sidebar'], 'ticked')))
out('adding', 'Area – adding a task', page('Adding a task', with_tasks(SRC['sidebar'], 'adding')))

# ---- row menu: Move to task ----
m = with_tasks(SRC['menu'])
s, e = block(m, 'class="context-menu"')
menu = m[s:e]
items = re.findall(r'<button type="button" role="menuitem".*?</button>', menu, flags=re.S)
# Close the Snooze submenu the capture had open: drop its sub-items, point its chevron right.
keep = [it for it in items if 'class="context-menu-item sub"' not in it]
keep = [it.replace('aria-expanded="true"', 'aria-expanded="false"').replace(
    '<path d="m6 9 6 6 6-6"></path>', '<path d="m9 18 6-6-6-6"></path>') for it in keep]
CHEV = '<span class="context-menu-chevron" aria-hidden="true">' + lucide('<path d="m6 9 6 6 6-6"/>', 14) + '</span>'


def sec(label):
    return f'<div class="context-menu-section">{label}</div>'


def sub(label, current=False):
    c = ' is-current' if current else ''
    tick = lucide('<path d="M20 6 9 17l-5-5"/>', 14, cls='menu-tick') if current else ''
    return f'<button type="button" role="menuitem" class="context-menu-item sub{c}">{label}{tick}</button>'


move = (f'<button type="button" role="menuitem" class="context-menu-item" aria-expanded="true">'
        f'{LIST_TODO}Move to task{CHEV}</button>'
        + sec('Home') + sub('Plan the veg patch', current=True) + sub('Get the boiler serviced')
        + sec('Work') + sub('Cadence PR review flow') + sub('Timesheet for November')
        + sec('Patch') + sub('Patch tasks view')
        + '<div class="context-menu-sep"></div>' + sub('New task…') + sub('Take out of task'))
pin_i = next(i for i, it in enumerate(keep) if '-set-goal' in it)
keep = keep[:pin_i + 1] + [move] + keep[pin_i + 1:]
open_tag = menu[:menu.index('>') + 1].replace('top: 6px', 'top: 6px')
m = m[:s] + open_tag + ''.join(keep) + '</div>' + m[e:]
m = m.replace('chat-context-menu-chat_furniture', 'chat-context-menu-July_Seasonal_Food')
out('menu', 'Chat row – Move to task', page('Move to task', m))

# ---- new chat started from a task ----
n = with_tasks(SRC['new'], 'new-chat')
task_row = ('<span class="new-chat-setup-label">Task</span><div class="new-chat-setup-row">'
            '<span class="folder-quick selected task-chip">Plan the veg patch'
            '<button type="button" class="task-chip-x" aria-label="Not in a task">×</button></span></div>')
n = n.replace('<span class="new-chat-setup-label top">Project</span>',
              task_row + '<span class="new-chat-setup-label top">Project</span>', 1)
out('new-chat', 'New chat from a task', page('New chat from a task', n))

json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
print('built', [s['id'] for s in screens])
