// The frame half of a Pad. The server puts this at the top of every design page it serves, so
// it runs inside the design's opaque origin and is the only code that touches the design's DOM.
// The page around it (the editor, or the shared view) owns the pointer and the keyboard and
// sends them here as messages; this half picks, edits and replays changes, draws the marks
// (selection, handles, pins, strokes) in a shadow root the design's CSS cannot reach, and says
// what happened. Nothing it says is trusted: see frame-link.js for what the page accepts.
//
// The server wraps this in a closure and calls it with the marks' stylesheet.
function padFrame(MARKS_CSS) {
  'use strict';
  // A picture or thumbnail render is the top window: there is no page to talk to.
  if (window.parent === window) return;
  var page = window.parent;
  var d = document;
  function say(name, fields) {
    page.postMessage(Object.assign({ type: 'padframe:' + name }, fields), '*');
  }

  // What the page last sent: the tool, the changes to replay on this screen, the note being
  // retyped (its pin is hidden), the dictate chord, and screen pixels per design pixel.
  var state = { tool: 'interact', changes: [], hiddenNote: null, chord: null, scale: 1 };
  var restore = null; // scroll positions to put back once the document has loaded
  var ready = false; // the DOM is parsed: changes can be replayed and marks drawn on it
  var loaded = false;
  var sel = null;
  var selGroup = false; // the selection was boxed in as a group of elements, not picked as one
  var hoverEl = null;
  var drag = null;
  var lastTap = null;
  var editing = null; // { el, before }
  var observer = null;

  // ---------- the marks ----------
  var host = d.createElement('pad-marks');
  host.style.cssText =
    'all:initial !important;position:fixed !important;inset:0 !important;z-index:2147483647 !important;pointer-events:none !important;display:block !important';
  var shadow = host.attachShadow({ mode: 'open' });
  function el(tag, cls, parent) {
    var e = d.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  el('style', '', shadow).textContent =
    MARKS_CSS + '.layer{position:absolute;inset:0;overflow:hidden;pointer-events:none}';
  var layer = el('div', 'layer interact', shadow);
  var hoverBox = el('div', 'hover', layer),
    selBox = el('div', 'sel', layer),
    selLabel = el('div', 'sel-label', layer);
  var handles = ['nw', 'ne', 'sw', 'se'].map(function (pos) {
    var h = el('div', 'handle', layer);
    h.dataset.pos = pos;
    return h;
  });
  var delBtn = el('div', 'del', layer);
  delBtn.textContent = '✕';
  var marquee = el('div', 'marquee', layer);
  var strokesLayer = el('div', 'strokes', layer);
  var notesLayer = el('div', 'notes', layer);
  /** The mark under a point: a handle, the delete button, or a pin. */
  function markAt(pt) {
    var t = shadow.elementFromPoint(pt.x, pt.y);
    return t && t.closest ? t.closest('.handle, .del, .note') && t : null;
  }

  // ---------- finding and naming elements ----------
  function hit(pt) {
    var all = d.elementsFromPoint(pt.x, pt.y);
    var t = all[0] === host ? all[1] : all[0];
    if (!t || t === d.documentElement || t === d.body) return null;
    return t;
  }
  // What a tap selects: the thing the eye sees as one object. A bare icon or
  // label inside a bubble is part of the bubble, so climb to the nearest
  // ancestor that draws its own box (a fill or a border) rather than leave the
  // rest of it behind when it is dragged. Double-tap still steps in to the part.
  function drawsBox(n) {
    var cs = getComputedStyle(n);
    var bg = cs.backgroundColor;
    var filled = bg && bg !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(bg);
    return (
      filled ||
      cs.backgroundImage !== 'none' ||
      parseFloat(cs.borderTopWidth) > 0 ||
      parseFloat(cs.borderLeftWidth) > 0
    );
  }
  function pick(pt) {
    var t = hit(pt);
    if (!t) return t;
    var vw = d.documentElement.clientWidth,
      vh = d.documentElement.clientHeight;
    if (drawsBox(t)) return t;
    for (
      var p = t.parentElement;
      p && p !== d.body && p !== d.documentElement;
      p = p.parentElement
    ) {
      var r = p.getBoundingClientRect();
      // A page- or pane-sized wrapper (a main area beside a sidebar) isn't an object.
      if ((r.width >= vw * 0.9 && r.height >= vh * 0.5) || r.width * r.height >= vw * vh * 0.4)
        break;
      if (drawsBox(p)) return p;
    }
    return t;
  }
  function present(node) {
    return node && node.isConnected && node !== host;
  }
  function selectorFor(node) {
    var parts = [];
    while (node && node.nodeType === 1 && node !== d.documentElement) {
      if (node.id) {
        parts.unshift('#' + CSS.escape(node.id));
        return parts.join(' > ');
      }
      var i = 1,
        s = node;
      while ((s = s.previousElementSibling)) if (s.tagName === node.tagName) i++;
      parts.unshift(node.tagName.toLowerCase() + ':nth-of-type(' + i + ')');
      node = node.parentElement;
    }
    return 'html > ' + parts.join(' > ');
  }
  function labelFor(node) {
    var tag = node.tagName.toLowerCase();
    var id = node.getAttribute('data-testid')
      ? '[' + node.getAttribute('data-testid') + ']'
      : node.id
        ? '#' + node.id
        : typeof node.className === 'string' && node.className.trim()
          ? '.' + node.className.trim().split(/\s+/)[0]
          : '';
    var text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    return (
      (tag + id).slice(0, 120) +
      (text ? ' "' + (text.length > 40 ? text.slice(0, 40) + '…' : text) + '"' : '')
    );
  }
  /**
   * Where the element sits, in the design's own words: the headings of the
   * sections it is inside, then the row or item it belongs to. A selector
   * finds it; this says what it is.
   */
  function contextFor(node) {
    var parts = [];
    var clean = function (t) {
      t = (t || '').replace(/\s+/g, ' ').trim();
      return t.length > 60 ? t.slice(0, 60) + '…' : t;
    };
    var row = node.closest('li, tr, .row, [class*="item"], [class*="card"]');
    if (row && row !== node && row !== d.body) parts.push('"' + clean(row.textContent) + '"');
    for (var a = node.parentElement; a && a !== d.body; a = a.parentElement) {
      var h = a.querySelector(
        ':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > legend, :scope > .label, :scope > [class*="title"], :scope > [class*="head"] h1, :scope > [class*="head"] h2, :scope > [class*="head"] h3',
      );
      if (h && !h.contains(node)) {
        var t = clean(h.textContent);
        if (t && parts.indexOf(t) < 0) parts.push(t);
      }
    }
    return parts.reverse().join(' › ').slice(0, 300);
  }
  function target(node) {
    return { selector: selectorFor(node), label: labelFor(node), context: contextFor(node) };
  }
  function find(selector) {
    try {
      return d.querySelector(selector);
    } catch (e) {
      return null;
    }
  }
  // Only an element with text of its own is editable. A container would become
  // one big editor that selects everything inside it.
  function ownsText(node) {
    return Array.prototype.some.call(node.childNodes, function (c) {
      return c.nodeType === 3 && c.nodeValue.trim();
    });
  }
  function record(change) {
    say('change', { change: change });
  }

  // ---------- replaying the pending changes ----------
  // Replayed in the order they were made: a duplicate inserts an element, so
  // every selector recorded after it assumes the copy is already there, and
  // every one recorded before it assumes it isn't. Copies are rebuilt from
  // scratch each time for the same reason.
  function applyPreviews() {
    if (!ready || !d.body) return;
    var selDup = sel && sel.getAttribute('data-pad-dup');
    Array.prototype.forEach.call(
      d.querySelectorAll('[data-pad-dup], [data-pad-add]'),
      function (x) {
        x.remove();
      },
    );
    state.changes.forEach(function (c) {
      if (c.kind === 'note' || c.kind === 'draw') return;
      var n = find(c.target.selector);
      if (!n) return;
      if (c.kind === 'add') {
        var t = d.createElement('div');
        t.setAttribute('data-pad-add', c.id);
        t.textContent = c.text;
        n.appendChild(t);
      } else if (c.kind === 'duplicate') {
        var copy = n.cloneNode(true);
        copy.removeAttribute('id');
        copy.setAttribute('data-pad-dup', c.id);
        n.after(copy);
      } else if (c.kind === 'move') {
        var v = c.dx + 'px ' + c.dy + 'px';
        if (n.style.translate !== v) n.style.translate = v;
      } else if (c.kind === 'resize') {
        setBoxSize(n, c.width, c.height);
        if (c.fontSize) n.style.fontSize = c.fontSize + 'px';
      } else if (c.kind === 'text') {
        if (editing && editing.el === n) return;
        if (n.textContent !== c.after) n.textContent = c.after;
      } else if (c.kind === 'delete') {
        if (n.style.display !== 'none') n.style.display = 'none';
      }
    });
    if (selDup) sel = d.querySelector('[data-pad-dup="' + selDup + '"]');
    if (observer) observer.takeRecords();
  }

  // ---------- drawing the marks ----------
  function place(box, r) {
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }
  var saidSelection = null;
  function draw() {
    if (sel && !present(sel)) sel = null;
    var showSel = state.tool === 'select' && sel && !editing;
    var showHover =
      state.tool === 'select' && hoverEl && hoverEl !== sel && present(hoverEl) && !drag;
    hoverBox.style.display = showHover ? 'block' : 'none';
    if (showHover) place(hoverBox, hoverEl.getBoundingClientRect());
    [selBox, selLabel, delBtn].concat(handles).forEach(function (n) {
      n.style.display = showSel ? 'block' : 'none';
    });
    if (showSel) {
      var r = sel.getBoundingClientRect();
      place(selBox, r);
      selLabel.textContent = labelFor(sel);
      selLabel.style.left = r.left + 'px';
      selLabel.style.top = Math.max(r.top, 18) + 'px';
      var pts = {
        nw: [r.left, r.top],
        ne: [r.right, r.top],
        sw: [r.left, r.bottom],
        se: [r.right, r.bottom],
      };
      // Handles sit outside the corners so a small element is never buried under them.
      var off = handles[0].offsetWidth / 2;
      handles.forEach(function (h) {
        var pos = h.dataset.pos,
          p = pts[pos];
        h.style.left = p[0] + (pos[1] === 'e' ? off : -off) + 'px';
        h.style.top = p[1] + (pos[0] === 's' ? off : -off) + 'px';
      });
      // Delete sits just outside the selection, never over it.
      var gap = delBtn.offsetWidth / 2 + 6;
      delBtn.style.left = r.right - gap + 6 + 'px';
      delBtn.style.top = (r.top - gap >= gap ? r.top - gap : r.bottom + gap) + 'px';
    }
    drawNotes();
    drawStrokes();
    var selection = sel ? labelFor(sel) : null;
    if (selection !== saidSelection) {
      saidSelection = selection;
      say('selection', { label: selection });
    }
  }

  var noteEls = {};
  function drawNotes() {
    if (!ready) return;
    var keep = {},
      lostRow = 0;
    state.changes.forEach(function (c) {
      if (c.kind !== 'note') return;
      keep[c.id] = true;
      var n = noteEls[c.id];
      if (!n) {
        n = noteEls[c.id] = el('div', 'note', notesLayer);
        n.dataset.id = c.id;
        el('span', 'body', n);
        el('span', 'x', n).textContent = '✕';
      }
      n.classList.toggle('sent', c.status === 'sent');
      n.style.display = c.id === state.hiddenNote ? 'none' : '';
      n.querySelector('.x').style.display = c.status === 'pending' ? '' : 'none';
      var b = n.querySelector('.body');
      if (b.textContent !== c.text) b.textContent = c.text;
      var anchor = find(c.target.selector);
      // An anchor this view can't find (the design was edited, or the note is
      // for another tab of a JS design) must not make the note vanish: show it
      // stacked at the top, marked as having lost its place.
      n.classList.toggle('lost', !anchor);
      if (drag && drag.note === n) return;
      if (anchor) {
        var ar = anchor.getBoundingClientRect();
        // Keep the whole note on screen: one pinned near the right edge would
        // otherwise shrink to a column one word wide.
        var room = layer.clientWidth - n.offsetWidth - 4;
        n.style.left = Math.max(4, Math.min(ar.left + c.offset.x, room)) + 'px';
        n.style.top = ar.top + c.offset.y + 'px';
      } else {
        n.style.left = '4px';
        n.style.top = 4 + lostRow * 34 + 'px';
        lostRow++;
      }
    });
    Object.keys(noteEls).forEach(function (id) {
      if (!keep[id]) {
        noteEls[id].remove();
        delete noteEls[id];
      }
    });
  }

  var strokeEls = {};
  var wet = []; // strokes drawn here that the page has not yet sent back as changes
  var SVGNS = 'http://www.w3.org/2000/svg';
  function strokeSvg(points, color, width) {
    var minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    points.forEach(function (p) {
      minX = Math.min(minX, p[0]);
      minY = Math.min(minY, p[1]);
      maxX = Math.max(maxX, p[0]);
      maxY = Math.max(maxY, p[1]);
    });
    var pad = width + 2;
    var svg = d.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'stroke');
    svg.setAttribute('width', maxX - minX + pad * 2);
    svg.setAttribute('height', maxY - minY + pad * 2);
    var pl = d.createElementNS(SVGNS, 'polyline');
    pl.setAttribute(
      'points',
      points
        .map(function (p) {
          return p[0] - minX + pad + ',' + (p[1] - minY + pad);
        })
        .join(' '),
    );
    pl.setAttribute('stroke', color);
    pl.setAttribute('stroke-width', width);
    svg.appendChild(pl);
    svg._origin = { x: minX - pad, y: minY - pad };
    return svg;
  }
  function drawStrokes() {
    var keep = {};
    state.changes.forEach(function (c) {
      if (c.kind !== 'draw') return;
      keep[c.id] = true;
      var svg = strokeEls[c.id];
      if (!svg) {
        svg = strokeEls[c.id] = strokeSvg(c.points, c.color, c.width);
        strokesLayer.appendChild(svg);
        var key = JSON.stringify(c.points);
        wet = wet.filter(function (w) {
          if (w.key !== key) return true;
          w.svg.remove();
          return false;
        });
      }
      svg.classList.toggle('sent', c.status === 'sent');
      var anchor = find(c.target.selector);
      svg.style.display = anchor ? '' : 'none';
      if (!anchor) return;
      var ar = anchor.getBoundingClientRect();
      svg.style.left = ar.left + svg._origin.x + 'px';
      svg.style.top = ar.top + svg._origin.y + 'px';
    });
    Object.keys(strokeEls).forEach(function (id) {
      if (!keep[id]) {
        strokeEls[id].remove();
        delete strokeEls[id];
      }
    });
  }

  // ---------- scrolling ----------
  function scrollerFor(node) {
    while (node && node !== d.body && node !== d.documentElement) {
      var cs = getComputedStyle(node);
      if (
        /(auto|scroll)/.test(cs.overflowY + cs.overflowX) &&
        (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1)
      )
        return node;
      node = node.parentElement;
    }
    return d.scrollingElement || d.documentElement;
  }
  // Scroll `node` by (dx, dy) input pixels and tell the page what it could not take, so the
  // stage scrolls on as a browser chains a scroll. `perPx` is design pixels per input pixel:
  // a wheel turn moves the design by its own pixels (1), a finger moves it with the finger.
  function scrollBy(node, dx, dy, perPx) {
    var x = node.scrollLeft,
      y = node.scrollTop;
    node.scrollBy({ left: dx * perPx, top: dy * perPx, behavior: 'instant' });
    var rx = dx - (node.scrollLeft - x) / perPx,
      ry = dy - (node.scrollTop - y) / perPx;
    if (rx || ry) say('scroll-rest', { dx: rx, dy: ry });
  }
  function scrollPositions() {
    var out = [{ sel: null, top: d.scrollingElement ? d.scrollingElement.scrollTop : 0 }];
    var all = d.querySelectorAll('body *');
    for (var i = 0; i < all.length && i < 4000 && out.length < 100; i++) {
      if (all[i].scrollTop > 0) out.push({ sel: selectorFor(all[i]), top: all[i].scrollTop });
    }
    return out;
  }

  // ---------- the pointer, as the page forwards it ----------
  // m: { phase, x, y (design pixels in this viewport), cx, cy (screen pixels), pointerType,
  //      button, primary, shift }. A drag that owns the pointer carries its own move and up.
  function currentTranslate(node) {
    var m = /(-?[\d.]+)px\s+(-?[\d.]+)px/.exec(node.style.translate || '');
    if (m) return { x: +m[1], y: +m[2] };
    var one = /(-?[\d.]+)px/.exec(node.style.translate || '');
    return one ? { x: +one[1], y: 0 } : { x: 0, y: 0 };
  }
  var SHAPE_TOOLS = ['rectangle', 'ellipse', 'line', 'arrow'];
  function onDown(m) {
    if (m.button > 0) return;
    // A second finger is a pinch, not an edit.
    if (m.pointerType === 'touch' && !m.primary) {
      drag = null;
      marquee.style.display = 'none';
      draw();
      return;
    }
    var mark = markAt(m);
    if (mark) {
      if (mark.closest('.handle')) startResize(m, mark.closest('.handle').dataset.pos);
      else if (mark.closest('.del')) drag = { up: tapOn('.del', deleteSelected) };
      else startNoteDrag(m, mark);
      return;
    }
    if (state.tool === 'draw') return startStroke(m);
    if (SHAPE_TOOLS.indexOf(state.tool) >= 0) return startStroke(m, state.tool);
    var t = pick(m);
    // A box-dragged group moves as one; a single element only moves when the pointer is on it, so a neighbour never rides along.
    var onSel = sel && t && (t === sel || hit(m) === sel || (selGroup && sel.contains(t)));
    drag = {
      mode: onSel ? 'press-sel' : 'press',
      el: onSel ? sel : t,
      at: { x: m.x, y: m.y },
      x0: m.cx,
      y0: m.cy,
      lx: m.cx,
      ly: m.cy,
      base: onSel ? currentTranslate(sel) : null,
      scroller: scrollerFor(t),
    };
  }
  /** An `up` that acts only when the pointer is still on the mark it went down on. */
  function tapOn(selector, act) {
    return function (m) {
      drag = null;
      var mark = markAt(m);
      if (mark && mark.closest(selector)) act();
    };
  }
  function onMove(m) {
    if (drag && drag.move) return drag.move(m);
    if (!drag) {
      if (m.pointerType === 'mouse' && state.tool === 'select') {
        hoverEl = pick(m);
        draw();
      }
      return;
    }
    if (!drag.mode) return;
    var dx = (m.cx - drag.x0) / state.scale,
      dy = (m.cy - drag.y0) / state.scale,
      far = Math.abs(dx) + Math.abs(dy);
    if (drag.mode === 'press-sel' && far > 4) drag.mode = 'move';
    if (drag.mode === 'press' && far > 6)
      drag.mode = m.pointerType === 'mouse' && state.tool === 'select' ? 'marquee' : 'pan';
    if (drag.mode === 'marquee') {
      place(marquee, {
        left: Math.min(drag.at.x, m.x),
        top: Math.min(drag.at.y, m.y),
        width: Math.abs(drag.at.x - m.x),
        height: Math.abs(drag.at.y - m.y),
      });
      marquee.style.display = 'block';
    } else if (drag.mode === 'move') {
      drag.el.style.translate = drag.base.x + dx + 'px ' + (drag.base.y + dy) + 'px';
      draw();
    } else if (drag.mode === 'pan') {
      scrollBy(drag.scroller, drag.lx - m.cx, drag.ly - m.cy, 1 / state.scale);
      drag.lx = m.cx;
      drag.ly = m.cy;
    }
  }
  function onUp(m) {
    if (!drag) return;
    if (drag.up) return drag.up(m);
    var g = drag;
    drag = null;
    if (g.mode === 'marquee') {
      marquee.style.display = 'none';
      var grp = enclosed({
        l: Math.min(g.at.x, m.x),
        t: Math.min(g.at.y, m.y),
        r: Math.max(g.at.x, m.x),
        b: Math.max(g.at.y, m.y),
      });
      sel = grp || g.el || null;
      selGroup = !!grp;
    } else if (g.mode === 'move') {
      record({
        kind: 'move',
        target: target(g.el),
        dx: Math.round(g.base.x + (m.cx - g.x0) / state.scale),
        dy: Math.round(g.base.y + (m.cy - g.y0) / state.scale),
      });
    } else if (g.mode === 'press' || g.mode === 'press-sel') {
      if (doubleTap(g.el)) return openAt(g.el, m);
      sel = g.el || null;
      selGroup = false;
      if (m.pointerType === 'touch') passSecondTap(g.el, m);
    }
    draw();
  }
  function onCancel(m) {
    if (drag && drag.cancel) return drag.cancel(m);
    drag = null;
    marquee.style.display = 'none';
    draw();
  }
  function doubleTap(node) {
    var now = Date.now();
    if (node && lastTap && lastTap.el === node && now - lastTap.t < 380) {
      lastTap = null;
      return true;
    }
    lastTap = { el: node, t: now };
    return false;
  }
  // A phone raises its keyboard only for a focus made while this window is handling a tap of
  // its own, and taps normally land on the page's layer, outside this origin. So after a tap on
  // text the page is asked to stand aside for as long as a double-tap lasts: the second tap
  // lands here and edits.
  var passing = null;
  function passSecondTap(node, pt) {
    var text = node && (ownsText(node) ? node : hit(pt));
    if (!text || !ownsText(text)) return;
    passing = { el: node, timer: setTimeout(stopPassing, 380) };
    say('pass', { on: true });
  }
  function stopPassing() {
    if (!passing) return;
    clearTimeout(passing.timer);
    passing = null;
    say('pass', { on: false });
  }
  function secondTap(pt) {
    var first = passing.el;
    var mark = markAt(pt);
    stopPassing();
    lastTap = null;
    if (mark && mark.closest('.del')) return deleteSelected();
    // A handle of the selection belongs to the marks, which answer as their host.
    var target = hit(pt);
    if ((mark && mark.closest('.handle')) || (target && first.contains(target)))
      return openAt(first, pt);
    sel = pick(pt);
    selGroup = false;
    draw();
  }
  // The design's own scripts hear nothing of a tap that was meant for the editor.
  [
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'touchstart',
    'touchend',
    'click',
    'dblclick',
  ].forEach(function (type) {
    addEventListener(
      type,
      function (e) {
        if (!passing || !e.isTrusted) return;
        e.stopImmediatePropagation();
        if (type !== 'click') return;
        e.preventDefault();
        secondTap({ x: e.clientX, y: e.clientY });
      },
      true,
    );
  });
  // The smallest element containing everything that sits whole inside the box;
  // never the page itself.
  function enclosed(box) {
    var whole = [];
    Array.prototype.forEach.call(d.body.querySelectorAll('*'), function (n) {
      var r = n.getBoundingClientRect();
      if (
        r.width < 1 ||
        r.height < 1 ||
        r.left < box.l ||
        r.top < box.t ||
        r.right > box.r ||
        r.bottom > box.b
      )
        return;
      if (getComputedStyle(n).display === 'none') return;
      whole.push(n);
    });
    if (!whole.length) return null;
    var top = whole.filter(function (n) {
      return !whole.some(function (o) {
        return o !== n && o.contains(n);
      });
    });
    var common = top[0];
    while (
      common &&
      common !== d.body &&
      !top.every(function (n) {
        return common.contains(n);
      })
    )
      common = common.parentElement;
    return common && common !== d.body ? common : null;
  }

  // ---------- draw ----------
  var PEN = { color: '#e5484d', width: 3 };
  /** The outline of a shape dragged from a to b, as the polyline a stroke is. Shift keeps it square, round or at 45°. */
  function outline(shape, a, b, constrain) {
    var dx = b.x - a.x,
      dy = b.y - a.y;
    if (constrain) {
      if (shape === 'line' || shape === 'arrow') {
        var ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4),
          len = Math.hypot(dx, dy);
        dx = Math.cos(ang) * len;
        dy = Math.sin(ang) * len;
      } else {
        var m = Math.max(Math.abs(dx), Math.abs(dy));
        dx = Math.sign(dx || 1) * m;
        dy = Math.sign(dy || 1) * m;
      }
    }
    var x2 = a.x + dx,
      y2 = a.y + dy,
      pts;
    if (shape === 'rectangle')
      pts = [
        [a.x, a.y],
        [x2, a.y],
        [x2, y2],
        [a.x, y2],
        [a.x, a.y],
      ];
    else if (shape === 'ellipse') {
      var cx = a.x + dx / 2,
        cy = a.y + dy / 2;
      pts = [];
      for (var i = 0; i <= 48; i++)
        pts.push([
          cx + (Math.cos((i / 48) * 2 * Math.PI) * dx) / 2,
          cy + (Math.sin((i / 48) * 2 * Math.PI) * dy) / 2,
        ]);
    } else if (shape === 'line')
      pts = [
        [a.x, a.y],
        [x2, y2],
      ];
    else {
      var th = Math.atan2(dy, dx),
        h = Math.min(18, Math.hypot(dx, dy) / 2);
      pts = [
        [a.x, a.y],
        [x2, y2],
        [x2 - h * Math.cos(th - 0.5), y2 - h * Math.sin(th - 0.5)],
        [x2, y2],
        [x2 - h * Math.cos(th + 0.5), y2 - h * Math.sin(th + 0.5)],
      ];
    }
    return pts.map(function (p) {
      return [Math.round(p[0]), Math.round(p[1])];
    });
  }
  function startStroke(m, shape) {
    var pts = [[Math.round(m.x), Math.round(m.y)]];
    var origin = { x: m.x, y: m.y },
      dragged = false;
    var svg = d.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'stroke wet');
    var pl = d.createElementNS(SVGNS, 'polyline');
    pl.setAttribute('stroke', PEN.color);
    pl.setAttribute('stroke-width', PEN.width);
    svg.appendChild(pl);
    strokesLayer.appendChild(svg);
    var paint = function () {
      pl.setAttribute(
        'points',
        pts
          .map(function (p) {
            return p.join(',');
          })
          .join(' '),
      );
    };
    paint();
    var move = function (q) {
      var last = pts[pts.length - 1];
      if (shape) {
        if (Math.hypot(q.x - origin.x, q.y - origin.y) >= 6) dragged = true;
        if (dragged) {
          pts = outline(shape, origin, q, q.shift);
          paint();
        }
        return;
      }
      if (Math.abs(q.x - last[0]) + Math.abs(q.y - last[1]) < 2 || pts.length >= 1500) return;
      pts.push([Math.round(q.x), Math.round(q.y)]);
      paint();
    };
    var up = function () {
      drag = null;
      if (pts.length < 2 || (shape && !dragged)) {
        svg.remove();
        return;
      }
      // Anchor to what the stroke is around, so it scrolls with it.
      var xs = pts.map(function (p) {
          return p[0];
        }),
        ys = pts.map(function (p) {
          return p[1];
        });
      var mid = {
        x: (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2,
        y: (Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2,
      };
      var anchor = hit(mid) || d.body,
        ar = anchor.getBoundingClientRect();
      var over = [],
        seen = [];
      for (var i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 40))) {
        var n = hit({ x: pts[i][0], y: pts[i][1] });
        if (n && seen.indexOf(n) < 0 && over.length < 8) {
          seen.push(n);
          over.push(labelFor(n));
        }
      }
      var points = pts.map(function (p) {
        return [Math.round(p[0] - ar.left), Math.round(p[1] - ar.top)];
      });
      wet.push({ key: JSON.stringify(points), svg: svg });
      var change = {
        kind: 'draw',
        target: target(anchor),
        color: PEN.color,
        width: PEN.width,
        over: over,
        points: points,
      };
      if (shape) change.shape = shape;
      record(change);
    };
    drag = { stroke: true, move: move, up: up, cancel: up };
  }

  // ---------- resize ----------
  // The page's own max/min limits and flex sizing would override width/height, so a resize clears them.
  function setBoxSize(node, w, h) {
    var st = node.style;
    st.maxWidth = st.maxHeight = 'none';
    st.minWidth = st.minHeight = '0';
    st.flex = 'none';
    st.width = w + 'px';
    st.height = h + 'px';
  }
  function startResize(m, pos) {
    if (!sel) return;
    var r = sel.getBoundingClientRect();
    var g = {
      resize: true,
      el: sel,
      x0: m.cx,
      y0: m.cy,
      w: r.width,
      h: r.height,
      fs: ownsText(sel) ? parseFloat(getComputedStyle(sel).fontSize) || 0 : 0,
    };
    var moved = false;
    g.move = function (q) {
      // A hand is never still: only a real drag is a resize, so a tap that lands on a handle isn't one.
      if (!moved && Math.abs(q.cx - g.x0) + Math.abs(q.cy - g.y0) <= 6) return;
      moved = true;
      var sx = pos === 'ne' || pos === 'se' ? 1 : -1,
        sy = pos === 'sw' || pos === 'se' ? 1 : -1;
      g.nw = Math.max(4, g.w + ((q.cx - g.x0) / state.scale) * sx);
      g.nh = Math.max(4, g.h + ((q.cy - g.y0) / state.scale) * sy);
      setBoxSize(g.el, Math.round(g.nw), Math.round(g.nh));
      // Text scales with its box.
      if (g.fs) {
        g.nfs = Math.max(1, Math.round(g.fs * Math.sqrt((g.nw / g.w) * (g.nh / g.h)) * 10) / 10);
        g.el.style.fontSize = g.nfs + 'px';
      }
      draw();
    };
    g.up = function () {
      drag = null;
      if (!moved) {
        // A tap on a handle (small elements are mostly handle) still counts toward a double-tap to edit.
        if (doubleTap(g.el)) return openAt(g.el, null);
      } else {
        var change = {
          kind: 'resize',
          target: target(g.el),
          fromWidth: Math.round(g.w),
          fromHeight: Math.round(g.h),
          width: Math.round(g.nw),
          height: Math.round(g.nh),
        };
        if (g.nfs) change.fontSize = g.nfs;
        record(change);
      }
      draw();
    };
    drag = g;
  }

  // ---------- pins ----------
  function startNoteDrag(m, mark) {
    var n = mark.closest('.note');
    var id = n.dataset.id;
    var c = state.changes.filter(function (x) {
      return x.id === id;
    })[0];
    if (!c) return;
    if (mark.closest('.x')) {
      drag = {
        up: tapOn('.x', function () {
          say('note-remove', { id: id });
        }),
      };
      return;
    }
    var l0 = parseFloat(n.style.left),
      t0 = parseFloat(n.style.top),
      moved = false;
    var shift = function (q) {
      return { x: (q.cx - m.cx) / state.scale, y: (q.cy - m.cy) / state.scale };
    };
    drag = {
      note: n,
      move: function (q) {
        if (Math.abs(q.cx - m.cx) + Math.abs(q.cy - m.cy) > 4) moved = true;
        n.style.left = l0 + shift(q).x + 'px';
        n.style.top = t0 + shift(q).y + 'px';
      },
      up: function (q) {
        drag = null;
        if (c.status === 'pending') {
          if (moved)
            say('note-moved', {
              id: id,
              offset: {
                x: c.offset.x + Math.round(shift(q).x),
                y: c.offset.y + Math.round(shift(q).y),
              },
            });
          else say('note-open', { id: id, x: l0, y: t0 });
        }
        draw();
      },
    };
  }

  // ---------- text ----------
  // Double-click: edit text the element owns; on a group, step in to the
  // element under the pointer instead (and edit it if it owns text).
  function openAt(node, pt) {
    if (ownsText(node)) return editText(node);
    var inner = pt ? hit(pt) : null;
    if (inner && inner !== node && node.contains(inner)) {
      sel = inner;
      if (ownsText(inner)) return editText(inner);
    } else sel = node;
    draw();
  }
  function editText(node) {
    sel = node;
    editing = { el: node, before: node.textContent };
    node.setAttribute('contenteditable', 'plaintext-only');
    if (node.contentEditable !== 'plaintext-only') node.setAttribute('contenteditable', 'true');
    node.focus();
    var range = d.createRange();
    range.selectNodeContents(node);
    var s = getSelection();
    s.removeAllRanges();
    s.addRange(range);
    node.addEventListener('blur', commitText, { once: true });
    say('editing', { on: true });
    draw();
  }
  function commitText(cancel) {
    if (!editing) return;
    var ed = editing;
    editing = null;
    ed.el.removeAttribute('contenteditable');
    if (cancel === true) ed.el.textContent = ed.before;
    var after = ed.el.textContent;
    if (after !== ed.before)
      record({ kind: 'text', target: target(ed.el), before: ed.before, after: after });
    say('editing', { on: false });
    draw();
  }

  // ---------- what the page asks for by name ----------
  var nudgeTimer = null;
  var COMMANDS = {
    delete: deleteSelected,
    duplicate: function () {
      if (sel) record({ kind: 'duplicate', target: target(sel) });
    },
    // The copy a duplicate made, once the page has sent it back to be replayed.
    'select-copy': function (m) {
      var copy = d.querySelector('[data-pad-dup="' + CSS.escape(m.id) + '"]');
      if (copy) sel = copy;
    },
    nudge: function (m) {
      if (!sel) return;
      var base = currentTranslate(sel);
      var dx = base.x + (m.key === 'arrowleft' ? -m.step : m.key === 'arrowright' ? m.step : 0);
      var dy = base.y + (m.key === 'arrowup' ? -m.step : m.key === 'arrowdown' ? m.step : 0);
      sel.style.translate = dx + 'px ' + dy + 'px';
      // A run of key presses is one move, saved when the keys go quiet.
      var node = sel;
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(function () {
        record({ kind: 'move', target: target(node), dx: Math.round(dx), dy: Math.round(dy) });
      }, 350);
    },
    select: function (m) {
      if (!sel) return;
      var n = sel;
      if (m.which === 'parent') {
        n = sel.parentElement;
        if (!n || n === d.body || n === d.documentElement) return;
      } else {
        do {
          n = m.which === 'next' ? n.nextElementSibling : n.previousElementSibling;
        } while (n && (n === host || n.getClientRects().length === 0));
        if (!n) return;
      }
      sel = n;
      var r = n.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) n.scrollIntoView({ block: 'center' });
    },
    edit: function () {
      if (sel && ownsText(sel)) editText(sel);
    },
    deselect: function () {
      sel = null;
    },
  };
  function deleteSelected() {
    if (!sel) return;
    var t = target(sel);
    sel.style.display = 'none';
    sel = null;
    record({ kind: 'delete', target: t });
  }

  // ---------- keys pressed with focus in the design ----------
  // The page decides what a key means; this half only stops the browser acting on the ones
  // the page takes (zoom, undo, duplicate, the dictate chord, screen paging).
  function forwardKey(e) {
    say('key', {
      key: e.key,
      code: e.code,
      meta: e.metaKey,
      ctrl: e.ctrlKey,
      alt: e.altKey,
      shift: e.shiftKey,
    });
  }
  function onKeyDown(e) {
    var mod = e.metaKey || e.ctrlKey,
      k = e.key.toLowerCase(),
      c = state.chord;
    if (c && mod && e.altKey === c.alt && e.shiftKey === c.shift && e.code === c.code) {
      e.preventDefault();
      return forwardKey(e);
    }
    if (editing && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      return editing.el.blur();
    }
    if (editing && e.key === 'Escape') {
      e.preventDefault();
      var n = editing.el;
      commitText(true);
      return n.blur();
    }
    var zoom = mod && !e.altKey && ['=', '+', '-', '0'].indexOf(k) >= 0;
    var typing =
      editing || /^(TEXTAREA|INPUT|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if (typing && !zoom) return;
    if (
      zoom ||
      (mod && !e.altKey && ['z', 'y', 'd'].indexOf(k) >= 0) ||
      k === 'pageup' ||
      k === 'pagedown'
    )
      e.preventDefault();
    forwardKey(e);
  }

  // ---------- pinch and Ctrl/Cmd-wheel made inside the design (View mode) ----------
  function touchPair(e) {
    var a = e.touches[0],
      b = e.touches[1];
    return {
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
      d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
    };
  }
  function bindGestures() {
    var pinching = false;
    d.addEventListener(
      'touchstart',
      function (e) {
        if (e.touches.length !== 2) return;
        pinching = true;
        say('gesture', Object.assign({ kind: 'pinch-start' }, touchPair(e)));
      },
      { passive: true },
    );
    d.addEventListener(
      'touchmove',
      function (e) {
        if (!pinching || e.touches.length !== 2) return;
        e.preventDefault();
        say('gesture', Object.assign({ kind: 'pinch-move' }, touchPair(e)));
      },
      { passive: false },
    );
    var end = function (e) {
      if (e.touches.length < 2) pinching = false;
    };
    d.addEventListener('touchend', end, { passive: true });
    d.addEventListener('touchcancel', end, { passive: true });
    d.addEventListener(
      'wheel',
      function (e) {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        say('gesture', { kind: 'wheel', x: e.clientX, y: e.clientY, d: e.deltaY });
      },
      { passive: false },
    );
  }

  // ---------- links ----------
  // A link or a form in a screen leaves the Pad: followed, it would replace the screen inside
  // the frame. So a tap on one is cancelled here and the page is asked to open the address in
  // a new window. Moving within the screen (#fragment) is left alone. The sandbox never
  // submits a form (no submit event either), so a form is read from the tap on its button.
  // An opaque origin gets no navigate events, so a script that sets location cannot be
  // stopped from in here: the page's frame-src policy refuses that one (see frame-link.js).
  function formUrl(form) {
    var url = new URL(form.action);
    if (form.method !== 'get') return url.href;
    // As a browser submits it: the fields replace the action's own query, even when there are none.
    url.search = url.hash = '';
    return url.href + '?' + new URLSearchParams(new FormData(form));
  }
  function openOutside(url) {
    say('open', { url: String(url).slice(0, 4000) });
  }
  function keepInFrame() {
    // The frame may open no window itself.
    window.open = function (url) {
      openOutside(new URL(url || 'about:blank', d.baseURI));
      return null;
    };
    addEventListener('click', function (e) {
      if (e.defaultPrevented || !e.target.closest) return;
      var a = e.target.closest('a[href], area[href]');
      var submit = e.target.closest('button, input');
      var url = null;
      if (a && a.protocol !== 'javascript:' && !a.hasAttribute('download')) {
        var here = location.origin + location.pathname + location.search;
        if (!(a.hash && a.origin + a.pathname + a.search === here)) url = a.href;
      } else if (submit && submit.form && (submit.type === 'submit' || submit.type === 'image'))
        url = formUrl(submit.form);
      if (url === null) return;
      e.preventDefault();
      openOutside(url);
    });
  }

  // ---------- the document ----------
  // Designs that clip what a person needs to reach are let scroll: a wide table inside a card
  // that clips (overflow:hidden) would leave its right-hand columns unreachable, and a body that
  // clips (a full-screen layout) would leave a taller screen with no way to read it.
  function unclip() {
    var root = d.documentElement;
    if (!d.body) return;
    var clipped = function (v) {
      return v === 'hidden' || v === 'clip';
    };
    Array.prototype.forEach.call(d.querySelectorAll('table'), function (t) {
      for (var n = t.parentElement; n && n !== d.body && n !== root; n = n.parentElement) {
        if (clipped(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth + 1)
          n.style.overflowX = 'auto';
      }
    });
    var body = clipped(getComputedStyle(d.body).overflowY);
    if (
      (body || clipped(getComputedStyle(root).overflowY)) &&
      root.scrollHeight > root.clientHeight + 1
    ) {
      root.style.overflowY = 'auto';
      if (body) d.body.style.overflowY = 'visible';
    }
  }
  var saidMetrics = '';
  function sayMetrics() {
    var root = d.documentElement;
    var m = {
      scrollbar: Math.max(0, innerWidth - root.clientWidth),
      pageScrolls: root.scrollHeight > root.clientHeight + 1,
    };
    var key = JSON.stringify(m);
    if (key === saidMetrics) return;
    saidMetrics = key;
    say('metrics', m);
  }
  function sayLocation() {
    say('location', { path: location.pathname, hash: location.hash.replace(/^#/, '') });
  }
  function apply() {
    layer.className = 'layer' + (state.tool === 'interact' ? ' interact' : '');
    if (state.tool !== 'select') hoverEl = null;
    if (state.tool === 'interact') sel = null;
    applyPreviews();
    draw();
  }
  function restoreScroll() {
    if (!loaded || !restore) return;
    restore.forEach(function (s) {
      var n = s.sel ? find(s.sel) : d.scrollingElement;
      if (n) n.scrollTop = s.top;
    });
    restore = null;
    draw();
  }
  // The marks go on as soon as there is a DOM to put them on, so a reload shows its pins
  // with its first content; sizes and scroll positions wait for the load.
  function onReady() {
    ready = true;
    d.documentElement.appendChild(host);
    unclip();
    applyPreviews();
    d.addEventListener('scroll', draw, true);
    addEventListener('resize', function () {
      sayMetrics();
      draw();
    });
    // Designs that render with JS (tabs, routes) swap DOM under the marks: replay the
    // changes onto whatever they draw, and keep pins on their anchors.
    var queued = false;
    observer = new MutationObserver(function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        if (!host.isConnected) d.documentElement.appendChild(host);
        applyPreviews();
        unclip();
        sayMetrics();
        draw();
      });
    });
    observer.observe(d.documentElement, { subtree: true, childList: true, characterData: true });
    // A scrollbar appears or goes when the content's height crosses the pane's.
    new ResizeObserver(sayMetrics).observe(d.body);
    draw();
  }
  function onLoad() {
    loaded = true;
    unclip();
    sayMetrics();
    restoreScroll();
    draw();
  }

  var HANDLERS = {
    state: function (m) {
      if (editing && m.tool !== state.tool) commitText();
      if (m.restore) restore = m.restore;
      state = m;
      apply();
      restoreScroll();
    },
    pointer: function (m) {
      if (state.tool === 'interact') return;
      if (m.phase === 'down') onDown(m);
      else if (m.phase === 'move') onMove(m);
      else if (m.phase === 'up') onUp(m);
      else if (m.phase === 'cancel') onCancel(m);
      else if (!drag) {
        hoverEl = null;
        draw();
      }
    },
    wheel: function (m) {
      scrollBy(scrollerFor(hit(m)), m.dx, m.dy, 1);
    },
    cmd: function (m) {
      if (m.name === 'commit') return commitText();
      COMMANDS[m.name](m);
      draw();
    },
    locate: function (m) {
      var anchor = hit(m) || d.body,
        r = anchor.getBoundingClientRect();
      say('located', { id: m.id, target: target(anchor), left: r.left, top: r.top });
    },
    'save-scroll': function (m) {
      say('scroll', { id: m.id, positions: scrollPositions() });
    },
  };
  addEventListener('message', function (e) {
    if (e.source !== page || !e.data || typeof e.data.type !== 'string') return;
    var handle = HANDLERS[e.data.type.replace(/^padframe:/, '')];
    if (handle) handle(e.data);
  });
  d.addEventListener('keydown', onKeyDown, true);
  // A design that routes with the hash changes screen without a load.
  addEventListener('hashchange', sayLocation);
  d.addEventListener('DOMContentLoaded', onReady);
  addEventListener('load', onLoad);
  keepInFrame();
  bindGestures();
  say('hello', {});
  sayLocation();
}
