#!/usr/bin/env python3
"""Build the decision-card Pad screens from the real captured web chat (_src/question.html)
and the phone kit (phone.css). Run from this folder: python3 build.py"""
import json, pathlib

HERE = pathlib.Path(__file__).parent
SRC = (HERE / '_src' / 'question.html').read_text()


def ic(name, size=16):
    paths = {
        'left': '<path d="m15 18-6-6 6-6"/>',
        'right': '<path d="m9 18 6-6-6-6"/>',
        'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
        'pr': '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M6 9v12"/>',
        'file': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
        'link': '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
        'pad': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/>',
        'check': '<path d="M20 6 9 17l-5-5"/>',
        'edit': '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
        'msg': '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
        'back': '<path d="m15 18-6-6 6-6"/>',
        'phone': '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
        'search': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
        'more': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
        'up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
        'mic': '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
        'cam': '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    }
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{paths[name]}</svg>')




# ---- decisions -------------------------------------------------------------------------------------
# kind: 'yesno' (two one-tap buttons, labels set by the agent), 'choice' (one-tap option rows),
# 'text' (typed answer + Send). Any kind may carry a draft: the thing being approved, editable.

XMAS = [
    dict(title='Can I use Chrome on your personal Mac to fill the baskets?',
         context="I'll add each pick to its shop's basket and stop before paying, so you only press buy. "
                 "Four need ordering today or tomorrow: Eleanor's pot, Mum's pot and knife, and the two Amazon gifts.",
         refs=[('file', 'work/xmas/')], kind='yesno', labels=('Yes', 'No')),
    dict(title='Send this to Mum?',
         context="Checks she doesn't already have what we're buying her, and where to send Peter's.",
         draft=('WhatsApp to Mum', "Hi Mum, quick Christmas question. Did you get a new stock pot or knife this year? "
                "Is Peter still at Unicorn Cottage? And has anyone bought the fan off Alan's list? x"),
         kind='yesno', labels=('Send', "Don't send")),
    dict(title='Send this to Eleanor?', context='Asks for ideas for Rob and Federica.',
         draft=('WhatsApp to Eleanor', "Hey! Any ideas what Rob and Federica would like for Christmas? Struggling with both of them."),
         kind='yesno', labels=('Send', "Don't send")),
    dict(title='Send this to Dad?', context='Confirms the 17th before I book the table.',
         draft=('WhatsApp to Dad', "Hi Dad, are you still coming on the 17th?"),
         kind='yesno', labels=('Send', "Don't send")),
    dict(title='Is Sophie OK with nuts?',
         context="The Hotel Chocolat box (£27.95) has a lot of nuts. If not, I'll switch to their nut-free selection at £25.",
         kind='yesno', labels=('Yes', 'No')),
]

LOOP = [
    dict(kind='answer', title='Watcher emails are live', context='Released as template v196. Teams with Teams updates off now get an email when a ticket enters the workflow and when it goes live.',
         refs=[('link', 'Template v196')]),
    dict(kind='answer', title='Why the test PRs cannot merge',
         context="Every PR needs two approvals. The workflow gives yours automatically, but on other teams' code CODEOWNERS asks that team's people, "
                 "so the acceptance tester never runs. A second account has to approve. I've put the options to you as the next decision.",
         refs=[('link', 'PLTFND-7644')]),
    dict(kind='choice', title='Who should give the second approval on test PRs?', context='Each of these unblocks all seven test tickets.',
         options=["Guy's review bot also covers workflow PRs", 'A teammate approves them', 'The template asks the acceptance tester on every PR']),
]
LOOP.append(dict(kind='choice', multi=True, picked=[0, 2], title='Which teams get the template first?',
                 context='Each team gets its own copy with about seven timers. I can roll out to any of these today.',
                 options=['Platform and Quality', 'Open front end', 'Unite', 'Cadence']))
LOOP_USER = 'set up the delivery template instances and test them end to end'
LOOP_AGENT = ('<div class="agent-line">Watcher email is done, the Cadence quick fix is under way, and the test PRs need a second approval. '
              'The findings and the one decision are in cards.</div>')

LAYOUT = [dict(title='Which layout for tasks in the sidebar?',
               context='Tasks group chats under the thing you are working on. I built both layouts and deployed them to the preview build.<br><br>'
                       'Nested reads as one block per task. Flat keeps one line per chat with the task as a chip, so the sidebar stays the height it is today.',
               images=['img/a.png', 'img/b.png'],
               refs=[('pr', 'PR #2238 Tasks view polish'), ('file', 'spec/14-design-web.md')],
               pad=('Tasks layouts', 'img/b.png'),
               kind='choice', options=['Nested under the task', 'Flat, with a task chip']),
          dict(title='Merge the folder accounts change?', context='All 412 tests pass and the review bot has no open comments.',
               refs=[('pr', 'PR #2236 Folder accounts')], kind='yesno', labels=('Approve', 'Reject')),
          dict(title='What should the nightly digest be called?',
               context='It shows on the notification and as the job name in Jobs. "Nightly digest" is a placeholder.',
               kind='text')]


def pad_preview(d):
    if not d.get('pad'):
        return ''
    name, img = d['pad']
    return (f'<button class="dc-pad"><img src="{img}" alt=""><span class="dc-pad-name">{ic("pad", 14)}{name}</span></button>')


def web_card(deck, i, note='', editing=False, draft_text=None, hover=None, tip=False):
    d = deck[i]
    n = len(deck)
    kind_label = 'Answer' if d['kind'] == 'answer' else 'Decision'
    head = (f'<div class="dc-head"><span>{kind_label}</span><span class="dc-pos">{i + 1} of {n}</span>'
            f'<button class="dc-dismiss{" hover" if tip else ""}" title="Agent receives no response">Dismiss'
            + ('<span class="dc-tip">Agent receives no response<span class="k">Esc</span></span>' if tip else '') + '</button>'
            f'<button class="dc-icon" aria-label="Previous decision"{" disabled" if i == 0 else ""}>{ic("left")}</button>'
            f'<button class="dc-icon" aria-label="Next decision"{" disabled" if i == n - 1 else ""}>{ic("right")}</button>'
            '</div>')
    body = [f'<h3 class="dc-title">{d["title"]}</h3>', f'<div class="dc-context">{d["context"]}</div>']
    if d.get('images'):
        body.append('<div class="dc-images">' + ''.join(
            f'<button class="dc-thumb" aria-label="Open image {k + 1}"><img src="{s}" alt=""></button>' for k, s in enumerate(d['images'])) + '</div>')
    if d.get('pad'):
        body.append(pad_preview(d))
    if d.get('refs'):
        body.append('<div class="dc-refs">' + ''.join(f'<a class="dc-ref" href="#">{ic(k, 14)}{t}</a>' for k, t in d['refs']) + '</div>')
    if d.get('draft'):
        to, text = d['draft']
        text = draft_text or text
        inner = (f'<textarea class="dc-draft-input" rows="3">{text}</textarea>' if editing else f'<div class="dc-draft-text">{text}</div>')
        body.append(f'<div class="dc-draft{" editing" if editing else ""}"><div class="dc-draft-head"><span>{to}</span>'
                    f'{"<span class=dc-edited>Edited</span>" if editing else f"<button class=dc-icon aria-label=Edit title=Edit>{ic("edit", 14)}</button>"}</div>{inner}</div>')
    if d['kind'] == 'text':
        foot = (f'<div class="dc-foot"><textarea class="dc-note" rows="1" placeholder="Your answer">{note}</textarea>'
                f'<button class="dc-skip">Nothing to add</button>'
                f'<button class="dc-send"{"" if note else " disabled"}>Send<span class="btn-chord" aria-hidden="true">↵</span></button></div>')
    else:
        note_el = f'<textarea class="dc-note" rows="1" placeholder="Add a note (optional)">{note}</textarea>'
        if d['kind'] == 'answer':
            note_el = f'<textarea class="dc-note" rows="1" placeholder="Reply (optional)">{note}</textarea>'
            ans = f'<div class="dc-verdict"><button class="yes{" hover" if hover == 0 else ""}">{ic("check")}Got it</button></div>'
        elif d['kind'] == 'yesno':
            yes, no = d['labels']
            ans = (f'<div class="dc-verdict"><button class="yes{" hover" if hover == 0 else ""}">{ic("check")}{yes}<span class="btn-chord">1</span></button>'
                   f'<button class="no{" hover" if hover == 1 else ""}">{ic("x")}{no}<span class="btn-chord">2</span></button></div>')
        elif d.get('multi'):
            picked = d.get('picked', [])
            ans = ('<div class="dc-options">' + ''.join(
                f'<button class="dc-option multi{" on" if k in picked else ""}"><span class="dc-tick">{ic("check", 12) if k in picked else ""}</span>{o}</button>'
                for k, o in enumerate(d['options'])) + '</div>'
                f'<button class="dc-send"{"" if picked else " disabled"}>Send<span class="btn-chord" aria-hidden="true">↵</span></button>')
        else:
            ans = '<div class="dc-options">' + ''.join(
                f'<button class="dc-option{" hover" if hover == k else ""}">{o}<span class="btn-chord">{k + 1}</span></button>' for k, o in enumerate(d['options'])) + '</div>'
            noted = d.get('note_only')
            note_el = (f'<div class="dc-note-row"><textarea class="dc-note" rows="1" placeholder="Add a note (optional)">{noted or note}</textarea>'
                       f'<button class="dc-send"{"" if noted else " disabled"}>Send note<span class="btn-chord" aria-hidden="true">↵</span></button></div>')
            foot = f'<div class="dc-foot stacked">{ans}{note_el}</div>'
            return (f'<div class="decision-wrap"><div class="decision" role="group" aria-label="Decision">{head}'
                    f'<div class="dc-body">{"".join(body)}</div>{foot}</div></div>')
        foot = f'<div class="dc-foot stacked">{note_el}{ans}</div>'
    return (f'<div class="decision-wrap"><div class="decision" role="group" aria-label="Decision">{head}'
            f'<div class="dc-body">{"".join(body)}</div>{foot}</div></div>')


LAYOUT_NOTE = [dict(LAYOUT[0], note_only='Neither. Keep today\'s layout and add the chip on hover only.')] + LAYOUT[1:]

XMAS_USER = 'buy everyone their christmas presents, check with me before anything is bought or sent'
XMAS_AGENT = ('<div class="agent-line">All eight people have picks and every one is at or under budget. Nothing is bought and no messages have gone out.</div>'
              '<div class="agent-line">I need five things from you, they are in decisions. Meanwhile I am setting up delivery tracking for the shops that are ready.</div>')
LAYOUT_USER = 'sort out the tasks sidebar and the folder accounts PR'
LAYOUT_AGENT = ('<div class="agent-line">Both sidebar layouts are on the preview build and the folder accounts PR is green. '
                'I have put what I need from you in decisions and I am carrying on with the snooze tests.</div>')


def web_page(title, chat, user, transcript, card='', overlay=''):
    start = SRC.index('<div class="permission question-card"')
    end = SRC.index('</div></section><form class="composer"')
    body = SRC[:start] + transcript + SRC[end:]
    body = body.replace('question-fixture', chat).replace('<p>sort out the dates</p>', f'<p>{user}</p>')
    if card:
        k = body.index('<form class="composer"')
        body = body[:k] + card + body[k:]
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>'
            f'{body}{overlay}</body></html>')


