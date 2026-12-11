# Manager chat + voice calls, two directions, desktop and phone.
# Desktop: real markup and stylesheet captured from the web harness (_src/call.html + real.css);
# only the chat body, header and call controls are swapped, new styles in proposal.css.
# Phone: the Android app's look (phone.css), new styles in phone-proposal.css.
# Run: python3 build.py
import json, re

SRC = open('_src/call.html').read()


def block(html, marker, tag='div'):
    i = html.index(marker)
    s = html.rindex('<', 0, i)
    depth = 0
    for m in re.finditer(rf'<(/?){tag}\b[^>]*>', html[s:]):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return s, s + m.end()
    raise ValueError(marker)


def cut(html, marker, tag='div', repl=''):
    s, e = block(html, marker, tag)
    return html[:s] + repl + html[e:]


# ---------- icons ----------
def ic(body, size=16, sw=2):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{body}</svg>')

PHONE = '<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>'
MIC = '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>'
PAUSE = '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>'
HANGUP = '<path d="M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2 18 18 0 0 1-12.728-5.272"/><path d="M22 2 2 22"/><path d="M4.76 13.582A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473"/>'
CHEV = '<path d="m9 18 6-6-6-6"/>'
CHEVD = '<path d="m6 9 6 6 6-6"/>'
CHECK = '<path d="M20 6 9 17l-5-5"/>'
SWAP = '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>'
LIST = '<path d="M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13"/>'
DOTS = '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>'
BACK = '<path d="m15 18-6-6 6-6"/>'
SEARCH = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>'
EAR = '<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/>'
INFO = '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
SEND = '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>'
PLUS = '<path d="M5 12h14"/><path d="M12 5v14"/>'
SLIDERS = '<circle cx="12" cy="12" r="10"/><path d="m12 12 4-4"/>'


# ---------- what it was told (shared content) ----------
VOICE_PROMPT = ("You are the voice of this account's Manager. You talk to the user's other chats on their behalf: "
                "look them up, read where they stand, pass messages. Answer questions yourself from this conversation. "
                "Act directly on quick requests (tasks, calendar). Hand real work to the Manager's agent with ask_agent. "
                "Keep replies to a sentence or two; say plainly when something failed.")
AGENT_PROMPT = ("You are the Manager. Your work is talking to the user's other chats: list them, read their latest, "
                "message them, and keep the user's picture of what is going on accurate. You do not do project work yourself; "
                "you pass it to the right chat. Report what each chat answered, in plain words.")
ROSTER = [('Release notes review', 'working', 'now'), ('Voice call fixes', 'working', '1m'),
          ('Provider settings', 'idle', '7m'), ('Boiler diagnosis', 'idle', '1h')]
VOICE_TOOLS = [('find_chats', 'Find chats by name or folder; archived included and marked', 0),
               ('chat_status', 'Where one chat stands: status, goal, open to-dos, last few messages', 0),
               ('send_to_chat', 'Send a message to a chat; its reply is pushed into the call later', 1),
               ('add_task', 'File a to-do', 1), ('calendar_agenda', 'Read the calendar', 0),
               ('add_event', 'Add a calendar event', 0), ('ask_agent', "Pass a request to the Manager's own agent", 0)]
AGENT_TOOLS = [('patch_list_chats', 'List every chat on every host', 1), ('patch_peek', "Read one chat's latest", 0),
               ('patch_send_to', 'Send a message to a chat', 0), ('Read / Bash / Edit', 'Ordinary agent tools', 0)]


