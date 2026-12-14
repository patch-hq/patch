# Webhook subscriptions: Pad screens built from Patch's real markup.
#   _shell.html + real.css + jobs.css  the Jobs page and editor styles (design/jobs-refactor)
#   _chat.html + goal.css              a chat with the goal row (design/goal-refactor)
#   inbound.css                        the real "message not from you" row (packages/web timeline.css on main)
#   phone.css                          the Android app's look (design/_kit/phone)
# Patch already has webhook addresses (own URL, secret and check, any number of jobs on one).
# These screens add: addresses as their own list, a request log, chats subscribing to one or
# more addresses, and which chats may. New styles live in queues.css / queues-phone.css.
import json, re

screens = []
HEAD = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" '
        'content="width=device-width,initial-scale=1">')


def out(fid, name, html):
    open(f'{fid}.html', 'w').write(html)
    screens.append({'id': fid, 'name': name, 'path': f'{fid}.html'})


# ------------------------------------------------------------------ data
WEBHOOKS = [
    # name, sender preset
    ('Gmail relay', 'Bearer token'),
    ('WhatsApp bridge', 'Bearer token'),
    ('SMS bridge', 'Bearer token'),
    ('Phone', 'Bearer token'),
    ('Doorbell', 'Home Assistant'),
    ('GitHub', 'GitHub'),
    ('Todoist', 'Todoist'),
]

REQUESTS = [
    # time, preview, woke
    ('10:42', '{"app":"Royal Mail","title":"Out for delivery","text":"Your parcel from Lakeland is out for delivery…', 'Christmas parcels'),
    ('10:39', '{"app":"Monzo","title":"Payment","text":"You paid £4.20 at Bakesmiths"}', 'Bank alerts'),
    ('10:31', '{"app":"Home Assistant","text":"Washing machine finished"}', ''),
    ('10:27', '{"app":"Tally","title":"Daily count","text":"3 logged today"}', ''),
    ('10:20', '{"app":"Evri","title":"On its way","text":"Your parcel from John Lewis is on its way"}', 'Christmas parcels'),
]
PAYLOAD = """{
  "app": "Royal Mail",
  "package": "uk.co.royalmail.app",
  "title": "Out for delivery",
  "text": "Your parcel from Lakeland is out for delivery. Expected 11:00–13:00",
  "postedAt": "2026-12-12T10:42:07Z"
}"""

LISTENING = [
    # name, kind, description
    ('Christmas parcels', 'Chat', 'Delivery updates from Royal Mail, Evri, DPD, Amazon and six shops'),
    ('Plumber reply', 'Chat', 'Anything from Dave Pipes'),
    ('Bank alerts', 'Job', 'Monzo payments over £100'),
]

SUBSCRIBED = 'Personal messages webhooks'
FILTER = ('payload.app in ["Royal Mail","Evri","DPD","Amazon Shopping"] or\n'
          '$contains(payload.from, /royalmail|evri|dpd|amazon|lakeland|johnlewis|etsy|waterstones|muji/i)')

FUNNEL = ('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" '
          'stroke-linejoin="round"><path d="M10 20a1 1 0 0 0 .55.9l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .52-1.34L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.74 1.67l7.22 7.99A2 2 0 0 1 10 14z"/></svg>')
WEBHOOK_IC = ('<svg class="inbound-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2"/>'
              '<path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06"/><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"/></svg>')
COPY = ('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
        '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>')
TRASH = ('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
         '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>')
EYE = ('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
       '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>')
ROT = ('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
       '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>')


def ib(icon, label):
    return f'<button class="jp-btn q-ib" title="{label}" aria-label="{label}">{icon}</button>'


CHEV = '<svg class="inbound-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>'


# ------------------------------------------------------------------ desktop: Jobs page shell
shell = open('_shell.html').read()
TAB_RE = re.compile(r'<div role="tab".*?</button></div>', re.S)


def tab(t, active=False):
    return (f'<div role="tab" class="pane-tab{" active" if active else ""}" title="{t}"><span class="pane-tab-title">{t}</span>'
            f'<button type="button" class="pane-tab-close">×</button></div>')


def page(fid, name, tabs, content):
    s = TAB_RE.sub(lambda m: ''.join(tab(t, a) for t, a in tabs), shell, count=1).replace('{{CONTENT}}', content)
    out(fid, name, HEAD + '<link rel=stylesheet href=real.css><link rel=stylesheet href=jobs.css>'
        '<link rel=stylesheet href=queues.css></head><body>' + s + '</body></html>')


