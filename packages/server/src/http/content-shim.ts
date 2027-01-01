// The storage a sandboxed page gets: an opaque origin makes `localStorage` and
// `sessionStorage` throw, so every page `serveContent` sandboxes that runs
// script is given these in their place.

/** Where a page's `localStorage` is kept between visits. */
export interface SavedStorage {
  state: Record<string, string>;
  /** POSTed the keys the page changed, null for one it removed; null when the page may not save. */
  url: string | null;
}

/**
 * A script block replacing `window.localStorage` and `window.sessionStorage`
 * with synchronous maps. With `saved`, `localStorage` starts from its state and
 * sends its url, if it has one, the keys this page changed; a failed flush is logged, raised as a
 * `storage-error` event on `window` and tried again. The same page open on another device is
 * drawn again when what it holds has changed, unless something is being typed
 * into it or takes the change itself (`patch.on('saved')`). A value the page changes by itself, before the user has touched it (a
 * last-opened time), is taken over without that, or two open copies would redraw
 * each other for ever.
 * Without `saved`, nothing outlives the page.
 */
export function storageShim(saved: SavedStorage | null): string {
  const json = JSON.stringify(saved?.state ?? {}).replace(/</g, '\\u003c');
  const persist =
    saved === null || saved.url === null
      ? 'var save=function(){};'
      : `var url=${JSON.stringify(saved.url)}+location.search;var timer=null,busy=false,changed={},own={};
function flush(){timer=null;busy=true;var sent=changed,body={};changed={};for(var k in sent)body[k]=Object.prototype.hasOwnProperty.call(data,k)?data[k]:null;fetch(url,{method:'POST',headers:{'content-type':'text/plain'},body:JSON.stringify(body),keepalive:true}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status)}).catch(function(e){for(var k in sent)changed[k]=1;console.error('artifact storage save failed',e);window.dispatchEvent(new CustomEvent('storage-error',{detail:String(e)}));if(timer===null)timer=setTimeout(flush,3000)}).then(function(){busy=false})}
var save=function(k,had){if(had&&!(navigator.userActivation&&navigator.userActivation.hasBeenActive))own[k]=1;changed[k]=1;if(timer===null)timer=setTimeout(flush,100)};
function typing(){var a=document.activeElement;return !!a&&(a.isContentEditable||a.tagName==='TEXTAREA'||(a.tagName==='INPUT'&&!/^(checkbox|radio|button|submit|range)$/.test(a.type)))}
var again=null;function later(){clearTimeout(again);again=setTimeout(look,1000)}
function look(){if(document.hidden)return;if(timer!==null||busy||typing()){later();return}fetch(url).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(function(next){if(timer!==null||busy||typing()){later();return}var k,redraw=false;for(k in data)if(next[k]!==data[k]&&!own[k])redraw=true;for(k in next)if(next[k]!==data[k]&&!own[k])redraw=true;if(redraw&&window.dispatchEvent(new CustomEvent('patch-redraw',{cancelable:true}))){location.reload();return}for(k in data)delete data[k];for(k in next)data[k]=next[k];if(redraw)window.dispatchEvent(new CustomEvent('patch-saved'))}).catch(function(e){console.warn('artifact storage check failed',e)})}
addEventListener('patch-look',look);
addEventListener('pagehide',function(){if(timer!==null){clearTimeout(timer);flush()}});`;
  return `<script>(function(){
var data=${json};${persist}
function make(map,persist){var api={getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(map,k)?map[k]:null},setItem:function(k,v){k=String(k);v=String(v);var had=Object.prototype.hasOwnProperty.call(map,k);if(had&&map[k]===v)return;map[k]=v;persist(k,had)},removeItem:function(k){k=String(k);if(!Object.prototype.hasOwnProperty.call(map,k))return;delete map[k];persist(k,false)},clear:function(){for(var k in map)api.removeItem(k)},key:function(i){var ks=Object.keys(map);return i<ks.length?ks[i]:null}};
return new Proxy(api,{get:function(t,p){if(p==='length')return Object.keys(map).length;if(p in t)return t[p];return api.getItem(p)},set:function(t,p,v){api.setItem(p,v);return true},deleteProperty:function(t,p){api.removeItem(p);return true},has:function(t,p){return p in t||Object.prototype.hasOwnProperty.call(map,p)},ownKeys:function(){return Object.keys(map)},getOwnPropertyDescriptor:function(t,p){return Object.prototype.hasOwnProperty.call(map,p)?{value:map[p],enumerable:true,configurable:true,writable:true}:undefined}})}
Object.defineProperty(window,'localStorage',{value:make(data,save),configurable:true});
Object.defineProperty(window,'sessionStorage',{value:make({},function(){}),configurable:true});
})();</script>`;
}

