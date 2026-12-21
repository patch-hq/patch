// Pad editor. The design runs untouched in an iframe; a transparent layer
// over it owns the pointer, so editing is always on without the design knowing.
// Every change goes to the server at once and every device replays the pending
// ones, so a phone and a laptop looking at the same design see the same thing.
(function () {
  'use strict';

  // Served at /api/padx/<id>/<sig>/ — everything the editor reaches is relative to that.
  var slug = location.pathname.replace(/\/+$/, '').split('/').slice(-2)[0];
  var API = 'api';
  var FRAME_SRC = 'f/';

  var $ = function (id) {
    return document.getElementById(id);
  };
  var frame = $('frame'),
    layer = $('layer'),
    wrap = $('wrap'),
    panel = $('panel');
  var narrow = matchMedia('(max-width: 760px)');

  var state = { changes: [], batches: [], screens: [], design: null, rev: null };
  // Every change is held here first; `state` is the server's answer with it applied.
  var queue = PadQueue.create('pad.queue.' + slug, api, function () {
    refresh().catch(fail);
  });
  var screen = null; // the screen the frame is showing; null = somewhere that isn't one
  var tool = 'select';
  var sel = null; // selected element inside the frame
  var selGroup = false; // the selection was boxed in as a group of elements, not picked as one
  var hoverEl = null;
  var drag = null;
  var lastTap = null;
  var editing = null; // { el, before }
  var sig = ''; // signature of the change list this frame reflects
  var restoring = null; // scroll positions to put back after a reload
  var notesDirty = true;
  var frameReady = false; // the frame has loaded the screen we are on; until then its DOM is not the one the notes belong to

  // ---------- small helpers ----------
  function doc() {
    return frame.contentDocument;
  }
  function win() {
    return frame.contentWindow;
  }
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () {
      t.classList.remove('show');
    }, ms || 2200);
  }
  // Rejects with `status` set when the server answered, and without it when it did not.
  function api(method, path, body) {
    return fetch(API + path, {
      method: method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    }).then(function (r) {
      return r
        .json()
        .catch(function () {
          return {};
        })
        .then(function (d) {
          if (!r.ok)
            throw Object.assign(new Error(d.error || method + ' ' + path + ' → ' + r.status), {
              status: r.status,
            });
          return d;
        });
    });
  }
  function el(tag, cls, parent) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  // A screen wider than the stage is scaled down to fit (see applyWidth); pointer
  // distances are screen pixels, the design and the layer work in unscaled ones.
  var scale = 1;
  var zoom = 1,
    ZOOM_MAX = 5;
  function local(e) {
    var r = layer.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  }
  function hit(pt) {
    var d = doc();
    if (!d) return null;
    var t = d.elementFromPoint(pt.x, pt.y);
    if (!t || t === d.documentElement || t === d.body) return null;
    return t;
  }
  // What a tap selects: the thing the eye sees as one object. A bare icon or
  // label inside a bubble is part of the bubble, so climb to the nearest
  // ancestor that draws its own box (a fill or a border) rather than leave the
  // rest of it behind when it is dragged. Double-tap still steps in to the part.
  function drawsBox(n) {
    var cs = win().getComputedStyle(n);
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
    var d = doc(),
      vw = d.documentElement.clientWidth,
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
  function inFrame(node) {
    return node && doc() && doc().contains(node) && node.isConnected;
  }

  // ---------- naming elements ----------
  function selectorFor(node) {
    var d = doc(),
      parts = [];
    var esc =
      (win().CSS && win().CSS.escape) ||
      function (s) {
        return s;
      };
    while (node && node.nodeType === 1 && node !== d.documentElement) {
      if (node.id) {
        parts.unshift('#' + esc(node.id));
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
      tag + id + (text ? ' "' + (text.length > 40 ? text.slice(0, 40) + '…' : text) + '"' : '')
    );
  }
  function target(node) {
    return { selector: selectorFor(node), label: labelFor(node), context: contextFor(node) };
  }
  /**
   * Where the element sits, in the design's own words: the headings of the
   * sections it is inside, then the row or item it belongs to. A selector
   * finds it; this says what it is.
   */
  function contextFor(node) {
    var d = doc(),
      parts = [];
    var clean = function (t) {
      t = (t || '').replace(/\s+/g, ' ').trim();
      return t.length > 60 ? t.slice(0, 60) + '…' : t;
    };
    var row = node.closest && node.closest('li, tr, .row, [class*="item"], [class*="card"]');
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
  function find(selector) {
    try {
      return doc().querySelector(selector);
    } catch (e) {
      return null;
    }
  }

  // ---------- replaying shared changes onto the frame ----------
  // What's on screen: the changes not yet done that belong to the screen shown.
  function live() {
    return state.changes.filter(function (c) {
      return c.status !== 'done' && screen && c.screen === screen.id;
    });
  }
  // Replayed in the order they were made: a duplicate inserts an element, so
  // every selector recorded after it assumes the copy is already there, and
  // every one recorded before it assumes it isn't. Copies are rebuilt from
  // scratch each time for the same reason.
  var applying = false;
  function applyPreviews() {
    var d = doc();
    if (!d || !d.body || applying) return;
    applying = true;
    var selDup = sel && sel.getAttribute && sel.getAttribute('data-pad-dup');
    Array.prototype.forEach.call(
      d.querySelectorAll('[data-pad-dup], [data-pad-add]'),
      function (x) {
        x.remove();
      },
    );
    live().forEach(function (c) {
      if (c.kind === 'note' || c.kind === 'draw') return;
      var n = find(c.target.selector);
      if (!n) return;
      if (c.kind === 'add') {
        var t = d.createElement('div');
        t.setAttribute('data-pad-add', c.id);
        t.textContent = c.text;
        n.appendChild(t);
        return;
      }
      if (c.kind === 'duplicate') {
        var copy = n.cloneNode(true);
        copy.removeAttribute('id');
        copy.setAttribute('data-pad-dup', c.id);
        n.after(copy);
        return;
      }
      if (c.kind === 'move') {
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
    applying = false;
  }
  function changeSig(list) {
    return list
      .filter(function (c) {
        return c.status !== 'done';
      })
      .map(function (c) {
        return c.id + ':' + (c.updatedAt || c.createdAt) + ':' + c.status;
      })
      .join('|');
  }

  // ---------- frame lifecycle ----------
  function saveScroll() {
    var d = doc();
    if (!d) return null;
    var out = [{ sel: null, top: d.scrollingElement ? d.scrollingElement.scrollTop : 0 }];
    var all = d.querySelectorAll('body *');
    for (var i = 0; i < all.length && i < 4000; i++) {
      if (all[i].scrollTop > 0) out.push({ sel: selectorFor(all[i]), top: all[i].scrollTop });
    }
    return out;
  }
  function screenUrl(s) {
    var parts = s.path.split('#');
    return (
      FRAME_SRC + parts[0] + '?r=' + Date.now() + (parts[1] !== undefined ? '#' + parts[1] : '')
    );
  }
  // The frame only ever goes where the editor sends it (a screen, a reload). Anything
  // else that tries to move it is the design's own link, form or script: see openOutside.
  var editorNav = false;
  function goFrame(url) {
    editorNav = true;
    frame.src = url;
  }
  function reloadFrame() {
    restoring = saveScroll();
    frameReady = false;
    sel = null;
    hoverEl = null;
    if (screen) goFrame(screenUrl(screen));
    else win().location.reload();
  }

  // ---------- screens ----------
  function screenKey() {
    return 'pad.screen.' + slug;
  }
  /** Which listed screen the frame is on, from its own address. */
  function matchScreen() {
    var loc = win().location;
    var base = new URL(FRAME_SRC, location.href).pathname;
    var file = decodeURIComponent(loc.pathname.slice(base.length)) || 'index.html';
    var hash = loc.hash.replace(/^#/, '');
    return (
      state.screens.filter(function (s) {
        var p = s.path.split('#');
        return (p[0] || 'index.html') === file && (p[1] || '') === hash;
      })[0] || null
    );
  }
  function syncScreen() {
    var found = matchScreen();
    if (found !== screen) {
      if (editing) commitText();
      screen = found;
      sel = null;
      hoverEl = null;
      if (screen) {
        try {
          localStorage.setItem(screenKey(), screen.id);
        } catch (e) {
          /* ignore */
        }
      }
      applyPreviews();
    }
    renderScreens();
    draw();
  }
  function setScreen(s) {
    closeScreenSheet();
    if (s === screen) return;
    screen = s;
    sel = null;
    hoverEl = null;
    frameReady = false;
    notesLayer.style.visibility = 'hidden';
    try {
      localStorage.setItem(screenKey(), s.id);
    } catch (e) {
      /* ignore */
    }
    renderScreens();
    draw();
    goFrame(screenUrl(s));
  }
  function pendingOn(s) {
    return state.changes.filter(function (c) {
      return c.status === 'pending' && c.screen === s.id;
    }).length;
  }
  // Screens added since the user last opened the Pad carry a dot until they visit them.
  function seenIds() {
    try {
      var raw = localStorage.getItem('pad.seen.' + slug);
      return raw === null ? null : JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }
  function markSeen(ids) {
    var seen = seenIds() || [];
    ids.forEach(function (i) {
      if (seen.indexOf(i) < 0) seen.push(i);
    });
    try {
      localStorage.setItem('pad.seen.' + slug, JSON.stringify(seen));
    } catch (e) {
      /* ignore */
    }
  }
  // A screen lays out at a set width and is never reflowed narrower: a Phone is
  // 390 wide (or the real phone's own width), a Desktop screen is the width it
  // declares (a capture keeps the width it was photographed at) or at least 1024,
  // taking any extra room. A stage narrower than that shrinks the whole screen to
  // fit, as a picture viewer would; pinching zooms in.
  var PHONE_WIDTH = 390,
    DESKTOP_WIDTH = 1024,
    device = 'desktop',
    zoomScreen = null;
  function layoutWidth(avail) {
    if (device === 'phone') return narrow.matches ? avail : PHONE_WIDTH;
    return (screen && screen.width) || Math.max(DESKTOP_WIDTH, avail);
  }
  function applyWidth() {
    var stg = $('stage'),
      avail = stg.clientWidth;
    if (screen && screen.id !== zoomScreen) {
      zoom = 1;
      zoomScreen = screen.id;
    }
    var w = layoutWidth(avail);
    var fit = avail > 0 ? Math.min(1, avail / w) : 1;
    scale = fit * zoom;
    ['height', 'margin', 'marginRight', 'transform', 'transformOrigin'].forEach(function (k) {
      wrap.style[k] = '';
    });
    wrap.style.width = w + 'px';
    if (scale !== 1) {
      var h = fit < 1 ? stg.clientHeight / fit : wrap.offsetHeight;
      wrap.style.height = h + 'px';
      wrap.style.margin = '0';
      wrap.style.transformOrigin = '0 0';
      wrap.style.transform = 'scale(' + scale + ')';
      wrap.style.marginRight = -(w - w * scale) + 'px';
    }
    stg.classList.toggle('zoomed', zoom > 1);
    wrap.dataset.scale = String(scale);
  }
  // Zoom multiplies the fit scale (1 = fit). Pinch, Ctrl/Cmd-wheel and Ctrl/Cmd +, -, 0
  // all land here; the point under the fingers stays put.
  // A pinch passes the content point (ax, ay, unscaled) it grabbed, so the same call
  // zooms and pans: that point follows the fingers' centre exactly.
  function setZoom(z, cx, cy, ax, ay) {
    z = Math.min(ZOOM_MAX, Math.max(1, z));
    var pan = ax !== undefined;
    if (z === zoom && !pan) return;
    var stg = $('stage'),
      r = stg.getBoundingClientRect(),
      before = scale;
    if (cx === undefined) {
      cx = r.left + r.width / 2;
      cy = r.top + r.height / 2;
    }
    var px = pan ? ax : (stg.scrollLeft + cx - r.left) / before,
      py = pan ? ay : (stg.scrollTop + cy - r.top) / before;
    var changed = z !== zoom;
    zoom = z;
    if (changed) {
      applyWidth();
      fitLayer();
      draw();
    }
    stg.scrollLeft = px * scale - (cx - r.left);
    stg.scrollTop = py * scale - (cy - r.top);
    if (changed) toast(Math.round(zoom * 100) + '%', 700);
  }
  // The layer sits over the iframe, so it would swallow the design's own
  // scrollbar: leave that strip uncovered so it can be grabbed and dragged.
  function fitLayer() {
    var d = doc(),
      bar = 0;
    if (d && d.documentElement)
      bar = Math.max(0, frame.clientWidth - d.documentElement.clientWidth);
    layer.style.right = bar * scale + 'px';
  }
  window.addEventListener('resize', function () {
    applyWidth();
    fitLayer();
    draw();
  });
  function renderScreens() {
    applyWidth();
    var seen = seenIds();
    if (seen === null && state.screens.length) {
      markSeen(
        state.screens.map(function (x) {
          return x.id;
        }),
      );
      seen = seenIds();
    }
    if (screen) {
      markSeen([screen.id]);
      seen = seenIds();
    }
    var nav = $('screens');
    nav.hidden = false;
    $('screenBar').hidden = false;
    // The poll lands here every 1.5s. Rebuilding the buttons under a press
    // makes mousedown and mouseup hit different elements, so the click is lost.
    var sig3 = JSON.stringify([
      state.screens.map(function (x) {
        return [x.id, x.name, pendingOn(x), seen && seen.indexOf(x.id) < 0];
      }),
      screen && screen.id,
    ]);
    if (sig3 !== screensSig) {
      screensSig = sig3;
      buildScreenList(nav, seen);
    }
    var i = state.screens.indexOf(screen);
    $('screenName').textContent = screen ? screen.name : 'Not one of the screens';
    $('prevScreen').disabled = i <= 0;
    $('nextScreen').disabled = i < 0 || i >= state.screens.length - 1;
  }
  var screensSig = null;
  function buildScreenList(nav, seen) {
    nav.textContent = '';
    el('h2', '', nav).textContent = 'Screens';
    state.screens.forEach(function (s) {
      var b = el('button', s === screen ? 'on' : '', nav);
      b.dataset.screen = s.id;
      el('span', '', b).textContent = s.name;
      var n = pendingOn(s);
      if (n) el('b', '', b).textContent = n;
      else if (seen && seen.indexOf(s.id) < 0) el('i', 'new-dot', b).title = 'New screen';
      b.addEventListener('click', function () {
        // The list outlives refreshes, which replace the screen objects: resolve by id.
        var cur = state.screens.filter(function (x) {
          return x.id === s.id;
        })[0];
        if (cur) setScreen(cur);
      });
    });
    var add = el('button', 'add-screen', nav);
    add.id = 'addScreen';
    add.textContent = '+';
    add.setAttribute('aria-label', 'Add screen');
    add.addEventListener('click', addScreen);
  }
  function addScreen() {
    closeScreenSheet();
    api('POST', '/screens').then(function (d) {
      return refresh(false).then(function () {
        var made = state.screens.filter(function (x) {
          return x.id === d.screen.id;
        })[0];
        if (made) setScreen(made);
      });
    }, fail);
  }
  $('addScreenBar').addEventListener('click', addScreen);
  function closeScreenSheet() {
    $('screens').classList.remove('open');
  }
  $('screenName').addEventListener('click', function () {
    $('screens').classList.toggle('open');
  });
  (function () {
    var nav = $('screens');
    var grip = $('screensGrip');
    var MIN = 120;
    var KEY = 'pad.screensWidth';
    function clamp(w) {
      return Math.max(MIN, Math.min(w, Math.floor(window.innerWidth / 2)));
    }
    function apply(w) {
      nav.style.width = clamp(w) + 'px';
    }
    var saved = parseInt(localStorage.getItem(KEY), 10);
    if (saved) apply(saved);
    grip.addEventListener('pointerdown', function (e) {
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('drag');
      var left = nav.getBoundingClientRect().left;
      function move(ev) {
        apply(ev.clientX - left);
      }
      function up() {
        grip.classList.remove('drag');
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        localStorage.setItem(KEY, String(parseInt(nav.style.width, 10)));
      }
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
      e.preventDefault();
    });
    grip.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var w = nav.getBoundingClientRect().width + (e.key === 'ArrowRight' ? 16 : -16);
      apply(w);
      localStorage.setItem(KEY, String(parseInt(nav.style.width, 10)));
      e.preventDefault();
    });
  })();
  $('prevScreen').addEventListener('click', function () {
    var i = state.screens.indexOf(screen);
    if (i > 0) setScreen(state.screens[i - 1]);
  });
  $('nextScreen').addEventListener('click', function () {
    var i = state.screens.indexOf(screen);
    if (i >= 0 && i < state.screens.length - 1) setScreen(state.screens[i + 1]);
  });
  var observer = null;
  // A wide table inside a card that clips (overflow:hidden) leaves its right-hand
  // columns unreachable by touch: let that card scroll sideways instead.
  function unclipTables() {
    var d = doc();
    if (!d || !d.body) return;
    var w = win();
    Array.prototype.forEach.call(d.querySelectorAll('table'), function (t) {
      for (
        var n = t.parentElement;
        n && n !== d.body && n !== d.documentElement;
        n = n.parentElement
      ) {
        var ox = w.getComputedStyle(n).overflowX;
        if ((ox === 'hidden' || ox === 'clip') && n.scrollWidth > n.clientWidth + 1)
          n.style.overflowX = 'auto';
      }
    });
  }
  // A design that sets overflow:hidden on its body (a full-screen layout) leaves a taller
  // screen with no way to scroll: the wheel and a touch drag are both ignored. Hand the
  // scrolling to the page itself so the whole screen can be read.
  function unclipPage() {
    var d = doc(),
      w = win(),
      root = d.documentElement;
    if (!d.body) return;
    var clipped = function (n) {
      var cs = w.getComputedStyle(n).overflowY;
      return cs === 'hidden' || cs === 'clip';
    };
    if ((clipped(root) || clipped(d.body)) && root.scrollHeight > root.clientHeight + 1) {
      root.style.overflowY = 'auto';
      if (clipped(d.body)) d.body.style.overflowY = 'visible';
    }
  }
  // Every link in a screen leaves the Pad. The design's own navigation (a click, a form
  // submit, a script setting location) would replace the screen inside the frame and
  // break the editor until a reload, so it is cancelled and the address opens in a new
  // window instead: a new tab on the web, the system browser on desktop and Android.
  // Moving within the page (#fragment) and reloads are left alone.
  function openOutside(url) {
    var u;
    try {
      u = new URL(url);
    } catch (e) {
      toast('Blocked a link that is not an address: ' + url, 4000);
      return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      toast('Links to ' + u.protocol + ' addresses cannot be opened from a Pad', 4000);
      return;
    }
    if (!navigator.userActivation.isActive) {
      toast('A screen tried to open ' + u.href + ' without being tapped, so it was blocked', 5000);
      return;
    }
    var a = document.createElement('a');
    a.href = u.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
  }
  function keepInFrame() {
    var nav = win().navigation;
    if (!nav) {
      toast('This browser cannot keep links inside a Pad from replacing the screen', 8000);
      return;
    }
    nav.addEventListener('navigate', function (e) {
      if (editorNav || e.hashChange || e.navigationType === 'reload') return;
      if (!e.cancelable) {
        toast('A link in this screen could not be stopped from replacing it', 6000);
        return;
      }
      e.preventDefault();
      openOutside(e.destination.url);
    });
  }
  frame.addEventListener('load', function () {
    var d = doc();
    frameReady = true;
    editorNav = false;
    notesLayer.style.visibility = '';
    keepInFrame();
    unclipPage();
    unclipTables();
    fitLayer();
    applyPreviews();
    if (restoring) {
      var r = restoring;
      restoring = null;
      setTimeout(function () {
        r.forEach(function (s) {
          if (!s.sel) {
            if (d.scrollingElement) d.scrollingElement.scrollTop = s.top;
            return;
          }
          var n = find(s.sel);
          if (n) n.scrollTop = s.top;
        });
        draw();
      }, 60);
    }
    d.addEventListener('scroll', draw, true);
    win().addEventListener('resize', draw);
    // Designs that render with JS (tabs, routes) swap DOM under us: replay the
    // previews onto whatever they draw, and keep notes pinned to their anchors.
    if (observer) observer.disconnect();
    var queued = false;
    observer = new (win().MutationObserver)(function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        applyPreviews();
        notesDirty = true;
        unclipTables();
        fitLayer();
        draw();
      });
    });
    observer.observe(d.documentElement, { subtree: true, childList: true, characterData: true });
    // A scrollbar appears or goes when the content's height crosses the pane's.
    if (win().ResizeObserver) new (win().ResizeObserver)(fitLayer).observe(d.body);
    d.addEventListener('keydown', onKey, true);
    // A design that routes with the hash changes screen without a load.
    win().addEventListener('hashchange', syncScreen);
    notesDirty = true;
    syncScreen();
  });

  // ---------- drawing the layer ----------
  var hoverBox = el('div', 'hover', layer),
    selBox = el('div', 'sel', layer),
    selLabel = el('div', 'sel-label', layer);
  var handles = ['nw', 'ne', 'sw', 'se'].map(function (pos) {
    var h = el('div', 'handle', layer);
    h.dataset.pos = pos;
    h.addEventListener('pointerdown', function (e) {
      startResize(e, pos);
    });
    return h;
  });
  var delBtn = el('button', 'del', layer);
  delBtn.textContent = '✕';
  delBtn.title = 'Delete (Del)';
  delBtn.addEventListener('pointerdown', function (e) {
    e.stopPropagation();
  });
  delBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (fresh()) return;
    deleteSelected();
  });
  // A tap that selects something makes these buttons appear, and the phone's
  // delayed click for that same tap then lands on whichever is now under the
  // finger. Ignore clicks on a button that has only just appeared.
  var shownFor = null,
    shownAt = 0,
    lastPointer = 'mouse';
  function fresh() {
    return lastPointer !== 'mouse' && Date.now() - shownAt < 450;
  }
  var marquee = el('div', 'marquee', layer);
  var strokesLayer = el('div', 'strokes', layer);
  var notesLayer = el('div', 'notes', layer);

  function place(box, r) {
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }
  function draw() {
    var showSel = tool === 'select' && sel && inFrame(sel) && !editing;
    if (sel && !inFrame(sel)) sel = null;
    hoverBox.style.display =
      tool === 'select' && hoverEl && hoverEl !== sel && inFrame(hoverEl) && !drag
        ? 'block'
        : 'none';
    if (hoverBox.style.display === 'block') place(hoverBox, hoverEl.getBoundingClientRect());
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
      // Actions sit just outside the selection, never over it, so they are
      // not under the finger that made the selection.
      var gap = delBtn.offsetWidth / 2 + 6;
      var actionsY = r.top - gap >= gap ? r.top - gap : r.bottom + gap;
      delBtn.style.left = r.right - gap + 6 + 'px';
      delBtn.style.top = actionsY + 'px';
      if (shownFor !== sel) {
        shownFor = sel;
        shownAt = Date.now();
      }
    } else {
      shownFor = null;
    }
    drawNotes();
  }

  var noteEls = {};
  function drawNotes() {
    // Mid-load the frame holds the previous document: positional selectors
    // would miss (notes vanish) or match the wrong screen (notes jump).
    if (!frameReady) return;
    var notes = live().filter(function (c) {
      return c.kind === 'note';
    });
    var keep = {},
      lostRow = 0;
    notes.forEach(function (c) {
      keep[c.id] = true;
      var n = noteEls[c.id];
      if (!n) {
        n = noteEls[c.id] = el('div', 'note', notesLayer);
        n.dataset.id = c.id;
        var body = el('span', 'body', n);
        var x = el('button', 'x', n);
        x.textContent = '✕';
        x.title = 'Remove note';
        x.addEventListener('pointerdown', function (e) {
          e.stopPropagation();
        });
        x.addEventListener('click', function (e) {
          e.stopPropagation();
          removeChange(c.id);
        });
        n.addEventListener('pointerdown', function (e) {
          startNoteDrag(e, n);
        });
      }
      n.classList.toggle('sent', c.status === 'sent');
      n.querySelector('.x').style.display = c.status === 'pending' ? '' : 'none';
      var b = n.querySelector('.body');
      if (b.textContent !== c.text && !n.querySelector('textarea')) b.textContent = c.text;
      var anchor = find(c.target.selector);
      // An anchor this view can't find (the design was edited, or the note is
      // for another tab of a JS design) must not make the note vanish: show it
      // stacked at the top, marked as having lost its place.
      n.classList.toggle('lost', !anchor);
      n.title = anchor ? '' : 'The element this note was pinned to is not on this screen';
      var ar = anchor ? anchor.getBoundingClientRect() : { left: 0, top: 0 };
      if (!(drag && drag.note === n)) {
        // Keep the whole note on screen: one pinned near the right edge used to
        // shrink to a column one word wide.
        var room = layer.clientWidth - n.offsetWidth - 4;
        if (anchor) {
          n.style.left = Math.max(4, Math.min(ar.left + c.offset.x, room)) + 'px';
          n.style.top = ar.top + c.offset.y + 'px';
        } else {
          n.style.left = '4px';
          n.style.top = 4 + lostRow * 34 + 'px';
          lostRow++;
        }
      }
    });
    Object.keys(noteEls).forEach(function (id) {
      if (!keep[id]) {
        noteEls[id].remove();
        delete noteEls[id];
      }
    });
    drawStrokes();
    notesDirty = false;
  }

  var strokeEls = {};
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
    var svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'stroke');
    svg.setAttribute('width', maxX - minX + pad * 2);
    svg.setAttribute('height', maxY - minY + pad * 2);
    var pl = document.createElementNS(SVGNS, 'polyline');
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
    live()
      .filter(function (c) {
        return c.kind === 'draw';
      })
      .forEach(function (c) {
        keep[c.id] = true;
        var svg = strokeEls[c.id];
        if (!svg) {
          svg = strokeEls[c.id] = strokeSvg(c.points, c.color, c.width);
          strokesLayer.appendChild(svg);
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

  // ---------- modes and tools ----------
  // View: the design works as itself (taps navigate). Edit: Select or Note.
  var editTool = 'select';
  function setMode(m) {
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.mode === m);
    });
    $('editTools').hidden = m !== 'edit';
    try {
      localStorage.setItem('pad.mode', m);
    } catch (e) {
      /* private mode */
    }
    if (m === 'view') {
      sel = null;
      setTool('interact');
    } else setTool(editTool);
  }
  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      setMode(b.dataset.mode);
    });
  });
  function setTool(t) {
    if (editing) commitText();
    tool = t;
    if (t !== 'interact') editTool = t;
    document.querySelectorAll('[data-tool]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.tool === t);
    });
    layer.classList.toggle('interact', t === 'interact');
    layer.classList.toggle('text-tool', t === 'text' || t === 'addtext');
    layer.classList.toggle('draw-tool', t === 'draw' || SHAPE_TOOLS.indexOf(t) >= 0);
    if (t !== 'select') hoverEl = null;
    draw();
  }
  document.querySelectorAll('[data-tool]').forEach(function (b) {
    b.addEventListener('click', function () {
      setTool(b.dataset.tool);
    });
  });

  function setDevice(dv) {
    device = dv;
    wrap.classList.toggle('phone', dv === 'phone');
    applyWidth();
    document.querySelectorAll('[data-device]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.device === dv);
    });
    try {
      localStorage.setItem('pad.device.' + slug, dv);
    } catch (e) {
      /* private mode */
    }
    setTimeout(draw, 50);
  }
  document.querySelectorAll('[data-device]').forEach(function (b) {
    b.addEventListener('click', function () {
      setDevice(b.dataset.device);
    });
  });

  // ---------- pointer on the layer ----------
  function scrollerFor(node) {
    var d = doc();
    while (node && node !== d.body && node !== d.documentElement) {
      var cs = win().getComputedStyle(node);
      if (
        /(auto|scroll)/.test(cs.overflowY + cs.overflowX) &&
        (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1)
      )
        return node;
      node = node.parentElement;
    }
    return d.scrollingElement || d.documentElement;
  }
  function currentTranslate(node) {
    var m = /(-?[\d.]+)px\s+(-?[\d.]+)px/.exec(node.style.translate || '');
    if (m) return { x: +m[1], y: +m[2] };
    var one = /(-?[\d.]+)px/.exec(node.style.translate || '');
    return one ? { x: +one[1], y: 0 } : { x: 0, y: 0 };
  }

  // Two fingers on the layer pinch-zoom the screen instead of editing it.
  var touches = {},
    pinch = null;
  function pinchState() {
    var ids = Object.keys(touches),
      a = touches[ids[0]],
      b = touches[ids[1]];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }
  layer.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'touch' || tool === 'interact' || (drag && drag.stroke)) return;
    touches[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (Object.keys(touches).length === 2) {
      drag = null;
      marquee.style.display = 'none';
      draw();
      var p = pinchState(),
        stg = $('stage'),
        r = stg.getBoundingClientRect();
      pinch = {
        d0: p.d,
        z0: zoom,
        zooming: false,
        ax: (stg.scrollLeft + p.cx - r.left) / scale,
        ay: (stg.scrollTop + p.cy - r.top) / scale,
      };
    }
    if (pinch) e.stopImmediatePropagation();
  });
  layer.addEventListener('pointermove', function (e) {
    if (!touches[e.pointerId]) return;
    touches[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (!pinch) return;
    e.stopImmediatePropagation();
    var p = pinchState();
    // Two fingers sliding together pan the zoomed screen. Their spacing drifts a little
    // while they slide, so it only counts as a zoom once it clearly changes.
    var ratio = p.d / pinch.d0;
    if (Math.abs(ratio - 1) > 0.12) pinch.zooming = true;
    setZoom(pinch.zooming ? pinch.z0 * ratio : pinch.z0, p.cx, p.cy, pinch.ax, pinch.ay);
  });
  function endTouch(e) {
    if (!touches[e.pointerId]) return;
    delete touches[e.pointerId];
    if (pinch) {
      e.stopImmediatePropagation();
      if (Object.keys(touches).length < 2) pinch = null;
    }
  }
  layer.addEventListener('pointerup', endTouch);
  layer.addEventListener('pointercancel', endTouch);

  layer.addEventListener('pointerdown', function (e) {
    if (tool === 'interact' || e.button > 0) return;
    lastPointer = e.pointerType;
    if (e.target.closest('.note, .handle, .del')) return;
    if (!screen) {
      toast('This view isn’t one of the screens. Pick one from the list to edit it.', 3500);
      return;
    }
    var pt = local(e);
    if (tool === 'text') {
      e.preventDefault();
      startNote(pt);
      return;
    }
    if (tool === 'addtext') {
      e.preventDefault();
      startAddText(pt);
      return;
    }
    if (tool === 'draw') {
      e.preventDefault();
      startStroke(e, pt);
      return;
    }
    if (SHAPE_TOOLS.indexOf(tool) >= 0) {
      e.preventDefault();
      startStroke(e, pt, tool);
      return;
    }
    var t = pick(pt);
    // A box-dragged group moves as one; a single element only moves when the pointer is on it, so a neighbour never rides along.
    var onSel = sel && t && (t === sel || hit(pt) === sel || (selGroup && sel.contains(t)));
    drag = {
      mode: onSel ? 'press-sel' : 'press',
      el: onSel ? sel : t,
      x0: e.clientX,
      y0: e.clientY,
      lx: e.clientX,
      ly: e.clientY,
      id: e.pointerId,
      base: onSel ? currentTranslate(sel) : null,
      scroller: scrollerFor(t),
    };
    layer.setPointerCapture(e.pointerId);
  });
  layer.addEventListener('pointermove', function (e) {
    if (tool === 'interact' || (drag && drag.stroke)) return;
    if (!drag) {
      if (e.pointerType === 'mouse' && tool === 'select') {
        hoverEl = pick(local(e));
        draw();
      }
      return;
    }
    var dx = (e.clientX - drag.x0) / scale,
      dy = (e.clientY - drag.y0) / scale,
      far = Math.abs(dx) + Math.abs(dy);
    if (drag.mode === 'press-sel' && far > 4) drag.mode = 'move';
    if (drag.mode === 'press' && far > 6)
      drag.mode = e.pointerType === 'mouse' && tool === 'select' ? 'marquee' : 'pan';
    if (drag.mode === 'marquee') {
      var a = local({ clientX: drag.x0, clientY: drag.y0 }),
        b = local(e);
      place(marquee, {
        left: Math.min(a.x, b.x),
        top: Math.min(a.y, b.y),
        width: Math.abs(a.x - b.x),
        height: Math.abs(a.y - b.y),
      });
      marquee.style.display = 'block';
      return;
    }
    if (drag.mode === 'move') {
      drag.el.style.translate = drag.base.x + dx + 'px ' + (drag.base.y + dy) + 'px';
      draw();
    } else if (drag.mode === 'pan') {
      drag.scroller.scrollBy((drag.lx - e.clientX) / scale, (drag.ly - e.clientY) / scale);
      $('stage').scrollLeft += drag.lx - e.clientX;
      drag.lx = e.clientX;
      drag.ly = e.clientY;
    }
  });
  function endPointer(e) {
    if (!drag || drag.resize || drag.note || drag.stroke) return;
    var d = drag;
    drag = null;
    if (d.mode === 'marquee') {
      marquee.style.display = 'none';
      var a = local({ clientX: d.x0, clientY: d.y0 }),
        b = local(e);
      var grp = enclosed({
        l: Math.min(a.x, b.x),
        t: Math.min(a.y, b.y),
        r: Math.max(a.x, b.x),
        b: Math.max(a.y, b.y),
      });
      sel = grp || d.el || null;
      selGroup = !!grp;
      draw();
      return;
    }
    if (d.mode === 'move') {
      var dx = (e.clientX - d.x0) / scale,
        dy = (e.clientY - d.y0) / scale;
      post({
        kind: 'move',
        target: target(d.el),
        dx: Math.round(d.base.x + dx),
        dy: Math.round(d.base.y + dy),
      });
    } else if (d.mode === 'press' || d.mode === 'press-sel') {
      var t = d.el,
        now = Date.now();
      if (t && lastTap && lastTap.el === t && now - lastTap.t < 380) {
        lastTap = null;
        openAt(t, local(e));
        return;
      }
      lastTap = { el: t, t: now };
      sel = t || null;
      selGroup = false;
      draw();
    }
    draw();
  }
  // The smallest element containing everything that sits whole inside the box;
  // never the page itself.
  function enclosed(box) {
    var d = doc(),
      whole = [];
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
      if (win().getComputedStyle(n).display === 'none') return;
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
  layer.addEventListener('pointerup', endPointer);
  layer.addEventListener('pointercancel', function () {
    if (drag && drag.stroke) return;
    drag = null;
    marquee.style.display = 'none';
    draw();
  });
  layer.addEventListener('pointercancel', function () {
    if (drag && drag.stroke) return;
    drag = null;
    marquee.style.display = 'none';
    draw();
  });
  layer.addEventListener('pointerleave', function (e) {
    if (e.pointerType === 'mouse' && !drag) {
      hoverEl = null;
      draw();
    }
  });
  layer.addEventListener(
    'wheel',
    function (e) {
      if (tool === 'interact') return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        setZoom(zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
        return;
      }
      // Wheel deltas are screen pixels; a scaled-down screen scrolls in unscaled ones.
      var unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? layer.clientHeight : 1;
      scrollerFor(hit(local(e))).scrollBy({
        left: (e.deltaX * unit) / scale,
        top: (e.deltaY * unit) / scale,
        behavior: 'instant',
      });
    },
    { passive: false },
  );

  // ---------- draw ----------
  var PEN = { color: '#e5484d', width: 3 };
  var SHAPE_TOOLS = ['rectangle', 'ellipse', 'line', 'arrow'];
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
  function startStroke(e, pt, shape) {
    var pts = [[Math.round(pt.x), Math.round(pt.y)]];
    var origin = { x: pt.x, y: pt.y },
      dragged = false;
    var wet = document.createElementNS(SVGNS, 'svg');
    wet.setAttribute('class', 'stroke wet');
    var pl = document.createElementNS(SVGNS, 'polyline');
    pl.setAttribute('stroke', PEN.color);
    pl.setAttribute('stroke-width', PEN.width);
    wet.appendChild(pl);
    strokesLayer.appendChild(wet);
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
    layer.setPointerCapture(e.pointerId);
    drag = { stroke: true };
    var move = function (ev) {
      var q = local(ev),
        last = pts[pts.length - 1];
      if (shape) {
        if (Math.hypot(q.x - origin.x, q.y - origin.y) >= 6) dragged = true;
        if (dragged) {
          pts = outline(shape, origin, q, ev.shiftKey);
          paint();
        }
        return;
      }
      if (Math.abs(q.x - last[0]) + Math.abs(q.y - last[1]) < 2 || pts.length >= 1500) return;
      pts.push([Math.round(q.x), Math.round(q.y)]);
      paint();
    };
    var up = function () {
      layer.removeEventListener('pointermove', move);
      layer.removeEventListener('pointerup', up);
      layer.removeEventListener('pointercancel', up);
      drag = null;
      if (pts.length < 2 || (shape && !dragged)) {
        wet.remove();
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
      var anchor = hit(mid) || doc().body,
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
      post({
        kind: 'draw',
        target: target(anchor),
        color: PEN.color,
        width: PEN.width,
        over: over,
        shape: shape,
        points: pts.map(function (p) {
          return [Math.round(p[0] - ar.left), Math.round(p[1] - ar.top)];
        }),
      }).then(function () {
        wet.remove();
      });
    };
    layer.addEventListener('pointermove', move);
    layer.addEventListener('pointerup', up);
    layer.addEventListener('pointercancel', up);
  }

  // ---------- resize ----------
  // The page's own max/min limits and flex sizing would override width/height, so a resize clears them.
  function setBoxSize(el, w, h) {
    var st = el.style;
    st.maxWidth = st.maxHeight = 'none';
    st.minWidth = st.minHeight = '0';
    st.flex = 'none';
    st.width = w + 'px';
    st.height = h + 'px';
  }
  function startResize(e, pos) {
    e.preventDefault();
    e.stopPropagation();
    if (!sel) return;
    var r = sel.getBoundingClientRect();
    var fs = parseFloat(win().getComputedStyle(sel).fontSize) || 0;
    drag = {
      resize: true,
      el: sel,
      pos: pos,
      x0: e.clientX,
      y0: e.clientY,
      w: r.width,
      h: r.height,
      fs: ownsText(sel) ? fs : 0,
    };
    e.target.setPointerCapture(e.pointerId);
    var moved = false;
    var move = function (ev) {
      // A hand is never still: only a real drag is a resize, so a tap that lands on a handle isn't one.
      if (!moved && Math.abs(ev.clientX - drag.x0) + Math.abs(ev.clientY - drag.y0) <= 6) return;
      moved = true;
      var sx = pos === 'ne' || pos === 'se' ? 1 : -1,
        sy = pos === 'sw' || pos === 'se' ? 1 : -1;
      drag.nw = Math.max(4, drag.w + ((ev.clientX - drag.x0) / scale) * sx);
      drag.nh = Math.max(4, drag.h + ((ev.clientY - drag.y0) / scale) * sy);
      setBoxSize(drag.el, Math.round(drag.nw), Math.round(drag.nh));
      // Text scales with its box.
      if (drag.fs) {
        drag.nfs = Math.max(
          1,
          Math.round(drag.fs * Math.sqrt((drag.nw / drag.w) * (drag.nh / drag.h)) * 10) / 10,
        );
        drag.el.style.fontSize = drag.nfs + 'px';
      }
      draw();
    };
    var up = function () {
      e.target.removeEventListener('pointermove', move);
      e.target.removeEventListener('pointerup', up);
      var d = drag;
      drag = null;
      if (!moved) {
        // A tap on a handle (small elements are mostly handle) still counts toward a double-tap to edit.
        var now = Date.now();
        if (lastTap && lastTap.el === d.el && now - lastTap.t < 380) {
          lastTap = null;
          openAt(d.el, null);
          return;
        }
        lastTap = { el: d.el, t: now };
        draw();
        return;
      }
      if (d.nw)
        post({
          kind: 'resize',
          target: target(d.el),
          fromWidth: Math.round(d.w),
          fromHeight: Math.round(d.h),
          width: Math.round(d.nw),
          height: Math.round(d.nh),
          fontSize: d.nfs,
        });
      draw();
    };
    e.target.addEventListener('pointermove', move);
    e.target.addEventListener('pointerup', up);
  }

  // ---------- text ----------
  // Only an element with text of its own is editable. A container would become
  // one big editor that selects everything inside it.
  function ownsText(node) {
    return Array.prototype.some.call(node.childNodes, function (c) {
      return c.nodeType === 3 && c.nodeValue.trim();
    });
  }
  // Double-click: edit text the element owns; on a group, step in to the
  // element under the pointer instead (and edit it if it owns text).
  function openAt(node, pt) {
    if (ownsText(node)) {
      editText(node);
      return;
    }
    var inner = pt ? hit(pt) : null;
    if (inner && inner !== node && node.contains(inner)) {
      sel = inner;
      if (ownsText(inner)) {
        editText(inner);
        return;
      }
    } else sel = node;
    draw();
  }
  function editText(node) {
    if (!node) return;
    sel = node;
    editing = { el: node, before: node.textContent };
    layer.classList.add('editing');
    node.setAttribute('contenteditable', 'plaintext-only');
    if (node.contentEditable !== 'plaintext-only') node.setAttribute('contenteditable', 'true');
    node.focus();
    var range = doc().createRange();
    range.selectNodeContents(node);
    var s = win().getSelection();
    s.removeAllRanges();
    s.addRange(range);
    node.addEventListener('blur', commitText, { once: true });
    draw();
  }
  function commitText(cancel) {
    if (!editing) return;
    var ed = editing;
    editing = null;
    layer.classList.remove('editing');
    ed.el.removeAttribute('contenteditable');
    if (cancel === true) ed.el.textContent = ed.before;
    var after = ed.el.textContent;
    if (after !== ed.before)
      post({ kind: 'text', target: target(ed.el), before: ed.before, after: after });
    draw();
  }

  // ---------- delete ----------
  function deleteSelected() {
    if (!sel) return;
    var t = target(sel);
    sel.style.display = 'none';
    sel = null;
    draw();
    post({ kind: 'delete', target: t });
  }

  // ---------- dictation ----------
  // The mic on a note box. Recording and transcription live in Patch's own page
  // (PadPane), which owns the mic permission and the API credential; this frame
  // only asks it to start and stop and drops the words it sends back into the
  // box. pointerdown is cancelled so the box keeps focus: a blur ends the note.
  var dict = null;
  function addMic(host, ta) {
    var b = el('button', 'mic', host);
    b.type = 'button';
    b.title = 'Dictate';
    b.setAttribute('aria-label', 'Dictate');
    b.innerHTML =
      '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
    b.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      e.stopPropagation();
    });
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (dict && dict.ta === ta && dict.state === 'recording') {
        dict.state = 'transcribing';
        b.className = 'mic busy';
        window.parent.postMessage({ type: 'pad:dictate', action: 'stop' }, '*');
        return;
      }
      if (dict) return;
      dict = { ta: ta, btn: b, state: 'recording', watch: watchInView(ta) };
      b.className = 'mic rec';
      window.parent.postMessage({ type: 'pad:dictate', action: 'start' }, '*');
      ta.focus();
    });
    return b;
  }
  // Tell the app whether the note box being dictated into is inside this frame's
  // viewport: scrolled out of sight, its dictation shows in the pop-up instead.
  function watchInView(ta) {
    if (typeof IntersectionObserver === 'undefined') return null;
    var io = new IntersectionObserver(function (entries) {
      var last = entries[entries.length - 1];
      if (last)
        window.parent.postMessage(
          { type: 'pad:dictate-visible', visible: last.isIntersecting },
          '*',
        );
    });
    io.observe(ta);
    return io;
  }
  function micOff() {
    if (!dict) return;
    if (dict.watch) dict.watch.disconnect();
    window.parent.postMessage({ type: 'pad:dictate', action: 'cancel' }, '*');
    dict.btn.className = 'mic';
    dict = null;
  }
  // A note that ends (Enter, a click elsewhere) while its dictation is still in
  // flight must not throw the words away: the recording is stopped, the box
  // waits, and the note is saved once the words are in it. Returns true when it
  // is waiting. Only Escape discards a dictation.
  function endWhenWordsLand(ta, end) {
    if (!dict || dict.ta !== ta) return false;
    if (dict.state === 'recording') {
      dict.state = 'transcribing';
      dict.btn.className = 'mic busy';
      window.parent.postMessage({ type: 'pad:dictate', action: 'stop' }, '*');
    }
    dict.then = end;
    return true;
  }
  function insertWords(ta, t) {
    var a = ta.selectionStart,
      z = ta.selectionEnd,
      v = ta.value;
    var lead = a > 0 && !/\s$/.test(v.slice(0, a)) ? ' ' : '';
    ta.value = v.slice(0, a) + lead + t + v.slice(z);
    ta.selectionStart = ta.selectionEnd = a + lead.length + t.length;
    ta.focus();
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== window.parent || !d) return;
    if (d.type === 'pad:chord') {
      dictChord = { alt: !!d.alt, shift: !!d.shift, code: d.code };
      return;
    }
    if (d.type === 'pad:dictate-toggle') {
      // The dictate chord, pressed with focus in this frame: the note box that
      // has focus (or is dictating) takes it, as if its mic had been clicked.
      var ae = document.activeElement;
      var btn =
        dict && dict.state === 'recording'
          ? dict.btn
          : ae && ae.classList && ae.classList.contains('note-draft')
            ? ae.parentNode.querySelector('.mic')
            : null;
      if (btn) btn.click();
      return;
    }
    if (d.type !== 'pad:dictation') return;
    var cur = dict;
    dict = null;
    if (cur && cur.watch) cur.watch.disconnect();
    if (cur) cur.btn.className = 'mic';
    if (d.status === 'error') {
      if (cur) {
        cur.btn.title = 'Dictation failed: ' + d.message;
        cur.btn.className = 'mic err';
      }
      toast('Dictation failed: ' + d.message, 6000);
      if (cur && cur.then) cur.then();
      return;
    }
    var t = d.text || '';
    if (!t) {
      if (cur && cur.then) cur.then();
      return;
    }
    if (cur && cur.ta.isConnected) {
      insertWords(cur.ta, t);
      if (cur.then) cur.then();
      return;
    }
    // Nobody is waiting for these words (the box was closed, or the page was
    // left and has come back): they still must not be lost, so they open as a
    // note, editable, saved like any other.
    startNote({ x: 40, y: 80 }, t);
  });

  // The dictate chord, relayed by PadPane: toggle the mic on the open note box.
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== window.parent || !d || d.type !== 'pad:dictate-chord') return;
    var reply = function (result) {
      window.parent.postMessage({ type: 'pad:dictate-chord-result', result: result }, '*');
    };
    var live = dict ? dict.btn : null;
    var box = document.activeElement;
    var btn = live;
    if (!btn && box && box.tagName === 'TEXTAREA' && box.parentNode)
      btn = box.parentNode.querySelector('button.mic');
    if (!btn) return reply('no-box');
    var stopping = !!(dict && dict.state === 'recording');
    btn.click();
    reply(stopping ? 'stopped' : 'started');
  });

  // ---------- notes ----------
  function startNote(pt, text) {
    var anchor = hit(pt) || doc().body;
    var ar = anchor.getBoundingClientRect();
    var n = el('div', 'note draft', notesLayer);
    n.style.left = pt.x + 'px';
    n.style.top = pt.y + 'px';
    var ta = el('textarea', 'note-draft', n);
    ta.placeholder = 'Write a note';
    if (text) ta.value = text;
    addMic(n, ta);
    var done = false;
    var finish = function (save) {
      if (done) return;
      if (save && endWhenWordsLand(ta, finishSaving)) return;
      done = true;
      micOff();
      var text = ta.value.trim();
      n.remove();
      if (save && text) {
        post({
          kind: 'note',
          target: target(anchor),
          text: text,
          offset: { x: Math.round(pt.x - ar.left), y: Math.round(pt.y - ar.top) },
        });
      }
      setTool('select');
    };
    var finishSaving = function () {
      finish(true);
    };
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      }
      if (e.key === 'Escape') finish(false);
    });
    ta.addEventListener('blur', function () {
      finish(true);
    });
    n.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });
    // Focus inside the tap itself: a deferred focus loses the first keystrokes,
    // and phones only raise the keyboard for a focus made during the gesture.
    ta.focus();
  }
  function startNoteDrag(e, n) {
    if (e.target.closest('textarea')) return;
    e.preventDefault();
    e.stopPropagation();
    var c = state.changes.filter(function (x) {
      return x.id === n.dataset.id;
    })[0];
    if (!c) return;
    var x0 = e.clientX,
      y0 = e.clientY,
      l0 = parseFloat(n.style.left),
      t0 = parseFloat(n.style.top);
    drag = { note: n };
    n.setPointerCapture(e.pointerId);
    var moved = false;
    var move = function (ev) {
      if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) > 4) moved = true;
      n.style.left = l0 + (ev.clientX - x0) / scale + 'px';
      n.style.top = t0 + (ev.clientY - y0) / scale + 'px';
    };
    var up = function (ev) {
      n.removeEventListener('pointermove', move);
      n.removeEventListener('pointerup', up);
      drag = null;
      if (c.status !== 'pending') {
        draw();
        return;
      }
      if (moved) {
        var off = {
          x: c.offset.x + Math.round((ev.clientX - x0) / scale),
          y: c.offset.y + Math.round((ev.clientY - y0) / scale),
        };
        c.offset = off;
        ownPending = true;
        queue
          .add('patch', { id: c.id, fields: { offset: off } })
          .then(function () {
            return refresh();
          })
          .catch(fail);
      } else {
        editNote(n, c);
      }
    };
    n.addEventListener('pointermove', move);
    n.addEventListener('pointerup', up);
  }
  function editNote(n, c) {
    var body = n.querySelector('.body');
    var ta = el('textarea', 'note-draft');
    ta.value = c.text;
    body.textContent = '';
    body.appendChild(ta);
    addMic(body, ta);
    ta.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });
    var done = false;
    var finish = function (save) {
      if (done) return;
      if (save && endWhenWordsLand(ta, finishSaving)) return;
      done = true;
      micOff();
      var text = ta.value.trim();
      ta.remove();
      body.textContent = c.text;
      if (save && text && text !== c.text) {
        c.text = text;
        body.textContent = text;
        ownPending = true;
        queue
          .add('patch', { id: c.id, fields: { text: text } })
          .then(function () {
            return refresh();
          })
          .catch(fail);
      }
    };
    var finishSaving = function () {
      finish(true);
    };
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      }
      if (e.key === 'Escape') finish(false);
    });
    ta.addEventListener('blur', function () {
      finish(true);
    });
    ta.focus();
  }

  // ---------- keyboard ----------
  // This frame is its own document, so the app around it never hears a key
  // pressed here. ⌘/Ctrl chords are reported to it (PadPane decides whether one
  // is the dictate chord and what it means); a standalone editor has no one to tell.
  function reportKey(e, phase) {
    if (window.parent === window) return;
    var mod = e.metaKey || e.ctrlKey;
    if (phase === 'down' && !mod) return;
    var ae = document.activeElement;
    window.parent.postMessage(
      {
        type: 'pad:key',
        phase: phase,
        code: e.code,
        key: e.key,
        meta: e.metaKey,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        note: !!(dict || (ae && ae.classList && ae.classList.contains('note-draft'))),
      },
      '*',
    );
  }
  document.addEventListener(
    'keyup',
    function (e) {
      reportKey(e, 'up');
    },
    true,
  );
  // The dictate chord, as the app around this frame has it set (`pad:chord`).
  // It is the app's, so it never reaches the frame's own shortcuts — ⌘D here
  // duplicates the selection, and a chord of ⌘D must not do both.
  var dictChord = null;
  function isDictChord(e) {
    return (
      !!dictChord &&
      (e.metaKey || e.ctrlKey) &&
      e.altKey === dictChord.alt &&
      e.shiftKey === dictChord.shift &&
      e.code === dictChord.code
    );
  }
  function onKey(e) {
    reportKey(e, 'down');
    if (isDictChord(e)) {
      e.preventDefault();
      return;
    }
    var typing = editing || (e.target && /^(TEXTAREA|INPUT)$/.test(e.target.tagName));
    if (editing && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      editing.el.blur();
      return;
    }
    if (editing && e.key === 'Escape') {
      e.preventDefault();
      var n = editing.el;
      commitText(true);
      n.blur();
      return;
    }
    var mod = e.metaKey || e.ctrlKey,
      k = e.key.toLowerCase();
    if (mod && !e.altKey && (k === '=' || k === '+' || k === '-' || k === '0')) {
      e.preventDefault();
      if (k === '0') setZoom(1);
      else setZoom(zoom * (k === '-' ? 1 / 1.25 : 1.25));
      return;
    }
    if (typing) return;
    if (mod && !e.altKey) {
      if (k === 'z' && !e.shiftKey) undo();
      else if ((k === 'z' && e.shiftKey) || k === 'y') redo();
      else if (k === 'd' && sel && tool === 'select') duplicateSelected();
      else if (k === 'enter') $('send').click();
      else return;
      e.preventDefault();
      return;
    }
    if (e.altKey) return;
    var editingOn = tool !== 'interact';
    if (k === '?' || (k === '/' && e.shiftKey)) toggleHelp();
    else if (k === 'escape') {
      if (!$('help').hidden) toggleHelp(false);
      else {
        sel = null;
        draw();
      }
    } else if (k === 'e') setMode(tool === 'interact' ? 'edit' : 'view');
    else if (k === 'v' && editingOn) setTool('select');
    else if (k === 'n' && editingOn) setTool('text');
    else if (k === 't' && editingOn) setTool('addtext');
    else if (k === 'd' && editingOn) setTool('draw');
    else if (k === 'r' && editingOn) setTool('rectangle');
    else if (k === 'o' && editingOn) setTool('ellipse');
    else if (k === 'l' && editingOn) setTool('line');
    else if (k === 'a' && editingOn) setTool('arrow');
    else if (k === 'pageup' || k === 'pagedown') {
      var i = state.screens.indexOf(screen) + (k === 'pageup' ? -1 : 1);
      if (state.screens[i]) setScreen(state.screens[i]);
    } else if (!(sel && tool === 'select')) return;
    else if (k === 'delete' || k === 'backspace') deleteSelected();
    else if (k.indexOf('arrow') === 0) nudge(k, e.shiftKey ? 10 : 1);
    else if (k === 'enter' && e.shiftKey) selectRelative('parent');
    else if (k === 'enter' && ownsText(sel)) editText(sel);
    else if (k === 'tab') selectRelative(e.shiftKey ? 'prev' : 'next');
    else return;
    e.preventDefault();
  }

  // ---------- added text ----------
  // Lands as the last child of the element tapped, so tapping a chat area adds a line to it.
  function startAddText(pt) {
    var anchor = hit(pt) || doc().body;
    var n = el('div', 'note draft', notesLayer);
    n.style.left = pt.x + 'px';
    n.style.top = pt.y + 'px';
    var ta = el('textarea', 'note-draft', n);
    ta.placeholder = 'Type new text';
    addMic(n, ta);
    var done = false;
    var finish = function (save) {
      if (done) return;
      if (save && endWhenWordsLand(ta, finishSaving)) return;
      done = true;
      micOff();
      var text = ta.value.trim();
      n.remove();
      if (save && text) post({ kind: 'add', target: target(anchor), text: text });
      setTool('select');
    };
    var finishSaving = function () {
      finish(true);
    };
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      }
      if (e.key === 'Escape') finish(false);
    });
    ta.addEventListener('blur', function () {
      finish(true);
    });
    n.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });
    ta.focus();
  }

  // ---------- keyboard actions ----------
  function duplicateSelected() {
    var src = sel;
    post({ kind: 'duplicate', target: target(src) }).then(function () {
      // The copy is the element right after the original once replayed.
      var copy = src.nextElementSibling;
      if (copy && copy.getAttribute('data-pad-dup')) {
        sel = copy;
        draw();
      }
    });
  }
  var nudgeTimer = null;
  function nudge(k, step) {
    var base = currentTranslate(sel);
    var dx = base.x + (k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0);
    var dy = base.y + (k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0);
    sel.style.translate = dx + 'px ' + dy + 'px';
    draw();
    // A run of key presses is one move, saved when the keys go quiet.
    var node = sel;
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(function () {
      post({ kind: 'move', target: target(node), dx: Math.round(dx), dy: Math.round(dy) });
    }, 350);
  }
  function selectRelative(which) {
    var d = doc(),
      n = sel;
    var visible = function (x) {
      return x && x.getClientRects().length > 0;
    };
    if (which === 'parent') {
      n = sel.parentElement;
      if (!n || n === d.body || n === d.documentElement) return;
    } else {
      do {
        n = which === 'next' ? n.nextElementSibling : n.previousElementSibling;
      } while (n && !visible(n));
      if (!n) return;
    }
    sel = n;
    var r = n.getBoundingClientRect();
    if (r.bottom < 0 || r.top > layer.clientHeight) n.scrollIntoView({ block: 'center' });
    draw();
  }

  function toggleHelp(open) {
    var h = $('help');
    h.hidden = open === undefined ? !h.hidden : !open;
  }
  document.addEventListener('keydown', onKey, true);

  // ---------- offline ----------
  // The worker keeps this Pad readable offline; it is asked to fetch the whole
  // design whenever the design's files are new to this device.
  if (navigator.serviceWorker) navigator.serviceWorker.register('../../sw.js').catch(fail);
  function warm() {
    var url = function (path) {
      return new URL(path, location.href).href;
    };
    var pages = ['', 'api'].concat(
      state.screens.map(function (s) {
        return FRAME_SRC + s.path.split('#')[0];
      }),
    );
    navigator.serviceWorker.ready.then(function (reg) {
      reg.active.postMessage({ warm: pages.map(url) });
    });
  }
  window.addEventListener('online', function () {
    queue.flush();
  });

  // ---------- server state ----------
  function fail(err) {
    toast(err.status === undefined ? 'Needs a connection' : err.message, 5000);
  }
  // What this page just did is already on screen, so its own refresh must not
  // reload the frame; a change list altered anywhere else must.
  var ownPending = false;
  function post(change) {
    if (!screen) {
      fail(new Error('Pick a screen before editing'));
      return Promise.resolve();
    }
    change.screen = screen.id;
    // The size the user was looking at, so the chat's picture is drawn the same.
    change.viewport = { w: layer.clientWidth, h: layer.clientHeight };
    ownPending = true;
    change.id = PadQueue.newId();
    return queue
      .add('add', { change: change })
      .then(function () {
        return refresh();
      })
      .catch(fail);
  }
  /** Take back the newest pending change on this screen, whoever made it: the list is shared. */
  var redoStack = [];
  function undo() {
    var pending = live().filter(function (c) {
      return c.status === 'pending';
    });
    if (!pending.length) return;
    var last = pending[pending.length - 1];
    redoStack.push({ screen: last.screen, change: last });
    removeChange(last.id);
  }
  function redo() {
    var top = redoStack[redoStack.length - 1];
    if (!top || !screen || top.screen !== screen.id) return;
    redoStack.pop();
    var c = JSON.parse(JSON.stringify(top.change));
    ['id', 'status', 'createdAt', 'updatedAt', 'batch', 'screen'].forEach(function (f) {
      delete c[f];
    });
    post(c).then(function () {
      reloadFrame();
    });
  }
  function removeChange(id) {
    queue.add('remove', { id: id }).then(function () {
      return refresh(true);
    }, fail);
  }
  function refresh(forceReload) {
    return api('GET', '').then(function (d) {
      var prevRev = state.rev;
      state = queue.overlay(d);
      if (d.rev !== prevRev) warm();
      // Every refresh brings a fresh list: keep pointing at the same screen by id.
      if (screen)
        screen =
          d.screens.filter(function (s) {
            return s.id === screen.id;
          })[0] || null;
      $('name').textContent = d.design.name;
      try {
        window.parent.postMessage(
          {
            type: 'pad:state',
            id: d.design.id,
            name: d.design.name,
            pending: d.changes.filter(function (c) {
              return c.status === 'pending';
            }).length,
            working: d.design.working,
          },
          '*',
        );
      } catch (e) {
        /* standalone frame */
      }
      document.title = d.design.name + ' · Pad';
      var s = changeSig(d.changes);
      var own = ownPending;
      ownPending = false;
      var elsewhere = sig && s !== sig && !own;
      sig = s;
      if ((prevRev !== null && d.rev !== prevRev) || forceReload === true || elsewhere)
        reloadFrame();
      else applyPreviews();
      renderPanel();
      renderScreens();
      draw();
    });
  }
  var KIND = {
    move: 'Move',
    resize: 'Size',
    text: 'Text',
    delete: 'Delete',
    note: 'Note',
    draw: 'Draw',
    duplicate: 'Copy',
    add: 'Add',
  };
  var HELD = { patch: 'Edit to a change', remove: 'Undo', send: 'Send' };
  function describe(c) {
    var on = c.target.label;
    if (c.kind === 'move') return on + ' moved ' + phrase(c.dx, c.dy);
    if (c.kind === 'resize') return on + ' → ' + c.width + '×' + c.height;
    if (c.kind === 'text')
      return '"' + c.before.trim().slice(0, 40) + '" → "' + c.after.trim().slice(0, 60) + '"';
    if (c.kind === 'delete' || c.kind === 'duplicate') return on;
    if (c.kind === 'draw') return 'on ' + on;
    if (c.kind === 'add') return '"' + c.text.slice(0, 60) + '" in ' + on;
    return c.text;
  }
  function phrase(dx, dy) {
    var p = [];
    if (dx) p.push(Math.abs(dx) + 'px ' + (dx > 0 ? 'right' : 'left'));
    if (dy) p.push(Math.abs(dy) + 'px ' + (dy > 0 ? 'down' : 'up'));
    return p.join(', ') || 'back';
  }
  // The poll calls renderPanel every 1.5s; rebuilding identical DOM makes the
  // bar flash and the sent-picture thumbnails reload, so skip an unchanged one.
  var panelSig = null;
  function renderPanel() {
    var held = queue.held();
    var sig2 = JSON.stringify([state.screens, state.changes, state.batches, sending, held]);
    if (sig2 === panelSig) return;
    panelSig = sig2;
    var pending = state.changes.filter(function (c) {
      return c.status === 'pending';
    });
    var ol = $('pending');
    ol.textContent = '';
    var many = state.screens.length > 1,
      lastScreen;
    state.screens
      .map(function (x) {
        return x.id;
      })
      .concat([null])
      .forEach(function (sid) {
        pending
          .filter(function (c) {
            return sid === null
              ? !state.screens.some(function (x) {
                  return x.id === c.screen;
                })
              : c.screen === sid;
          })
          .forEach(function (c) {
            draw1(c, sid);
          });
      });
    function draw1(c, sid) {
      if (many && sid !== lastScreen) {
        lastScreen = sid;
        var s = state.screens.filter(function (x) {
          return x.id === sid;
        })[0];
        var h = el('li', 'screen-head', ol);
        var b = el('button', '', h);
        b.textContent = s ? s.name : 'Screen no longer in the design';
        if (s)
          b.addEventListener('click', function () {
            setScreen(s);
            if (narrow.matches) togglePanel(false);
          });
      }
      var li = el('li', '', ol);
      el('span', 'k', li).textContent = KIND[c.kind];
      el('span', '', li).textContent = describe(c);
      var x = el('button', '', li);
      x.textContent = '✕';
      x.title = 'Undo this';
      x.addEventListener('click', function () {
        removeChange(c.id);
      });
    }
    var heldList = $('held');
    heldList.textContent = '';
    held.forEach(function (e) {
      var li = el('li', '', heldList);
      el('span', 'k', li).textContent = 'Not sent';
      el('span', '', li).textContent =
        (e.op === 'add' ? describe(e.change) : HELD[e.op]) + ' · ' + e.reason;
      var again = el('button', '', li);
      again.textContent = 'Send again';
      again.addEventListener('click', function () {
        queue.again(e.n).then(refresh, fail);
      });
      var drop = el('button', '', li);
      drop.textContent = 'Discard';
      drop.addEventListener('click', function () {
        queue.discard(e.n);
        refresh().catch(fail);
      });
    });
    var count = $('count');
    count.textContent = pending.length;
    count.classList.toggle('has', pending.length > 0);
    $('send').disabled = pending.length === 0 || sending;
    var hist = $('history');
    hist.textContent = '';
    var batches = state.batches.slice().reverse();
    $('histTitle').hidden = batches.length === 0;
    batches.forEach(function (b) {
      var li = el('li', '', hist);
      var when = new Date(b.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      el('span', 'meta', li).textContent =
        (b.changeIds.length
          ? b.changeIds.length + ' change' + (b.changeIds.length === 1 ? '' : 's') + ' · '
          : '') + when;
      if (b.pictures && b.pictures.length) {
        var pics = el('span', 'pics', li);
        b.pictures.forEach(function (pic) {
          var a = el('a', '', pics);
          a.href = 'pictures/' + encodeURIComponent(pic.name);
          a.target = '_blank';
          var img = el('img', '', a);
          img.src = a.href;
          img.alt = 'Picture sent with changes ' + pic.numbers.join(', ');
        });
      }
      if (b.reply) el('span', 'reply', li).textContent = b.reply;
      else
        el('span', 'waiting', li).textContent = b.queued ? 'Not sent yet' : 'Waiting for the chat';
    });
  }

  var sending = false;
  $('send').addEventListener('click', function () {
    if (editing) commitText();
    sending = true;
    renderPanel();
    queue.add('send', { batch: PadQueue.newId() }).then(function (landed) {
      sending = false;
      if (landed) toast('Sent to the chat');
      return refresh();
    }, fail);
  });

  function togglePanel(open) {
    panel.hidden = open === undefined ? !panel.hidden : !open;
    try {
      localStorage.setItem('pad.panel', panel.hidden ? '0' : '1');
    } catch (e) {
      /* ignore */
    }
    setTimeout(draw, 50);
  }
  $('panelBtn').addEventListener('click', function () {
    togglePanel();
  });
  $('panelClose').addEventListener('click', function () {
    togglePanel(false);
  });

  // ---------- boot ----------
  var savedDevice = null,
    savedPanel = null;
  try {
    savedDevice = localStorage.getItem('pad.device.' + slug);
    savedPanel = localStorage.getItem('pad.panel');
  } catch (e) {
    /* ignore */
  }
  // The Pad says how it opens (Desktop or Phone); a device the user picked for this Pad wins.
  setDevice(savedDevice || 'desktop');
  panel.hidden = narrow.matches ? true : savedPanel === '0';
  var savedMode = null;
  try {
    savedMode = localStorage.getItem('pad.mode');
  } catch (e) {
    /* ignore */
  }
  setMode(savedMode === 'view' ? 'view' : 'edit');
  window.addEventListener('resize', draw);
  refresh().then(
    function () {
      if (!savedDevice) setDevice(state.device === 'phone' ? 'phone' : 'desktop');
      var saved = null;
      try {
        saved = localStorage.getItem(screenKey());
      } catch (e) {
        /* ignore */
      }
      screen =
        state.screens.filter(function (s) {
          return s.id === saved;
        })[0] || state.screens[0];
      renderScreens();
      goFrame(screenUrl(screen));
    },
    function (err) {
      toast(err.message, 8000);
    },
  );
  queue.flush();
  // Having no connection is normal and silent; a poll the server answered with
  // an error, three in a row, is not.
  var refused = 0;
  setInterval(function () {
    queue.flush();
    refresh().then(
      function () {
        refused = 0;
      },
      function (err) {
        if (err.status !== undefined && ++refused === 3) fail(err);
      },
    );
  }, 1500);
})();

