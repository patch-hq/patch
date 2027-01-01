const STOPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4];
const stage = document.querySelector('.artifact-zoom-stage');
const frame = stage.querySelector('iframe');
const level = document.querySelector('.artifact-zoom-level');
const [out, into] = document.querySelectorAll('.artifact-zoom .icon-btn');
let zoom = 1;
function draw() {
  frame.style.width = `${100 * Math.max(1, 1 / zoom)}%`;
  frame.style.height = `${100 / zoom}%`;
  frame.style.transform = `scale(${zoom})`;
  // The transform does not shrink what the frame takes up, so the stage only scrolls when magnified.
  stage.style.overflowX = zoom > 1 ? 'auto' : 'hidden';
  level.textContent = `${Math.round(zoom * 100)}%`;
  level.hidden = Math.round(zoom * 100) === 100;
  out.disabled = zoom <= 0.5;
  into.disabled = zoom >= 4;
}
function to(next, x = 0, y = 0) {
  const was = zoom;
  const left = stage.scrollLeft;
  zoom = Math.min(4, Math.max(0.5, next));
  draw();
  stage.scrollLeft = left + x * (zoom - was);
  frame.contentWindow.postMessage({ scrollBy: y * was * (1 / was - 1 / zoom) }, '*');
}
const step = (d) => to((d > 0 ? STOPS.find((s) => s > zoom + 0.01) : STOPS.findLast((s) => s < zoom - 0.01)) ?? zoom);
out.onclick = () => step(-1);
into.onclick = () => step(1);
level.onclick = () => to(1);
const key = (k) => (k === '0' ? to(1) : step(k === '-' ? -1 : 1));
addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || !['+', '=', '-', '0'].includes(e.key)) return;
  e.preventDefault();
  key(e.key);
});
addEventListener('message', (e) => {
  if (e.source !== frame.contentWindow) return;
  if (e.data.key) key(e.data.key);
  else if (e.data.by) to(zoom * e.data.by, e.data.x, e.data.y);
});
zoom = Number(document.body.dataset.zoom);
draw();