LIGHTBOX = (f'<div class="lightbox-backdrop" role="dialog" aria-label="Image"><img class="lightbox-img" src="img/a.png" alt="">'
            f'<button class="lb-nav prev" aria-label="Previous image" disabled>{ic("left", 24)}</button>'
            f'<button class="lb-nav next" aria-label="Next image">{ic("right", 24)}</button>'
            f'<span class="lb-pos">1 of 2</span>'
            f'<button class="lightbox-close" aria-label="Close">{ic("x", 20)}</button></div>')


def rec(title, answer, note='', dismissed=False):
    return (f'<div class="dc-record{" dismissed" if dismissed else ""}"><div class="r-head"><span class="r-kind">Decision</span>'
            f'<span class="r-title">{title}</span></div><div class="r-answer">{answer}</div>'
            + (f'<div class="r-note">{note}</div>' if note else '') + '</div>')


def rec_full(kind, title, lines, note_label=None):
    body = '\n'.join(lines)
    return (f'<div class="dc-record"><div class="r-head"><span class="r-kind">{kind}</span>'
            f'<span class="r-title">{title}</span><span class="r-sent">Sent to the agent</span></div>'
            f'<pre class="r-text">{body}</pre></div>')


def rec_fold(title, answer, note, sent, open_=False, queued=False):
    disc = (f'<div class="tool-call system-context r-disc" data-open="{"true" if open_ else "false"}">'
            f'<button type="button" class="tool-summary" aria-expanded="{"true" if open_ else "false"}">'
            f'<span class="tool-text"><span class="tool-summary-text">What the agent received</span></span></button>'
            + (f'<div class="system-context-text r-disc-text">{sent}</div>' if open_ else '') + '</div>')
    q = '<span class="r-queued">Queued</span><button class="r-cancel" aria-label="Cancel">' + ic('x', 14) + '</button>' if queued else ''
    return (f'<div class="dc-record{" queued" if queued else ""}"><div class="r-head"><span class="r-kind">Decision</span>'
            f'<span class="r-title">{title}</span>{q}</div><div class="r-answer">{answer}</div>'
            + (f'<div class="r-note">{note}</div>' if note else '') + f'</div>{disc}')


