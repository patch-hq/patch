#!/usr/bin/env python3
"""Builds the agent-permissions Pad from the real captured web app (_src) and the phone kit."""
import json, pathlib, re
H = pathlib.Path(__file__).parent
SET, CHAT = (H/'_src/settings.html').read_text(), (H/'_src/chat.html').read_text()
HINT = {'Off': '', 'Ask': '', 'Always allow': 'Dangerous: agents can change accounts, keys and computers'}
ALLOWED = [('Nightly PR sweep', 'Other chats'), ('Webhook tidy-up', 'Webhooks')]
def page(name, body, css): (H/name).write_text(
    f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{name}</title>'
    + ''.join(f'<link rel="stylesheet" href="{c}">' for c in css) + f'</head><body>{body}</body></html>')
WEB, PH = ('real.css', 'proposal.css'), ('phone.css', 'proposal-phone.css')

def web_settings(mode, modal=''):
    opts = ''.join(f'<option{" selected" if m == mode else ""}>{m}</option>' for m in HINT)
    sub = f'<span class="set-sub set-error">{HINT[mode]}</span>' if HINT[mode] else ''
    rows = (f'<div class="set-row"><div class="set-row-text"><span class="set-row-title">Sensitive actions</span>{sub}</div>'
            f'<div class="set-row-ctrl"><select aria-label="Sensitive actions">{opts}</select></div></div>')
    allowed = ''
    if mode == 'Ask':
        allowed = '<section class="set-group"><h2 class="set-label">Always allowed</h2><div class="set-card">' + ''.join(
            f'<div class="set-row"><div class="set-row-text"><span class="set-row-title">{c}</span><span class="set-sub">{w}</span></div>'
            f'<div class="set-row-ctrl"><button class="btn">Remove</button></div></div>' for c, w in ALLOWED) + '</div></section>'
    start = SET.index('<section class="set-group"><h2 class="set-label">Control</h2>')
    end = SET.index('</section>', start) + len('</section>')
    return SET[:start] + f'<section class="set-group" id="control"><h2 class="set-label">Control</h2><div class="set-card">{rows}</div></section>' + allowed + SET[end:] + modal + '<script>document.getElementById("control").scrollIntoView({block:"center"})</script>'
MODAL = ('<div class="ap-back"><div class="modal-card confirm-modal" role="dialog"><h2 class="modal-title">Let agents do anything in Patch?</h2>'
         '<p class="modal-message">Any chat could change your accounts, keys, jobs and computers without asking. A malicious web page could take advantage of that.</p>'
         '<div class="modal-actions"><button class="btn btn-lg">Cancel</button><button class="btn btn-lg btn-danger">Always allow</button></div></div></div>')
ASK = 'Create a job whose chats are hidden'
DETAIL = [('Job', 'Nightly PR sweep'), ('Runs', 'Every day at 02:00'), ('Folder', '~/projects/patch')]
def web_card(done=False):
    dl = '<dl class="ap-detail">' + ''.join(f'<dt>{k}</dt><dd>{v}</dd>' for k, v in DETAIL) + '</dl>'
    k = lambda n: f'<span class="kbd-hint">{n}</span>'
    foot = ('<p class="permission-outcome" data-state="ok">Approved · done</p>' if done else
            f'<div class="permission-buttons"><button>Approve {k(1)}</button><button>Always allow jobs in this chat {k(2)}</button><button>Deny {k(3)}</button></div>')
    return f'<div class="permission{" resolved resolved-approve" if done else ""}" role="group"><p><strong>{ASK}</strong></p>{dl}{foot}</div>'
def msg(who, t): return f'<div class="msg msg-{who}"><div class="msg-content-row"><div class="content md"><p>{t}</p></div></div></div>'
def web_chat(done):
    a = CHAT.index('<div class="chat-stream-content">') + len('<div class="chat-stream-content">')
    b = CHAT.index('</section>', a)
    s = msg('user', 'run the PR sweep every night, keep it out of my list') + web_card(done)
    if done: s += msg('assistant', 'Done. It runs at 02:00 every night and its chats go straight to Hidden.')
    return CHAT[:a] + s + '</div>' + CHAT[b:]
BACK = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="{}"/></svg>'
def ph_settings(mode, sheet=''):
    hint = f'<div class="s bad">{HINT[mode]}</div>' if HINT[mode] else ''
    allowed = ''
    chips = ''.join(f'<button class="chip{" on" if m == mode else ""}{" bad" if m == mode == "Always allow" else ""}">{m}</button>' for m in HINT)
    rows = f'<div class="r col"><div class="t">Sensitive actions</div><div class="chips">{chips}</div>{hint}</div>'
    if mode == 'Ask': allowed = '<h2>Always allowed</h2><div class="g1">' + ''.join(f'<div class="r"><div class="g"><div class="t">{c}</div><div class="s">{w}</div></div><button class="rm">Remove</button></div>' for c, w in ALLOWED) + '</div>'
    return (f'<div class="screen"><div class="sh">{BACK.format("m12 19-7-7 7-7M19 12H5")}<h1>Agent</h1></div><div class="sc"><h2>Defaults</h2><div class="g1">'
            '<div class="r"><div class="g t">Model for new chats</div><div class="s">Opus 5.6</div></div><div class="r"><div class="g t">Permission mode</div><div class="s">Auto</div></div></div>'
            f'<h2>Control</h2><div class="g1">{rows}</div>{allowed}</div></div>{sheet}')
SHEET = ('<div class="ap-back"><div class="dlg"><h3>Let agents do anything in Patch?</h3><p>Any chat could change your accounts, keys, jobs and computers without asking. A malicious web page could take advantage of that.</p><div class="da"><button>Cancel</button><button class="bad">Always allow</button></div></div></div>')
def ph_chat():
    d = ''.join(f'<div class="kv"><span>{k}</span><b>{v}</b></div>' for k, v in DETAIL)
    return (f'<div class="screen"><div class="p-head"><div class="back">{BACK.format("m15 18-6-6 6-6")}</div><div class="titles"><div class="folder">patch</div><div class="title">PR sweep</div></div></div>'
            '<div class="p-stream"><div class="spacer"></div><div class="p-user"><div class="b">run the PR sweep every night, keep it out of my list</div></div>'
            f'<div class="g1 card"><div class="ask">{ASK}</div>{d}<button class="r ok">1. Yes</button><button class="r">2. Yes, always allow jobs in this chat</button><button class="r">3. No, tell the agent what to do differently</button></div></div>'
            '<div class="cmp"><div>Message</div></div></div>')
S = [('index', 'Desktop: a chat asks', web_chat(False), WEB), ('desktop-approved', 'Desktop: approved', web_chat(True), WEB),
     ('desktop-ask', 'Desktop: setting on Ask', web_settings('Ask'), WEB), ('desktop-warning', 'Desktop: warning before Always allow', web_settings('Ask', MODAL), WEB),
     ('desktop-always', 'Desktop: setting on Always allow', web_settings('Always allow'), WEB),
     ('phone-ask', 'Phone: a chat asks', ph_chat(), PH), ('phone-setting', 'Phone: setting on Ask', ph_settings('Ask'), PH),
     ('phone-warning', 'Phone: warning before Always allow', ph_settings('Ask', SHEET), PH),
     ('phone-always', 'Phone: setting on Always allow', ph_settings('Always allow'), PH)]
for i, n, b, c in S: page(i + '.html', b, c)
(H/'pad.json').write_text(json.dumps({'screens': [dict(id=i, name=n, path=i + '.html') for i, n, _, _ in S]}, indent=1))
