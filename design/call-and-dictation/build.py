# Generates the Pad screens: call bar and dictation waveform options (phone, dark).
import json, pathlib
here = pathlib.Path(__file__).parent

I = {  # lucide paths
 'back':'<path d="m15 18-6-6 6-6"/>',
 'search':'<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
 'more':'<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
 'micoff':'<line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/>',
 'mic':'<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
 'videooff':'<path d="M10.66 6H14a2 2 0 0 1 2 2v2.5l5.25-3.06A.5.5 0 0 1 22 7.87v8.196"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><path d="m2 2 20 20"/>',
 'pause':'<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
 'end':'<path d="M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473"/><line x1="22" x2="2" y1="2" y2="22"/>',
 'plus':'<path d="M5 12h14"/><path d="M12 5v14"/>',
 'x':'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
 'shield':'<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
 'gauge':'<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
 'user':'<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
 'up':'<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
 'chev':'<path d="m6 9 6 6 6-6"/>',
 'phone':'<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
}
def ic(n, s=18, w=2): return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round">{I[n]}</svg>'

HEAD = f'''<div class="p-head"><span class="back">{ic('back',22)}</span><div class="titles"><div class="folder">portfolio · Mac</div><div class="title">Cut 4mm pine cleanly</div></div><span class="ic">{ic('search',22)}</span><span class="ic">{ic('more',22)}</span></div>'''
STREAM = '''<div class="p-stream"><div class="spacer"></div>
<div class="p-agent"><p>Score both faces with a sharp knife against a steel rule, a few light passes each side until you meet in the middle. Don’t bend it until it’s almost cut through.</p></div>
<div class="p-user"><div class="b">Hello?</div></div>
<div class="p-agent"><p>Hi Tom, I’m here. Did you want to talk about cutting that pine strip, or something else?</p></div>
</div>'''
def composer(field=None, row_lead=''):
    field = field or f'<div class="p-input"><span style="color:var(--ink3)">{ic("plus",20)}</span><span class="ph">Message</span>{ic("mic",20)}</div>'
    return f'''<div class="p-comp">{field}<div class="p-tools">{row_lead}<span style="color:var(--red)">{ic('shield',20)}</span><span class="p-model">Opus 5.5 {ic('chev',14)}</span>{ic('gauge',20)}{ic('user',20)}<span class="p-send">{ic('up',18)}</span></div></div>'''

