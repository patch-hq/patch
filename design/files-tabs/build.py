# Wraps the screens captured from the web dev harness (_src/) as Pad pages. Run: python3 build.py
import json, re
SCREENS = [('1-file', 'index', 'Chat and file open together'), ('3-chat', 'another-chat', 'After picking another chat'),
           ('4-back-to-file', 'back-to-file', 'Back on the file'), ('2-collapsed', 'collapsed', 'Agent edits collapsed')]
for src, out, name in SCREENS:
    body = re.sub(r'<script.*?</script>', '', open(f'_src/{src}.html').read(), flags=re.S)
    open(f'{out}.html', 'w').write(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<title>{name}</title><link rel="stylesheet" href="real.css"><style>@media (max-width:760px){{.sb,.sidebar-backdrop{{display:none!important}}}}</style></head><body>{body}</body></html>')
json.dump({'screens': [{'id': o, 'name': n, 'path': f'{o}.html'} for _, o, n in SCREENS]}, open('pad.json', 'w'), indent=2)