def told_html(kind, cls=''):
    """kind: 'call' (voice) or 'turn' (Manager's agent). One panel, three parts, always in this order."""
    call = kind == 'call'
    when = 'Sun 29 Nov, 18:41 · Europe/London' if call else 'Sun 29 Nov, 18:44 · Europe/London'
    roster = ''.join(f'<li><span class="mc-t-name">{n}</span><span class="mc-t-st" data-s="{s}">{s}</span>'
                     f'<span class="mc-t-when">{w}</span></li>' for n, s, w in ROSTER)
    tools = VOICE_TOOLS if call else AGENT_TOOLS
    tl = ''.join(f'<li><code>{n}</code><span>{d}</span>' + (f'<em>used {u}×</em>' if u else '') + '</li>' for n, d, u in tools)
    extra = ''
    if not call:
        extra = ('<section class="mc-t-sec"><h4>Notes carried in</h4><p class="mc-t-p">Ahead of this message: the 3 voice '
                 'exchanges from the call at 18:41 that this agent had not seen.</p></section>')
    src = ('Settings → Manager → Prompts → Voice' if call else 'Settings → Manager → Prompts → Agent')
    return f'''<div class="mc-told {cls}" data-testid="told-panel">
  <section class="mc-t-sec"><h4>Instructions <span class="mc-t-src">{src}</span></h4>
    <p class="mc-t-p">{VOICE_PROMPT if call else AGENT_PROMPT}</p>
    {'<p class="mc-t-p mc-t-dim">Tone: warm, brief, no filler.</p>' if call else ''}</section>
  <section class="mc-t-sec"><h4>Start context</h4>
    <dl class="mc-t-kv"><dt>Time</dt><dd>{when}</dd>
      <dt>Open to you</dt><dd>No open questions</dd></dl>
    <div class="mc-t-sub">Active chats</div><ul class="mc-t-roster">{roster}</ul></section>
  {extra}
  <section class="mc-t-sec"><h4>Tools <span class="mc-t-src">{len(tools)}</span></h4><ul class="mc-t-tools">{tl}</ul></section>
  {'<div class="mc-t-foot">Call 0:54 · OpenAI mini · $0.02 · 20,450 tokens in / 698 out</div>' if call else ''}
</div>'''


# ---------- desktop ----------
def desktop_base(title='Manager'):
    h = SRC
    h = cut(h, 'class="error-toasts"')
    h = cut(h, 'class="voice-bar"')
    h = cut(h, 'class="dev-source-badge"', 'span')
    h = cut(h, 'class="group-tools"')
    h = cut(h, 'chat-title-open-window"', 'button')
    h = cut(h, 'chat-title-zen"', 'button')
    h = cut(h, 'class="pane-tab-bar"')
    h = h.replace('>voice-fixture</h1>', f'>{title}</h1>')
    h = h.replace('<a class="sb-row active', '<a class="sb-row').replace('sb-row special"', 'sb-row special active"', 1)
    return h


def set_stream(h, body, strip=''):
    s, e = block(h, 'class="chat-stream-content"')
    h = h[:s] + f'<div class="chat-stream-content mc-stream">{body}</div>' + h[e:]
    if strip:
        h = h.replace('<form class="composer"', strip + '<form class="composer"', 1)
    return h


def page(h, title, css='proposal.css', script=''):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="{css}">'
            f'<script>addEventListener("load",()=>document.querySelectorAll(".chat-stream").forEach(s=>{{const t=s.querySelector(".mc-told");s.scrollTop=t?Math.max(0,t.offsetTop-s.offsetTop-90):s.scrollHeight}}))</script>'
            f'</head><body><div id="root">{h}</div></body></html>')


def msg_user(t, time='18:41', voice=False):
    return (f'<div class="msg msg-user mc-msg" data-testid="msg"><div class="content md"><p>{t}</p></div>'
            f'<div class="mc-time">{time}</div></div>')


def msg_agent(t, time='18:41'):
    return (f'<div class="msg msg-assistant mc-msg" data-testid="msg"><div class="content md"><p>{t}</p></div>'
            f'<div class="mc-time">{time}</div></div>')


def tool_row(label, detail, time):
    return (f'<div class="mc-tool">{ic(CHECK, 14)}<span class="mc-tool-l">{label}</span>'
            f'<span class="mc-tool-d">{detail}</span><span class="mc-time">{time}</span></div>')