CSS = '''
:root{color-scheme:dark}
:root{--paper:#191817;--paper-raised:#242220;--ink:#efede9;--ink2:#c6c2ba;--ink3:#928d84;--ink-faint:#817c75;--divider:#4a463f;--leaf:#77a966;--red:#cd7e70;--accent-tint:#252e1f;--accent-soft:#415337;--line-soft:#3e3a34;--bg-soft:#211f1d;--bg-elevated:#2c2926;--on-accent:#fff}
.sys{height:30px;background:#1f1c17}
/* current strip, as shipped */
.now{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#1f1c17;white-space:nowrap;overflow:hidden}
.now .a{color:#a9d391;font-weight:500;font-size:14px}.now .t{color:#cfc8b8;font-size:14px;font-variant-numeric:tabular-nums}
.now .s{color:#cfc8b8;font-size:12px}.now .b{width:32px;height:32px;border-radius:16px;display:grid;place-items:center;background:#2c2820;color:#f4f0e4;flex:none}
.now .b.e{background:#c4473a}
/* shared */
.ln{background:#1f1c17;color:#f4f0e4}
.dot{width:8px;height:8px;border-radius:50%;background:#a9d391;flex:none;box-shadow:0 0 0 0 rgba(169,211,145,.5);animation:pulse 2.4s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(169,211,145,.45)}70%{box-shadow:0 0 0 7px rgba(169,211,145,0)}100%{box-shadow:0 0 0 0 rgba(169,211,145,0)}}
.tm{font-variant-numeric:tabular-nums;letter-spacing:.02em}
.rb{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;color:#f4f0e4;background:rgba(255,255,255,.07);flex:none}
.rb.end{background:#c4473a;color:#fff}
.meta{font-size:12px;color:#8f887b;letter-spacing:.01em}
.state{font:italic 400 15px/1 Fraunces,Georgia,serif;color:#cfc8b8}
canvas.wave{display:block;width:100%;height:100%}
/* A: quiet line */
.qa{padding:10px 12px 9px 16px;display:flex;flex-direction:column;gap:6px}
.qa .r{display:flex;align-items:center;gap:12px}
.qa .tm{font-size:15px;color:#f4f0e4}
.qa .w{flex:1;height:22px;min-width:0}
.qa .bs{display:flex;gap:8px}
/* B: two tier */
.qb{padding:14px 16px 14px}
.qb .top{display:flex;align-items:baseline;gap:10px}
.qb .nm{font:500 17px/1.1 Fraunces,Georgia,serif;color:#f4f0e4}
.qb .tm{margin-left:auto;font-size:22px;font-weight:300;color:#f4f0e4}
.qb .w{height:34px;margin:12px 0 12px}
.qb .ctl{display:flex;justify-content:space-between;align-items:center}
.qb .ctl .rb{width:44px;height:44px}
.qb .ctl .rb.end{width:64px;border-radius:22px}
/* C: capsule */
.qc-wrap{background:var(--paper-raised);padding:8px 10px;border-bottom:1px solid var(--divider)}
.qc{display:flex;align-items:center;gap:12px;padding:6px 6px 6px 16px;border-radius:999px;background:#1f1c17;border:1px solid rgba(169,211,145,.22)}
.qc .tm{font-size:15px}
.qc .w{flex:1;height:20px;min-width:0}
.qc .rb{width:34px;height:34px}
.qc-tray{display:flex;justify-content:center;gap:18px;padding:10px 0 2px}
.qc-tray .rb{background:#2c2820;width:40px;height:40px}
.qc-tray span.l{display:block;text-align:center;font-size:11px;color:var(--ink3);margin-top:4px}
/* dictation */
.levelbar{height:4px;border-radius:2px;background:var(--divider);margin:0 4px 6px;overflow:hidden}
.levelbar i{display:block;height:4px;background:var(--red);width:30%;transition:width 80ms}
.df{position:relative;border:1px solid var(--divider);border-radius:24px;background:var(--paper);padding:10px 44px 10px 44px;min-height:46px;font-size:16px}
.df .words{color:var(--ink)}.df .live{color:var(--ink3);font-style:italic}
.df .add{position:absolute;left:10px;bottom:10px;color:var(--ink3)}
.df .mic{position:absolute;right:8px;bottom:6px;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;color:var(--red);box-shadow:0 0 0 6px rgba(205,126,112,.12)}
.cx{width:32px;height:32px;display:grid;place-items:center;color:var(--ink2)}
.dwa{display:flex;align-items:center;gap:10px;margin:0 6px 8px}
.dwa .w{flex:1;height:26px}
.dwa .tm{font-size:13px;color:var(--ink3)}
.dwa .rec{width:7px;height:7px;border-radius:50%;background:var(--red);animation:blink 1.6s infinite}
@keyframes blink{50%{opacity:.35}}
.dwb .w{height:22px;margin-top:8px}
.cap{position:fixed;left:50%;transform:translateX(-50%);bottom:auto}
'''

JS = '''
// A believable speech envelope: syllables inside words inside phrases, with pauses.
function speech(t){const ph=Math.sin(t*0.55)>-0.55?1:0.06;const w=Math.max(0,Math.sin(t*2.3+Math.sin(t*0.7)*2));const s=0.55+0.45*Math.abs(Math.sin(t*9.1+Math.sin(t*3.7)));return Math.min(1,ph*w*s*(0.8+Math.random()*0.35));}
const waves=[];document.querySelectorAll('canvas.wave').forEach(c=>{const o={c,ctx:c.getContext('2d'),bars:+c.dataset.bars||48,color:c.dataset.color,head:c.dataset.head||c.dataset.color,mode:c.dataset.mode||'scroll',vals:[]};o.vals=new Array(o.bars).fill(0);waves.push(o)});
const lb=document.querySelectorAll('.levelbar i');
let t=0;function frame(){t+=0.08;const v=speech(t);
for(const o of waves){const {c,ctx}=o;const dpr=devicePixelRatio||1;const W=c.clientWidth,H=c.clientHeight;if(c.width!==W*dpr){c.width=W*dpr;c.height=H*dpr}ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,W,H);
o.vals.push(v);o.vals.shift();const n=o.bars,gap=W/n,bw=Math.max(2,Math.min(3,gap*0.45));
for(let i=0;i<n;i++){const val=o.vals[i];const h=Math.max(2,val*(H-2));const x=i*gap+gap/2-bw/2;
 const fade=o.mode==='scroll'?Math.min(1,(i+1)/(n*0.35)):1;ctx.globalAlpha=0.25+0.75*fade;ctx.fillStyle=i>=n-3?o.head:o.color;
 const y=(H-h)/2;ctx.beginPath();ctx.roundRect(x,y,bw,h,bw/2);ctx.fill();}
 ctx.globalAlpha=1;}
lb.forEach(b=>b.style.width=Math.round(v*100)+'%');
setTimeout(()=>requestAnimationFrame(frame),70);}
frame();
'''

def page(title, top, comp=None, extra=''):
    return f'''<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<link rel="stylesheet" href="phone.css"><style>{CSS}</style></head><body><div class="screen">
<div class="sys"></div>{top}{HEAD}{STREAM}{extra}{comp or composer()}</div><script>{JS}</script></body></html>'''

