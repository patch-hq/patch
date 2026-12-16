"""Builds the logging and telemetry screens: python3 build.py"""
CSS = """
:root{--bg:#ebe7dc;--card:#f5f2e9;--ink:#26231d;--muted:#7a7468;--line:#d9d3c3;--green:#3a5e2c;--red:#a23b2a}
*{box-sizing:border-box}body{margin:0;background:#cfcabb;font-family:Inter,system-ui,sans-serif;color:var(--ink)}
.phone{width:390px;height:800px;margin:0 auto;background:var(--bg);display:flex;flex-direction:column;overflow:hidden}
.bar{display:flex;align-items:center;gap:12px;padding:18px 16px 12px;font-family:Fraunces,Georgia,serif;font-size:22px;font-weight:500}
.bar .back{font-family:Inter,sans-serif;font-size:20px;color:var(--muted)}
.scroll{flex:1;overflow:auto;padding:0 16px 24px}
h2{font-size:14px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);font-weight:600;margin:20px 4px 8px}
.card{background:var(--card);border-radius:14px;overflow:hidden}
.row{display:flex;align-items:center;gap:12px;padding:13px 16px;border-top:1px solid var(--line);min-height:60px}
.row:first-child{border-top:0}
.row .t{flex:1;font-size:15px;line-height:1.3}.row .s{display:block;font-size:14px;color:var(--muted);margin-top:2px}
.row .v{color:var(--muted);font-size:14px}
.btn{font-size:13.5px;font-weight:600;color:var(--green);background:none;border:1px solid var(--line);border-radius:999px;padding:6px 14px}
.btn.danger{color:var(--red)}
.sw{width:46px;height:28px;border-radius:999px;background:#c9c3b2;position:relative;flex:none}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff}
.sw.on{background:var(--green)}.sw.on::after{left:21px}
.empty{padding:22px 16px;color:var(--muted);font-size:15px}
.web{width:1100px;height:640px;margin:0 auto;display:grid;grid-template-columns:240px 1fr;background:var(--bg)}
.web nav{border-right:1px solid var(--line);padding:20px 12px}.web nav div{padding:9px 12px;border-radius:9px;font-size:14.5px}
.web nav .sel{background:var(--card);font-weight:600}.web main{padding:26px 40px;max-width:640px}
.web main h1{font-family:Fraunces,Georgia,serif;font-weight:500;font-size:26px;margin:0 0 18px}
"""
def page(title, body):
    return f'<!doctype html><meta charset="utf-8"><title>{title}</title><style>{CSS}</style>{body}'
def row(t, s=None, right=""):
    sub = f'<span class="s">{s}</span>' if s else ""
    return f'<div class="row"><div class="t">{t}{sub}</div>{right}</div>'
def phone(title, inner):
    return f'<div class="phone"><div class="bar"><span class="back">‹</span>{title}</div><div class="scroll">{inner}</div></div>'
problems = [
 ("Call failed: no microphone audio","call · 16 Dec, 00:12"),
 ("Dictation failed: speech engine did not answer","dictation · 15 Dec, 22:40"),
 ("Update failed: download interrupted","update · 15 Dec, 18:03"),
 ("Call failed: connection to the host dropped","call · 15 Dec, 11:27"),
 ("Dictation failed: microphone is in use","dictation · 14 Dec, 09:15"),
]
logs = phone("Logs",
  '<h2>Recent problems</h2><div class="card">'+"".join(row(t,s) for t,s in problems)+'</div>'
  '<h2>This log</h2><div class="card">'+row("Copy")+row("Share with a bug report")+'<div class="row"><div class="t" style="color:var(--red)">Clear log</div></div>'+'</div>')
logs_empty = phone("Logs", '<h2>Recent problems</h2><div class="card"><div class="empty">Nothing recorded</div></div>')
FIELDS = [
 ("App version","Patch build number"),("Platform and OS version","Android 15"),
 ("Calls","Started, completed, and failed by stage"),("Dictations","Started and failed"),
 ("Updates","Applied and failed"),("Crashes","Count"),
 ("Time to first reply","Bucket, such as 1–2 s"),("Call length","Bucket, such as 5–10 min"),
 ("Speech engine names","For example groq whisper"),("Day","The date only, never the time"),
]
def privacy(on):
    sw = f'<span class="sw {"on" if on else ""}"></span>'
    extra = (row("Last sent",None,'<span class="v">16 Dec, 00:00</span>') if on else "")
    return phone("Privacy",
      '<div class="card">'+row("Send anonymous usage stats",None,sw)+extra+'</div>'
      '<h2>What is sent</h2><div class="card">'+"".join(row(t,s) for t,s in FIELDS)+'</div>'
      '<h2>Install id</h2><div class="card">'+row("a41f-7c09-e2b8",None,'<span class="btn">Reset</span>')+'</div>')
def web():
    items = ["Chats","Voice","Notifications","Hosts","Updates","Logs","Privacy","Account"]
    nav = "".join(f'<div class="{"sel" if i=="Privacy" else ""}">{i}</div>' for i in items)
    return ('<div class="web"><nav>'+nav+'</nav><main><h1>Privacy</h1>'
      '<div class="card">'+row("Send anonymous usage stats",None,'<span class="sw on"></span>')+row("Last sent",None,'<span class="v">16 Dec, 00:00</span>')+'</div>'
      '<h2>What is sent</h2><div class="card">'+"".join(row(t,s) for t,s in FIELDS)+'</div>'
      '<h2>Install id</h2><div class="card">'+row("a41f-7c09-e2b8",None,'<span class="btn">Reset</span>')+'</div></main></div>')
for name,html in [("logs",logs),("logs-empty",logs_empty),("privacy-off",privacy(False)),("privacy-on",privacy(True)),("web-privacy",web())]:
    open(f"{name}.html","w").write(page(name,html))
