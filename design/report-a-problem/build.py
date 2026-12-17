# Builds the Report a problem screens from the captured real Settings page
# (_src/settings.html + real.css). Run: python3 build.py
import re, pathlib, html as H

here = pathlib.Path(__file__).parent
src = (here / '_src/settings.html').read_text()

# The shell up to the page body, and what follows it.
start = src.index('<div class="set-page"')
end = src.index('</div></div></main>', start)
head, tail = src[:start], src[end:]
head = head.replace('class="on" aria-current="page" data-testid="settings-nav-bugs"', 'data-testid="settings-nav-bugs"')
head = head.replace(
    '<button type="button" data-testid="settings-nav-bugs"><span>Bug reports</span></button>',
    '<button type="button" data-testid="settings-nav-bugs"><span>Bug reports</span></button>'
    '<button type="button" class="on" aria-current="page" data-testid="settings-nav-report"><span>Report a problem</span></button>',
)

def page(title, body, extra=''):
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<title>{title}</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head><body>'
        + head
        + '<div class="set-page" data-testid="settings-report"><div class="set-head">'
        '<button type="button" class="set-back" aria-label="Back">←</button><h1 class="display">Report a problem</h1></div>'
        + body + '</div>' + tail + extra + '</body></html>'
    )

def item(title, sub, checked=True, state='', disabled=False):
    box = f'<input type="checkbox" class="rp-check"{" checked" if checked else ""}{" disabled" if disabled else ""}>'
    return (
        f'<div class="set-row{" rp-off" if disabled else ""}"><div class="set-row-text"><span class="set-row-title">{title}</span>'
        f'<span class="set-sub">{sub}</span>{state}</div><div class="set-row-ctrl">{box}</div></div>'
    )

PREVIEW = '<button type="button" class="set-link">Preview</button>'

describe = (
    '<section class="set-group"><div class="set-card"><div class="set-row stack set-form">'
    '<label class="set-field"><span class="set-row-title">Title</span>'
    '<input class="set-input" value="Call drops after about a minute on the phone"></label>'
    '<label class="set-field"><span class="set-row-title">What happened</span>'
    '<textarea class="set-input" rows="5">Started a call from the Android app with Bluetooth headphones. '
    'After roughly a minute the call strip disappears and the agent stops answering. Happens every time since yesterday.</textarea></label>'
    '</div></div></section>'
)

window = (
    '<div class="set-row"><div class="set-row-text"><span class="set-row-title">Logs from the last</span></div>'
    '<div class="set-row-ctrl"><select class="set-input rp-select"><option>1 hour</option><option selected>2 hours</option>'
    '<option>6 hours</option><option>24 hours</option></select></div></div>'
)

def include(rows):
    return (
        '<section class="set-group"><h2 class="set-label">Include</h2><div class="set-card">'
        + rows + '</div></section>'
    )

versions = item('App and system versions', f'Patch 1.1.3729 on each device, macOS 26.3, Android 16 · {PREVIEW}')
mac = item('Developer log · Desktop (this Mac)', f'2,140 lines · 412 KB · {PREVIEW}')
phone_collecting = item('Developer log · Android phone', 'Collecting…', state='')
phone_done = item('Developer log · Android phone', f'5,902 lines · 1.3 MB · {PREVIEW}')
host = item('Host log · Mac mini', f'880 lines · 96 KB · {PREVIEW}')
tablet_off = item('Developer log · Android phone (2)', 'Not connected', checked=False, disabled=True)

public = (
    '<p class="set-note rp-public">The issue is public on GitHub. Paths, emails, addresses, keys and ids are removed from the logs; '
    'check each one with Preview. Nothing is sent until you open the issue.</p>'
)

actions = (
    '<section class="set-group"><div class="set-actions"><button type="button" class="btn">Cancel</button>'
    '<button type="button" class="btn btn-primary">Open on GitHub</button></div></section>'
)

screens = {}

screens['index.html'] = page('Report a problem', describe + include(versions + window + mac + phone_collecting + host + tablet_off) + public + actions)