W = lambda cls, color, head=None, bars=48: f'<div class="w {cls}"><canvas class="wave" data-bars="{bars}" data-color="{color}" data-head="{head or color}"></canvas></div>'

call_now = f'''<div class="now"><span class="a">On call · direct</span><span class="t">0:45</span><span class="t">$0.00062</span><span class="s">Groq Whisper → Android</span>
<span style="flex:1"></span><span class="b">{ic('micoff',16)}</span><span class="b">{ic('videooff',16)}</span><span class="b">{ic('pause',16)}</span><span class="b e">{ic('end',16)}</span></div>'''

call_a = f'''<div class="ln qa"><div class="r"><span class="dot"></span><span class="tm">0:45</span>{W('','rgba(169,211,145,.75)','#a9d391',44)}
<div class="bs"><span class="rb">{ic('micoff',17)}</span><span class="rb">{ic('videooff',17)}</span><span class="rb">{ic('pause',17)}</span><span class="rb end">{ic('end',17)}</span></div></div>
<div class="meta">Groq Whisper → Android voice · $0.0006</div></div>'''

call_a_think = f'''<div class="ln qa"><div class="r"><span class="dot" style="background:#e3c48a;animation:none"></span><span class="tm">0:52</span><span class="state" style="flex:1">Thinking…</span>
<div class="bs"><span class="rb">{ic('micoff',17)}</span><span class="rb">{ic('videooff',17)}</span><span class="rb">{ic('pause',17)}</span><span class="rb end">{ic('end',17)}</span></div></div>
<div class="meta">Groq Whisper → Android voice · $0.0006</div></div>'''

call_b = f'''<div class="ln qb"><div class="top"><span class="dot" style="align-self:center"></span><span class="nm">On call</span><span class="meta">direct</span><span class="tm">0:45</span></div>
{W('','rgba(244,240,228,.55)','#a9d391',64)}
<div class="ctl"><span class="rb">{ic('micoff',19)}</span><span class="rb">{ic('videooff',19)}</span><span class="rb">{ic('pause',19)}</span><span class="rb end">{ic('end',20)}</span></div>
<div class="meta" style="margin-top:10px;text-align:center">Groq Whisper → Android voice · $0.0006</div></div>'''

call_c = f'''<div class="qc-wrap"><div class="qc"><span class="dot"></span><span class="tm">0:45</span>{W('','rgba(169,211,145,.7)','#a9d391',40)}<span class="rb end">{ic('end',16)}</span></div>
<div class="qc-tray"><div><span class="rb">{ic('micoff',18)}</span><span class="l">Mute</span></div><div><span class="rb">{ic('videooff',18)}</span><span class="l">Camera</span></div><div><span class="rb">{ic('pause',18)}</span><span class="l">Pause</span></div></div>
<div class="meta" style="text-align:center;padding-top:6px">Groq Whisper → Android voice · $0.0006</div></div>'''

words = '<span class="words">So looking at this photo, the grain runs along the strip, and I want to cut across it about </span><span class="live">two thirds of the way</span>'
def dfield(): return f'<div class="df"><span class="add">{ic("plus",20)}</span>{words}<span class="mic">{ic("mic",20)}</span></div>'
x = f'<span class="cx">{ic("x",20)}</span>'

dict_now = composer('<div class="levelbar"><i></i></div>'+dfield(), x)
dict_a = composer(f'<div class="dwa"><span class="rec"></span><span class="tm tm">0:12</span>{W("","rgba(205,126,112,.55)","#cd7e70",56)}</div>'+dfield(), x)
dict_b = composer(dfield().replace('<span class="mic">', f'<div class="dwb">{W("","rgba(198,194,186,.45)","#cd7e70",64)}</div><span class="mic">'), x)

screens = [
 ('call-now','Call bar — now', page('Call bar now', call_now)),
 ('call-a','Call bar A — one quiet line', page('Call A', call_a)),
 ('call-a-think','Call bar A — while it thinks', page('Call A thinking', call_a_think)),
 ('call-b','Call bar B — two tier', page('Call B', call_b)),
 ('call-c','Call bar C — capsule', page('Call C', call_c)),
 ('dict-now','Dictation — now', page('Dictation now','',dict_now)),
 ('dict-a','Dictation A — waveform above the box', page('Dictation A','',dict_a)),
 ('dict-b','Dictation B — waveform inside the box', page('Dictation B','',dict_b)),
]
for sid,_,html in screens: (here/f'{sid}.html').write_text(html)
(here/'pad.json').write_text(json.dumps({'screens':[{'id':s,'name':n,'path':f'{s}.html'} for s,n,_ in screens]},indent=1))
