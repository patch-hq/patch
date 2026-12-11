# Snooze refactor proposals. Desktop screens are Patch's real markup and
# stylesheet captured from the web dev harness into _src/ by _capture.spec.ts
# (copy into packages/web/e2e/, run with KIT_OUT=<this dir>, delete the copy).
# Phone screens use design/_kit/phone/phone.css plus phone-snooze.css, checked
# against phone-*-capture.png (the Android app on a real phone).
# Run: python3 build.py
import json, re

CLOCK = ('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" '
         'stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>')


CHEV = ('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
        'stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>')
GEAR = ('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" '
        'stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>')

OPTIONS = [('Until done', ''), None, ('30 minutes', '11:30'), ('1 hour', '12:00'), ('This evening', '17:00'),
           ('Tomorrow morning', 'Thu 09:00'), ('Next week', 'Mon 09:00'), ('Pick a time…', '')]


def block(html, marker):
    i = html.index(marker)
    s = html.rindex('<', 0, i)
    depth = 0
    for m in re.finditer(r'<(/?)div\b[^>]*>', html[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return s, s + m.end()
    raise ValueError(marker)


def sz_head(title, sub, back=False):
    b = f'<div class="sz-back">{CHEV}Snooze</div>' if back else ''
    return (f'<div class="sz-head"><div>{b}<h2 class="display">{title}</h2><div class="sub">{sub}</div></div>'
            f'<span class="cog">{GEAR}</span></div>')


def sz_list(sub, hl=None):
    rows = ''.join('<div class="sz-sep"></div>' if o is None else
                   f'<div class="sz-row{" hl" if o[0] == hl else ""}"><span>{o[0]}</span><span class="at">{o[1]}</span></div>'
                   for o in OPTIONS)
    return f'<div class="sz">{sz_head("Snooze", sub)}{rows}<div class="sz-rule">Snoozed chats run in the background</div></div>'


def sz_goal(sub, goal):
    return (f'<div class="sz">{sz_head("Set goal to snooze", sub, True)}<div class="sz-body">'
            f'<textarea class="sz-goal">{goal}</textarea>'
            '<div class="sz-foot"><button class="sz-btn pri">Snooze</button></div></div></div>')


def sz_custom(sub):
    return (f'<div class="sz">{sz_head("Pick a time", sub, True)}<div class="sz-body">'
            '<div class="sz-when"><div class="sz-in">Thu 22 Oct</div><div class="sz-in">14:30</div></div>'
            '<div class="sz-foot"><button class="sz-btn pri">Snooze until Thu 14:30</button></div></div></div>')


def edited_grid(base):
    s, e = block(base, 'class="snooze-run"')
    base = base[:s] + base[e:]
    base = re.sub(r'<label class="snooze-slider".*?</label>', '', base, flags=re.S)
    return base.replace('Snoozed chats keep running and reappear when scheduled', 'Snoozed chats run in the background')


def with_sheet(base, sheet):
    s, e = block(base, 'class="snooze-sheet"')
    return base[:s] + sheet + base[e:]


def page(title, body, css=('real.css', 'proposal.css')):
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    body = re.sub(r'<script.*?</script>', '', body, flags=re.S)
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title>{links}</head><body>{body}</body></html>')


def src(n): return open(f'_src/{n}.html').read()


screens = []


def out(fid, name, html):
    open(f'{fid}.html', 'w').write(html)
    screens.append({'id': fid, 'name': name, 'path': f'{fid}.html'})


# ---------- desktop ----------
out('index', 'Desktop · snooze a chat, now', page('now', src('sheet-before')))
SHEET = src('sheet-before')
out('sheet', 'Desktop · snooze a chat, proposed', page('proposed', edited_grid(SHEET)))
out('sheet-list', 'Desktop · snooze a chat, alternative: one list', page('alternative', with_sheet(SHEET, sz_list('Migrate billing', 'Tomorrow morning'))))
out('goal-now', 'Desktop · until done, goal step now', page('now', src('goal-before')))
out('goal', 'Desktop · until done, goal step proposed',
    page('proposed', with_sheet(SHEET, sz_goal('Migrate billing', 'Finish the billing migration and get it reviewed'))))
out('custom', 'Desktop · pick a time, proposed', page('proposed', with_sheet(SHEET, sz_custom('Migrate billing'))))
out('project-sheet', 'Desktop · snooze a project, proposed', page('proposed', with_sheet(SHEET, sz_list('work · 3 chats'))))

needs = src('needs-base')
banner = ('<div class="archived-banner" role="status"><span class="archived-banner-label">'
          f'{CLOCK.replace("<svg ", "<svg width=14 height=14 ")}Snoozed until done</span>'
          '<button type="button" class="archived-unarchive-btn">Unsnooze</button></div>')
m = re.search(r'<main class="chat-main"[^>]*>', needs)
needs = needs[:m.end()] + banner + needs[m.end():]
row = ('<a class="sb-row active" aria-selected="true" href="#"><span class="badge badge-permission"></span>'
       '<span class="name">question-fixture</span><span class="proposal-chip">' + CLOCK + 'snoozed until done</span>'
       '<span class="row-when"><span class="when-time mono">now</span></span></a>')
i = needs.index('<a class="sb-row"')
needs = needs[:i] + row + needs[i:]
out('needs', 'Desktop · snoozed chat needs you (new)', page('needs', needs))

out('back-now', 'Desktop · back from a snooze, now', page('now', src('back-before')))
out('back', 'Desktop · back from a snooze, proposed',
    page('proposed', re.sub(r'<span class="snooze-back-pill"[^>]*>.*?</span>', '',
        re.sub(r'snooze-back-line is-ask([^>]*>)waiting on you since 21:14', r'snooze-back-line\1still running', src('back-after')), flags=re.S)))
out('project-now', 'Desktop · whole project snoozed, now', page('now', src('project-before')))
out('project', 'Desktop · whole project snoozed, proposed', page('proposed', src('project-after').replace(
    '<span>2 snoozed</span><span>back Thu 11:00</span>',
    CLOCK + '<span>2 snoozed</span><span class="t">back Thu 11:00</span>')))

# ---------- phone ----------
PCSS = ('phone.css', 'phone-snooze.css')


def phone(title, body): return page(title, f'<div class="screen">{body}</div>', PCSS)


def card(name, preview, dot='', extra='', chip=''):
    c = f'<span class="chip">⏰ {chip}</span>' if chip else ''
    return (f'<div class="p-c"><span class="dot {dot}"></span><div class="nm">{name}{c}</div>'
            f'<span class="more">•••</span><div class="pv">{preview}</div>{extra}</div>')


TOP = ('<div class="p-top"><div class="p-pill">All chats <span>⌄</span></div>'
       '<div class="p-pill">Group by project <span>⌄</span></div></div>')
NAV = ('<div class="p-nav"><span class="on">Chats</span><span>Jobs</span><span>＋</span>'
       '<span>Files</span><span>Settings</span></div>')
LIST = (card('Refactor error handling', 'You: …listing them in order and index.html first.')
        + card('Delivery Monitor Setup', 'The newest one is PLTFND-7024. It went in on 9 Dec…')
        + card('Throwaway test chat', 'You: This is a throwaway test chat. Reply with the single word ready.'))


def grid_sheet(sub='Throwaway test chat', on='Tomorrow 9am'):
    tiles = ''.join(f'<div class="p-pre{" on" if l == on else ""}"><div class="l">{l}</div><div class="t">{t}</div></div>'
                    for l, t in PRESETS)
    return (f'<div class="p-dim"></div><div class="p-sheet"><div class="p-grab"></div><span class="p-cog">⚙</span><h2>Snooze</h2>'
            f'<div class="sub">{sub}</div><div class="p-grid">{tiles}</div>'
            '<div class="p-rule">Snoozed chats run in the background</div>'
            '<div class="p-sa"><span>Cancel</span><span class="go">⏰ Snooze until Fri 09:00</span></div></div>')


def sheet(sub='Throwaway test chat'):
    rows = ''.join('<div class="p-sep"></div>' if o is None else
                   f'<div class="p-opt"><span>{o[0]}</span><span class="t">{o[1]}</span></div>' for o in OPTIONS)
    return (f'<div class="p-dim"></div><div class="p-sheet"><div class="p-grab"></div><span class="p-cog">⚙</span><h2>Snooze</h2>'
            f'<div class="sub">{sub}</div>{rows}<div class="p-rule">Snoozed chats run in the background</div></div>')


PRESETS = [('30 minutes', '17:26'), ('1 hour', '17:56'), ('5pm', '17:00'), ('Tomorrow 9am', 'Fri 09:00'),
           ('1 day', 'Fri 16:56'), ('Next Monday', 'Mon 09:00'), ('Until complete', 'when done'), ('Custom…', '')]

out('phone-sheet-now', 'Phone · snooze sheet, now (real capture)',
    page('now', '<img src="phone-sheet-capture.png" style="display:block;max-width:100%;max-height:100vh;margin:0 auto">', ()))
out('phone-sheet', 'Phone · snooze sheet, proposed',
    phone('sheet', TOP + f'<div class="p-lst">{LIST}</div>' + NAV + grid_sheet()))
out('phone-sheet-list', 'Phone · snooze sheet, alternative: one list',
    phone('sheet-list', TOP + f'<div class="p-lst">{LIST}</div>' + NAV + sheet()))
out('phone-goal', 'Phone · until done, goal step proposed',
    phone('goal', TOP + f'<div class="p-lst">{LIST}</div>' + NAV
          + '<div class="p-dim"></div><div class="p-sheet"><div class="p-grab"></div>'
            '<div class="p-bk">‹ Snooze</div><h2>Set goal to snooze</h2>'
            '<div class="sub">Throwaway test chat</div>'
            '<div class="p-ta">Finish the billing migration and get it reviewed</div>'
            '<div class="p-sa end"><span class="go">Snooze</span></div></div>'))
out('phone-needs', 'Phone · snoozed chat needs you (new)',
    phone('needs', TOP + '<div class="p-lst">'
          + card('Refactor Git catch-up', 'Which date library should we use?', 'ask',
                 '<div class="bk mute">⏰ snoozed until done</div>')
          + LIST + '</div>' + NAV))
out('phone-needs-open', 'Phone · snoozed chat needs you, opened (new)',
    phone('needs-open', '<div class="p-head"><span class="back">‹</span><div class="titles"><div class="folder">portfolio · Mac</div>'
          '<div class="title">Refactor Git catch-up</div></div></div>'
          '<div class="p-ban"><span>⏰ Snoozed until done</span><span class="u">Unsnooze</span></div>'
          '<div class="p-q"><span class="k">LIBRARY</span><div class="qq">Which date library should we use?</div>'
          '<div class="o">date-fns</div><div class="o">Luxon</div><div class="o">Other</div></div>'
          '<div style="flex:1"></div><div class="p-comp" style="margin:12px 16px;border:1px solid var(--divider);border-radius:14px;padding:12px;color:var(--ink3)">Type a message</div>'))
out('phone-back', 'Phone · back from a snooze (unchanged, for reference)',
    phone('back', TOP + '<div class="p-lst">'
          + card('Migrate billing', 'All four passes done; the shadow totals match.', extra='<div class="bk">finished 03:52</div>')
          + card('Fix flaky checkout', 'Retrying the payment provider, pass 3 of 5', extra='<div class="bk" style="color:var(--ink3)">still running</div>')
          + LIST + '</div>' + NAV))
out('phone-project', 'Phone · whole project snoozed, proposed',
    phone('project', TOP + '<div class="p-lst"><div class="p-grp">PORTFOLIO</div>' + LIST
          + '<div class="p-grp">WORK</div><div class="p-snz"><span>⏰ 2 snoozed</span><span>back Thu 11:00</span></div></div>' + NAV))

json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
print(len(screens), 'screens')
