import { SURFACE_JS } from './content-shim.js';

/**
 * The script block that keeps an artifact's page where it was when it loads again. The page tells
 * the surface showing it how far each of its elements is scrolled, the document being one of them,
 * and is handed that back once it has loaded. What is not there yet, or not yet long enough, is
 * placed as the page fills in; the first touch, key or wheel leaves the page to the user.
 */
export const SCROLL_SHIM = `<script>(function(){
${SURFACE_JS}
var tell=surface(),moved=new Set(),due=null,want={},used=false;
if(!tell)return;
function name(el){var path='';for(;el.parentElement;el=el.parentElement){if(el.id&&document.getElementById(el.id)===el)return '#'+CSS.escape(el.id)+path;path='>:nth-child('+(Array.prototype.indexOf.call(el.parentElement.children,el)+1)+')'+path}return ':root'+path}
function placing(){return Object.keys(want).length>0}
function report(){due=null;if(placing())return;var at={};moved.forEach(function(el){if(!el.isConnected)moved.delete(el);else if(el.scrollLeft||el.scrollTop)at[name(el)]=[el.scrollLeft,el.scrollTop]});tell({type:'patch:artifact-scroll',at:at})}
addEventListener('scroll',function(e){moved.add(e.target===document?document.scrollingElement:e.target);if(due===null)due=setTimeout(report,100)},{capture:true,passive:true});
function place(){for(var k in want){var el=document.querySelector(k),to=want[k];if(!el)continue;el.scrollTo({left:to[0],top:to[1],behavior:'instant'});if(Math.abs(el.scrollLeft-to[0])<=1&&Math.abs(el.scrollTop-to[1])<=1)delete want[k]}if(!placing())stop()}
var filling=new MutationObserver(place);
function stop(){want={};filling.disconnect();removeEventListener('load',place,true)}
['pointerdown','touchstart','wheel','keydown'].forEach(function(k){addEventListener(k,function(){used=true;stop()},{capture:true,passive:true})});
addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='patch:artifact-restore-scroll'||used)return;want=d.at;filling.observe(document,{childList:true,subtree:true,attributes:true,characterData:true});addEventListener('load',place,true);place()});
})();</script>`;