MUM_SENT = ('[Decision] Send this to Mum?\n'
            "Context:\nChecks she doesn't already have what we're buying her, and where to send Peter's.\n"
            'Draft (edited) - WhatsApp to Mum:\nHi Mum, quick Christmas question. Did you get a new stock pot or knife this year? '
            'Is Peter still at Unicorn Cottage? x\n'
            'Answer: Send\nNote: Drop the fan question, I already know about that.')

RECORDS_FULL = (XMAS_AGENT
                + rec_full('Decision', 'Send this to Mum?', MUM_SENT.split('\n')[1:])
                + rec_full('Decision', 'Is Sophie OK with nuts?', [
                    'Context:', "The Hotel Chocolat box (£27.95) has a lot of nuts. If not, I'll switch to their nut-free selection at £25.",
                    'Answer: No', 'Note: Not sure, play it safe'])
                + rec('Send this to Dad?', 'Dismissed, nothing sent to the agent', dismissed=True)
                + '<div class="agent-line">Sent to Mum without the fan question. Sophie is switched to the nut-free selection.</div>')

RECORDS_FOLD = (XMAS_AGENT
                + rec_fold('Send this to Mum?', 'Send, draft edited', 'Drop the fan question, I already know about that.', MUM_SENT, open_=True)
                + rec_fold('Is Sophie OK with nuts?', 'No', 'Not sure, play it safe',
                           "[Decision] Is Sophie OK with nuts?\nContext:\nThe Hotel Chocolat box (£27.95) has a lot of nuts. If not, I'll switch to their nut-free selection at £25.\nAnswer: No\nNote: Not sure, play it safe")
                + rec('Send this to Dad?', 'Dismissed, nothing sent to the agent', dismissed=True)
                + rec_fold('Send this to Eleanor?', 'Send', '', '', queued=True))


