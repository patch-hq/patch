# Builds the running-turn-states screens from Patch's REAL markup and stylesheet,
# captured from the web dev harness (packages/web dev-harness.html) into _src/.
# Nothing is mocked: each state is the harness fixture rendered by the product code
# (handoff has text typed; stuck has a queue refusal applied; stopped has a goal
# added to the row). "Before" is the same harness at 8c29b0b77 (before.css).
# review.html is hand-written (before/after crops in before/ and after/).
# Run: python3 build.py
import json, re

SCREENS = [
    ('review', 'Review · before and after', None, None),
    ('index', 'Before · the incident', 'before', 'before.css'),
    ('queued', 'Running, two messages queued', 'queued', 'real.css'),
    ('stopped', 'Stopped by you, goal paused', 'stopped', 'real.css'),
    ('interrupted', 'Interrupted by your next message', 'interrupted', 'real.css'),
    ('handoff', 'Waiting on a browser sign-in, message typed', 'handoff', 'real.css'),
    ('stuck', 'Not sent yet, with a refused control', 'stuck', 'real.css'),
]


def page(title, body, css):
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    body = re.sub(r'<script.*?</script>', '', body, flags=re.S)
    body = re.sub(r'<vite-error-overlay></vite-error-overlay>', '', body)
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>'
            f'<link rel="stylesheet" href="{css}"><link rel="stylesheet" href="proposal.css"></head>'
            f'<body>{body}</body></html>')


screens = []
for fid, name, src, css in SCREENS:
    if src is None:
        screens.append({'id': fid, 'name': name, 'path': f'{fid}.html'})
        continue
    open(f'{fid}.html', 'w').write(page(name, open(f'_src/{src}.html').read(), css))
    screens.append({'id': fid, 'name': name, 'path': f'{fid}.html'})
json.dump({'screens': screens}, open('pad.json', 'w'), indent=1)
print('built', len(screens))
