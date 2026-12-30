# Settings search screens. Desktop: Patch's real Settings markup and stylesheet
# (captured into _src/ and real.css via design/_kit), with only the nav swapped.
# Phone: the Android Settings tab as HTML on the kit's phone.css.
# Run: python3 build.py
import html, re

SRC = open('_src/settings.html').read()
SEARCH_ICON = ('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
               'stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>')
CLEAR_ICON = ('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
              'stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>')

RESULTS = [
    ('Send to my phone after', 'Notifications', 'phone'),
    ('Linked devices', 'The phones, browsers and desktops signed in to this account.', 'phone'),
    ('Notifications', 'When Patch gets your attention, and when it sends to your phone instead.', 'phone'),
]
PHONE_RESULTS = [
    ('This phone', 'Updates'),
    ('Send to my phone after', 'Notifications'),
    ('Linked devices', 'The phones, browsers and desktops signed in to this account.'),
    ('Notifications', 'When Patch gets your attention, and when it sends to your phone instead.'),
]


def mark(text, q):
    i = text.lower().find(q)
    if i < 0:
        return html.escape(text)
    return html.escape(text[:i]) + '<mark>' + html.escape(text[i:i + len(q)]) + '</mark>' + html.escape(text[i + len(q):])


def page(title, body, css):
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>'
            f'{links}</head><body>{body}</body></html>')


def search_box(q, cls):
    clear = f'<button type="button" class="{cls}-clear" aria-label="Clear">{CLEAR_ICON}</button>' if q else ''
    return (f'<label class="{cls}"><span class="{cls}-icon">{SEARCH_ICON}</span>'
            f'<input type="search" placeholder="Search settings" value="{html.escape(q)}">{clear}</label>')


# ---- desktop ----
nav_s = SRC.index('<nav class="set-nav"')
nav_e = SRC.index('</nav>', nav_s) + len('</nav>')
NAV = SRC[nav_s:nav_e]
TITLE = '<h1 class="set-nav-title" data-testid="settings-title">Settings</h1>'


def desktop(name, q, results=None, landed=False):
    if results is None:
        nav = NAV.replace(TITLE, TITLE + search_box(q, 'set-search'))
    else:
        rows = ''.join(
            f'<button type="button" class="set-result{" on" if landed and i == 0 else ""}">'
            f'<span class="set-result-title">{mark(t, q)}</span><span class="set-result-where">{mark(w, q)}</span></button>'
            for i, (t, w, _) in enumerate(results))
        if not results:
            rows = f'<p class="set-search-none">No setting matches “{html.escape(q)}”</p>'
        nav = (f'<nav class="set-nav" data-testid="settings-nav" aria-label="Settings">{TITLE}'
               f'{search_box(q, "set-search")}<div class="set-results">{rows}</div></nav>')
    body = SRC[:nav_s] + nav + SRC[nav_e:]
    if landed:
        body = body.replace('<div class="set-row" data-testid="send-to-phone-after-row">',
                            '<div class="set-row set-row-found" data-testid="send-to-phone-after-row">')
    open(f'{name}.html', 'w').write(page(name, body, ['real.css', 'proposal.css']))


desktop('desktop-idle', '')
desktop('desktop-results', 'phone', RESULTS)
desktop('desktop-landed', 'phone', RESULTS, landed=True)
desktop('desktop-empty', 'zebra', [])


# ---- phone ----
GROUPS = {
    'Setup': [('Providers', 'The AI accounts your chats run on.'), ('Server', 'Where your chats are kept.'),
              ('Hosts', 'The computers that run your chats.'),
              ('Linked devices', 'The phones, browsers and desktops signed in to this account.')],
    'Agents': [('Agent', 'What every new chat starts with, and how agents ask, wait and carry on.'),
               ('Chats', 'Chat titles and status lines, clean-up, and how chats are ordered.')],
}


def card(rows):
    return '<div class="ph-card">' + ''.join(rows) + '</div>'


def phone(name, q, results=None):
    head = '<div class="ph-title">Settings</div>' + search_box(q, 'ph-search')
    if results is None:
        body = ''.join(
            f'<div class="ph-group">{g}</div>' + card(
                f'<div class="ph-row"><div class="ph-text"><div class="ph-row-title">{t}</div>'
                f'<div class="ph-row-intro">{i}</div></div><span class="ph-chev">›</span></div>' for t, i in rows)
            for g, rows in GROUPS.items())
    elif results:
        body = '<div class="ph-gap"></div>' + card(
            f'<div class="ph-row"><div class="ph-text"><div class="ph-row-title">{mark(t, q)}</div>'
            f'<div class="ph-row-intro">{mark(w, q)}</div></div><span class="ph-chev">›</span></div>' for t, w in results)
    else:
        body = f'<p class="ph-none">No setting matches “{html.escape(q)}”</p>'
    open(f'{name}.html', 'w').write(page(name, f'<div class="screen ph">{head}{body}</div>',
                                         ['phone-base.css', 'phone-proposal.css']))


def phone_landed():
    rows = [
        '<div class="ph-row"><div class="ph-text"><div class="ph-row-title">Notifications</div>'
        '<div class="ph-row-intro">Every device below. Off here turns them all off.</div></div><span class="ph-toggle on"></span></div>',
        '<div class="ph-row ph-found"><div class="ph-text"><div class="ph-row-title">Send to my phone after</div>'
        '<div class="ph-chips"><span class="on">1 minute</span><span>5 minutes</span><span>Only when I lock</span></div></div></div>',
    ]
    head = ('<div class="ph-page-head"><span class="ph-back">←</span><span class="ph-page-title">Notifications</span></div>'
            '<p class="ph-page-intro">When Patch gets your attention, and when it sends to your phone instead.</p>')
    open('phone-landed.html', 'w').write(page('phone-landed', f'<div class="screen ph">{head}{card(rows)}</div>',
                                              ['phone-base.css', 'phone-proposal.css']))


phone('phone-idle', '')
phone('phone-results', 'phone', PHONE_RESULTS)
phone('phone-empty', 'zebra', [])
phone_landed()
