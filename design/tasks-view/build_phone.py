# Phone versions of the Tasks view, on the Android app's look
# (design/_kit/phone/phone.css; row, header and sheet sizes from
# apps/mobile/src/components/ChatRow.tsx, app/(tabs)/chats.tsx and
# ChatLongPressSheet.tsx). Run after build.py: python3 build_phone.py
import json, shutil, os

shutil.copy('../_kit/phone/phone.css', 'phone.css')
os.makedirs('fonts', exist_ok=True)
for f in os.listdir('../_kit/phone/fonts') if os.path.isdir('../_kit/phone/fonts') else []:
    shutil.copy(f'../_kit/phone/fonts/{f}', f'fonts/{f}')


def ic(body, size=24, sw=2):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')


I = {
    'search': ic('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>', 26),
    'chev': ic('<path d="m6 9 6 6 6-6"/>', 18),
    'plus': ic('<path d="M5 12h14"/><path d="M12 5v14"/>', 18),
    'plus-l': ic('<path d="M5 12h14"/><path d="M12 5v14"/>', 30),
    'check': ic('<path d="M20 6 9 17l-5-5"/>', 13, 3),
    'chat': ic('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>', 26),
    'clock': ic('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>', 26),
    'phone': ic('<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>', 26),
    'gear': ic('<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>', 26),
    'list': ic('<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>', 18),
    'pencil': ic('<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>', 18),
    'alarm': ic('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/>', 18),
    'archive': ic('<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>', 18),
    'tick': ic('<path d="M20 6 9 17l-5-5"/>', 18),
}


def page(title, body, extra=''):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{title}</title><link rel="stylesheet" '
            f'href="phone.css"><link rel="stylesheet" href="phone-tasks.css"></head><body><div class="screen">'
            f'{body}</div>{extra}</body></html>')


def chat(name, badge='done', sub=None, active=False):
    s = f'<div class="m-sub">{sub}</div>' if sub else ''
    return (f'<div class="m-row{" active" if active else ""}"><span class="m-badge b-{badge}"></span>'
            f'<div class="m-txt"><div class="m-title{" read" if badge == "read" else ""}">{name}</div>{s}</div>'
            f'<span class="m-when">2h</span></div>')


def task(name, chats, done=False, empty=False):
    tick = f'<span class="m-tick{" on" if done else ""}">{I["check"]}</span>'
    right = ('<span class="m-undo">Undo</span>' if done else
             f'<span class="m-count">{len(chats) if chats else ""}</span><span class="m-add">{I["plus"]}</span>')
    body = ''.join(chats)
    if empty:
        body = f'<div class="m-empty">{I["plus"]}<span>New chat</span></div>'
    return (f'<div class="m-task{" done" if done else ""}"><div class="m-task-head">{tick}'
            f'<span class="m-task-name">{name}</span>{right}</div><div class="m-task-chats">{body}</div></div>')


def head(label, toggle=True, count=None):
    c = f'<span class="m-hcount">{count}</span>' if count is not None else ''
    arrow = ' ▾' if toggle and count is None else (' ▸' if toggle else '')
    return f'<div class="m-head"><span>{label}{arrow}</span>{c}<span class="m-hadd">{I["plus"]}</span></div>'


def chats_tab(state='index', variant=None):
    done = state == 'ticked'
    top = (f'<div class="m-top"><span class="brand">patch<i></i></span><span class="m-search">{I["search"]}</span></div>'
           f'<div class="m-pickers"><span class="m-pick">All chats{I["chev"]}</span>'
           f'<span class="m-pick">Tasks{I["chev"]}</span></div>')
    top = CHOSEN if variant is None else TOPS[variant]
    lst = (head('Home')
           + task('Plan the veg patch', [chat('July Seasonal Food', 'read'), chat('Raised bed timber')], done=done)
           + task('Get the boiler serviced', [chat('Boiler quotes', 'permission')])
           + head('Work')
           + task('Cadence PR review flow', [chat('pr-monitor merge rules', 'working'), chat('review agent criteria', 'read')])
           + task('Timesheet for November', [], empty=True)
           + head('Patch', count=2)
           + f'<div class="m-addarea">{I["plus"]}<span>New area</span></div>'
           + '<div class="m-head"><span>Unsorted ▾</span></div>'
           + '<div class="m-loose">' + chat('kettle spares', sub='portfolio') + chat('furniture demo', 'read', sub='bus')
           + chat('index-rebuild', 'working', sub='bus') + '</div>')
    tabs = (f'<div class="m-tabs"><span class="on">{I["chat"]}<b>Chats</b></span><span>{I["clock"]}<b>Jobs</b></span>'
            f'<span class="fab">{I["plus-l"]}</span><span>{I["phone"]}<b>Voice</b></span>'
            f'<span>{I["gear"]}<b>Settings</b></span></div>')
    return top + f'<div class="m-list">{lst}</div>' + tabs


