# Long-press a file tab on the phone: the app's own anchored menu with Close tab.
# Built on the approved ../mobile-files-access screens. Run from this folder: python3 build.py
import json, pathlib, re, shutil
SRC = pathlib.Path('../mobile-files-access')
FONTS = pathlib.Path('../../apps/mobile/node_modules/@expo-google-fonts')
pathlib.Path('fonts').mkdir(exist_ok=True)
for f in ('inter/Inter_400Regular','inter/Inter_500Medium','inter/Inter_600SemiBold','fraunces/Fraunces_500Medium','jetbrains-mono/JetBrainsMono_400Regular'): shutil.copy(FONTS/f'{f}.ttf','fonts/')
shutil.copy(SRC/'style.css','style.css')
X = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'
MENU = f'<div class="pop" role="menu"><button class="pi" role="menuitem">{X}<span>Close tab</span></button></div>'
# popoverPlace.ts: below the control by space.sm, lined up with its nearer side, space.md from the edge.
PLACE = '''<script>
const place=()=>{const m=document.querySelector('main').getBoundingClientRect(),t=document.querySelector('.held').getBoundingClientRect(),p=document.querySelector('.pop');
const l=t.left-m.left,r=t.right-m.left;p.style.top=t.bottom-m.top+8+'px';
if(l+t.width/2<m.width/2){p.style.left=Math.max(12,l)+'px';p.style.right='auto'}else{p.style.right=Math.max(12,m.width-r)+'px';p.style.left='auto'}};
place();document.fonts.ready.then(place);addEventListener('resize',place)</script>'''
def page(src, title, held=None, drop=None):
    s = (SRC/src).read_text().replace('style.css"', 'style.css"><link rel="stylesheet" href="proposal.css"', 1)
    s = re.sub('<title>.*?</title>', f'<title>{title}</title>', s)
    tab = lambda name: re.search(r'<span class="tb[^"]*">(?:(?!</span>).)*<em>'+re.escape(name)+r'</em>(?:(?!</span>).)*</span>', s).group(0)
    if held:
        old = tab(held); s = s.replace(old, re.sub(r'class="tb([^"]*)"', r'class="tb\1 held"', old, count=1))
        s = s.replace('</main>', MENU+'</main>'+PLACE)
    if drop: s = s.replace(tab(drop), '')
    return s
SCREENS = [
 ('index','From the chat: hold a file tab', page('chat-tabs.html','From the chat',held='stops.ts')),
 ('after','After Close tab: still on the chat', page('chat-tabs.html','After',drop='stops.ts')),
 ('other','In a file: hold another tab', page('file.html','Another tab',held='SKILL.md')),
 ('active','In a file: hold its own tab', page('file.html','Its own tab',held='stops.ts')),
]
for i,_,html in SCREENS: pathlib.Path(f'{i}.html').write_text(html)
pathlib.Path('pad.json').write_text(json.dumps({'screens':[{'id':i,'name':n,'path':f'{i}.html'} for i,n,_ in SCREENS]},indent=1)+'\n')
