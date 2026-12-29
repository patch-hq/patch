// Builds the Pad's screens: desktop from the captured app in _src, phone from the design kit's phone styles.
import fs from 'node:fs';
const head = (title, css) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${css.map((c) => `<link rel="stylesheet" href="${c}">`).join('')}</head>`;
const icon = (d, size = 24) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const REFRESH = '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>';
const phone = (text) => `${head(text, ['phone.css', 'phone-line.css'])}<body><div class="screen">
<div class="p-line">${icon(REFRESH, 16)}<span>${text}</span></div>
<div class="p-head"><div class="back">${icon('<path d="m15 18-6-6 6-6"/>')}</div><div class="titles"><div class="folder">garden · Studio Mac</div><div class="title">July seasonal food</div></div></div>
<div class="p-stream"><div class="spacer"></div><div class="p-user"><div class="b">What can I pick this week?</div></div><div class="p-agent"><p>Blackcurrants, gooseberries and broad beans are all ready.</p></div></div>
<div class="p-comp"><div class="p-input"><span class="ph">Message</span></div></div></div></body></html>`;
const screens = [
  ['server', 'Server updating', 'Server updating…'],
  ['host', 'The chat’s computer updating', 'Studio Mac updating…'],
];
const list = [];
for (const [id, name, text] of screens) {
  const file = id === 'server' ? 'index.html' : `${id}.html`;
  const body = fs.readFileSync(`_src/${id}.html`, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  fs.writeFileSync(file, `${head(text, ['real.css', 'proposal.css'])}<body>${body}</body></html>`);
  fs.writeFileSync(`phone-${id}.html`, phone(text));
  list.push({ id, name: `${name}, desktop`, path: file }, { id: `phone-${id}`, name: `${name}, phone`, path: `phone-${id}.html` });
}
fs.writeFileSync('pad.json', JSON.stringify({ screens: list }, null, 1));
