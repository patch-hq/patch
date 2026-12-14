import re, json
shell=open('_shell.html').read()
TAB_RE=re.compile(r'<div role="tab".*?</button></div>',re.S)
def tab(t,active=False):
    return f'<div role="tab" class="pane-tab{" active" if active else ""}" title="{t}"><span class="pane-tab-title">{t}</span><button type="button" class="pane-tab-close">×</button></div>'
def page(name,tabs,content):
    s=TAB_RE.sub(lambda m:''.join(tab(t,a) for t,a in tabs),shell,count=1)
    s=s.replace('{{CONTENT}}',content)
    html='<!doctype html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><link rel=stylesheet href=real.css><link rel=stylesheet href=proposal.css></head><body>'+s+'</body></html>'
    open(name,'w').write(html)


CHEV='<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>'
EXPAND='<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/></svg>'
EXT='<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>'
ARROW='<svg class="ic go" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>'
TIP={'ok':'Succeeded','failed':'Failed','running':'Running','held':'Held'}
def dot(st): return f'<span class="dot {st}" title="{TIP[st]}"></span>'
def row(name,when,what,st,last,off=False):
    return f'<li class="jr{" off" if off else ""}"><span class="c-name">{dot(st)}<span class="nm">{name}</span></span><span class="c-when">{when}</span><span class="c-what">{what}</span><span class="c-last">{last}</span><label class="tg{"" if off else " on"}"><i></i></label><button class="jp-more">⋯</button></li>'
def group(title,rows): return f'<h2 class="lg">{title}</h2><ul class="jl">{"".join(rows)}</ul>'
def seq(first,steps):
    out=f'<li class="sq"><div class="sq-head">{dot(first[2])}<span class="nm">{first[0]}</span><span class="c-when">{first[1]}</span><span class="c-last">{first[3]}</span><label class="tg on"><i></i></label><button class="jp-more">⋯</button></div><ol class="sq-steps">'
    for n,(nm,cond,st,last) in enumerate(steps,2):
        out+=f'<li>{dot(st)}<span class="sq-n">{n}</span><span class="nm">{nm}</span><span class="sq-cond">{cond}</span><span class="c-last">{last}</span></li>'
    return out+'</ol></li>'
HEAD=f'<div class="jp-head"><input class="jp-search" placeholder="Search jobs"><button class="jp-btn">Filter {CHEV}</button><span class="sp"></span><button class="jp-btn primary"><span class="nj-plus">+</span><span class="nj-t">New job</span></button></div>'
LIST=f"""<main class="jp">{HEAD}
{group("Life",[row("Culture week","Mon 07:00","culture-week","ok","just now"),row("Meal planner","Mon 08:15","meal-planner","ok","1h ago"),row("Autotick","Daily 08:00","autotick","failed","5h ago"),row("Habitify weekly","Mon 09:00","habitify-weekly-summary","ok","6h ago"),row("Basket watch","Daily 10:00","basket-watch","ok","8h ago",True)])}
{group("Pipelines",[row("Patch Updates (Todoist adds + moves/edits + comments → one thread per task)","Todoist","app-update","running","2m ago"),row("Todoist comment","Todoist","todoist-comment","ok","40m ago")])}
{group("Watchers",[row("Photo triage","Every 15 min","Script","held","4m ago")])}
<h2 class="lg">Sequences</h2><ul class="jl">{seq(("Deploy pending","Every 5 min","ok","3m ago"),[("After deploy smoke","On success","ok","3m ago"),("Post release notes","Always","failed","3m ago")])}</ul>
<div class="links"><a>Archived (3)</a><a>Finished one-offs (5)</a></div>
</main>"""
page('index.html',[('Jobs',True)],LIST)
page('list-menu.html',[('Jobs',True)],LIST.replace('</main>','<div class="jp-menu"><div>Run now</div><div>Edit</div><div>Add next step</div><div>Duplicate</div><div>Archive</div><div class="danger">Delete</div></div></main>'))

def run(when,st,what,chat=True,sel=False):
    return f'<div class="run{" sel" if sel else ""}{"" if chat else " nochat"}">{dot(st)}<span class="when">{when}</span><span class="what">{what}</span>{ARROW if chat else ""}</div>'