def seg(items, on, cls='q-seg'):
    return f'<div class="{cls}">' + ''.join(f'<b class="{"on" if i == on else ""}">{i}</b>' for i in items) + '</div>'


def fl(label, inner):
    return f'<label class="fl"><span>{label}</span>{inner}</label>'


GROUPS = [
    ('Personal messages', ['Gmail relay', 'WhatsApp bridge', 'SMS bridge', 'Phone', 'Doorbell']),
    ('Work messages', ['Teams', 'Outlook']),
    ('', ['GitHub', 'Todoist']),
]
PRESET = dict(WEBHOOKS) | {'Teams': 'Bearer token', 'Outlook': 'Bearer token'}


MEMBERS = {
    'Gmail relay': ['Personal messages', 'All messages'], 'WhatsApp bridge': ['Personal messages', 'All messages'],
    'SMS bridge': ['Personal messages', 'All messages'], 'Phone': ['Personal messages', 'All messages'],
    'Doorbell': ['Personal messages'], 'Teams': ['Work messages', 'All messages'], 'Outlook': ['Work messages', 'All messages'],
    'GitHub': [], 'Todoist': [],
}
GROUP_NAMES = ['Personal messages', 'Work messages', 'All messages']
CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'


def box(state):
    return f'<span class="q-box {state}">{CHECK if state == "on" else ("–" if state == "some" else "")}</span>'


def wrow(n, sel=False):
    chips = ''.join(f'<span class="q-gchip">{g}</span>' for g in MEMBERS[n])
    return (f'<li class="q-row q-sel{" on" if sel else ""}">{box("on" if sel else "")}<span class="nm">{n}</span>'
            f'<span class="q-gchips">{chips}</span><span class="q-preset">{PRESET[n]}</span><span class="q-go">›</span></li>')


def webhooks_list(selected=(), groups_menu=False, group=None, group_menu=False):
    names = [n for n in MEMBERS if group is None or group in MEMBERS[n]]
    filt = '<div class="q-chips q-gfilter">' + ''.join(
        f'<b class="{"on" if g == (group or "All") else ""}">{g}</b>' for g in ['All'] + GROUP_NAMES) + '<b class="q-newg">+ New group</b><b class="q-editg">Edit groups</b></div>'
    bar = ''
    if selected:
        bar = (f'<div class="q-selbar"><span>{len(selected)} selected</span><span class="sp"></span>'
               '<button class="jp-btn small">Groups ▾</button><button class="jp-btn small">Clear</button></div>')
    menu = ''
    if groups_menu:
        def st(g):
            k = sum(g in MEMBERS[n] for n in selected)
            return 'on' if k == len(selected) else ('some' if k else '')
        menu = ('<div class="jp-menu q-gpick">' + ''.join(f'<div>{box(st(g))}{g}</div>' for g in GROUP_NAMES)
                + '<div class="q-sep">New group…</div></div>')
    gmenu = ('<div class="q-gedit"><div class="q-gedit-h">Groups</div>' + ''.join(
        f'<div class="q-gedit-r"><input value="{g}"><span class="q-gedit-n">{sum(g in m for m in MEMBERS.values())} webhooks</span>'
        f'<button class="jp-btn q-ib danger" title="Delete group" aria-label="Delete group">{TRASH}</button></div>' for g in GROUP_NAMES)
        + '<div class="q-rot-a"><button class="jp-btn">Cancel</button><button class="jp-btn primary">Save</button></div></div>') if group_menu else ''
    rows = ''.join(wrow(n, n in selected) for n in names)
    req = f'<div class="q-greq"><a>Requests from {group} ›</a></div>' if group else ''
    return (f'<main class="jp q-page q-rel"><div class="jp-head">{seg(["Jobs", "Webhooks"], "Webhooks")}<span class="sp"></span>'
            '<button class="jp-btn">Chat access</button>'
            '<button class="jp-btn primary"><span class="nj-plus">+</span><span class="nj-t">New webhook</span></button></div>'
            f'{filt}{req}{bar}<ul class="jl q-list">{rows}</ul>{menu}{gmenu}</main>')


