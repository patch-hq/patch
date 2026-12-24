// Draws the pictures the design shows: the real meal page and three made-up artifacts.
import { createRequire } from 'node:module';import path from 'node:path';
const { chromium } = createRequire(path.resolve(process.argv[2]))('playwright');
const css='*{box-sizing:border-box}body{margin:0;padding:44px 52px;font:22px system-ui;color:#26231d;background:#fbfaf6}h1{font-size:44px;margin:0 0 28px}.r{display:flex;align-items:center;gap:18px;padding:15px 0;border-bottom:1px solid #e6e0d2}.b{width:30px;height:30px;border:2px solid #b9b09e;border-radius:8px}.on{background:#46802f;border-color:#46802f}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}.c{background:#fff;border:1px solid #e6e0d2;border-radius:16px;padding:24px;min-height:150px}.n{font-size:52px;font-weight:700}';
const row=(t,on)=>`<div class="r"><span class="b ${on?'on':''}"></span>${t}</div>`;
const pages={packing:`<h1>Packing list</h1>${['Passports','Chargers','Walking boots','Rain jackets','First aid kit','Snacks'].map((t,i)=>row(t,i<3)).join('')}`,
trip:`<h1>Lisbon, 4 days</h1><div class="g">${['Fri: Alfama walk','Sat: Sintra by train','Sun: Belém, tiles museum','Mon: Markets, fly home'].map((t,i)=>`<div class="c" style="background:${['#e7f0dd','#f6e9d3','#dfe9f1','#f1e0dc'][i]}"><b>${t}</b></div>`).join('')}</div>`,
workout:`<h1>Strength, week 3</h1><div class="g">${[['Squat','5 × 60 kg'],['Row','4 × 40 kg'],['Press','4 × 25 kg']].map(([a,b])=>`<div class="c">${a}<div class="n">${b.split(' × ')[1].replace(' kg','')}</div>${b}</div>`).join('')}</div>${row('Set 1',1)}${row('Set 2',1)}${row('Set 3')}`};
const b=await chromium.launch();
await Promise.all([...Object.entries(pages).map(async([k,h])=>{const p=await b.newPage({viewport:{width:1000,height:625}});await p.setContent(`<style>${css}</style>${h}`);await p.screenshot({path:`${k}.png`})}),
(async()=>{const p=await b.newPage({viewport:{width:1200,height:750}});await p.clock.setFixedTime(new Date('2026-12-20T12:20:00'));await p.goto('file://'+path.resolve('../../../meal/sample/index.html'));await p.waitForTimeout(800);await p.screenshot({path:'meal.png'})})()]);
await b.close();
