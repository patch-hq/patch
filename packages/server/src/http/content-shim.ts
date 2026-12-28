// The storage a sandboxed page gets: an opaque origin makes `localStorage` and
// `sessionStorage` throw, so every page `serveContent` sandboxes that runs
// script is given these in their place.

/** Where a page's `localStorage` is kept between visits. */
export interface SavedStorage {
  state: Record<string, string>;
  /** PUT with the whole map as JSON whenever it changes; null when the page may not save. */
  url: string | null;
}

/**
 * A script block replacing `window.localStorage` and `window.sessionStorage`
 * with synchronous maps. With `saved`, `localStorage` starts from its state and
 * is flushed to its url, if it has one, on change; a failed flush is logged, raised as a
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
      : `var url=${JSON.stringify(saved.url)}+location.search;var timer=null,busy=false,known=JSON.stringify(data),own={};
function flush(){timer=null;busy=true;var body=JSON.stringify(data);fetch(url,{method:'PUT',headers:{'content-type':'text/plain'},body:body,keepalive:true}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);known=body}).catch(function(e){console.error('artifact storage save failed',e);window.dispatchEvent(new CustomEvent('storage-error',{detail:String(e)}));if(timer===null)timer=setTimeout(flush,3000)}).then(function(){busy=false})}
var save=function(k,had){if(had&&!(navigator.userActivation&&navigator.userActivation.hasBeenActive))own[k]=1;if(timer===null)timer=setTimeout(flush,100)};
function typing(){var a=document.activeElement;return !!a&&(a.isContentEditable||a.tagName==='TEXTAREA'||(a.tagName==='INPUT'&&!/^(checkbox|radio|button|submit|range)$/.test(a.type)))}
var again=null;function later(){clearTimeout(again);again=setTimeout(look,1000)}
function look(){if(document.hidden)return;if(timer!==null||busy||typing()){later();return}fetch(url).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.text()}).then(function(t){if(t===known)return;if(timer!==null||busy||typing()){later();return}var next=JSON.parse(t),k,redraw=false;for(k in data)if(next[k]!==data[k]&&!own[k])redraw=true;for(k in next)if(next[k]!==data[k]&&!own[k])redraw=true;if(redraw&&window.dispatchEvent(new CustomEvent('patch-redraw',{cancelable:true}))){location.reload();return}for(k in data)delete data[k];for(k in next)data[k]=next[k];known=t;if(redraw)window.dispatchEvent(new CustomEvent('patch-saved'))}).catch(function(e){console.warn('artifact storage check failed',e)})}
addEventListener('patch-look',look);
addEventListener('pagehide',function(){if(timer!==null){clearTimeout(timer);flush()}});`;
  return `<script>(function(){
var data=${json};${persist}
function make(map,persist){var api={getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(map,k)?map[k]:null},setItem:function(k,v){k=String(k);v=String(v);var had=Object.prototype.hasOwnProperty.call(map,k);if(had&&map[k]===v)return;map[k]=v;persist(k,had)},removeItem:function(k){delete map[String(k)];persist()},clear:function(){for(var k in map)delete map[k];persist()},key:function(i){var ks=Object.keys(map);return i<ks.length?ks[i]:null}};
return new Proxy(api,{get:function(t,p){if(p==='length')return Object.keys(map).length;if(p in t)return t[p];return api.getItem(p)},set:function(t,p,v){api.setItem(p,v);return true},deleteProperty:function(t,p){api.removeItem(p);return true},has:function(t,p){return p in t||Object.prototype.hasOwnProperty.call(map,p)},ownKeys:function(){return Object.keys(map)},getOwnPropertyDescriptor:function(t,p){return Object.prototype.hasOwnProperty.call(map,p)?{value:map[p],enumerable:true,configurable:true,writable:true}:undefined}})}
Object.defineProperty(window,'localStorage',{value:make(data,save),configurable:true});
Object.defineProperty(window,'sessionStorage',{value:make({},function(){}),configurable:true});
})();</script>`;
}

/** What a page is given of its live side. */
export interface LiveSide {
  rev: number;
  data: unknown;
  /** The page's own address, which its `live` stream and `actions` hang off. */
  base: string;
  /**
   * How an action reaches the chat: `surface` asks the app showing the page, which sends it when
   * the user says so; `self` posts it by the page's own link (surfaces below protocol 25); `none`
   * is for whoever only holds a share link.
   */
  acts: 'surface' | 'self' | 'none';
}