/** Script: `surface()` is how a page tells whatever shows it something, or null in a browser tab of its own. */
export const SURFACE_JS = `function surface(){var n=window.ReactNativeWebView;return n?function(m){n.postMessage(JSON.stringify(m))}:parent!==window?function(m){parent.postMessage(m,'*')}:null}`;

/** The user reads the page's state before it is sent, so it is kept to what can be read. */
const MAX_STATE_CHARS = 10_000;

/** What a page is given of its live side. */
export interface LiveSide {
  rev: number;
  data: unknown;
  /** Names the page as it was served; another once it is published again. */
  version: string;
  /** The page's own address, which its `live` stream hangs off. */
  base: string;
  /** Whether what is done here is kept and may be sent: false for whoever holds a link that only reads. */
  acts: boolean;
}

/**
 * The script block that puts `window.patch` on a page (spec/14 § Artifacts — Live data):
 * `patch.data`, `patch.on('data' | 'saved' | 'sent', fn)`, `patch.state(object)` for the page's
 * state, kept with its `localStorage`, and `patch.act(name, detail)` for an action. The page
 * declares its actions in `<script type="application/json" id="patch-actions">{"Step done": {"wake": true}}`;
 * one that does not wake sends nothing.
 * On a screen it tells the display the colour at its foot, which the app carries on behind the system's navigation bar.
 * It holds one event stream while the page is in view (a browser allows few per server); each time that opens the page is given
 * whatever changed meanwhile, and loads again if it was itself published again. An action is put to the app showing the page, with the page's state when that has
 * changed since the last one; the app sends it, or shows the user that text and sends it when they press Send.
 * A page still open as its link runs out asks for a new one.
 */
