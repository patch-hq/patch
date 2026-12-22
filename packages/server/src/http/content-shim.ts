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
 * is flushed to its url, if it has one, on change; a failed flush is logged and raised as a
 * `storage-error` event on `window`. Without it, nothing outlives the page.
 */
export function storageShim(saved: SavedStorage | null): string {
  const json = JSON.stringify(saved?.state ?? {}).replace(/</g, '\\u003c');
  const persist =
    saved === null || saved.url === null
      ? 'var save=function(){};'
      : `var url=${JSON.stringify(saved.url)}+location.search;var timer=null;
function flush(){timer=null;fetch(url,{method:'PUT',headers:{'content-type':'text/plain'},body:JSON.stringify(data),keepalive:true}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status)}).catch(function(e){console.error('artifact storage save failed',e);window.dispatchEvent(new CustomEvent('storage-error',{detail:String(e)}))})}
var save=function(){if(timer===null)timer=setTimeout(flush,100)};
addEventListener('pagehide',function(){if(timer!==null){clearTimeout(timer);flush()}});`;
  return `<script>(function(){
var data=${json};${persist}
function make(map,persist){var api={getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(map,k)?map[k]:null},setItem:function(k,v){map[String(k)]=String(v);persist()},removeItem:function(k){delete map[String(k)];persist()},clear:function(){for(var k in map)delete map[k];persist()},key:function(i){var ks=Object.keys(map);return i<ks.length?ks[i]:null}};
return new Proxy(api,{get:function(t,p){if(p==='length')return Object.keys(map).length;if(p in t)return t[p];return api.getItem(p)},set:function(t,p,v){api.setItem(p,v);return true},deleteProperty:function(t,p){api.removeItem(p);return true},has:function(t,p){return p in t||Object.prototype.hasOwnProperty.call(map,p)},ownKeys:function(){return Object.keys(map)},getOwnPropertyDescriptor:function(t,p){return Object.prototype.hasOwnProperty.call(map,p)?{value:map[p],enumerable:true,configurable:true,writable:true}:undefined}})}
Object.defineProperty(window,'localStorage',{value:make(data,save),configurable:true});
Object.defineProperty(window,'sessionStorage',{value:make({},function(){}),configurable:true});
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
