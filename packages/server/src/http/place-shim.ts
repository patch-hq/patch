import { SURFACE_JS } from './content-shim.js';

/**
 * The script block that keeps an artifact's page as the user left it when it loads again
 * (spec/14 § Artifacts — Keeping the user's place). The page tells the surface showing it how far
 * its elements are scrolled, which presses changed it and what is typed into it, and is handed that
 * back once it has loaded. What is not there yet is placed as the page fills in; the first touch,
 * key or wheel leaves the page to the user.
 *
 * A press is kept as the attributes it changed on what was pressed or around it, from `was` to
 * `is`. It is pressed again only where the new page stands at `was`, so a tab or section the page
 * opened by itself is never toggled shut. Nothing pressed here reaches the agent (`patch-act`).
 */
export const PLACE_SHIM = `<script>(function(){
${SURFACE_JS}
var tell=surface();
if(!tell)return;
var FIELD='input:not([type=button],[type=submit],[type=reset],[type=image]),select,textarea',
UNKEPT='[type=password],[type=file]',
NOT_A_PLACE='label,a[href]:not([href^="#"]),form button:not([type=button]),[type=submit],[type=reset],[type=image]';
var scrolled=new Set(),typed=new Set(),pressed=new Map(),forgetLast=function(){},due=null,used=false,replaying=false,want=nothing();
function nothing(){return {scroll:{},presses:[],fields:[]}}
function isField(el){return el.matches(FIELD)||el.isContentEditable}

function name(el){var path='';for(;el.parentElement;el=el.parentElement){if(el.id&&document.getElementById(el.id)===el)return '#'+CSS.escape(el.id)+path;path='>:nth-child('+(Array.prototype.indexOf.call(el.parentElement.children,el)+1)+')'+path}return ':root'+path}
function label(el){return isField(el)?JSON.stringify([el.type,el.name,el.placeholder,el.getAttribute('aria-label'),/^(checkbox|radio)$/.test(el.type)?el.value:'']):el.textContent.trim()}
function describe(el){return {at:name(el),id:el.id,tag:el.tagName,label:label(el)}}
function find(d){
  var at=document.querySelector(d.at);
  function same(el){return el.tagName===d.tag&&label(el)===d.label}
  if(at&&(d.id&&at.id===d.id||same(at)))return at;
  var all=Array.prototype.filter.call(document.getElementsByTagName(d.tag),same);
  return all.length===1?all[0]:null;
}

function attributes(el){var a={};if(el)for(var i=0;i<el.attributes.length;i++)a[el.attributes[i].name]=el.attributes[i].value;return a}
function around(el){var out=[];for(;el;el=el.parentElement)out.push(el,el.nextElementSibling);return out}
function change(before,el){
  var now=around(el).map(attributes);
  for(var i=0;i<before.length&&i<now.length;i++){
    var was={},is={},moved=false;
    Object.keys(Object.assign({},before[i],now[i])).forEach(function(k){if(before[i][k]===now[i][k])return;moved=true;was[k]=before[i][k]??null;is[k]=now[i][k]??null});
    if(moved)return {step:i,was:was,is:is};
  }
  return null;
}
function stands(el,step,as){var on=around(el)[step];return !!on&&Object.keys(as).every(function(k){return on.getAttribute(k)===as[k]})}

function valueOf(el){return el.isContentEditable?el.innerHTML:/^(checkbox|radio)$/.test(el.type)?el.checked:el.multiple&&el.options?Array.from(el.selectedOptions,function(o){return o.value}):el.value}
function fill(el,value){
  if(JSON.stringify(valueOf(el))===JSON.stringify(value))return;
  if(typeof value==='boolean'){if(value||el.type==='checkbox')el.click();return}
  if(el.isContentEditable)el.innerHTML=value;
  else if(Array.isArray(value))Array.from(el.options).forEach(function(o){o.selected=value.includes(o.value)});
  else Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
}

function placing(){return want.presses.length+want.fields.length+Object.keys(want.scroll).length>0}
function soon(){if(due===null)due=setTimeout(report,100)}
function report(){
  due=null;
  if(placing())return;
  var place=nothing();
  scrolled.forEach(function(el){if(!el.isConnected)scrolled.delete(el);else if(el.scrollLeft||el.scrollTop)place.scroll[name(el)]=[el.scrollLeft,el.scrollTop]});
  pressed.forEach(function(p,key){
    var el=p.el.isConnected?p.el:document.querySelector(key);
    if(el&&!p.change)p.change=change(p.before,el);
    if(!el||!p.change||!stands(el,p.change.step,p.change.is)){pressed.delete(key);return}
    place.presses.push({target:p.target,change:p.change});
  });
  typed.forEach(function(el){if(!el.isConnected)typed.delete(el);else place.fields.push({target:describe(el),value:valueOf(el)})});
  tell({type:'patch:artifact-scroll',at:place});
}

addEventListener('scroll',function(e){scrolled.add(e.target===document?document.scrollingElement:e.target);soon()},{capture:true,passive:true});
addEventListener('click',function(e){
  if(!e.isTrusted)return;
  var el=e.target;
  while(el&&!(el instanceof HTMLElement))el=el.parentElement;
  if(!el||isField(el)||el.closest(NOT_A_PLACE))return;
  var target=describe(el),key=target.at;
  pressed.delete(key);
  pressed.set(key,{el:el,target:target,before:around(el).map(attributes)});
  forgetLast=function(){pressed.delete(key)};
  soon();
},true);
['input','change'].forEach(function(k){addEventListener(k,function(e){
  var el=e.target;
  if(!e.isTrusted||!(el instanceof HTMLElement)||!isField(el)||el.matches(UNKEPT))return;
  typed.add(el);
  forgetLast=function(){typed.delete(el)};
  soon();
},true)});
addEventListener('patch-act',function(e){if(replaying)e.preventDefault();else forgetLast()});

function place(){
  replaying=true;
  try{
    want.presses=want.presses.filter(function(p){
      var el=find(p.target);
      if(!el)return true;
      if(stands(el,p.change.step,p.change.was)){
        pressed.set(name(el),{el:el,target:p.target,change:p.change});
        el.click();
      }else if(stands(el,p.change.step,p.change.is))pressed.set(name(el),{el:el,target:p.target,change:p.change});
      return false;
    });
    want.fields=want.fields.filter(function(f){
      var el=find(f.target);
      if(!el)return true;
      typed.add(el);
      fill(el,f.value);
      return false;
    });
  }finally{replaying=false}
  for(var k in want.scroll){
    var el=document.querySelector(k),to=want.scroll[k];
    if(!el)continue;
    el.scrollTo({left:to[0],top:to[1],behavior:'instant'});
    if(!want.presses.length&&Math.abs(el.scrollLeft-to[0])<=1&&Math.abs(el.scrollTop-to[1])<=1)delete want.scroll[k];
  }
  if(!placing())stop();
}
var filling=new MutationObserver(place);
function stop(){want=nothing();filling.disconnect();removeEventListener('load',place,true)}
['pointerdown','touchstart','wheel','keydown'].forEach(function(k){addEventListener(k,function(){used=true;stop()},{capture:true,passive:true})});
addEventListener('message',function(e){
  var d=e.data;
  if(!d||d.type!=='patch:artifact-restore-scroll'||used)return;
  want=Object.assign(nothing(),d.at);
  filling.observe(document,{childList:true,subtree:true,attributes:true,characterData:true});
  addEventListener('load',place,true);
  place();
});
})();</script>`;