XMAS_RECORDS = (XMAS_AGENT
                + rec('Can I use Chrome on your personal Mac to fill the baskets?', 'Yes')
                + rec('Send this to Mum?', 'Sent, edited', 'Drop the fan question, I already know about that.')
                + rec('Send this to Eleanor?', 'Sent')
                + rec('Send this to Dad?', 'Dismissed, nothing sent to the agent', dismissed=True)
                + rec('Is Sophie OK with nuts?', 'No', 'Not sure, play it safe')
                + '<div class="agent-line">Sent to Mum (without the fan question) and Eleanor. Sophie is switched to the nut-free selection. Filling the baskets now.</div>')


# ---- phone (Android app look, from the phone kit) -----------------------------------------------

PHONE_CSS = '''
.pd { margin: 0 10px 8px; background: var(--paper-raised); border: 1px solid var(--divider); border-radius: 18px;
  display: flex; flex-direction: column; max-height: 72vh; overflow: hidden; box-shadow: 0 6px 18px rgba(40,30,15,.08); }
.pd-head { display: flex; align-items: center; gap: 2px; padding: 6px 4px 0 16px; font-size: 14px; font-weight: 600; color: var(--permission); }
.pd-head .pos { color: var(--ink3); font-weight: 400; margin-left: 6px; margin-right: auto; }
.pd-head .b { width: 44px; height: 44px; display: grid; place-items: center; color: var(--ink2); }
.pd-head .b.off { opacity: .35; }
.pd-head .dis { height: 44px; padding: 0 12px; display: grid; place-items: center; color: var(--red); font-weight: 400; font-size: 14px; }
.pd-body { overflow-y: auto; padding: 0 16px; display: flex; flex-direction: column; gap: 12px; }
.pd-title { font-size: 17px; font-weight: 600; line-height: 1.35; margin: 0; }
.pd-ctx { font-size: 15px; line-height: 1.5; color: var(--ink2); }
.pd-refs { display: flex; flex-wrap: wrap; gap: 6px; }
.pd-ref { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border: 1px solid var(--divider); border-radius: 999px; font-size: 14px; color: var(--ink2); }
.pd-draft { border: 1px solid var(--divider); border-radius: 12px; background: var(--paper); }
.pd-draft .h { display: flex; align-items: center; gap: 6px; padding: 4px 4px 0 12px; font-size: 13px; color: var(--ink3); }
.pd-draft .h > span:not(.e) { margin-right: auto; } .pd-draft .h .e { width: 40px; height: 40px; display: grid; place-items: center; color: var(--ink2); }
.pd-draft .t { padding: 0 12px 12px; font-size: 15px; line-height: 1.5; white-space: pre-wrap; }
.pd-foot { display: flex; flex-direction: column; gap: 8px; padding: 12px 12px 12px; border-top: 1px solid var(--line-soft); margin-top: 12px; }
.pd-note { min-height: 44px; border: 1px solid var(--divider); border-radius: 22px; padding: 11px 14px; font-size: 15px; color: var(--ink); background: var(--paper); }
.pd-note.ph { color: var(--ink3); }
.pd-verdict { display: flex; gap: 8px; }
.pd-verdict div { flex: 1; min-height: 48px; display: flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--divider); border-radius: 24px; font-weight: 500; font-size: 16px; }
.pd-verdict .y { background: var(--leaf); border-color: var(--leaf); color: var(--on-accent); }
.pr { border: 1px solid var(--line-soft); border-radius: 14px; padding: 10px 12px; font-size: 15px; display: flex; flex-direction: column; gap: 3px; background: var(--paper-raised); }
.pr .k { color: var(--permission); font-size: 13px; font-weight: 600; } .pr .t { font-weight: 600; } .pr .n { color: var(--ink2); }
.pr.dis { opacity: .7; } .pr.dis .a { color: var(--ink3); }
'''