LIST = webhooks_list()
page('index', '1 · Jobs → Webhooks: grouped like jobs; a chat can subscribe to a whole group', [('Jobs', True)], LIST)
page('index-select', '1b · Tick several webhooks, set their groups in one go', [('Jobs', True)],
     webhooks_list(selected=('Gmail relay', 'SMS bridge', 'Doorbell'), groups_menu=True))
page('index-group', '1c · One group shown, with its combined requests', [('Jobs', True)],
     webhooks_list(group='Personal messages'))
page('index-edit', '1d · Edit groups: rename or delete any group', [('Jobs', True)],
     webhooks_list(group_menu=True))


QREQ = [
    ('10:42', 'Phone', '{"app":"Royal Mail","title":"Out for delivery","text":"Your parcel from Lakeland is out for delivery…', 'Christmas parcels'),
    ('10:41', 'WhatsApp bridge', '{"chat":"Ruth","group":false,"text":"Are you in later? Need to drop something round"}', ''),
    ('10:39', 'Phone', '{"app":"Monzo","title":"Payment","text":"You paid £4.20 at Bakesmiths"}', 'Bank alerts'),
    ('10:38', 'Gmail relay', '{"from":"noreply@evri.com","subject":"Your parcel from John Lewis is on its way"}', 'Christmas parcels'),
    ('10:35', 'WhatsApp bridge', '{"chat":"Broad Walk neighbours","group":true,"text":"Anyone else lost power…', ''),
    ('10:14', 'Doorbell', '{"event":"press"}', ''),
]


def qhead(on):
    return ('<div class="q-crumb">Webhook group</div><div class="q-title"><h1>Personal messages</h1>' + ('<span class="q-today">531 today</span>' if on == 'Requests' else '') + '</div>'
            + seg(['Requests', 'Listening'], on))


def queue_requests():
    rows = ''.join(f'<div class="q-ev q-ev4"><span class="t">{t}</span><span class="f">{w}</span><span class="x q-pre">{p}</span>'
                   + (f'<span class="q-by">{by}</span>' if by else '<span></span>') + '</div>' for t, w, p, by in QREQ)
    return (f'<main class="jp q-page">{qhead("Requests")}<label class="q-flabel">Test a filter</label>'
            '<div class="q-filter"><textarea spellcheck="false" wrap="off" rows="1" placeholder="payload.app = &quot;Royal Mail&quot;"></textarea></div>'
            f'<section class="jp-card q-evs">{rows}</section></main>')


page('queue', '1a · Group: every request from its webhooks in one log', [('Jobs', False), ('Personal messages', True)], queue_requests())


def whead(on):
    return ('<div class="q-crumb">Webhooks</div><div class="q-title"><h1>Phone</h1>' + ('<span class="q-today">364 today</span>' if on == 'Requests' else '') + '</div>'
            + seg(['Requests', 'Listening', 'Settings'], on))


def req_row(t, preview, by, open_=False):
    tag = f'<span class="q-by">{by}</span>' if by else ''
    r = (f'<div class="q-ev{" sel" if open_ else ""}"><span class="t">{t}</span>'
         f'<span class="x q-pre">{preview}</span>{tag}</div>')
    if open_:
        r += ('<div class="q-detail"><div class="q-d-box"><pre class="q-d-json">' + PAYLOAD + f'</pre><button class="q-copy" title="Copy">{COPY}</button></div>'
              '<div class="q-d-foot"><span class="q-d-woke">Woke</span><span class="q-by">Christmas parcels</span></div></div>')
    return r


def requests(test=False):
    filt = ('<label class="q-flabel">Test a filter</label>'
            f'<div class="q-filter"><textarea spellcheck="false" wrap="off" rows="1" placeholder="payload.app = &quot;Royal Mail&quot;">{FILTER if test else ""}</textarea>'
            + ('<div class="q-try"><b>38 of 9,412</b> in the last 30 days</div>' if test else '')
            + '</div>')
    shown = [e for e in REQUESTS if e[2] == 'Christmas parcels'] if test else REQUESTS
    rows = ''.join(req_row(*e, open_=(i == 0 and not test)) for i, e in enumerate(shown))
    return f'<main class="jp q-page">{whead("Requests")}{filt}<section class="jp-card q-evs">{rows}</section></main>'


page('requests', '2 · Webhook → Requests: the log, one opened', [('Jobs', False), ('Phone', True)], requests())
page('requests-try', '2b · Webhook → Requests: typing a filter narrows the log', [('Jobs', False), ('Phone', True)], requests(True))


