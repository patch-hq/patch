# New file from anywhere. Desktop screens are the REAL app (capture.spec.ts) with only the proposed parts
# swapped in; phone screens reuse ../mobile-files-access, the shipped Files design. Run here: python3 build.py
import json, pathlib, re, shutil

here, phone = pathlib.Path('.'), pathlib.Path('../mobile-files-access')
SCREENS = []

def svg(body, size, cls=''):
    return f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"{cls}>{body}</svg>'
PLUS = '<path d="M5 12h14"/><path d="M12 5v14"/>'
FOLDER = '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'
FILE = '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/>'
FILE_PLUS = FILE + '<path d="M9 15h6"/><path d="M12 18v-6"/>'
DOWN = '<path d="m6 9 6 6 6-6"/>'
SEARCH = '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>'
CHECK = '<path d="M20 6 9 17l-5-5"/>'

def swap(text, old, new):
    assert text.count(old) == 1, (text.count(old), old[:80])
    return text.replace(old, new)

def write(sid, name, css, body):
    links = ''.join(f'<link rel="stylesheet" href="{c}">' for c in css)
    (here / f'{sid}.html').write_text(f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{name}</title>{links}</head><body>{body}</body></html>')
    SCREENS.append({'id': sid, 'name': name, 'path': f'{sid}.html'})

# ---- desktop ----
css = (here / '_src/real.css').read_text()
def font(m):
    base = m.group(1).rsplit('/', 1)[-1]
    return f'url("fonts/{base}")' if (here / 'fonts' / base).exists() else 'url("data:,")'
(here / 'real.css').write_text(re.sub(r'url\("(/[^"]+\.woff2?)"\)', font, css))

FIND = '<button type="button" class="fx-ib" title="Find a file (Ctrl+P)"'
ADD = f'<button type="button" class="fx-ib" title="New file" aria-label="New file">{svg(PLUS, 16)}</button>'
def desktop(src):
    return swap((here / f'_src/{src}.html').read_text(), FIND, ADD + FIND)

def web_dialog(name, folder, path, error='', picker=''):
    base = desktop('prompt')
    start = base.index('<h2 class="modal-title">New file</h2>')
    end = base.index('<div class="modal-actions">', start)
    err = f'<p class="nf-error" role="alert">{error}</p>' if error else ''
    form = (f'<h2 class="modal-title">New file</h2><label class="nf-label">Name<input class="field" value="{name}"></label>{err}'
            f'<div class="nf-label">Folder<div class="jf-folder"><button type="button" class="jf-pick"><span class="jf-pick-name">{folder}</span><span class="jf-pick-path">{path}</span>{svg(DOWN, 16)}</button>{picker}</div></div>')
    return base[:start] + form + base[end:]

def web_row(folder, path, on=False):
    tick = svg(CHECK, 16, ' class="fp-tick"') if on else ''
    return f'<button type="button" class="fp-row">{svg(FOLDER, 16, " class=fp-ico")}<span class="fp-text"><span class="fp-name">{folder}</span><span class="fp-path">{path}</span></span>{tick}</button>'
PICKER = ('<div class="folder-popup"><input type="text" class="folder-input" placeholder="Search or type a path"><div class="folder-popup-body">'
          + web_row('portfolio', '~/projects/portfolio', True) + web_row('garden', '~/projects/garden') + web_row('notes', '~/notes')
          + f'<button type="button" class="fp-row">{svg(SEARCH, 16, " class=fp-ico")}<span class="fp-text"><span class="fp-name">Browse folders…</span></span></button></div></div>')

def palette(query, rows):
    base = desktop('find')
    base = swap(base, 'placeholder="File name, a line of text, or a path" value=""', f'placeholder="File name, a line of text, or a path" value="{query}"')
    start = base.index('<div class="fx-pal-list">')
    end = base.index('</div></div>', start)
    return base[:start] + f'<div class="fx-pal-list">{rows}' + base[end:]
def hit(icon, title, sub='', on=False):
    return f'<button type="button" class="fx-pal-row{" on" if on else ""}">{svg(icon, 14)}<span>{title}</span>{f"<span class=sub>{sub}</span>" if sub else ""}</button>'

D = ['real.css', 'proposal.css']
plus = desktop('plus')
at = plus.index('</button>', plus.index('role="menuitem"')) + len('</button>')
plus = plus[:at] + f'<button type="button" role="menuitem" class="menu-item">{svg(FILE_PLUS, 16)}New file</button>' + plus[at:]
write('index', 'Desktop: + in Files', D, desktop('files'))
write('d-plus', 'Desktop: + in any tab row, chats included', D, plus)
write('d-dialog', 'Desktop: New file', D, web_dialog('ideas.md', 'portfolio', '~/projects/portfolio'))
write('d-folder', 'Desktop: choosing the folder', D, web_dialog('ideas.md', 'portfolio', '~/projects/portfolio', picker=PICKER))
write('d-taken', 'Desktop: name already used', D, web_dialog('notes.md', 'portfolio', '~/projects/portfolio', 'notes.md already exists'))
write('d-find', 'Desktop: Find, nothing typed', D, palette('', '<div class="fx-pal-sec">Recent</div>' + hit(FILE, 'notes.md', '~/projects/portfolio/notes.md', True) + '<div class="nf-rule"></div>' + hit(FILE_PLUS, 'New file')))
write('d-find-name', 'Desktop: Find, a new name', D, palette('ideas.md', hit(FILE_PLUS, 'New file ideas.md', '~/projects/portfolio', True)))
write('d-find-path', 'Desktop: Find, a new path', D, palette('~/notes/ideas.md', hit(FOLDER, 'Open ~/notes/ideas.md', '', True) + hit(FILE_PLUS, 'New file ideas.md', '~/notes')))

# ---- phone ----
(here / 'fonts').mkdir(exist_ok=True)
FONTS = pathlib.Path('../../apps/mobile/node_modules/@expo-google-fonts')
for f in ('inter/Inter_400Regular', 'inter/Inter_500Medium', 'inter/Inter_600SemiBold', 'fraunces/Fraunces_500Medium', 'jetbrains-mono/JetBrainsMono_400Regular'):
    shutil.copy(next(FONTS.glob(f'{f.split("/")[0]}/**/{f.split("/")[1]}.ttf')), 'fonts/')
shutil.copy(phone / 'style.css', 'phone.css')
WHOLE = '<div class="n">Whole disk</div><div class=s>/</div>'

def main(name):
    return re.search(r'<main>.*</main>', (phone / f'{name}.html').read_text(), re.S).group(0)
def card(*rows): return f'<div class="card nf-card">{"".join(rows)}</div>'
def prow(icon, name, sub=''):
    return f'<div class="row{" two" if sub else ""}">{svg(icon, 20)}<div class="nm"><div class="n">{name}</div>{f"<div class=s>{sub}</div>" if sub else ""}</div></div>'

host_end = '</button><label class="q">'
files = main('files')
files = swap(files, '<div class="top"><button class="host">', '<div class="top"><div class="nf-top"><button class="host">')
files = swap(files, host_end, f'</button><button class="hb" aria-label="New file">{svg(PLUS, 22)}</button></div><label class="q">')
opened = swap(swap(main('open'), '<div class="n">All files</div><div class=s>home server</div>', WHOLE), '<div class="sc">', '<div class="sc">' + card(prow(FILE_PLUS, 'New file')))
def find(query, rows):
    base = main('find')
    base = swap(base, '<span class="typed">stops</span>', f'<span class="typed">{query}</span>')
    start = base.index('<div class="sc">')
    return base[:start] + f'<div class="sc">{rows}</div></main>'
def pdialog(base, name, folder, where, error=''):
    err = f'<div class="nf-perr" role="alert">{error}</div>' if error else ''
    return swap(base, '</main>', f'<div class="scrim nf-scrim"><div class="nf-dlg"><div class="nf-title">New file</div><div class="nf-pl">Name</div><div class="nf-in">{name}</div>{err}<div class="nf-pl">Folder</div>'
        f'<button class="nf-pick"><span>{folder} <i>{where}</i></span>{svg(DOWN, 14)}</button><div class="nf-act"><button class="nf-btn">Cancel</button><button class="nf-btn go">Create</button></div></div></div></main>')

P = ['phone.css', 'proposal-phone.css']
write('p-files', 'Phone: + in Files', P, files)
write('p-dialog', 'Phone: New file', P, pdialog(files, 'ideas.md', 'home', 'home server'))
write('p-taken', 'Phone: name already used', P, pdialog(files, 'todo.txt', 'home', 'home server', 'todo.txt already exists'))
write('p-open', 'Phone: Open a file, from any chat', P, opened)
write('p-chat-dialog', 'Phone: New file from a chat', P, pdialog(opened, 'ideas.md', 'bus-watch', 'home server'))
write('p-find-name', 'Phone: a new name typed', P, find('ideas.md', card(prow(FILE_PLUS, 'New file ideas.md', '~/projects/bus-watch')) + '<p class="nf-none">Nothing found</p>'))
write('p-find-path', 'Phone: a new path typed', P, find('~/notes/ideas.md', '<section><h2>Go to</h2>' + card(prow(FOLDER, '~/notes/ideas.md')) + '</section>' + card(prow(FILE_PLUS, 'New file ideas.md', '~/notes'))))

(here / 'pad.json').write_text(json.dumps({'screens': SCREENS}, indent=1))
print(len(SCREENS), 'screens')