RUNS=f"""<main class="jp">
<div class="jp-head"><h1>Culture week</h1><span class="sp"></span><label class="tg on"><i></i>On</label><button class="jp-btn">Run now</button><button class="jp-btn">Edit</button></div>
<dl class="facts"><div><dt>Schedule</dt><dd>Mon 07:00 London</dd></div><div><dt>Next run</dt><dd>Mon 14 Dec</dd></div><div><dt>Skill</dt><dd>culture-week</dd></div><div><dt>Folder</dt><dd>portfolio</dd></div></dl>
<section class="jp-card"><h2>Runs <span class="r"><button class="jp-btn small">Show 14 held</button></span></h2>
{run("Today 19:00","running","Running · 4 min",sel=True)}
{run("Today 18:45","ok","Wrote the culture brief: 4 films, 1 gig")}
{run("Today 18:15","ok","Nothing new this week")}
{run("Today 17:30","failed","Host offline")}
{run("Today 17:15","ok","Wrote the culture brief: 3 films")}
{run("Today 16:45","ok","Wrote the culture brief")}
{run("Today 15:45","failed","Host offline",False)}
{run("Today 15:15","ok","Wrote the culture brief")}
<div class="run more-row">Show more</div></section>
</main>"""
page('runs.html',[('Jobs',False),('Culture week',True)],RUNS)
CHATSTUB='<div class="chatpane"><div class="cp-msg user">Write this week\'s culture brief for Bristol.</div><div class="cp-msg">Here\'s this week: 4 films at Watershed and Cube, plus one gig at the Fleece.</div></div>'
page('runs-beside.html',[('Jobs',False),('Culture week',True)],f'<div class="split">{RUNS}{CHATSTUB}</div>')