def listening_page():
    rows = ''.join(f'<div class="q-w"><div class="q-w-top"><span class="nm">{n}</span><span class="chip">{k}</span>'
                   f'<span class="sp"></span><button class="jp-more">⋯</button></div><div class="q-w-d">{d}</div></div>'
                   for n, k, d in LISTENING)
    return f'<main class="jp q-page">{whead("Listening")}<section class="jp-card">{rows}</section></main>'


page('listening', '3 · Webhook → Listening: the jobs and chats on it', [('Jobs', False), ('Phone', True)], listening_page())

SENDERS = ['Bearer token', 'GitHub', 'GitLab', 'Home Assistant', 'Linear', 'Notion', 'Slack', 'Standard Webhooks', 'Stripe', 'Svix', 'Telegram', 'Todoist', 'Other']


def settings_form(name, url, secret, sender, new=False, rotating=False, old=False):
    title = (f'<div class="q-crumb">Webhooks</div><div class="q-title"><input class="name-in q-name" value="{name}" placeholder="Name"></div>' if new
             else whead('Settings'))
    sec = ('<div class="with-link"><input readonly value="' + ('•' * 24 if not new else secret) + '">'
           + (ib(EYE, 'Show') if not new else '') + ib(COPY, 'Copy')
           + (ib(ROT, 'Rotate secret') if not new else '') + '</div>')
    if old:
        sec += '<div class="q-oldsec">Previous secret still accepted until 13 Dec 10:42 <a>End now</a></div>'
    if rotating:
        sec += ('<div class="q-rot"><div class="q-rot-h">Rotate secret</div>'
                '<label class="q-rot-l">Keep the old secret working for <select><option>No time</option><option>1 hour</option>'
                '<option selected>24 hours</option><option>7 days</option></select></label>'
                '<div class="q-rot-a"><button class="jp-btn">Cancel</button><button class="jp-btn primary">Rotate</button></div></div>')
    return (f'<main class="jp q-page">{title}<form class="form">' +
            fl('Sender', '<select>' + ''.join(f'<option{" selected" if x == sender else ""}>{x}</option>' for x in SENDERS) + '</select>') +
            fl('URL', f'<div class="with-link"><input readonly value="{url}">{ib(COPY, 'Copy')}</div>') +
            fl('Secret', sec) +
            ('<div class="bar"><button class="jp-btn primary">Create</button><button class="jp-btn">Cancel</button></div>' if new else
             '<div class="bar"><button class="jp-btn primary">Save</button><span class="sp"></span>'
             '<button class="jp-btn q-danger">Delete</button></div>')
            + '</form></main>')


page('settings', '4 · Webhook → Settings: sender check, URL and secret', [('Jobs', False), ('Phone', True)],
     settings_form('Phone', 'https://patch.example.com/api/webhooks/phone', '', 'Bearer token'))
page('settings-rotate', '4c · Rotate secret: the old one can keep working for a while', [('Jobs', False), ('Phone', True)],
     settings_form('Phone', 'https://patch.example.com/api/webhooks/phone', '', 'Bearer token', rotating=True))
page('settings-rotated', '4d · After rotating: both secrets accepted until the old one ends', [('Jobs', False), ('Phone', True)],
     settings_form('Phone', 'https://patch.example.com/api/webhooks/phone', '', 'Bearer token', old=True))
page('new', '4b · New webhook: pick the sender, copy URL and secret into it', [('Jobs', False), ('New webhook', True)],
     settings_form('', 'https://patch.example.com/api/webhooks/k7f2m9', 'pk_3Qv8Lm2Tz9Rw4Hc6Nb1Xy5', 'Bearer token', new=True))


def access_page():
    def a(n, sub):
        return f'<div class="run"><span class="when nm">{n}</span><span class="what muted">{sub}</span><button class="jp-btn small">Remove</button></div>'
    return ('<main class="jp q-page"><div class="q-crumb">Webhooks</div><div class="q-title"><h1>Chat access</h1></div>'
            '<div class="q-accsel"><span class="l">Chats that can subscribe</span>' + seg(['Any chat', 'Chats I allow'], 'Chats I allow') + '</div>'
            '<section class="jp-card"><h2>Allowed</h2>'
            + a('Christmas parcels', 'Allowed 12 Dec') + a('Plumber reply', 'Allowed 10 Dec') + '</section></main>')