def ho_row(open_=False, pending=False):
    state = (f'<span class="mc-spin"></span>waiting' if pending else 'answered · 4s')
    body = ''
    if open_:
        body = ('<div class="mc-ho-body"><div><b>Sent</b><p>Hello banana</p></div>'
                '<div><b>Reply</b><p>PONG banana</p></div></div>')
    reply = '' if pending else '<span class="mc-ho-arrow">→</span><span class="mc-ho-reply">“PONG banana”</span>'
    return (f'<div class="mc-ho" data-open="{str(open_).lower()}"><button class="mc-ho-row">{ic(SWAP, 14)}'
            f'<span class="mc-ho-to">Voice e2e target</span><span class="mc-chip">restored from archive</span>'
            f'<span class="mc-ho-text">“Hello banana”</span>{reply}<span class="mc-ho-state">{state}</span>'
            f'<span class="mc-chev">{ic(CHEV, 14)}</span></button>{body}</div>')


def call_div(left, right='', told_btn=False, open_=False):
    b = (f'<button class="mc-told-btn" aria-expanded="{str(open_).lower()}">What it was told'
         f'<span class="mc-chev">{ic(CHEV, 14)}</span></button>') if told_btn else ''
    return (f'<div class="mc-div"><span class="mc-div-l">{ic(PHONE, 14)}{left}</span><span class="mc-div-r">{right}</span>{b}</div>')


def earlier():
    return (msg_user('What is running right now?', '18:36') +
            tool_row('Listed chats', '4 active', '18:36') +
            msg_agent('Two chats are working: Release notes review and Voice call fixes. Provider settings and Boiler diagnosis are idle.', '18:36'))


def strip_a(state='Listening', tm='0:30'):
    return (f'<div class="mc-strip" role="status" data-state="listening"><span class="mc-dot"></span><b>On call</b>'
            f'<span class="mc-tm">{tm}</span><span class="mc-st">{state}</span><span class="mc-sp"></span>'
            f'<span class="mc-seg"><button class="on">Call</button><button>Hands-free</button></span>'
            f'<button class="mc-b">{ic(MIC, 16)}Mute</button><button class="mc-b">{ic(PAUSE, 16)}Pause</button>'
            f'<button class="mc-b end">{ic(HANGUP, 16)}End</button></div>')


# Direction A: the call is part of the conversation, marked by dividers; controls ride above the composer.
def a_live():
    body = (earlier() + call_div('Call · 18:41', '', True) +
            msg_user('Please send a message to the voice e2e target chat. The message is: hello banana.') +
            msg_agent('Got it, I’ll send that to the target chat.') + ho_row(pending=True))
    return page(set_stream(desktop_base(), body, strip_a()), 'A · live call, Manager')


def a_told():
    body = (earlier() + call_div('Call · 18:41', 'Ended 0:54', True, True) + told_html('call') +
            msg_user('Please send a message to the voice e2e target chat. The message is: hello banana.') +
            msg_agent('Got it, I’ll send that to the target chat.') + ho_row(open_=True) +
            msg_agent('The target chat replied: PONG banana.', '18:41') +
            msg_user('Add a task to book the boiler service.', '18:42') +
            tool_row('Added task', 'Book the boiler service', '18:42') +
            msg_agent('Done, it is on your list.', '18:42') + call_div('Call ended', '0:54'))
    return page(set_stream(desktop_base(), body), 'A · call, what it was told')


def a_turn():
    body = (earlier() + call_div('Call · 18:41', 'Ended 0:54', True) +
            msg_user('Please send a message to the voice e2e target chat. The message is: hello banana.') +
            msg_agent('Got it, I’ll send that to the target chat.') + ho_row() +
            msg_agent('The target chat replied: PONG banana.') + call_div('Call ended', '0:54') +
            msg_user('What did the target chat do with it?', '18:44') +
            tool_row('Read chat', 'Voice e2e target', '18:44') +
            '<div class="msg msg-assistant mc-msg"><div class="content md"><p>It answered right away with “PONG banana” and has nothing open.</p></div>'
            '<div class="mc-time">18:44 <button class="mc-told-btn small" aria-expanded="true">What it was told'
            f'<span class="mc-chev">{ic(CHEV, 14)}</span></button></div></div>' + told_html('turn'))
    return page(set_stream(desktop_base(), body), 'A · Manager turn, what it was told')


# Direction B: each call is one card.
def tabs(active):
    t = [('Conversation', ''), ('Hand-offs', '1'), ('What it was told', '')]
    return '<div class="mc-tabs" role="tablist">' + ''.join(
        f'<button class="{"on" if i == active else ""}">{n}{f"<em>{c}</em>" if c else ""}</button>' for i, (n, c) in enumerate(t)) + '</div>'


