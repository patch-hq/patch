// Render the captioned before/after images. Run a copy from packages/web so playwright resolves.
import { chromium } from 'playwright';
import fs from 'node:fs';
const dir='/Users/Thomas.Chambers/projects/portfolio/projects/patch/design/tabs-one-selection';
const out=`${dir}/images`; fs.mkdirSync(`${out}/raw`,{recursive:true});
const b=await chromium.launch();
for (const n of ['you-are-here','chat-before','chat-after','jobs-before','jobs-after','addtab-before','addtab-after','group-before','group-after','back-before','back-after']) {
  const p=await b.newPage({viewport:{width:1600,height:860}}); await p.goto(`file://${dir}/${n}.html`); await p.waitForTimeout(400);
  await p.screenshot({path:`${out}/raw/${n}.png`}); await p.close(); }
const boards=[
 ['1-you-are-here', "The box you're in has the green line on its tab, and the sidebar lights its chat. Back, Forward and New group sit at the top of the sidebar (circled).", [['', 'you-are-here']]],
 ['2-click-a-chat', "Click another chat: the whole box changes to it. kettle spares keeps its tabs for when you come back.", [["Before: you're in kettle spares, with 3 tabs", 'chat-before'],["After clicking 'long switch': the box shows long switch", 'chat-after']]],
 ['3-click-jobs', "Click Jobs: the box changes to Jobs, just like clicking a chat. Your chat and its tabs are kept.", [['Before: you click Jobs', 'jobs-before'],['After: the box shows Jobs', 'jobs-after']]],
 ['4-add-to-this-group', "To keep Jobs next to your chat, right-click it → Add to this group. It becomes a tab in the box you're in.", [['Before: right-click Jobs', 'addtab-before'],['After: Jobs is a tab beside kettle spares', 'addtab-after']]],
 ['5-new-group', "New group adds an empty box beside the others and moves you into it. Click any chat to fill it.", [['Before: you click New group', 'group-before'],['After: a new, empty box', 'group-after']]],
 ['6-back', "Back returns to whatever you had before, here kettle spares with all its tabs.", [["Before: you're in long switch", 'back-before'],['After pressing Back', 'back-after']]],
];
for (const [name, caption, shots] of boards) {
  const two = shots.length===2;
  const html=`<html><body style="margin:0;background:#f4f1ea;font-family:-apple-system,Helvetica,sans-serif;color:#222">
  <div style="padding:28px 36px 8px;font-size:30px;font-weight:600">${caption}</div>
  <div style="display:flex;gap:28px;padding:16px 36px 36px">${shots.map(([l,f])=>`<div style="flex:1">${l?`<div style="font-size:24px;margin:0 0 10px;color:#555">${l}</div>`:''}<img src="file://${out}/raw/${f}.png" style="width:100%;border:1px solid #ccc;border-radius:8px"></div>`).join('')}</div></body></html>`;
  fs.writeFileSync(`${out}/_b.html`, html);
  const p=await b.newPage({viewport:{width: two?2400:1500, height:600}}); await p.goto(`file://${out}/_b.html`); await p.waitForTimeout(500);
  await p.screenshot({path:`${out}/${name}.png`, fullPage:true}); await p.close();
}
fs.unlinkSync(`${out}/_b.html`);
await b.close();
