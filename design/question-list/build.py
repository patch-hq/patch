#!/usr/bin/env python3
"""Build the question-list Pad screens: one 'Needs you' card carrying several questions, each with
its own answer type, answered together. Desktop screens are the real captured chat (_src/chat.html)
with the card swapped; phone screens use the phone kit (phone.css). Run here: python3 build.py"""
import json, pathlib, re

HERE = pathlib.Path(__file__).parent
SRC = re.sub(r'<script[\s\S]*?</script>', '', (HERE / '_src' / 'chat.html').read_text())

PATHS = {
    'left': '<path d="m15 18-6-6 6-6"/>', 'right': '<path d="m9 18 6-6-6-6"/>',
    'down': '<path d="m6 9 6 6 6-6"/>', 'check': '<path d="M20 6 9 17l-5-5"/>',
    'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 'back': '<path d="m15 18-6-6 6-6"/>',
    'phone': '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
    'search': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    'more': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    'up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    'mic': '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
    'cam': '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
}


def ic(name, size=16):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{PATHS[name]}</svg>')


# ---- the card the agent posts ---------------------------------------------------------------------
# kind 'form': a title, optional context, and questions. Each question has its own type:
#   yesno (two buttons), choice (dropdown, pick one), multi (pick several), text, number.
# optional:true questions can be left blank; Send needs every other question answered.

FORM = dict(
    title='A few questions for the GP form',
    context='The surgery\'s online form asks these before it will book a call. I\'ll fill it in with your answers.',
    questions=[
        dict(type='yesno', q='Is this a new problem?'),
        dict(type='choice', q='How long have you had it?', options=['Less than a week', '1 to 4 weeks', '1 to 3 months', 'Longer than 3 months']),
        dict(type='multi', q='Which symptoms do you have?', options=['Itchy eyes', 'Runny nose', 'Sneezing', 'Wheezing', 'Rash']),
        dict(type='number', q='How bad is it, from 0 to 10?'),
        dict(type='yesno', q='Are you allergic to any medicines?'),
        dict(type='text', q='What are you taking for it now?', optional=True),
        dict(type='choice', q='How would you like the appointment?', options=['Phone call', 'Video call', 'In person']),
        dict(type='text', q='Anything else the GP should know?', optional=True),
    ],
)

EMPTY = {}
PART = {0: 'Yes', 1: '1 to 4 weeks', 2: ['Itchy eyes', 'Sneezing'], 3: '6'}
READY = {0: 'Yes', 1: '1 to 4 weeks', 2: ['Itchy eyes', 'Sneezing'], 3: '6', 4: 'No',
         5: 'Cetirizine, one a day', 6: 'Phone call'}


def required(form):
    return [i for i, q in enumerate(form['questions']) if not q.get('optional')]


def answered(ans, i):
    v = ans.get(i)
    return bool(v) if v is not None else False


def progress(form, ans):
    req = required(form)
    done = sum(1 for i in req if answered(ans, i))
    return done, len(req)


# ---- desktop ---------------------------------------------------------------------------------------

def w_control(q, i, v, open_menu):
    t = q['type']
    if t == 'yesno':
        return ('<div class="qf-yn">' + ''.join(
            f'<button class="qf-seg{" on" if v == lab else ""}">{lab}</button>' for lab in ('Yes', 'No')) + '</div>')
    if t == 'choice':
        menu = ''
        if open_menu:
            menu = ('<div class="qf-menu" role="listbox">' + ''.join(
                f'<div class="qf-menu-item{" on" if o == v else ""}{" hover" if k == 2 else ""}">{o}'
                f'{ic("check", 14) if o == v else ""}</div>' for k, o in enumerate(q['options'])) + '</div>')
        return (f'<div class="qf-select-wrap"><button class="qf-select{" open" if open_menu else ""}{"" if v else " ph"}">'
                f'<span>{v or "Choose"}</span>{ic("down", 14)}</button>{menu}</div>')
    if t == 'multi':
        v = v or []
        return ('<div class="qf-chips">' + ''.join(
            f'<button class="qf-chip{" on" if o in v else ""}"><span class="dc-tick">{ic("check", 12) if o in v else ""}</span>{o}</button>'
            for o in q['options']) + '</div>')
    if t == 'number':
        return f'<input class="qf-input qf-num" inputmode="numeric" value="{v or ""}">'
    return f'<textarea class="qf-input" rows="1" placeholder="Your answer">{v or ""}</textarea>'


