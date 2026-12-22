# Agent reports: screens built from Patch's REAL markup and stylesheet,
# captured from the web dev harness into _src/ (design/_kit/capture-web.mjs).
# Only the page body being redesigned is swapped; proposal.css holds new bits.
# Phone screens use the kit's phone.css (the Android app's look as HTML).
# Run: python3 build.py
import json, re

SRC = {k: open(f'_src/{k}.html', errors='ignore').read() for k in ['inbox', 'triage', 'chat', 'waiting']}


def lucide(body, size=16, sw=2, cls=''):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" '
            f'fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" '
            f'stroke-linejoin="round" class="lucide {cls}" aria-hidden="true">{body}</svg>')


OPEN = lucide('<path d="M7 7h10v10"></path><path d="M7 17 17 7"></path>', cls='lucide-arrow-up-right')
CHECK = lucide('<path d="M20 6 9 17l-5-5"></path>', 14, cls='lucide-check')
READ = lucide('<path d="M18 6 7 17l-5-5"></path><path d="m22 10-7.5 7.5L13 16"></path>', cls='lucide-check-check')
CHEV = lucide('<path d="m6 9 6 6 6-6"></path>', 14)
BACK = lucide('<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', 22)
ARROW_R = lucide('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', 18)

# ---- the reports (one data set, drawn everywhere) ----
R_EMAIL = dict(
    id='r1', chat='Morning email', when='2h ago',
    title='3 emails need a reply today',
    body='<ul><li><strong>Ruth</strong>: Saturday plans, wants an answer tonight</li>'
         '<li><strong>Plumber</strong>: boiler service quote, £340</li>'
         '<li><strong>Council</strong>: parking permit renews 3 January</li></ul>'
         '<p>Filed 14 newsletters and 6 receipts.</p>')
R_BUGS = dict(
    id='r2', chat='Nightly bug hunt', when='5h ago',
    title='2 new bugs filed',
    body='<ul><li>Jobs page: Run now does nothing on an expired job</li>'
         '<li>Phone: the Pads list never finishes loading offline</li></ul>'
         '<p>Both are in Patch Updates.</p>')
R_CULTURE = dict(
    id='r3', chat='Culture week', when='Yesterday',
    title='This week in Bristol',
    body='<p>Three films worth booking; the Watershed one sells out Friday.</p>')


def inbox_card(r, done=False):
    return (f'<article class="inbox-card report-card{" is-done" if done else ""}" data-kind="report" '
            f'data-testid="inbox-card-{r["id"]}">'
            f'<header class="inbox-card-head"><span class="inbox-from report-from">{r["chat"]}</span>'
            f'<span class="inbox-when">{r["when"]}</span>'
            f'<button type="button" class="triage-open" aria-label="Open chat" title="Open chat">{OPEN}</button>'
            f'</header><h2 class="inbox-title">{r["title"]}</h2>'
            f'<div class="inbox-body md">{r["body"]}</div>'
            + ('' if done else f'<button type="button" class="btn btn-lg inbox-tick">{CHECK} Done</button>')
            + '</article>')


def swap(html, start, end_tag, new):
    i = html.index(start)
    s = html.rindex('<', 0, i)
    e = html.index(end_tag, s) + len(end_tag)
    return html[:s] + new + html[e:]


def page(title, body):
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    body = re.sub(r'<script.*?</script>', '', body, flags=re.S)
    body = body.replace('<vite-error-overlay></vite-error-overlay>', '')
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>'
            f'<link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head>'
            f'<body>{body}</body></html>')


def nav(html, active):
    """Sidebar's lower nav: Inbox row (the switch is on), the page in view lit."""
    html = html.replace(' class="nav-row active"', ' class="nav-row "')
    if 'nav-inbox' not in html:
        html = html.replace(
            '<a href="/app/waiting"',
            '<a href="/app/inbox" class="nav-row " data-testid="nav-inbox" draggable="true">Inbox</a>'
            '<a href="/app/waiting"')
    return html.replace(f'class="nav-row " data-testid="nav-{active}"',
                        f'class="nav-row active" data-testid="nav-{active}"')


# ---- 1. Inbox: open questions (the real decision deck, as Waiting draws it), then reports ----
w = SRC['waiting']
ds = w.index('<div class="dc-deck">')
depth = 0
for m in re.finditer(r'<(/?)div\b[^>]*>', w[ds:]):
    depth += -1 if m.group(1) else 1
    if depth == 0:
        DECK = w[ds:ds + m.end()]
        break