def tg(label,on=False): return f'<label class="tg{" on" if on else ""}"><i></i>{label}</label>'
def fl(label,inner): return f'<label class="fl"><span>{label}</span>{inner}</label>'
def name(v,group="Life"): return f'<div class="title-row"><input class="name-in" value="{v}" aria-label="Name"><label class="group-sel"><span>Group</span><select><option>{group}</option></select></label></div>'
SCHED_HINT='<p class="hint">Mon 07:00 London · next Mon 14 Dec · <a class="link-btn">Time zone</a></p>'
WHEN_SCHED=f"""<div class="sec"><h2>When</h2>
<div class="seg"><b class="on">Schedule</b><b>Webhook</b></div>
{fl("Schedule",'<input value="every monday at 7am">')}{SCHED_HINT}</div>"""
TOOLBAR='<div class="tb"><b>B</b><i>I</i><span>H</span><span>• List</span><span>1. List</span><span class="tb-sp"></span><a class="tb-x" title="Open in a tab">'+EXPAND+'</a></div>'
def what(which="New chat each run",skill="culture-week",prompt=None):
    p=prompt or "Write this week's culture brief for Bristol.\n\n## Order\n1. Cinema first: Watershed, Cube, Everyman\n2. Then gigs and exhibitions\n\n## Rules\n- Check real listings, never guess times"
    return f"""<div class="sec"><h2>What</h2>
<div class="seg"><b class="on">Chat</b><b>Script</b></div>
{fl("Chat",f'<select><option>{which}</option><option>New chat each run</option><option>Same chat every run</option><option>One chat per Todoist task</option><option>Existing chat…</option></select>')}
{fl("Folder",'<select><option>portfolio · dev-host</option></select>')}
{fl("Model",'<select><option>Job default (Opus 5)</option></select>')}</div>
<div class="sec"><h2>Instructions</h2>
<label class="fl"><span>Skill</span><div class="with-link"><select><option>{skill}</option></select><a class="jp-btn">{EXT} Open</a></div></label>
<label class="fl"><span>Prompt</span><div class="pe-inline">{TOOLBAR}<textarea>{p}</textarea></div></label></div>"""
DEL='<button class="jp-btn quiet">Delete</button>'
def bar(): return '<div class="bar"><button class="jp-btn primary">Save</button><button class="jp-btn">Test run</button><span class="sp"></span>'+DEL+'</div>'
MORE_CLOSED=f'<details class="more"><summary><span class="more-btn">More options {CHEV}</span><span class="chip">Notify on finish</span></summary></details>'
EDIT_TABS=[('Jobs',False),('Culture week',False),('Edit · Culture week',True)]
page('editor.html',EDIT_TABS,f'<main class="jp"><form class="form">{name("Culture week")}{WHEN_SCHED}{what()}{MORE_CLOSED}{bar()}</form></main>')
MORE_OPEN=f"""<details class="more" open><summary><span class="more-btn">More options {CHEV}</span></summary>
<div class="sub-sec"><h3>Chat</h3>
{fl("Permission mode",'<select><option>Auto</option></select>')}
{fl("Account",'<select><option>Automatic</option></select>')}
{fl("Goal",'<input placeholder="Optional">')}
<div class="row2">{fl("Loop interval",'<input placeholder="e.g. 10m">')}{fl("Loop prompt",'<input>')}</div>
{tg("Notify on finish",True)}{tg("Hide chat")}</div>
<div class="sub-sec"><h3>Limits</h3>
<div class="row2">{fl("Start date",'<input placeholder="None">')}{fl("End date",'<input placeholder="None">')}</div>
{tg("Active hours")}
{fl("Concurrency limit",'<input placeholder="None">')}
{fl("Timeout",'<input placeholder="4h">')}</div>
<div class="sub-sec"><h3>Gate</h3>{tg("Check command")}</div>
</details>"""
page('editor-more.html',EDIT_TABS,f'<main class="jp"><form class="form">{name("Culture week")}{WHEN_SCHED}{what()}{MORE_OPEN}{bar()}</form></main>')
WHEN_WEB=f"""<div class="sec"><h2>When</h2>
<div class="seg"><b>Schedule</b><b class="on">Webhook</b></div>
<div class="fl"><span>Source</span></div><div class="seg prov"><b>GitHub</b><b>Stripe</b><b class="on">Todoist</b><b>Home Assistant</b><b>Another job's webhook</b><b>Other</b></div>
{fl("Filter",'<input placeholder="event_name = &quot;item:added&quot;">')}
{fl("Webhook URL",'<div class="with-link"><input readonly value="https://patch.tomchambers.me/api/webhooks/j_3"><a class="jp-btn">Copy</a></div>')}</div>"""
page('editor-webhook.html',[('Jobs',False),('Edit · Patch Updates',True)],f'<main class="jp"><form class="form">{name("Patch Updates","Pipelines")}{WHEN_WEB}{what("One chat per Todoist task","app-update","Work the Todoist task in the payload.")}{MORE_CLOSED}{bar()}</form></main>')
PROMPT_ED=f"""<main class="jp pe"><div class="jp-head"><h1>Prompt · Culture week</h1><span class="sp"></span><span class="pe-tabs"><b class="on">Write</b><b>Preview</b></span><button class="jp-btn primary">Done</button></div>
<div class="pe-inline big">{TOOLBAR.replace(EXPAND,'')}<textarea>Write this week's culture brief for Bristol.

## Order
1. Cinema first: Watershed, Cube, Everyman. Only films I'd actually go to.
2. Then gigs and exhibitions.

## Rules
- Check the real listings, never guess times.
- Skip anything sold out unless returns are likely.
- Keep it to one screen on my phone.</textarea></div></main>"""
page('editor-prompt.html',[('Jobs',False),('Edit · Culture week',False),('Prompt · Culture week',True)],PROMPT_ED)
WHEN_STEP=f"""<div class="sec"><h2>When</h2>
<div class="readonly">Step 2 of <a>Deploy pending</a> · on success</div></div>"""
page('editor-step.html',[('Jobs',False),('Edit · After deploy smoke',True)],f'<main class="jp"><form class="form">{name("After deploy smoke","Pipelines")}{WHEN_STEP}{what(skill="None",prompt="Run the smoke tests against production and report failures.")}{MORE_CLOSED}{bar()}</form></main>')
SEQ=f"""<main class="jp"><div class="jp-head"><h1>Deploy pending sequence</h1></div><div class="form">
<div class="seq-step"><span class="n">1</span><span class="grow"><strong>Deploy pending</strong></span><span class="c-when">Every 5 min</span></div>
<div class="seq-join"><select><option>On success</option><option>Always</option></select></div>
<div class="seq-step"><span class="n">2</span><select class="grow"><option>After deploy smoke</option></select><button class="jp-more">×</button></div>
<div class="seq-join"><select><option>Always</option><option>On success</option></select></div>
<div class="seq-step"><span class="n">3</span><select class="grow"><option>Post release notes</option></select><button class="jp-more">×</button></div>
<button class="jp-btn add-step">Add step</button>
<div class="bar"><button class="jp-btn primary">Save</button></div></div></main>"""
page('sequence.html',[('Jobs',False),('Deploy pending sequence',True)],SEQ)
json.dump({"screens":[
 {"id":"list","name":"Jobs list","path":"index.html"},
 {"id":"list-menu","name":"Row menu","path":"list-menu.html"},
 {"id":"runs","name":"Job runs (own tab)","path":"runs.html"},
 {"id":"runs-beside","name":"Run's chat opens beside","path":"runs-beside.html"},
 {"id":"editor","name":"Editor","path":"editor.html"},
 {"id":"editor-more","name":"Editor, more options open","path":"editor-more.html"},
 {"id":"editor-webhook","name":"Editor, webhook job","path":"editor-webhook.html"},
 {"id":"editor-prompt","name":"Prompt editor (own tab)","path":"editor-prompt.html"},
 {"id":"sequence","name":"Sequence","path":"sequence.html"},
 {"id":"editor-step","name":"Editor, a sequence step","path":"editor-step.html"},
 {"id":"now-list","name":"Today: list","path":"now-list.png"},
 {"id":"now-editor","name":"Today: editor","path":"now-editor.png"}]},open('pad.json','w'),indent=1)
