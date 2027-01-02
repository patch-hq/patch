// The outline's keys: Enter adds a line, Shift+Enter breaks within one, Tab and Shift+Tab move it under or out,
// Backspace on an empty line removes it, the arrows move between lines.
const texts = () => [...document.querySelectorAll('.plan .tx')];
function focusEnd(tx) {
  if (!tx) return;
  tx.focus();
  const sel = getSelection();
  sel.selectAllChildren(tx);
  sel.collapseToEnd();
}
function line() {
  const li = document.createElement('li');
  li.innerHTML = '<div class="rw"><button type="button" class="pm" aria-label="To do"></button><div class="tx" contenteditable="plaintext-only" spellcheck="false"></div></div>';
  return li;
}
function indent(li) {
  const prev = li.previousElementSibling;
  if (!prev) return;
  let ol = prev.querySelector(':scope > .ol');
  if (!ol) { ol = document.createElement('ul'); ol.className = 'ol'; prev.append(ol); }
  ol.append(li);
}
function outdent(li) {
  const ol = li.parentElement;
  const parent = ol.closest('li');
  if (!parent) return;
  parent.after(li);
  if (!ol.children.length) ol.remove();
}
document.addEventListener('keydown', (ev) => {
  const tx = ev.target.closest?.('.plan .tx');
  if (!tx) return;
  const li = tx.closest('li');
  const all = texts();
  const at = all.indexOf(tx);
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    const next = line();
    const kids = li.querySelector(':scope > .ol');
    if (kids) kids.prepend(next); else li.after(next);
    focusEnd(next.querySelector('.tx'));
  } else if (ev.key === 'Tab') {
    ev.preventDefault();
    (ev.shiftKey ? outdent : indent)(li);
    focusEnd(tx);
  } else if (ev.key === 'Backspace' && tx.textContent === '' && all.length > 1) {
    ev.preventDefault();
    const ol = li.parentElement;
    li.remove();
    if (!ol.children.length) ol.remove();
    focusEnd(all[at - 1] ?? all[at + 1]);
  } else if (ev.key === 'ArrowUp' && at > 0 && !tx.textContent.includes('\n')) {
    ev.preventDefault(); focusEnd(all[at - 1]);
  } else if (ev.key === 'ArrowDown' && at < all.length - 1 && !tx.textContent.includes('\n')) {
    ev.preventDefault(); focusEnd(all[at + 1]);
  }
});
let last = null;
document.addEventListener('focusin', (ev) => {
  last = ev.target.closest?.('.plan .tx') ?? last;
  document.querySelectorAll('.rw.ed').forEach((row) => row.classList.remove('ed'));
  last?.closest('.rw').classList.add('ed');
});
document.addEventListener('click', (ev) => {
  const pm = ev.target.closest('.plan .pm');
  if (pm) {
    const done = pm.classList.contains('done');
    pm.className = done ? 'pm' : 'pm done';
    pm.innerHTML = done ? '' : '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 6 9 17l-5-5"/></svg>';
    pm.closest('li').className = done ? '' : 'done';
  }
  const key = ev.target.closest('.kb button');
  if (key && last) { (key.getAttribute('aria-label') === 'Move right' ? indent : outdent)(last.closest('li')); focusEnd(last); }
});
focusEnd(document.querySelector('.tx[autofocus]'));