dialog_text = '''{"time":"2026-12-17T10:58:02.114Z","level":"info","area":"call","msg":"call started","chatId":"<id>","callId":"c_41"}
{"time":"2026-12-17T10:58:02.380Z","level":"info","area":"voice","msg":"mic route","route":"bluetooth-sco"}
{"time":"2026-12-17T10:58:03.002Z","level":"info","area":"voice","msg":"vad ready","engine":"silero"}
{"time":"2026-12-17T10:59:04.771Z","level":"warn","area":"link","msg":"socket closed","code":1006,"server":"<url>"}
{"time":"2026-12-17T10:59:04.790Z","level":"error","area":"call","msg":"call ended: link lost","callId":"c_41"}
{"time":"2026-12-17T10:59:06.120Z","level":"info","area":"link","msg":"reconnected","after_ms":1349}
…'''
preview_modal = (
    '<div class="modal-overlay"><div class="modal-backdrop"></div><div class="modal-card rp-preview">'
    '<h2 class="modal-title">Developer log · Android phone</h2>'
    '<p class="modal-message">Exactly what goes in the zip: 5,902 lines from 08:59 to 10:59, after scrubbing.</p>'
    f'<pre class="rp-pre">{H.escape(dialog_text)}</pre>'
    '<div class="modal-actions"><button type="button" class="btn">Leave out</button><button type="button" class="btn btn-primary">Done</button></div>'
    '</div></div>'
)
screens['preview.html'] = page('Preview', describe + include(versions + window + mac + phone_done + host + tablet_off) + public + actions, preview_modal)

versions_text = '''| Device | App | System |
| --- | --- | --- |
| Desktop (this Mac) | 1.1.3729 | macOS 26.3 |
| Android phone | 1.1.3729 (native 1.1.3702) | Android 16 |
| Host · Mac mini | 1.1.3729 | macOS 26.3 |
| Server | 1.1.3729 | |'''
versions_modal = (
    '<div class="modal-overlay"><div class="modal-backdrop"></div><div class="modal-card rp-preview">'
    '<h2 class="modal-title">App and system versions</h2>'
    '<p class="modal-message">Goes in the issue text.</p>'
    f'<pre class="rp-pre">{versions_text}</pre>'
    '<div class="modal-actions"><button type="button" class="btn">Leave out</button><button type="button" class="btn btn-primary">Done</button></div>'
    '</div></div>'
)
screens['preview-versions.html'] = page('Preview versions', describe + include(versions + window + mac + phone_done + host + tablet_off) + public + actions, versions_modal)

opened = (
    '<section class="set-group"><h2 class="set-label">Finish on GitHub</h2><div class="set-card">'
    '<div class="set-row"><div class="set-row-text"><span class="set-row-title">The issue is open in your browser</span>'
    '<span class="set-sub">Drag <span class="set-code">patch-report-2026-12-17.zip</span> into its comment box, then submit it.</span></div></div>'
    '<div class="set-row"><div class="set-actions start"><button type="button" class="btn">Show the zip</button>'
    '<button type="button" class="btn">Open the issue again</button><span class="set-spacer"></span><button type="button" class="btn">Done</button></div></div>'
    '</div></section>'
)
screens['opened.html'] = page('Finish on GitHub', describe + opened)

off_row = lambda t: item(t, 'Developer logging is off', checked=False, disabled=True)
logging_off = (
    '<div class="set-row"><div class="set-row-text"><span class="set-row-title">Developer logging is off</span>'
    '<span class="set-sub">Phone and desktop logs need it. Turn it on with <span class="set-code">patch settings set developer-logging on</span>, '
    'make the problem happen again, then come back.</span></div></div>'
)
screens['logging-off.html'] = page(
    'Developer logging off',
    describe + include(versions + logging_off + off_row('Developer log · Desktop (this Mac)') + off_row('Developer log · Android phone') + host) + public + actions,
)