page('access', '5 · Chat access: one list for every webhook', [('Jobs', False), ('Chat access', True)], access_page())


# ------------------------------------------------------------------ desktop: chat
chat = open('_chat.html').read()
chat = chat.replace('<link rel=stylesheet href=proposal.css>',
                    '<link rel=stylesheet href=goal.css><link rel=stylesheet href=inbound.css><link rel=stylesheet href=queues.css>')
chat = chat.replace('Investigate missing video chat feature', 'Christmas parcels')
GROW_RE = re.compile(r'<div class="g-row">.*?</div>', re.S)
STREAM_RE = re.compile(r'(<div class="chat-stream-content">).*?(</section><form)', re.S)
NY_RE = re.compile(r'<div class="ny">.*?<div class="ny-actions">.*?</div></div>', re.S)
assert GROW_RE.search(chat) and STREAM_RE.search(chat) and NY_RE.search(chat)

GOALROW = ('<div class="g-row"><span class="lab">Goal</span><span class="g-pill">4 of 7</span><span class="txt">Every Christmas parcel delivered</span>'
           '<span class="meta">5d</span><span class="g-x">✕</span></div>')


def subrow(open_=False):
    return ('<div class="g-row w-row"><span class="lab">Subscribed</span>'
            f'<span class="txt"><span class="w-src">{SUBSCRIBED}</span>Delivery updates from Royal Mail, Evri, DPD, Amazon and six shops</span>'
            f'<button class="w-ic{" on" if open_ else ""}" title="Filter">{FUNNEL}</button><span class="g-x">✕</span></div>')


WOPEN = '<div class="w-open"><pre class="q-json">' + FILTER + '</pre></div>'


def md(*ps):
    return ('<div class="msg msg-assistant"><div class="msg-content-row"><div class="content md">'
            + ''.join(f'<p>{p}</p>' for p in ps) + '</div></div></div>')


def inbound(open_=False):
    body = (f'<div class="inbound-body"><pre class="w-payload">{PAYLOAD}</pre></div>') if open_ else ''
    return (f'<div class="inbound{" open" if open_ else ""}" data-kind="automatic"><button type="button" class="inbound-row" aria-expanded="{str(open_).lower()}">'
            f'{WEBHOOK_IC}<span class="inbound-chip">Automatic</span><span class="inbound-name">Phone webhook</span>'
            '<span class="inbound-sum">Delivery updates from Royal Mail, Evri, DPD, Amazon and six shops</span>'
            f'<span class="inbound-time">10:42</span>{CHEV}</button>{body}</div>')


REPLY = md('Lakeland is out for delivery with Royal Mail, due between 11 and 1. That makes four of seven on their way or here.',
           'Still waiting on the Etsy print, the Waterstones order and the Muji calendar.')


def chatpage(fid, name, rows, stream, comp=''):
    h = GROW_RE.sub(lambda m: rows, chat, count=1)
    h = STREAM_RE.sub(lambda m: m.group(1) + stream + '</div>' + m.group(2), h, count=1)
    h = NY_RE.sub(lambda m: comp, h, count=1).replace('Answer, or say what to change', 'Message')
    out(fid, name, h)


chatpage('chat', '6 · Chat: subscribed, and a request that woke it', GOALROW + subrow(), inbound() + REPLY)
chatpage('chat-open', '6b · Chat: filter and request opened', GOALROW + subrow(True) + WOPEN, inbound(True) + REPLY)

ASK = ('<div class="ny q-ask"><div class="q-ask-b">Subscribe to the <b>Personal messages</b> webhooks for delivery updates from Royal Mail, Evri, DPD, Amazon and six shops?</div>'
       '<div class="ny-actions"><span class="sp"></span><span class="b">Refuse</span><span class="b pri">Allow</span></div></div>')
chatpage('chat-ask', '7 · Chat: asking to subscribe', GOALROW,
         md('I\'ve found seven orders in your email due before Christmas. I\'ll subscribe to your messages for their delivery updates.'), ASK)


# ------------------------------------------------------------------ phone
def phone(fid, name, body):
    out(fid, name, HEAD + '<link rel=stylesheet href=phone.css><link rel=stylesheet href=goal.css>'
        '<link rel=stylesheet href=queues-phone.css></head><body><div class="screen">' + body + '</div></body></html>')