def card_turns(pending=False):
    out = (msg_user('Please send a message to the voice e2e target chat. The message is: hello banana.') +
           msg_agent('Got it, I’ll send that to the target chat.') + ho_row(pending=pending))
    if not pending:
        out += (msg_agent('The target chat replied: PONG banana.') + msg_user('Add a task to book the boiler service.', '18:42') +
                tool_row('Added task', 'Book the boiler service', '18:42') + msg_agent('Done, it is on your list.', '18:42'))
    return out


def card_live():
    return (f'<div class="mc-card live"><div class="mc-card-h"><span class="mc-dot"></span><b>On call</b><span class="mc-tm">0:30</span>'
            f'<span class="mc-st">Listening</span><span class="mc-sp"></span><span class="mc-seg"><button class="on">Call</button><button>Hands-free</button></span>'
            f'<button class="mc-b">{ic(MIC, 16)}Mute</button><button class="mc-b">{ic(PAUSE, 16)}Pause</button>'
            f'<button class="mc-b end">{ic(HANGUP, 16)}End</button></div>{tabs(0)}<div class="mc-card-b">{card_turns(True)}</div></div>')


def card_done(open_tab=None):
    h = (f'<div class="mc-card done" data-open="{str(open_tab is not None).lower()}"><button class="mc-card-h sum">{ic(PHONE, 14)}<b>Call</b>'
         f'<span class="mc-meta">18:41 · 0:54</span><span class="mc-meta">1 hand-off · 1 task</span><span class="mc-sp"></span>'
         f'<span class="mc-told-btn">What it was told</span><span class="mc-chev">{ic(CHEV, 14)}</span></button>')
    if open_tab is not None:
        inner = told_html('call', 'in-card') if open_tab == 2 else f'<div class="mc-card-b">{card_turns()}</div>'
        h += tabs(open_tab) + inner
    else:
        h += '<div class="mc-last">“Done, it is on your list.”</div>'
    return h + '</div>'


def b_live():
    return page(set_stream(desktop_base(), earlier() + card_live()), 'B · live call card, Manager')


def b_told():
    return page(set_stream(desktop_base(), earlier() + card_done(2)), 'B · call card, what it was told')


def b_turn():
    body = (earlier() + card_done() + msg_user('What did the target chat do with it?', '18:44') +
            tool_row('Read chat', 'Voice e2e target', '18:44') +
            '<div class="mc-card turn"><div class="msg msg-assistant mc-msg"><div class="content md"><p>It answered right away with “PONG banana” and has nothing open.</p></div>'
            '<div class="mc-time">18:44</div></div>' + tabs_turn() + told_html('turn', 'in-card') + '</div>')
    return page(set_stream(desktop_base(), body), 'B · Manager turn, what it was told')


def tabs_turn():
    return ('<div class="mc-tabs" role="tablist"><button>Reply</button><button class="on">What it was told</button></div>')


# ---------- phone ----------
def p_head(call=False):
    right = '' if call else f'<span class="ic">{ic(PHONE, 24)}</span>'
    return (f'<div class="p-head"><span class="back">{ic(BACK, 24)}</span><div class="titles"><div class="title">Manager</div></div>'
            f'{right}<span class="ic">{ic(DOTS, 24)}</span></div>')


def p_comp():
    return (f'<div class="p-comp"><div class="p-input"><span>{ic(PLUS, 20)}</span><span class="ph">Message</span><span>{ic(MIC, 20)}</span></div>'
            f'<div class="p-tools"><span class="p-model">Opus 5.5</span><span>{ic(SLIDERS, 22)}</span><span class="p-send">{ic(SEND, 18)}</span></div></div>')


def p_msg_u(t): return f'<div class="p-user"><div class="b">{t}</div></div>'
def p_msg_a(t): return f'<div class="p-agent"><p>{t}</p></div>'
def p_tool(l, d): return f'<div class="pm-tool">{ic(CHECK, 14)}<b>{l}</b><span>{d}</span></div>'