def web_form(form, ans, pos='1 of 2', open_menu=None):
    head = ('<div class="dc-head"><span>Needs you</span>'
            f'<span class="dc-pos">{pos}</span>'
            '<button type="button" class="dc-dismiss" title="Agent receives no response (Esc)">Dismiss</button>'
            f'<button type="button" class="icon-btn dc-icon" aria-label="Previous decision" disabled>{ic("left")}</button>'
            f'<button type="button" class="icon-btn dc-icon" aria-label="Next decision">{ic("right")}</button></div>')
    qs = ''.join(
        f'<li class="qf-q{" done" if answered(ans, i) else ""}"><div class="qf-label">'
        f'<span class="qf-n">{i + 1}</span><span class="qf-text">{q["q"]}</span>'
        + ('<span class="qf-opt">Optional</span>' if q.get('optional') else '')
        + f'</div>{w_control(q, i, ans.get(i), open_menu == i)}</li>'
        for i, q in enumerate(form['questions']))
    done, total = progress(form, ans)
    ready = done == total
    left = f'<span class="qf-progress">{total - done} still to answer</span>' if not ready else '<span class="qf-progress"></span>'
    foot = (f'<div class="dc-foot qf-foot">{left}'
            f'<button type="button" class="dc-send"{"" if ready else " disabled"}>Send answers</button></div>')
    return ('<div class="decision-wrap"><div class="dc-deck"><div class="decision qf" role="group" aria-label="Needs you" data-kind="form">'
            f'{head}<div class="dc-body"><h3 class="dc-title">{form["title"]}</h3>'
            f'<div class="dc-context"><p>{form["context"]}</p></div><ol class="qf-list">{qs}</ol></div>{foot}</div></div></div>')


def answer_text(q, v):
    if v is None or v == '' or v == []:
        return None
    return ', '.join(v) if isinstance(v, list) else v


def web_record(form, ans):
    rows = ''.join(
        f'<li><span class="r-q">{q["q"]}</span><span class="r-a{"" if answer_text(q, ans.get(i)) else " skip"}">'
        f'{answer_text(q, ans.get(i)) or "Skipped"}</span></li>'
        for i, q in enumerate(form['questions']))
    return (f'<div class="dc-record qf-record"><div class="r-head"><span class="r-kind">Answers</span>'
            f'<span class="r-title">{form["title"]}</span></div><ol class="r-list">{rows}</ol></div>')


USER = 'book me a GP appointment about the hay fever'
AGENT = ('<div class="agent-line">The surgery has phone slots on Thursday and Friday. Their form needs eight answers before it will book one, '
         'so I have put them in a single card.</div>')
AFTER = '<div class="agent-line">Form sent. You are booked for a phone call on Thursday at 10:20.</div>'


SCROLL_END = '<script>document.querySelector(".dc-body").scrollTop = 1e6</script>'


def web_page(title, transcript, card='', script=''):
    start = SRC.index('<div class="empty-chat')
    end = SRC.index('</section><div class="chat-foot">')
    foot_start = SRC.index('<div class="decision-wrap">')
    foot_end = SRC.index('<form class="composer"')
    msgs = (f'<div class="msg msg-user"><div class="content"><p>{USER}</p></div></div>{AGENT}{transcript}')
    body = SRC[:start] + msgs + '</div>' + SRC[end:foot_start] + card + SRC[foot_end:]
    body = body.replace('chat_decisions', 'GP appointment').replace('christmas shopping', 'GP appointment')
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>'
            f'{body}{script}</body></html>')


# ---- phone -------------------------------------------------------------------------------------------

def p_control(q, v):
    t = q['type']
    if t == 'yesno':
        return '<div class="pq-yn">' + ''.join(f'<span class="{"on" if v == lab else ""}">{lab}</span>' for lab in ('Yes', 'No')) + '</div>'
    if t == 'choice':
        return f'<div class="pq-select{"" if v else " ph"}"><span>{v or "Choose"}</span>{ic("down", 18)}</div>'
    if t == 'multi':
        v = v or []
        return '<div class="pq-chips">' + ''.join(
            f'<span class="{"on" if o in v else ""}">{ic("check", 14) if o in v else ""}{o}</span>' for o in q['options']) + '</div>'
    ph = '' if t == 'number' else 'Your answer'
    return f'<div class="pq-input{"" if v else " ph"}{" num" if t == "number" else ""}">{v or ph}</div>'