def sheet_item(icon, label):
    return f'<div class="m-item">{icon}<span>{label}</span></div>'


def long_press():
    rows = (sheet_item(I['pencil'], 'Rename chat') + sheet_item(I['list'], 'Move to task')
            + sheet_item(I['alarm'], 'Snooze chat') + sheet_item(I['archive'], 'Archive chat'))
    return (f'<div class="m-scrim"></div><div class="m-sheet"><div class="m-sheet-title">July Seasonal Food</div>'
            f'{rows}</div>')


def move_sheet():
    def t(n, cur=False):
        return f'<div class="m-item m-opt{" cur" if cur else ""}"><span>{n}</span>{I["tick"] if cur else ""}</div>'
    rows = ('<div class="m-sec">Home</div>' + t('Plan the veg patch', True) + t('Get the boiler serviced')
            + '<div class="m-sec">Work</div>' + t('Cadence PR review flow') + t('Timesheet for November')
            + '<div class="m-sec">Patch</div>' + t('Patch tasks view')
            + '<hr>' + sheet_item(I['plus'], 'New task…') + '<div class="m-item"><span>Take out of task</span></div>')
    return (f'<div class="m-scrim"></div><div class="m-sheet"><div class="m-sheet-title">Move to task</div>'
            f'{rows}</div>')



BRAND = f'<div class="m-top"><span class="brand">patch<i></i></span><span class="m-search">{I["search"]}</span></div>'
LAYERS = ic('<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>', 24)
SMALLCHEV = ic('<path d="m6 9 6 6 6-6"/>', 16)
CHOSEN = (BRAND + '<div class="v-chipline"><div class="v-chips"><span class="on">All</span><span>Unread</span>'
          '<span>Ready</span><span>Working</span><span>Waiting on you</span><span>Failed</span></div>'
          f'<span class="v-groupbtn" aria-label="Group by">{LAYERS}</span></div>')
TOPS = {
    # A: one quiet line under the brand; tapping it opens a sheet with both choices.
    'a': BRAND + f'<div class="v-line"><span>All chats</span><span class="dot">·</span><span>Tasks</span>{SMALLCHEV}</div>',
    # B: filter chips sized to their words, grouping as an icon beside search.
    'b': (f'<div class="m-top"><span class="brand">patch<i></i></span><span class="v-icons">'
          f'<span class="m-search">{LAYERS}</span><span class="m-search">{I["search"]}</span></span></div>'
          '<div class="v-chips"><span class="on">All</span><span>Unread</span><span>Ready</span>'
          '<span>Working</span><span>Waiting on you</span><span>Failed</span></div>'),
    # C: both menus as plain words in the app's own section-header style, no boxes.
    'c': BRAND + (f'<div class="v-words"><span>All chats{SMALLCHEV}</span>'
                  f'<span>Grouped by Tasks{SMALLCHEV}</span></div>'),
}


def group_menu():
    def it(label, on=False):
        return f'<div class="m-item m-opt{" cur" if on else ""}"><span>{label}</span>{I["tick"] if on else ""}</div>'
    return ('<div class="v-menu-scrim"></div><div class="v-menu">' + it('Project') + it('Status')
            + it('Tasks', True) + '</div>')


def view_sheet():
    chips = ''.join(f'<span class="{"on" if o == "All" else ""}">{o}</span>' for o in
                    ['All', 'Unread', 'Ready', 'Working', 'Waiting on you', 'Failed'])
    seg = ''.join(f'<span class="{"on" if o == "Tasks" else ""}">{o}</span>' for o in ['Project', 'Status', 'Tasks'])
    return ('<div class="m-scrim"></div><div class="m-sheet"><div class="m-sheet-title">Show</div>'
            f'<div class="v-sheet-chips">{chips}</div><div class="m-sheet-title v-gap">Group by</div>'
            f'<div class="v-seg">{seg}</div></div>')


screens = json.load(open('pad.json'))['screens']
screens = [s for s in screens if not s['id'].startswith('phone-')]


def out(fid, name, html):
    open(fid + '.html', 'w').write(html)
    screens.append({'id': fid, 'name': name, 'path': fid + '.html'})


out('phone-tasks', 'Phone – Tasks view', page('Tasks', chats_tab()))
out('phone-ticked', 'Phone – task ticked off (undo)', page('Ticked', chats_tab('ticked')))
out('phone-longpress', 'Phone – long-press a chat', page('Long press', chats_tab(), long_press()))
out('phone-move', 'Phone – Move to task', page('Move to task', chats_tab(), move_sheet()))
out('phone-group-menu', 'Phone – choosing the view', page('View menu', chats_tab(), group_menu()))
json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
print('built', [s['id'] for s in screens])