def phone_card(deck, i, note=''):
    d = deck[i]
    n = len(deck)
    h = (f'<div class="pd-head">Decision<span class="pos">{i + 1} of {n}</span><span class="dis">Dismiss this one</span>'
         f'<span class="b{" off" if i == 0 else ""}">{ic("left", 20)}</span><span class="b{" off" if i == n - 1 else ""}">{ic("right", 20)}</span></div>')
    b = [f'<h3 class="pd-title">{d["title"]}</h3>', f'<div class="pd-ctx">{d["context"]}</div>']
    if d.get('refs'):
        b.append('<div class="pd-refs">' + ''.join(f'<span class="pd-ref">{ic(k, 14)}{t}</span>' for k, t in d['refs']) + '</div>')
    if d.get('draft'):
        to, text = d['draft']
        b.append(f'<div class="pd-draft"><div class="h"><span>{to}</span><span class="e">{ic("edit", 18)}</span></div><div class="t">{text}</div></div>')
    yes, no = d['labels']
    f = (f'<div class="pd-foot"><div class="pd-note{"" if note else " ph"}">{note or "Add a note (optional)"}</div>'
         f'<div class="pd-verdict"><div class="y">{ic("check", 18)}{yes}</div><div>{ic("x", 18)}{no}</div></div></div>')
    return f'<div class="pd">{h}<div class="pd-body">{"".join(b)}</div>{f}</div>'


def phone_page(title, stream, card=''):
    return ('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="phone.css"><style>{PHONE_CSS}</style></head><body><div class="screen">'
            f'<div class="p-head"><span class="back">{ic("back", 24)}</span><div class="titles"><div class="folder">portfolio · Mac</div>'
            f'<div class="title">Christmas shopping list</div></div><span class="ic">{ic("phone", 22)}</span><span class="ic">{ic("search", 22)}</span>'
            f'<span class="ic">{ic("more", 22)}</span></div>'
            f'<div class="p-stream">{stream}</div>{card}'
            f'<div class="p-comp"><div class="p-input"><span class="ph">Message</span></div><div class="p-tools">{ic("cam", 22)}{ic("mic", 22)}'
            f'<span class="p-model">Opus 5</span><span class="p-send">{ic("up", 18)}</span></div></div></div></body></html>')