def p_ho(open_=False, pending=False):
    st = 'waiting' if pending else 'answered · 4s'
    body = ('<div class="pm-ho-body"><div><b>Sent</b><p>Hello banana</p></div><div><b>Reply</b><p>PONG banana</p></div></div>' if open_ else '')
    reply = '' if pending else '<div class="pm-ho-line pm-ho-r">→ “PONG banana”</div>'
    return (f'<div class="pm-ho" data-open="{str(open_).lower()}"><div class="pm-ho-top">{ic(SWAP, 14)}<b>Voice e2e target</b>'
            f'<span class="pm-chip">restored</span><span class="pm-sp"></span><span class="pm-st">{st}</span>{ic(CHEV, 14)}</div>'
            f'<div class="pm-ho-line">“Hello banana”</div>{reply}{body}</div>')


def p_div(l, r='', told=False, open_=False):
    b = f'<span class="pm-told-btn">What it was told{ic(CHEV, 14)}</span>' if told else ''
    return f'<div class="pm-div"><span>{ic(PHONE, 13)}{l}</span><span class="pm-sp"></span><span>{r}</span></div>' + (f'<div class="pm-told-row">{b}</div>' if told else '')


def p_earlier():
    return p_msg_u('What is running right now?') + p_tool('Listed chats', '4 active') + p_msg_a(
        'Two chats are working: Release notes review and Voice call fixes. The others are idle.')


def p_strip():
    return (f'<div class="pm-strip"><div class="pm-strip-top"><span class="pm-dot"></span><b>On call</b><span class="pm-tm">0:30</span>'
            f'<span class="pm-st">Listening</span><span class="pm-sp"></span><span class="p-segc"><span class="on">Call</span><span>Hands-free</span></span></div>'
            f'<div class="ctl"><span class="p-btn mute">{ic(MIC, 18)}Mute</span><span class="p-btn mute">{ic(PAUSE, 18)}Pause</span>'
            f'<span class="p-btn end">{ic(HANGUP, 18)}End</span></div></div>')


def phone_page(body, title, bottom=''):
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css">'
            f'<script>addEventListener("load",()=>document.querySelectorAll(".p-stream").forEach(s=>{{const t=s.querySelector(".pm-told");s.scrollTop=t?Math.max(0,t.offsetTop-s.offsetTop-70):s.scrollHeight}}))</script></head>'
            f'<body><div class="screen">{body}</div></body></html>')


def pa_live():
    stream = (f'<div class="p-stream"><div class="spacer"></div>{p_earlier()}{p_div("Call · 18:41", "", True)}'
              f'{p_msg_u("Please send a message to the voice e2e target chat. The message is: hello banana.")}'
              f'{p_msg_a("Got it, I’ll send that to the target chat.")}{p_ho(pending=True)}</div>')
    return phone_page(p_head(True) + stream + p_strip() + p_comp(), 'Phone · A · live call')


def pa_told():
    stream = (f'<div class="p-stream"><div class="spacer"></div>{p_div("Call · 18:41", "0:54", True)}'
              f'{told_html("call", "pm-told")}'
              f'{p_msg_u("Please send a message to the voice e2e target chat. The message is: hello banana.")}'
              f'{p_msg_a("Got it, I’ll send that to the target chat.")}{p_ho()}{p_msg_a("The target chat replied: PONG banana.")}</div>')
    return phone_page(p_head() + stream + p_comp(), 'Phone · A · what it was told')


def pa_turn():
    stream = (f'<div class="p-stream"><div class="spacer"></div>{p_div("Call ended", "0:54")}'
              f'{p_msg_u("What did the target chat do with it?")}{p_tool("Read chat", "Voice e2e target")}'
              f'{p_msg_a("It answered right away with “PONG banana” and has nothing open.")}'
              f'<div class="pm-told-row"><span class="pm-told-btn">What it was told{ic(CHEVD, 14)}</span></div>{told_html("turn", "pm-told")}</div>')
    return phone_page(p_head() + stream + p_comp(), 'Phone · A · Manager turn, what it was told')


def p_tabs(active):
    t = ['Conversation', 'Hand-offs · 1', 'Told']
    return '<div class="pm-tabs">' + ''.join(f'<span class="{"on" if i == active else ""}">{n}</span>' for i, n in enumerate(t)) + '</div>'