def phead(title, folder=''):
    f = f'<div class="folder">{folder}</div>' if folder else ''
    return f'<div class="p-head"><span class="back">‹</span><div class="titles">{f}<div class="title">{title}</div></div><span class="ic">•••</span></div>'


phone('phone-webhooks', '1p · Phone: Jobs → Webhooks', phead('Jobs') + '<div class="pq">' + seg(['Jobs', 'Webhooks'], 'Webhooks')
      + '<div class="pq-chips">' + ''.join(f'<b class="{"on" if g == "All" else ""}">{g}</b>' for g in ['All'] + GROUP_NAMES) + '</div>'
      + '<div class="pq-card">'
      + ''.join(f'<div class="pq-row"><span class="m"><b>{n}</b><span>{", ".join(MEMBERS[n]) or PRESET[n]}</span></span><span class="go">›</span></div>' for n in MEMBERS)
      + '</div></div>')

pev = ''.join(f'<div class="pq-ev"><div class="top"><span class="x q-pre">{preview}</span><span class="tm">{t}</span></div>'
              + (f'<div class="by">Woke {by}</div>' if by else '') + '</div>'
              for t, preview, by in REQUESTS)
phone('phone-requests', '2p · Phone: webhook requests', phead('Phone', 'Webhook') + '<div class="pq">'
      + seg(['Requests', 'Listening', 'Settings'], 'Requests') + f'<div class="pq-card">{pev}</div></div>')

PGOAL = '<div class="p-goal">◎ <span class="g-pill">4 of 7</span><span class="t">Every Christmas parcel delivered</span><span>5d</span></div>'
PSUB = f'<div class="p-goal p-watch"><span class="lab">Subscribed</span><span class="t">Delivery updates from Royal Mail, Evri…</span><span class="w-ic">{FUNNEL}</span></div>'
PCOMP = ('<div class="p-comp"><div class="p-input"><span class="ph">Message</span></div><div class="p-tools"><span>📷</span><span>🖼</span>'
         '<span>📎</span><span class="p-model">Opus 5.5 ⌄</span><span class="p-send">↑</span></div></div>')
PINBOUND = ('<div class="p-inbound"><span class="chip">Automatic</span><span class="nm">Phone webhook</span>'
            '<span class="sum">Delivery updates from Royal Mail…</span><span class="tm">10:42</span><span class="chev">›</span></div>')
PSTREAM = ('<div class="p-stream"><div class="spacer"></div>' + PINBOUND +
           '<div class="p-agent"><p>Lakeland is out for delivery with Royal Mail, due between 11 and 1. That makes four of seven on their way or here.</p>'
           '<p>Still waiting on the Etsy print, the Waterstones order and the Muji calendar.</p></div></div>')
phone('phone-chat', '6p · Phone: subscribed chat', phead('Christmas parcels', 'portfolio · home server') + PGOAL + PSUB + PSTREAM + PCOMP)

PASK = ('<div class="p-comp"><div class="ny q-ask"><div class="q-ask-b">Subscribe to the <b>Personal messages</b> webhooks for delivery updates from Royal Mail, Evri, DPD, Amazon and six shops?</div>'
        '<div class="ny-actions"><span class="sp"></span><span class="b">Refuse</span><span class="b pri">Allow</span></div></div>'
        '<div class="p-input"><span class="ph">Message</span></div><div class="p-tools"><span>📷</span><span>🖼</span>'
        '<span>📎</span><span class="p-model">Opus 5.5 ⌄</span><span class="p-send">↑</span></div></div>')
phone('phone-ask', '7p · Phone: asking to subscribe', phead('Christmas parcels', 'portfolio · home server') + PGOAL
      + '<div class="p-stream"><div class="spacer"></div><div class="p-agent"><p>I\'ve found seven orders in your email due before Christmas. '
        'I\'ll subscribe to your messages for their delivery updates.</p></div></div>' + PASK)

order = ['index', 'index-select', 'index-group', 'index-edit', 'queue', 'requests', 'requests-try', 'listening', 'settings', 'settings-rotate', 'settings-rotated', 'new', 'access', 'chat', 'chat-open', 'chat-ask',
         'phone-webhooks', 'phone-requests', 'phone-chat', 'phone-ask']
screens.sort(key=lambda s: order.index(s['id']))
json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
print(len(screens), 'screens')