P_STREAM = (f'<div class="spacer"></div><div class="p-user"><div class="b">{XMAS_USER}</div></div>'
            '<div class="p-agent"><p>All eight people have picks. Nothing is bought and no messages have gone out. I need five things from you, they are in decisions.</p></div>')
P_RECORDS = ('<div class="spacer"></div>'
             '<div class="pr"><span class="k">Decision</span><span class="t">Send this to Mum?</span><span class="a">Sent, edited</span>'
             '<span class="n">Drop the fan question, I already know about that.</span></div>'
             '<div class="pr dis"><span class="k">Decision</span><span class="t">Send this to Dad?</span><span class="a">Dismissed, nothing sent to the agent</span></div>'
             '<div class="pr"><span class="k">Decision</span><span class="t">Is Sophie OK with nuts?</span><span class="a">No</span></div>'
             '<div class="p-agent"><p>Sent to Mum without the fan question. Sophie is switched to the nut-free selection.</p></div>')

MUM_EDITED = "Hi Mum, quick Christmas question. Did you get a new stock pot or knife this year? Is Peter still at Unicorn Cottage? x"
X = ('Christmas shopping list', XMAS_USER)
L = ('tasks and folders', LAYOUT_USER)
SCREENS = [
    ('index', 'Desktop: yes/no, one tap (1 of 5)', web_page('Yes no', *X, XMAS_AGENT, web_card(XMAS, 0, hover=0))),
    ('desktop-dismiss-tip', 'Desktop: Dismiss, with its tooltip', web_page('Dismiss', *X, XMAS_AGENT, web_card(XMAS, 1, tip=True))),
    ('desktop-record-fold', 'Desktop: answered: summary, what the agent received folded like system messages; a queued answer', web_page('Record fold', *X, RECORDS_FOLD)),
    ('desktop-choice-note', 'Desktop: none of the options, the note sent on its own', web_page('Choice note', *L, LAYOUT_AGENT, web_card(LAYOUT_NOTE, 0))),
    ('desktop-draft', 'Desktop: approve a draft message', web_page('Draft', *X, XMAS_AGENT, web_card(XMAS, 1))),
    ('desktop-draft-edit', 'Desktop: draft edited, note typed, then Send', web_page('Draft edit', *X, XMAS_AGENT,
        web_card(XMAS, 1, note='Drop the fan question, I already know about that.', editing=True, draft_text=MUM_EDITED, hover=0))),
    ('desktop-choice', 'Desktop: multiple choice with images', web_page('Choice', *L, LAYOUT_AGENT, web_card(LAYOUT, 0, hover=1))),
    ('desktop-text', 'Desktop: free text only', web_page('Text', *L, LAYOUT_AGENT, web_card(LAYOUT, 2, note='Overnight'))),
    ('desktop-image', 'Desktop: image full screen', web_page('Image', *L, LAYOUT_AGENT, web_card(LAYOUT, 0), overlay=LIGHTBOX)),
    ('desktop-answer', 'Desktop: answer card, acknowledge or reply', web_page('Answer', 'Set up delivery template instances', LOOP_USER, LOOP_AGENT, web_card(LOOP, 1))),
    ('desktop-multi', 'Desktop: pick several, then Send', web_page('Multi', 'Set up delivery template instances', LOOP_USER, LOOP_AGENT, web_card(LOOP, 3))),
    ('desktop-settled', 'Desktop: after answering', web_page('Settled', *X, XMAS_RECORDS)),
    ('phone-yesno', 'Phone: yes/no', phone_page('Phone yes no', P_STREAM, phone_card(XMAS, 4))),
    ('phone-draft', 'Phone: approve a draft', phone_page('Phone draft', P_STREAM, phone_card(XMAS, 1))),
    ('phone-settled', 'Phone: after answering', phone_page('Phone settled', P_RECORDS)),
]

for old in HERE.glob('*.html'):
    old.unlink()
for sid, _, html in SCREENS:
    (HERE / f'{sid}.html').write_text(html)
(HERE / 'pad.json').write_text(json.dumps({'screens': [{'id': s, 'name': n, 'path': f'{s}.html'} for s, n, _ in SCREENS]}, indent=1))
print('built', len(SCREENS), 'screens')