def phone_form(form, ans):
    done, total = progress(form, ans)
    h = (f'<div class="pd-head">Needs you<span class="pos">1 of 2</span><span class="dis">Dismiss</span>'
         f'<span class="b off">{ic("left", 20)}</span><span class="b">{ic("right", 20)}</span></div>')
    qs = ''.join(
        f'<div class="pq"><div class="pq-l"><span class="pq-n">{i + 1}</span><span>{q["q"]}</span>'
        + ('<span class="pq-opt">Optional</span>' if q.get('optional') else '') + f'</div>{p_control(q, ans.get(i))}</div>'
        for i, q in enumerate(form['questions']))
    b = f'<h3 class="pd-title">{form["title"]}</h3><div class="pd-ctx">{form["context"]}</div>{qs}'
    f = (f'<div class="pd-foot"><span class="pq-prog">{f"{total - done} still to answer" if done < total else ""}</span>'
         f'<span class="pq-send{"" if done == total else " off"}">Send answers</span></div>')
    return f'<div class="pd">{h}<div class="pd-body">{b}</div>{f}</div>'


def phone_sheet(q, v):
    rows = ''.join(f'<div class="ps-row{" on" if o == v else ""}">{o}{ic("check", 18) if o == v else ""}</div>' for o in q['options'])
    return f'<div class="p-scrim"></div><div class="ps"><div class="ps-grip"></div><div class="ps-title">{q["q"]}</div>{rows}</div>'


def phone_record(form, ans):
    rows = ''.join(
        f'<div class="r"><span class="q">{q["q"]}</span><span class="a{"" if answer_text(q, ans.get(i)) else " skip"}">'
        f'{answer_text(q, ans.get(i)) or "Skipped"}</span></div>' for i, q in enumerate(form['questions']))
    return f'<div class="pr"><span class="k">Answers</span><span class="t">{form["title"]}</span>{rows}</div>'


P_SCROLL_END = '<script>document.querySelector(".pd-body").scrollTop = 1e6</script>'


def phone_page(title, stream, card='', overlay='', script=''):
    return ('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="phone-proposal.css"></head><body><div class="screen">'
            f'<div class="p-head"><span class="back">{ic("back", 24)}</span><div class="titles"><div class="folder">portfolio · Mac</div>'
            f'<div class="title">GP appointment</div></div><span class="ic">{ic("phone", 22)}</span><span class="ic">{ic("search", 22)}</span>'
            f'<span class="ic">{ic("more", 22)}</span></div>'
            f'<div class="p-stream">{stream}</div>{card}'
            f'<div class="p-comp"><div class="p-input"><span class="ph">Message</span></div><div class="p-tools">{ic("cam", 22)}{ic("mic", 22)}'
            f'<span class="p-model">Opus 5</span><span class="p-send">{ic("up", 18)}</span></div></div>{overlay}</div>{script}</body></html>')


P_STREAM = (f'<div class="spacer"></div><div class="p-user"><div class="b">{USER}</div></div>'
            '<div class="p-agent"><p>The surgery has phone slots on Thursday and Friday. Their form needs eight answers first, they are in one card.</p></div>')
P_DONE = (f'<div class="spacer"></div><div class="p-user"><div class="b">{USER}</div></div>'
          + phone_record(FORM, READY)
          + '<div class="p-agent"><p>Form sent. You are booked for a phone call on Thursday at 10:20.</p></div>')

SCREENS = [
    ('index', 'Desktop: the card as posted, nothing answered', web_page('Empty', '', web_form(FORM, EMPTY))),
    ('desktop-dropdown', 'Desktop: part answered, a dropdown open', web_page('Dropdown', '', web_form(FORM, PART, open_menu=1))),
    ('desktop-ready', 'Desktop: every required answer given, Send on', web_page('Ready', '', web_form(FORM, READY), SCROLL_END)),
    ('desktop-settled', 'Desktop: after sending', web_page('Settled', web_record(FORM, READY) + AFTER)),
    ('phone-empty', 'Phone: the card as posted', phone_page('Phone empty', P_STREAM, phone_form(FORM, EMPTY))),
    ('phone-sheet', 'Phone: part answered, a dropdown opens as a sheet', phone_page('Phone sheet', P_STREAM, phone_form(FORM, PART),
                                                                                  phone_sheet(FORM['questions'][1], PART[1]))),
    ('phone-ready', 'Phone: ready to send', phone_page('Phone ready', P_STREAM, phone_form(FORM, READY), script=P_SCROLL_END)),
    ('phone-settled', 'Phone: after sending', phone_page('Phone settled', P_DONE)),
]

for old in HERE.glob('*.html'):
    old.unlink()
for sid, _, html in SCREENS:
    (HERE / f'{sid}.html').write_text(html)
(HERE / 'pad.json').write_text(json.dumps({'screens': [{'id': s, 'name': n, 'path': f'{s}.html'} for s, n, _ in SCREENS]}, indent=1))
print('built', len(SCREENS), 'screens')