DECK = re.sub(r'<div class="dc-images">.*?</div>', '', DECK, count=1, flags=re.S)
DECK = DECK.replace('1 of 5', '1 of 2')
inbox_main = (
    '<main class="inbox-route" data-testid="inbox-route"><header class="route-head">'
    '<span class="inbox-count">4 waiting</span></header>'
    '<div class="inbox-list">'
    + DECK
    + inbox_card(R_EMAIL) + inbox_card(R_BUGS)
    + f'<section><button type="button" class="jobs-section-head report-done-head">'
      f'Done<span class="pads-count">12</span>{CHEV}</button></section>'
    + '</div></main>')
inbox = nav(swap(SRC['inbox'], 'class="inbox-route"', '</main>', inbox_main), 'inbox')
inbox = inbox.replace('data-testid="tab-', 'data-testid="tab-', 1)

# ---- 2. Triage: a report shows the report, not the agent's last message ----
t = SRC['triage']
first = t.index('<section class="triage-card"')
cards = []
pos = first
for _ in range(3):
    s = t.index('<section class="triage-card"', pos)
    e = t.index('</section>', s) + len('</section>')
    cards.append(t[s:e])
    pos = e
tpl = cards[0]
composer = tpl[tpl.index('<form class="composer"'):tpl.index('</form>') + 7]
_send = re.search(r'<button type="submit" class="send-btn".*?</button>', composer, re.S).group(0)
_head = composer[:composer.index('<div class="composer-actions">')]
composer = (_head.replace('<form class="composer"', '<form class="composer is-compact"', 1)
            + _send + '</div></form>')


def triage_card(chip, title, when, inner, cls=''):
    return (f'<section class="triage-card{cls}" data-testid="triage-card"><header class="triage-card-head">'
            f'<h2 class="triage-title">{title}</h2>'
            f'<span class="triage-when">{when}</span>'
            f'<button type="button" class="triage-open" aria-label="Mark read" title="Mark read">{READ}</button>'
            f'<button type="button" class="triage-open" aria-label="Open chat" title="Open chat">{OPEN}</button>'
            f'</header><div class="msg msg-assistant triage-message">{inner}</div>{composer}</section>')


REPORT_INNER = (f'<div class="msg-content-row"><div class="content md report-in-triage">'
                f'<h3 class="report-title">{R_EMAIL["title"]}</h3>{R_EMAIL["body"]}</div></div>')
LAST_INNER = ('<div class="msg-content-row"><div class="content md"><p>The quote looks fair for a '
              'service plus a flue check. Want me to book the 9th, or hold off until the new year?</p>'
              '</div></div>')
triage_main = (
    '<main class="triage-route" data-testid="triage-route"><div class="triage-list">'
    + triage_card('Report', R_EMAIL['chat'], R_EMAIL['when'], REPORT_INNER)
    + triage_card('Question', 'Boiler service', '3h ago', LAST_INNER)
    + '</div></main>')
triage = nav(swap(t, 'class="triage-route"', '</main>', triage_main), 'triage')

# ---- 3. The chat: the working stays in the transcript, the report is one block ----
c = SRC['chat']
user_s = c.index('<div class="msg msg-user')
user_e = c.index('<div class="msg msg-assistant')
USER = c[user_s:user_e]
USER = re.sub(r'<div class="content md" data-testid="msg-content">.*?</div>',
              '<div class="content md" data-testid="msg-content"><p>Morning email check</p></div>',
              USER, count=1, flags=re.S)


def tool(text):
    return (f'<div class="tool-call" data-open="false"><button type="button" class="tool-summary">'
            f'<span class="tool-chevron" aria-hidden="true">▸</span>'
            f'<span class="tool-summary-text">{text}</span></button></div>')


def said(text):
    return (f'<div class="msg msg-assistant"><div class="msg-content-row"><div class="content md">'
            f'<p>{text}</p></div></div></div>')


report_block = (
    f'<article class="report-block" data-testid="report-block"><header class="inbox-card-head">'
    f'<span class="inbox-chip">Report</span><span class="inbox-from"></span>'
    f'<span class="inbox-when">07:02</span></header><h2 class="inbox-title">{R_EMAIL["title"]}</h2>'
    f'<div class="inbox-body md">{R_EMAIL["body"]}</div></article>')
stream = ('<div class="chat-stream-content">' + USER
          + said('Checking the inbox since yesterday 07:00.')
          + tool('Searched mail · 47 messages')
          + tool('Read 9 threads')
          + said('Ruth\'s is the only one with a deadline. The plumber\'s quote matches last year\'s, so '
                 'nothing odd there. Filing the newsletters and receipts.')
          + tool('Labelled 20 messages')
          + report_block
          + '</div>')
cs = c.index('<div class="chat-stream-content">')
ce = c.index('</section><form class="composer"')
chat = c[:cs] + stream + c[ce:]
chat = nav(chat.replace("July Seasonal Food", "Morning email"), 'none')