/**
 * The script block that puts `window.patch` on a page (spec/14 § Artifacts — Live data):
 * `patch.data`, `patch.on('data' | 'saved' | 'sent', fn)`, `patch.state(object)` for the page's
 * state, which wakes nobody, and `patch.act(name, detail)` for an action. The page declares its
 * actions in `<script type="application/json" id="patch-actions">{"Step done": {"wake": true}}`;
 * one that does not wake is only a note that the state moved, so the state is all that is sent.
 * On a screen it tells the display the colour at its foot, which the app carries on behind the system's navigation bar.
 * It holds one event stream while the page is in view (a browser allows few per server); each time that opens the page is given
 * whatever changed meanwhile. What the page sends itself is held, in order, until the server has it; an action
 * put to the surface is held by the surface.
 */
export function liveShim(side: LiveSide): string {
  const json = JSON.stringify(side).replace(/</g, '\\u003c');
  return `<script>(function(){
var side=${json},q=location.search,on={data:[],saved:[],sent:[]},queue=[],posting=false,again=null,wait=1000,es=null,dial=null,seen=false,asked={};
function surface(){var n=window.ReactNativeWebView;return n?function(m){n.postMessage(JSON.stringify(m))}:parent!==window?function(m){parent.postMessage(m,'*')}:null}
function waiting(){return queue.length+Object.keys(asked).length}
function acts(){return side.acts==='self'||(side.acts==='surface'&&!!surface())}
if(window.name==='patch-screen'){document.documentElement.dataset.patch='screen';
var foot=function(){var n=document.elementFromPoint(innerWidth/2,innerHeight-2),c;for(;n;n=n.parentElement){if(n.getBoundingClientRect().width<innerWidth*.9)continue;c=getComputedStyle(n).backgroundColor;if(/^rgb\\(/.test(c)){parent.postMessage({type:'patch-foot',color:c},'*');return}}};
addEventListener('load',foot);addEventListener('resize',foot);matchMedia('(prefers-color-scheme: dark)').addEventListener('change',function(){requestAnimationFrame(foot)})}
function tell(k,v){on[k].forEach(function(f){try{f(v)}catch(e){setTimeout(function(){throw e})}})}
function typing(){var a=document.activeElement;return !!a&&(a.isContentEditable||a.tagName==='TEXTAREA'||(a.tagName==='INPUT'&&!/^(checkbox|radio|button|submit|range)$/.test(a.type)))}
function reload(){if(typing())setTimeout(reload,1000);else location.reload()}
function stamp(){var d=new Date(),z=-d.getTimezoneOffset(),p=function(n){return String(n).padStart(2,'0')};return new Date(d.getTime()+z*60000).toISOString().slice(0,19)+(z<0?'-':'+')+p(Math.floor(Math.abs(z)/60))+':'+p(Math.abs(z)%60)}
function id(){return Array.from(crypto.getRandomValues(new Uint8Array(12)),function(x){return x.toString(16).padStart(2,'0')}).join('')}
function send(last){if(posting&&!last||!queue.length)return;clearTimeout(again);again=null;posting=true;var one=queue[0];
fetch(side.base+'/ui'+q,{method:'POST',headers:{'content-type':'text/plain'},body:JSON.stringify(one.body),keepalive:!!last}).then(function(r){if(r.ok)return;return r.text().then(function(t){var e=new Error('HTTP '+r.status+' '+t);e.refused=r.status>=400&&r.status<500&&r.status!==429;throw e})}).then(function(){queue=queue.filter(function(a){return a!==one});one.done();wait=1000},function(e){if(e.refused){queue=queue.filter(function(a){return a!==one});one.fail(e)}else{console.warn('artifact action not sent yet',e);again=setTimeout(send,wait);wait=Math.min(wait*2,30000)}}).then(function(){posting=false;tell('sent',waiting());if(!again)send()})}
function add(method,params){if(side.acts==='none')return Promise.reject(new Error('This link can only read the page.'));
if(method==='ui/update-model-context')queue=queue.filter(function(a,i){if(a.body.method!==method||(i===0&&posting))return true;a.done();return false});
var p=new Promise(function(done,fail){queue.push({done:done,fail:fail,body:{jsonrpc:'2.0',id:id(),method:method,params:params}})});p.catch(function(e){console.error('artifact action refused',e)});tell('sent',waiting());send();return p}
function ask(text){var to=surface();if(!to)return Promise.reject(new Error('Open this page in Patch to send this.'));var i=id();
var p=new Promise(function(done,fail){asked[i]={done:done,fail:fail}});p.catch(function(e){console.error('artifact action not sent',e)});to({type:'patch:artifact-action',id:i,at:stamp(),text:text});tell('sent',waiting());return p}
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-action-answer'||!asked[d.id]||(e.source!==parent&&e.source!==window))return;var a=asked[d.id];delete asked[d.id];if(d.ok)a.done();else a.fail(new Error(d.error));tell('sent',waiting())});
function line(detail){return JSON.stringify(detail).replace(/[\\u007f-\\u009f\\u2028-\\u202e\\u2066-\\u2069]/g,function(c){return '\\\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')})}
function declared(name){var s=document.getElementById('patch-actions');if(!s)throw new Error('patch.act: the page declares no actions (a JSON script with id "patch-actions")');var a=JSON.parse(s.textContent);if(!Object.prototype.hasOwnProperty.call(a,name))throw new Error('patch.act: "'+name+'" is not declared in patch-actions');return a[name]}
var patch={get data(){return side.data},get acts(){return acts()},get waiting(){return waiting()},
on:function(k,f){if(!on[k])throw new Error('patch.on: no such event '+k);on[k].push(f);return function(){on[k]=on[k].filter(function(g){return g!==f})}},
state:function(s){return add('ui/update-model-context',{structuredContent:s})},
act:function(name,detail){if(!declared(name).wake)return Promise.resolve();if(navigator.userActivation&&!navigator.userActivation.hasBeenActive)return Promise.reject(new Error('Only something the user did can wake the agent.'));
var text=name+(detail===undefined?'':' '+line(detail));return side.acts==='surface'?ask(text):add('ui/message',{role:'user',content:[{type:'text',text:text}],_meta:{at:stamp()}})}};
Object.defineProperty(window,'patch',{value:patch,configurable:true});
addEventListener('patch-redraw',function(e){if(on.saved.length)e.preventDefault()});
addEventListener('patch-saved',function(){tell('saved')});
function open(){clearTimeout(dial);if(es||!seen||document.hidden)return;es=new EventSource(side.base+'/live'+(q?q+'&':'?')+'rev='+side.rev);
es.addEventListener('data',function(e){var d=JSON.parse(e.data);if(d.rev===side.rev)return;side.rev=d.rev;side.data=d.data;if(on.data.length)tell('data',d.data);else reload()});
es.addEventListener('saved',function(){window.dispatchEvent(new CustomEvent('patch-look'))});
es.onerror=function(){close();dial=setTimeout(open,3000)}}
function close(){clearTimeout(dial);if(es)es.close();es=null}
document.addEventListener('visibilitychange',function(){if(document.hidden)close();else open()});
addEventListener('online',function(){send();close();open()});
addEventListener('pagehide',function(){send(true)});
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