issue_md = '''Call drops after about a minute on the phone

Started a call from the Android app with Bluetooth headphones. After roughly a
minute the call strip disappears and the agent stops answering. Happens every
time since yesterday.

### Versions

| Device | App | System |
| --- | --- | --- |
| Desktop (this Mac) | 1.1.3729 | macOS 26.3 |
| Android phone | 1.1.3729 (native 1.1.3702) | Android 16 |
| Host · Mac mini | 1.1.3729 | macOS 26.3 |
| Server | 1.1.3729 | |

### Logs

patch-report-2026-12-17.zip, last 2 hours, scrubbed:
desktop.log, android-phone.log, host-mac-mini.log

<!-- Drag patch-report-2026-12-17.zip here before submitting. -->'''
screens['issue.html'] = (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    '<title>The issue GitHub receives</title><link rel="stylesheet" href="real.css"><link rel="stylesheet" href="proposal.css"></head>'
    '<body class="rp-gh"><div class="rp-gh-page"><div class="rp-gh-bar">github.com/patch-hq/patch/issues/new</div>'
    '<input class="set-input rp-gh-title" value="Call drops after about a minute on the phone">'
    f'<pre class="rp-pre rp-gh-body">{H.escape(issue_md.split(chr(10),2)[2])}</pre>'
    '<div class="rp-gh-drop">Paste, drop, or click to add files</div>'
    '<div class="set-actions"><button type="button" class="btn btn-primary">Create</button></div></div></body></html>'
)

# Phone: the Android app's own settings styles.
def phone(title, body, extra=''):
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<title>{title}</title><link rel="stylesheet" href="phone.css"><link rel="stylesheet" href="proposal.css"></head><body>'
        '<div class="screen"><div class="p-set"><div class="p-set-head"><span>←</span><h1>Report a problem</h1></div>'
        + body + '</div></div>' + extra + '</body></html>'
    )

def prow(t, sub, checked=True, disabled=False):
    return (
        f'<div class="p-row inline{" rp-off" if disabled else ""}"><div><div class="rt">{t}</div><div class="rp-psub">{sub}</div></div>'
        f'<input type="checkbox" class="rp-check"{" checked" if checked else ""}{" disabled" if disabled else ""}></div>'
    )

PP = '<u>Preview</u>'
p_form = (
    '<div class="p-card"><div class="p-row"><div class="rt">Title</div><input class="rp-pin" value="Call drops after about a minute"></div>'
    '<div class="p-row"><div class="rt">What happened</div><textarea class="p-prompt rp-ptext">Started a call with Bluetooth headphones. '
    'After roughly a minute the call strip disappears and the agent stops answering.</textarea></div></div>'
    '<div class="p-label">Include</div><div class="p-card">'
    + prow('App and system versions', f'Each device · {PP}')
    + '<div class="p-row inline"><div class="rt">Logs from the last</div><span class="rp-psel">2 hours ▾</span></div>'
    + prow('Developer log · this phone', f'5,902 lines · 1.3 MB · {PP}')
    + prow('Developer log · Desktop', f'2,140 lines · 412 KB · {PP}')
    + prow('Host log · Mac mini', f'880 lines · 96 KB · {PP}')
    + '</div><p class="rp-pnote">The issue is public on GitHub. Paths, emails, addresses, keys and ids are removed from the logs; check each one with Preview.</p>'
    '<div class="p-acts"><span>Cancel</span><span class="pri">Open on GitHub</span></div>'
)
screens['phone.html'] = phone('Report a problem · phone', p_form)

p_opened = (
    '<div class="p-label">Finish on GitHub</div><div class="p-card"><div class="p-row"><div class="rt">The issue is open in your browser</div>'
    '<div class="rp-psub">patch-report-2026-12-17.zip is in Downloads. On the issue, tap “Paste, drop, or click to add files” and pick it.</div></div>'
    '<div class="p-row"><div class="p-acts rp-pstart"><span>Share the zip</span><span>Open the issue again</span><span class="pri">Done</span></div></div></div>'
)
screens['phone-opened.html'] = phone('Finish on GitHub · phone', p_opened)

for name, html in screens.items():
    (here / name).write_text(html)

(here / 'pad.json').write_text('''{ "screens": [
  { "id": "form", "name": "Report a problem", "path": "index.html" },
  { "id": "preview", "name": "Preview a log", "path": "preview.html" },
  { "id": "versions", "name": "Preview versions", "path": "preview-versions.html" },
  { "id": "opened", "name": "Finish on GitHub", "path": "opened.html" },
  { "id": "issue", "name": "What GitHub receives", "path": "issue.html" },
  { "id": "off", "name": "Developer logging off", "path": "logging-off.html" },
  { "id": "phone", "name": "Phone", "path": "phone.html" },
  { "id": "phone-opened", "name": "Phone: finish on GitHub", "path": "phone-opened.html" }
] }
''')
print('built', len(screens))