pages = {
    'index.html': page('Inbox', inbox),
    'triage.html': page('Triage', triage),
    'chat.html': page('In the chat', chat),
}

# ---- phone (Android app, phone.css) ----


def phead(title, right=''):
    return (f'<div class="pr-head"><span class="back">{BACK}</span><span class="pr-title">{title}</span>'
            f'<span class="pr-count">{right}</span></div>')


def pcard(r):
    return (f'<article class="pr-card"><div class="pr-meta"><span>{r["chat"]}</span><span>{r["when"]}</span></div>'
            f'<h2 class="pr-rtitle">{r["title"]}</h2><div class="pr-body">{r["body"]}</div>'
            f'<div class="pr-acts"><span class="pr-btn">{CHECK} Done</span>'
            f'<span class="pr-btn">Open chat {ARROW_R}</span></div></article>')


def phone(title, inner):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>'
            f'<link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css"></head>'
            f'<body><div class="screen">{inner}</div></body></html>')


X = lucide('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 20)
PD = open('_src/phone-decision.html').read().replace('5 of 5', '1 of 2')
PD = PD.replace('<span class="dis">Dismiss this one</span>', '')
PD = PD.replace('</div><div class="pd-body">', f'<span class="dis x" aria-label="Dismiss" title="Dismiss">{X}</span></div><div class="pd-body">', 1).replace(
    '<div class="pd-body">', '<div class="pd-body"><div class="pd-chat">Christmas shopping</div>')
pages['phone-inbox.html'] = phone('Phone: Inbox', phead('Inbox', '4 waiting') + '<div class="pr-list">'
                                  + PD
                                  + pcard(R_EMAIL) + pcard(R_BUGS)
                                  + '</div>')
pages['phone-report.html'] = phone('Phone: from the notification', phead('Report')
                                   + '<div class="pr-list pr-one">' + pcard(R_EMAIL) + '</div>')
pages['phone-triage.html'] = phone(
    'Phone: Triage', phead('Triage', f'<span class="pr-open">Open chat {ARROW_R}</span>')
    + f'<div class="pr-tri"><div class="pr-tri-name"><span class="pr-grow">{R_EMAIL["chat"]}</span></div>'
      f'<h2 class="pr-rtitle">{R_EMAIL["title"]}</h2><div class="pr-body">{R_EMAIL["body"]}</div></div>'
      '<div class="pr-reply"><div class="pr-input"></div><div class="pr-send">Send</div></div>')

MORE = lucide('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>', 24)
pages['phone-chat.html'] = phone(
    'Phone: in the chat',
    f'<div class="p-head"><span class="back">{lucide("<path d=\'m15 18-6-6 6-6\'/>", 24)}</span><div class="titles">'
    '<div class="folder">portfolio · Mac</div><div class="title">Morning email</div></div>'
    f'<span class="ic">{MORE}</span></div><div class="p-stream"><div class="spacer"></div>'
    '<div class="p-user"><div class="b">Morning email check</div></div>'
    '<div class="p-agent"><p>Checking the inbox since yesterday 07:00.</p></div>'
    '<div class="p-work" data-done="true"><div class="h">Searched mail, read 9 threads</div></div>'
    "<div class=\"p-agent\"><p>Ruth's is the only one with a deadline. Filing the newsletters and receipts.</p></div>"
    f'<article class="pr-card pr-inchat"><div class="pr-meta"><span class="pr-chip">Report</span><span>07:02</span></div>'
    f'<h2 class="pr-rtitle">{R_EMAIL["title"]}</h2><div class="pr-body">{R_EMAIL["body"]}</div></article>'
    '</div><div class="p-comp"><div class="p-input"><span class="ph">Message</span></div></div>')

for name, html in pages.items():
    open(name, 'w').write(html)

json.dump({'screens': [
    {'id': 'inbox', 'name': 'Inbox: questions and reports', 'path': 'index.html'},
    {'id': 'triage', 'name': 'Triage: a report in the queue', 'path': 'triage.html'},
    {'id': 'chat', 'name': 'In the chat: working, then the report', 'path': 'chat.html'},
    {'id': 'phone-inbox', 'name': 'Phone: Inbox', 'path': 'phone-inbox.html'},
    {'id': 'phone-report', 'name': 'Phone: opened from the notification', 'path': 'phone-report.html'},
    {'id': 'phone-triage', 'name': 'Phone: Triage', 'path': 'phone-triage.html'},
    {'id': 'phone-chat', 'name': 'Phone: in the chat', 'path': 'phone-chat.html'},
]}, open('pad.json', 'w'), indent=1)
print('built', ', '.join(pages))
