"""Builds the ⋯ menu mockups from design/chat-tidy/menu.html's real-app chrome."""
import json, pathlib, re

here = pathlib.Path(__file__).parent
src = (here.parent / 'chat-tidy' / 'menu.html').read_text()
chrome = src[: src.index('<div class="sheet menu"')]
chrome = chrome.replace('href="style.css">', 'href="style.css"><link rel="stylesheet" href="proposal.css">')

P = {
  'phone': '<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
  'video': '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  'hand': '<path d="M18 11V6a2 2 0 0 0-4 0v5"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
  'sliders': '<path d="M21 4h-7"/><path d="M10 4H3"/><path d="M21 12h-9"/><path d="M8 12H3"/><path d="M21 20h-5"/><path d="M12 20H3"/><path d="M14 2v4"/><path d="M8 10v4"/><path d="M16 18v4"/>',
  'volume': '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
  'gauge': '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  'tools': '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105a.5.5 0 0 1 .84.2 6 6 0 0 1-7.9 7.2L6.4 20.6a2.1 2.1 0 0 1-3-3l6.8-6.8A6 6 0 0 1 17.4 3a.5.5 0 0 1 .2.84z"/>',
  'docs': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  'new': '<path d="M5 12h14"/><path d="M12 5v14"/>',
  'tasks': '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  'wake': '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/>',
  'move': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  'pin': '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  'snooze': '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  'archive': '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  'trash': '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  'prev': '<path d="m15 18-6-6 6-6"/>',
  'next': '<path d="m9 18 6-6-6-6"/>',
  'settings': '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  'clear': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  'eye': '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  'bell': '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  'target': '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  'copy': '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  'eyeoff': '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  'check': '<path d="M20 6 9 17l-5-5"/>',
}
def svg(k, s=20): return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{P[k]}</svg>'

def render(entries):
    out = []
    for e in entries:
        if e == '-': out.append('<hr>')
        elif isinstance(e, str): out.append(f'<div class="hd2">{e}</div>')
        elif e[0] == 'row':
            out.append('<div class="pn"><span>' + svg('prev', 16) + 'Previous</span><span>Next' + svg('next', 16) + '</span></div>')
        else:
            icon, label, *flags = e
            cls = 'it del' if 'del' in flags else 'it'
            tick = f'<span class="tick">{svg("check", 16)}</span>' if 'on' in flags else ''
            out.append(f'<div class="{cls}">{svg(icon)}<span>{label}</span>{tick}</div>')
    return '<div class="scrim"></div><div class="sheet menu" style="top:76px">' + ''.join(out) + '</div></div>'

before = [('row',), '-', ('phone', 'Call'), ('video', 'Video call'), ('hand', 'Hands-free'), ('sliders', 'Voice settings'), '-',
          ('new', 'New chat'), ('tools', 'Tools'), ('docs', 'Documents'), ('target', 'Set goal…'), ('wake', 'Loop or wake…'), ('tasks', 'Add tasks'), '-',
          ('volume', 'Read everything aloud'), ('gauge', 'Reading speed 1×'), ('copy', 'Copy chat ID'), '-',
          ('pin', 'Pin'), ('snooze', 'Snooze…'), ('snooze', 'Snooze until done'), ('eyeoff', 'Hide'), ('archive', 'Archive'), ('move', 'Move to…'), '-',
          ('trash', 'Delete', 'del')]
after = ['Talk', ('phone', 'Call'), ('volume', 'Read aloud', 'on'), '-',
         'Open', ('new', 'New chat'), ('tools', 'Tools'), ('docs', 'Documents'), '-',
         'This chat', ('target', 'Set goal…'), ('wake', 'Loop or wake…'), ('snooze', 'Snooze…'), ('archive', 'Archive'), ('move', 'Move to…'), ('trash', 'Delete', 'del'), '-',
         ('row',)]
manager = ['Talk', ('phone', 'Call'), ('volume', 'Read aloud'), '-',
           'Open', ('new', 'New chat'), ('tools', 'Tools'), ('docs', 'Documents'), ('sliders', 'Manager settings'), '-',
           'This chat', ('target', 'Set goal…'), ('wake', 'Loop or wake…'), ('clear', 'Clear context'), ('bell', 'Auto-notify', 'on'), '-',
           ('row',)]

screens = [('before', 'Before', before), ('after', 'After', after), ('manager', 'Manager', manager)]
for sid, _, entries in screens:
    (here / f'{sid}.html').write_text(chrome + render(entries) + '\n')
(here / 'pad.json').write_text(json.dumps({'screens': [{'id': s, 'name': n, 'path': f'{s}.html', 'width': 412} for s, n, _ in screens]}, indent=1))