export function liveShim(side: LiveSide): string {
  const json = JSON.stringify(side).replace(/</g, '\\u003c');
  return `<script>(function(){
var side=${json},q=location.search,on={data:[],saved:[],sent:[]},es=null,dial=null,seen=false,asked={},shown=null,ends=parseInt((new URLSearchParams(q).get('link')||'').split('.')[1],36);
${SURFACE_JS}
function waiting(){return Object.keys(asked).length}
function acts(){return side.acts&&!!surface()}
if(window.name==='patch-screen'){document.documentElement.dataset.patch='screen';
var foot=function(){var n=document.elementFromPoint(innerWidth/2,innerHeight-2),c;for(;n;n=n.parentElement){if(n.getBoundingClientRect().width<innerWidth*.9)continue;c=getComputedStyle(n).backgroundColor;if(/^rgb\\(/.test(c)){parent.postMessage({type:'patch-foot',color:c},'*');return}}};
addEventListener('load',foot);addEventListener('resize',foot);matchMedia('(prefers-color-scheme: dark)').addEventListener('change',function(){requestAnimationFrame(foot)})}
function tell(k,v){on[k].forEach(function(f){try{f(v)}catch(e){setTimeout(function(){throw e})}})}
function typing(){var a=document.activeElement;return !!a&&(a.isContentEditable||a.tagName==='TEXTAREA'||(a.tagName==='INPUT'&&!/^(checkbox|radio|button|submit|range)$/.test(a.type)))}
function reload(){if(typing())setTimeout(reload,1000);else location.reload()}
function id(){return Array.from(crypto.getRandomValues(new Uint8Array(12)),function(x){return x.toString(16).padStart(2,'0')}).join('')}
function keep(state){var s=JSON.stringify(state),no=!side.acts?'This link can only read the page.':!state||typeof state!=='object'?'The state must be an object.':s.length>${MAX_STATE_CHARS}?'The state is over ${MAX_STATE_CHARS} characters.':null;
if(no!==null){console.error('artifact state refused',no);return Promise.reject(new Error(no))}
localStorage.setItem('patch:state',s);return Promise.resolve()}
function ask(text){if(!window.dispatchEvent(new CustomEvent('patch-act',{cancelable:true})))return Promise.resolve();if(!acts())return Promise.reject(new Error('Open this page in Patch to send this.'));var i=id(),s=localStorage.getItem('patch:state');
if(s===shown)s=null;if(s!==null){shown=s;text+='\\nPage state: '+s}
var p=new Promise(function(done,fail){asked[i]={done:done,fail:function(e){if(s!==null)shown=null;fail(e)}}});p.catch(function(e){console.error('artifact action not sent',e)});surface()({type:'patch:artifact-action',id:i,at:new Date().toISOString(),text:text});tell('sent',waiting());return p}
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-action-answer'||!asked[d.id]||(e.source!==parent&&e.source!==window))return;var a=asked[d.id];delete asked[d.id];if(d.ok)a.done();else a.fail(new Error(d.error));tell('sent',waiting())});
function declared(name){var s=document.getElementById('patch-actions');if(!s)throw new Error('patch.act: the page declares no actions (a JSON script with id "patch-actions")');var a=JSON.parse(s.textContent);if(!Object.prototype.hasOwnProperty.call(a,name))throw new Error('patch.act: "'+name+'" is not declared in patch-actions');return a[name]}
var patch={get data(){return side.data},get acts(){return acts()},get waiting(){return waiting()},
on:function(k,f){if(!on[k])throw new Error('patch.on: no such event '+k);on[k].push(f);return function(){on[k]=on[k].filter(function(g){return g!==f})}},
state:keep,
act:function(name,detail){return declared(name).wake?ask(name+(detail===undefined?'':' '+JSON.stringify(detail))):Promise.resolve()}};
Object.defineProperty(window,'patch',{value:patch,configurable:true});
addEventListener('patch-redraw',function(e){if(on.saved.length)e.preventDefault()});
addEventListener('patch-saved',function(){tell('saved')});
function open(){clearTimeout(dial);if(es||!seen||document.hidden)return;es=new EventSource(side.base+'/live'+(q?q+'&':'?')+'rev='+side.rev+'&version='+side.version);
es.addEventListener('republished',reload);
es.addEventListener('data',function(e){var d=JSON.parse(e.data);if(d.rev===side.rev)return;side.rev=d.rev;side.data=d.data;if(on.data.length)tell('data',d.data);else reload()});
es.addEventListener('saved',function(){window.dispatchEvent(new CustomEvent('patch-look'))});
es.onerror=function(){close();dial=setTimeout(open,3000)}}
function close(){clearTimeout(dial);if(es)es.close();es=null}
function renew(){if(!side.acts&&!surface()||document.hidden||!navigator.onLine||typing()||!(ends-Date.now()<60000))return;ends=Date.now()+90000;if(surface())surface()({type:'patch:artifact-relink'});else location.replace(side.base)}
document.addEventListener('visibilitychange',function(){if(document.hidden)close();else{open();renew()}});
setInterval(renew,30000);
addEventListener('online',function(){close();open()});
addEventListener('pageshow',open);
new IntersectionObserver(function(l){seen=l[l.length-1].isIntersecting;if(seen)open();else close()}).observe(document.documentElement);
})();</script>`;
}

/** Puts `block` where it runs before anything the page itself declares. */
export function injectIntoHead(html: string, block: string): string {
  const at =
    /<head[^>]*>/i.exec(html) ?? /<html[^>]*>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  if (!at) return block + html;
  const i = at.index + at[0].length;
  return html.slice(0, i) + block + html.slice(i);
}