// Pad's own tooltip in place of the browser's: one bubble, drawn from any
// element's `title`, which is blanked while it shows so only one ever appears
// and put back (or kept, if rewritten meanwhile) when the pointer leaves.
(function () {
  var tip = null,
    src = null,
    text = '',
    timer = null;
  function hide() {
    clearTimeout(timer);
    if (src && text && !src.getAttribute('title')) src.setAttribute('title', text);
    if (tip) {
      tip.remove();
      tip = null;
    }
    src = null;
  }
  document.addEventListener('mouseover', function (e) {
    var el = e.target.closest && e.target.closest('[title]');
    if (!el || el === src) return;
    hide();
    src = el;
    text = el.getAttribute('title');
    timer = setTimeout(function () {
      if (src !== el || !el.isConnected) return;
      el.removeAttribute('title');
      tip = document.createElement('div');
      tip.className = 'pad-tooltip';
      tip.setAttribute('role', 'tooltip');
      tip.textContent = text;
      document.body.appendChild(tip);
      var r = el.getBoundingClientRect(),
        t = tip.getBoundingClientRect();
      var left = Math.max(
        4,
        Math.min(innerWidth - t.width - 4, r.left + r.width / 2 - t.width / 2),
      );
      var top = r.bottom + 6 + t.height > innerHeight ? r.top - t.height - 6 : r.bottom + 6;
      tip.style.left = left + 'px';
      tip.style.top = Math.max(4, top) + 'px';
    }, 350);
  });
  document.addEventListener('mouseout', function (e) {
    if (src && !(e.relatedTarget instanceof Node && src.contains(e.relatedTarget))) hide();
  });
  document.addEventListener('mousedown', hide);
  document.addEventListener('scroll', hide, true);
})();
