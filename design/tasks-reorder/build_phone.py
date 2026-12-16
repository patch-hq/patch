# Phone versions of the Tasks reorder design, on the Android app's look
# (phone.css from design/_kit/phone; sizes from apps/mobile TasksList.tsx and
# ChatRow.tsx; checked against reference/tasks.png, captured from the emulator
# running this tree's APK). Run after build.mjs: python3 build_phone.py
import json


def ic(body, size=24, sw=2):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')


I = {
    'search': ic('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>', 26),
    'bell': ic('<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>', 26),
    'dots': ic('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>', 26),
    'layers': ic('<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>', 26),
    'plus': ic('<path d="M5 12h14"/><path d="M12 5v14"/>', 18),
    'plus-s': ic('<path d="M5 12h14"/><path d="M12 5v14"/>', 12),
    'plus-l': ic('<path d="M5 12h14"/><path d="M12 5v14"/>', 30),
    'up': ic('<path d="m18 15-6-6-6 6"/>', 18),
    'check': ic('<path d="M20 6 9 17l-5-5"/>', 13, 3),
    'chat': ic('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>', 26),
    'clock': ic('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>', 26),
    'folder': ic('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>', 26),
    'gear': ic('<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>', 26),
}

TOP = (f'<div class="m-top"><span class="brand">patch<i></i></span><span class="p-icons">{I["dots"]}{I["bell"]}'
       f'{I["search"]}</span></div><div class="v-chipline"><div class="v-chips"><span class="on">All</span>'
       '<span>Unread</span><span>Ready</span><span>Working</span><span>Waiting on you</span></div>'
       f'<span class="v-groupbtn">{I["layers"]}</span></div>')
TABS = (f'<div class="m-tabs"><span class="on">{I["chat"]}<b>Chats</b></span><span>{I["clock"]}<b>Jobs</b></span>'
        f'<span class="fab">{I["plus-l"]}</span><span>{I["folder"]}<b>Files</b></span>'
        f'<span>{I["gear"]}<b>Settings</b></span></div>')


def page(title, body, extra=''):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" '
            f'href="phone.css"><link rel="stylesheet" href="phone-tasks.css"><link rel="stylesheet" '
            f'href="phone-reorder.css"></head><body><div class="screen">{body}</div>{extra}</body></html>')


def chat(name, badge='done', when='10:24', cls=''):
    return (f'<div class="m-row {cls}"><span class="m-badge b-{badge}"></span><div class="m-txt">'
            f'<div class="m-title{" read" if badge == "read" else ""}">{name}</div></div>'
            f'<span class="m-when">{when}</span></div>')


def task(name, chats, empty=False, cls='', slot=None):
    right = f'<span class="m-count">{len(chats) if chats else ""}</span><span class="m-add">{I["plus"]}</span>'
    body = ''.join(chats)
    if slot is not None:
        body += f'<div class="p-slot">{slot}</div>'
    elif empty:
        body = f'<div class="m-empty">{I["plus"]}<span>New chat</span></div>'
    return (f'<div class="m-task {cls}"><div class="m-task-head"><span class="m-tick">{I["check"]}</span>'
            f'<span class="m-task-name">{name}</span>{right}</div><div class="m-task-chats">{body}</div></div>')


def head(label, folded=False, count=None):
    c = f'<span class="m-hcount">{count}</span>' if count is not None else ''
    return f'<div class="m-head"><span>{label} {"▸" if folded else "▾"}</span>{c}</div>'


ADD_TASK = f'<div class="p-addtask"><span class="p-addtick">{I["plus-s"]}</span><span>New task</span></div>'
ADD_AREA = f'<div class="p-addarea">{I["plus"]}<span>New area</span></div>'


def tasks_list(state='index'):
    tea_src = 'p-source' if state == 'drag-chat' else ''
    time_slot = 'Tea prices' if state == 'drag-chat' else None
    lst = head('Home')
    veg = task('Plan the veg patch', [chat('July Seasonal Food'), chat('Tea prices', when='10:12', cls=tea_src)])
    boiler = task('Get the boiler serviced', [chat('kettle spares', when='09:26')])
    if state == 'drag-task':
        lst += veg + '<div class="p-slot p-slot-task">Timesheet for November</div>' + boiler
    else:
        lst += veg + boiler
    lst += ADD_TASK + head('Work')
    lst += task('Cadence PR review flow', [chat('bus-watch', 'working', '07:26'), chat('deploy-watch', 'working', '05:26')])
    if state == 'drag-task':
        lst += task('Timesheet for November', [], empty=True, cls='p-source')
    else:
        lst += task('Timesheet for November', [], empty=True, cls='p-into' if state == 'drag-chat' else '',
                    slot=time_slot)
    lst += ADD_TASK + head('Patch', folded=True, count=1) + ADD_AREA
    lst += head('Unsorted') + chat('todoist app queue', 'read', 'Mon', cls='p-source' if state == 'drag-scroll' else '') + chat('furniture demo', 'read', 'Sun')
    return lst


def screen(state='index'):
    return TOP + f'<div class="m-list">{tasks_list(state)}</div>' + TABS


def ghost(html, top):
    return f'<div class="p-ghost" style="top:{top}px">{html}</div>'


screens = json.load(open('pad.json'))['screens']
screens = [s for s in screens if not s['id'].startswith('phone-')]


def out(fid, name, html):
    open(fid + '.html', 'w').write(html)
    screens.append({'id': fid, 'name': name, 'path': fid + '.html'})


out('phone-tasks', 'Phone – New task and New area', page('Tasks', screen()))
out('phone-drag-chat', 'Phone – long-press and drag a chat into a task',
    page('Drag a chat', screen('drag-chat'),
         ghost(chat('Tea prices', when='10:12'), 700) + '<div class="p-hint" style="top:630px;bottom:auto">Let go to move to Timesheet for November</div>'))
out('phone-drag-task', 'Phone – long-press and drag a task',
    page('Drag a task', screen('drag-task'),
         ghost('<div class="m-task-head"><span class="m-tick"></span><span class="m-task-name">Timesheet for November'
               '</span></div>', 312)))
out('phone-drag-scroll', 'Phone – dragging near the top scrolls',
    page('Drag scrolls', screen('drag-scroll').replace('<div class="m-list">', '<div class="m-list p-scrolled">'),
         f'<div class="p-edge">{I["up"]}</div>' + ghost(chat('todoist app queue', 'read', 'Mon'), 190)))
json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
print('built', [s['id'] for s in screens if s['id'].startswith('phone-')])