def p_card_live():
    return (f'<div class="pm-card live"><div class="pm-card-h"><span class="pm-dot"></span><b>On call</b><span class="pm-tm">0:30</span>'
            f'<span class="pm-st">Listening</span><span class="pm-sp"></span><span class="p-segc"><span class="on">Call</span><span>Hands-free</span></span></div>'
            f'{p_tabs(0)}<div class="pm-card-b">{p_msg_u("Please send a message to the voice e2e target chat. The message is: hello banana.")}'
            f'{p_msg_a("Got it, I’ll send that to the target chat.")}{p_ho(pending=True)}</div>'
            f'<div class="ctl pm-ctl"><span class="p-btn mute">{ic(MIC, 18)}Mute</span><span class="p-btn mute">{ic(PAUSE, 18)}Pause</span>'
            f'<span class="p-btn end">{ic(HANGUP, 18)}End</span></div></div>')


def pb_live():
    stream = f'<div class="p-stream"><div class="spacer"></div>{p_earlier()}{p_card_live()}</div>'
    return phone_page(p_head(True) + stream + p_comp(), 'Phone · B · live call card')


def pb_done_card(tab=None):
    h = (f'<div class="pm-card done"><div class="pm-card-h sum">{ic(PHONE, 14)}<b>Call</b><span class="pm-meta">18:41 · 0:54</span><span class="pm-sp"></span>'
         f'<span class="pm-told-btn">What it was told{ic(CHEV if tab is None else CHEVD, 14)}</span></div>')
    if tab is None:
        h += '<div class="pm-meta pm-sumline">1 hand-off · 1 task</div><div class="pm-last">“Done, it is on your list.”</div>'
    else:
        h += p_tabs(tab) + (told_html('call', 'pm-told in-card') if tab == 2 else '')
    return h + '</div>'


def pb_told():
    stream = f'<div class="p-stream"><div class="spacer"></div>{pb_done_card(2)}</div>'
    return phone_page(p_head() + stream + p_comp(), 'Phone · B · call, what it was told')


def pb_turn():
    stream = (f'<div class="p-stream"><div class="spacer"></div>{pb_done_card()}{p_msg_u("What did the target chat do with it?")}'
              f'{p_tool("Read chat", "Voice e2e target")}<div class="pm-card turn"><div class="p-agent"><p>It answered right away with “PONG banana” and has nothing open.</p></div>'
              f'<div class="pm-tabs"><span>Reply</span><span class="on">Told</span></div>{told_html("turn", "pm-told in-card")}</div></div>')
    return phone_page(p_head() + stream + p_comp(), 'Phone · B · Manager turn, what it was told')


SCREENS = [
    ('a-desktop-live', 'A · Inline · desktop · live call', a_live),
    ('a-desktop-told', 'A · Inline · desktop · call ended, what it was told open', a_told),
    ('a-desktop-turn', 'A · Inline · desktop · Manager turn, what it was told open', a_turn),
    ('a-phone-live', 'A · Inline · phone · live call', pa_live),
    ('a-phone-told', 'A · Inline · phone · call, what it was told open', pa_told),
    ('a-phone-turn', 'A · Inline · phone · Manager turn, what it was told open', pa_turn),
    ('b-desktop-live', 'B · Call card · desktop · live call', b_live),
    ('b-desktop-told', 'B · Call card · desktop · call, what it was told open', b_told),
    ('b-desktop-turn', 'B · Call card · desktop · Manager turn, what it was told open', b_turn),
    ('b-phone-live', 'B · Call card · phone · live call', pb_live),
    ('b-phone-told', 'B · Call card · phone · call, what it was told open', pb_told),
    ('b-phone-turn', 'B · Call card · phone · Manager turn, what it was told open', pb_turn),
]
for id_, name, fn in SCREENS:
    open(f'{id_}.html', 'w').write(fn())
json.dump({'screens': [{'id': i, 'name': n, 'path': f'{i}.html'} for i, n, _ in SCREENS]}, open('pad.json', 'w'), indent=1)
print(len(SCREENS), 'screens')
