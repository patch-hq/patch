// Pad editor. The design runs in an opaque origin inside the frame, with its frame half
// (pad-frame.js) beside it; this page never touches the design's DOM. A transparent layer over
// the frame owns the pointer and forwards it. The frame half picks, edits, draws the marks and
// reports each change; every change goes to the server at once and every device replays the
// pending ones, so a phone and a laptop looking at the same design see the same thing.
(function () {
  'use strict';

  // Served at /api/padx/<id>/<link>/ — everything the editor reaches is relative to that.
  var slug = location.pathname.replace(/\/+$/, '').split('/').slice(-2)[0];
  var API = 'api';
  // Where the design's files are: an address that can read them and nothing more, from the
  // first answer the server gives.
  var FRAME_SRC = null;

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
  var queue = PadQueue.create('pad.queue.' + slug, request, function () {
    refresh().catch(fail);
  });
  var screen = null; // the screen the frame is showing; null = somewhere that isn't one
  var tool = 'select';
  var selection = null; // the label of what the frame half says is selected
  var editingText = false; // text is being typed into the design itself
  var afterEditing = null; // what a press in this page is waiting to do once that text is in
  var hiddenNote = null; // the note being retyped here: its pin in the frame is hidden
  var frameAt = null; // where the frame says it is: { file, hash }
  var scrollbar = 0; // the width of the design's own scrollbar
  var sig = ''; // signature of the change list this frame reflects
  var restoring = null; // scroll positions to put back after a reload
  var leaving = false; // the frame is on its way to another document: the one it is leaving is told nothing more

  // ---------- small helpers ----------
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () {
      t.classList.remove('show');
    }, ms || 2200);
  }
  // Send becomes a chat turn, so it goes by the Patch surface framing this page, which holds
  // the credential; this page's link can only record changes.
  var hostSends = false;
  var awaitingHost = {};
  function hostSend(batch) {
    // No status: the batch stays queued and goes when a surface says it can send.
    if (!hostSends) return Promise.reject(new Error('Update Patch to send'));
    return new Promise(function (resolve, reject) {
      awaitingHost[batch] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ type: 'pad:send', id: slug, batch: batch }, '*');
    });
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== window.parent || !d) return;
    if (d.type === 'pad:host') {
      var could = hostSends;
      hostSends = d.send === true;
      renderPanel();
      if (hostSends && !could) queue.flush();
      return;
    }
    if (d.type !== 'pad:sent' || !awaitingHost[d.batch]) return;
    var waiting = awaitingHost[d.batch];
    delete awaitingHost[d.batch];
    if (d.ok) waiting.resolve();
    else waiting.reject(Object.assign(new Error(d.error), { status: d.status }));
  });
  function request(method, path, body) {
    return path === '/send' ? hostSend(body.id) : api(method, path, body);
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
          if (r.ok) return d;
          var err = new Error(d.error || method + ' ' + path + ' → ' + r.status);
          // This page's link has run out or been turned off: the surface holds the Pad's
          // address now and loads it. No status, so what is queued waits for that page.
          if (r.status === 401) {
            window.parent.postMessage({ type: 'pad:relink', id: slug }, '*');
            throw err;
          }
          throw Object.assign(err, { status: r.status });
        });
    });
  }
  function el(tag, cls, parent) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  // Pointer distances are screen pixels; the design and the layer work in unscaled ones
  // (see pad-view.js).
  function local(e) {
    var r = layer.getBoundingClientRect();
    return { x: (e.clientX - r.left) / view.scale, y: (e.clientY - r.top) / view.scale };
  }

  // What's on screen: the changes not yet done that belong to the screen shown.
  function live() {
    return state.changes.filter(function (c) {
      return c.status !== 'done' && screen && c.screen === screen.id;
    });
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

  // ---------- the frame ----------
  var stateSent = null;
  /**
   * What the frame half draws from: the tool, this screen's changes not yet done, and the
   * scale. Sent when it differs from what the frame has; a new document always gets it.
   */
  function sendState(fresh) {
    var s = {
      tool: tool,
      changes: live(),
      hiddenNote: hiddenNote,
      chord: dictChord,
      scale: view.scale,
    };
    var key = JSON.stringify(s);
    if (!fresh && (leaving || key === stateSent)) return;
    stateSent = key;
    if (fresh && restoring) {
      s.restore = restoring;
      restoring = null;
    }
    link.send('state', s);
  }
  function command(name, fields) {
    link.send('cmd', Object.assign({ name: name }, fields));
  }
  function screenUrl(path) {
    var parts = path.split('#');
    return (
      FRAME_SRC + parts[0] + '?r=' + Date.now() + (parts[1] !== undefined ? '#' + parts[1] : '')
    );
  }
  function goFrame(url) {
    // Offline there is no design to fetch (no worker serves a sandboxed frame), and a frame
    // that fails that way tells nobody: say so here, and load it when the link is back.
    if (!navigator.onLine) {
      leaving = false;
      showDead();
      return;
    }
    leaving = true;
    $('dead').hidden = true;
    frame.src = url;
  }
  /** Load the frame's document again where it is, keeping its scroll positions. */
  function reloadFrame() {
    if (leaving) return;
    leaving = true;
    var go = function () {
      goFrame(
        screenUrl(screen ? screen.path : frameAt.file + (frameAt.hash ? '#' + frameAt.hash : '')),
      );
    };
    link.ask('save-scroll').then(function (m) {
      restoring = m.positions;
      go();
    }, go);
  }
  function showDead() {
    var dead = $('dead');
    dead.textContent = navigator.onLine
      ? 'This screen did not load'
      : "Opens when you're back online";
    dead.hidden = false;
  }

  // ---------- screens ----------
  function screenKey() {
    return 'pad.screen.' + slug;
  }
  /** Which listed screen the frame is on, from the address it reports. */
  function matchScreen() {
    return (
      state.screens.filter(function (s) {
        var p = s.path.split('#');
        return (p[0] || 'index.html') === frameAt.file && (p[1] || '') === frameAt.hash;
      })[0] || null
    );
  }
  function frameMoved(m) {
    var base = new URL(FRAME_SRC, location.href).pathname;
    var file = null;
    try {
      if (m.path.indexOf(base) === 0)
        file = decodeURIComponent(m.path.slice(base.length)) || 'index.html';
    } catch (e) {
      /* not an address of this Pad's files: no screen */
    }
    frameAt = { file: file, hash: m.hash };
    var found = matchScreen();
    if (found !== screen) {
      if (editingText) command('commit');
      screen = found;
      if (screen) {
        try {
          localStorage.setItem(screenKey(), screen.id);
        } catch (e) {
          /* ignore */
        }
      }
    }
    renderScreens();
    sendState();
  }
  function setScreen(s) {
    closeScreenSheet();
    if (s === screen) return;
    screen = s;
    try {
      localStorage.setItem(screenKey(), s.id);
    } catch (e) {
      /* ignore */
    }
    goFrame(screenUrl(s.path));
    renderScreens();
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
  var view = PadView.create({
    stage: $('stage'),
    sizer: $('sizer'),
    wrap: wrap,
    frame: frame,
    screen: function () {
      return screen;
    },
    onLayout: function () {
      fitLayer();
      sendState();
    },
    toast: function (msg) {
      toast(msg, 700);
    },
  });
  view.bindGestures($('stage'));
  function pendingNote(id) {
    return state.changes.filter(function (c) {
      return c.id === id && c.kind === 'note' && c.status === 'pending';
    })[0];
  }
  // Everything the frame half may ask of this page. It can record, move and remove pending
  // changes and steer what is selected or shown; Send, sharing and deleting are not here.
  var link = PadFrameLink.connect({
    frame: frame,
    view: view,
    toast: toast,
    onDocument: function () {
      leaving = false;
      selection = null;
      layer.classList.remove('passing');
      $('dead').hidden = true;
      sendState(true);
    },
    onDead: function () {
      leaving = false;
      showDead();
    },
    onRefused: function (where) {
      leaving = false;
      toast('This screen tried to go to ' + where + ', so it was put back', 5000);
      reloadFrame();
    },
    on: {
      location: frameMoved,
      metrics: function (m) {
        scrollbar = m.scrollbar;
        fitLayer();
      },
      selection: function (m) {
        selection = m.label === undefined ? null : m.label;
      },
      pass: function (m) {
        layer.classList.toggle('passing', m.on);
      },
      editing: function (m) {
        editingText = m.on;
        layer.classList.toggle('editing', m.on);
        // The frame half took the keyboard to type into the design; it comes back here after.
        if (!m.on) frame.blur();
        if (!m.on && afterEditing) {
          var then = afterEditing;
          afterEditing = null;
          then();
        }
      },
      change: function (m) {
        var change = m.change;
        post(change).then(function () {
          if (change.kind === 'duplicate') command('select-copy', { id: change.id });
        });
      },
      'note-moved': function (m) {
        var c = pendingNote(m.id);
        if (c) patchNote(c, { offset: m.offset });
      },
      'note-open': function (m) {
        var c = pendingNote(m.id);
        if (c) editNote(c, m);
      },
      'note-remove': function (m) {
        if (pendingNote(m.id)) removeChange(m.id);
      },
      key: function (m) {
        onKey({
          fromFrame: true,
          key: m.key,
          code: m.code,
          metaKey: m.meta,
          ctrlKey: m.ctrl,
          altKey: m.alt,
          shiftKey: m.shift,
          preventDefault: function () {},
        });
      },
    },
  });
  // The layer sits over the iframe, so it would swallow the design's own
  // scrollbar: leave that strip uncovered so it can be grabbed and dragged.
  function fitLayer() {
    layer.style.right = scrollbar * view.scale + 'px';
  }
  function renderScreens() {
    view.layout();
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

  // ---------- modes and tools ----------
  // View: the design works as itself (taps navigate). Edit: Select or Note.
  var editTool = 'select';
  var SHAPE_TOOLS = ['rectangle', 'ellipse', 'line', 'arrow'];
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
    setTool(m === 'view' ? 'interact' : editTool);
  }
  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      setMode(b.dataset.mode);
    });
  });
  function setTool(t) {
    tool = t;
    if (t !== 'interact') editTool = t;
    document.querySelectorAll('[data-tool]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.tool === t);
    });
    layer.classList.toggle('interact', t === 'interact');
    layer.classList.toggle('text-tool', t === 'text' || t === 'addtext');
    layer.classList.toggle('draw-tool', t === 'draw' || SHAPE_TOOLS.indexOf(t) >= 0);
    sendState();
  }
  document.querySelectorAll('[data-tool]').forEach(function (b) {
    b.addEventListener('click', function () {
      setTool(b.dataset.tool);
    });
  });

  function setDevice(dv) {
    view.device = dv;
    $('sizer').classList.toggle('phone', dv === 'phone');
    view.layout();
    document.querySelectorAll('[data-device]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.device === dv);
    });
    try {
      localStorage.setItem('pad.device.' + slug, dv);
    } catch (e) {
      /* private mode */
    }
  }
  document.querySelectorAll('[data-device]').forEach(function (b) {
    b.addEventListener('click', function () {
      setDevice(b.dataset.device);
    });
  });

  // ---------- pointer on the layer ----------
  // The frame half does the picking and dragging; it gets each event as a point in the
  // design's own pixels (x, y) and in screen pixels (cx, cy), which stay true while the
  // stage scrolls under a drag.
  var forwarding = false; // the pointer went down on the design: its moves and release go to the frame
  function forward(phase, e) {
    var pt = local(e);
    link.send('pointer', {
      phase: phase,
      x: pt.x,
      y: pt.y,
      cx: e.clientX,
      cy: e.clientY,
      pointerType: e.pointerType,
      button: e.button,
      primary: e.isPrimary,
      shift: e.shiftKey,
    });
  }
  layer.addEventListener('pointerdown', function (e) {
    if (tool === 'interact' || e.button > 0 || e.target.closest('.note')) return;
    if (!screen) {
      toast('This view isn’t one of the screens. Pick one from the list to edit it.', 3500);
      return;
    }
    if (tool === 'text' || tool === 'addtext') {
      e.preventDefault();
      if (tool === 'text') startNote(local(e), '');
      else startAddText(local(e));
      return;
    }
    if (tool !== 'select') e.preventDefault();
    forwarding = true;
    layer.setPointerCapture(e.pointerId);
    forward('down', e);
  });
  layer.addEventListener('pointermove', function (e) {
    if (tool !== 'interact' && (forwarding || e.pointerType === 'mouse')) forward('move', e);
  });
  ['up', 'cancel'].forEach(function (phase) {
    layer.addEventListener('pointer' + phase, function (e) {
      if (!forwarding || !e.isPrimary) return;
      forwarding = false;
      forward(phase, e);
    });
  });
  layer.addEventListener('pointerleave', function (e) {
    if (e.pointerType === 'mouse' && !forwarding) forward('leave', e);
  });
  layer.addEventListener(
    'wheel',
    function (e) {
      if (tool === 'interact') return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) return; // zoom: handled on the stage
      var unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? layer.clientHeight : 1;
      var pt = local(e);
      link.send('wheel', { x: pt.x, y: pt.y, dx: e.deltaX * unit, dy: e.deltaY * unit });
    },
    { passive: false },
  );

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
      sendState();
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
  // Notes and added text are typed in this page, in a box over the design. The frame half
  // says what the box is on (`locate`) and draws the pin once the note is a change.
  var notesLayer = el('div', 'notes', layer);
  /**
   * A box to type in at `pt` (design pixels). `done(text)` gets the trimmed text when it is
   * saved (Enter, or leaving the box) and null when it is dropped (Escape, or left empty).
   */
  function noteBox(pt, placeholder, value, done) {
    var n = el('div', 'note draft', notesLayer);
    n.style.left = pt.x + 'px';
    n.style.top = pt.y + 'px';
    var ta = el('textarea', 'note-draft', n);
    ta.placeholder = placeholder;
    ta.value = value;
    addMic(n, ta);
    var ended = false;
    var finish = function (save) {
      if (ended) return;
      if (save && endWhenWordsLand(ta, finishSaving)) return;
      ended = true;
      micOff();
      var text = ta.value.trim();
      n.remove();
      done(save && text ? text : null);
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
    ta.addEventListener('blur', finishSaving);
    n.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });
    // Focus inside the tap itself: a deferred focus loses the first keystrokes,
    // and phones only raise the keyboard for a focus made during the gesture.
    ta.focus();
  }
  function startNote(pt, text) {
    // Asked at the tap, so the note is pinned to what was under it then.
    var where = link.ask('locate', pt);
    noteBox(pt, 'Write a note', text, function (typed) {
      setTool('select');
      if (typed === null) return;
      where.then(function (at) {
        post({
          kind: 'note',
          target: at.target,
          text: typed,
          offset: { x: Math.round(pt.x - at.left), y: Math.round(pt.y - at.top) },
        });
      }, fail);
    });
  }
  // Lands as the last child of the element tapped, so tapping a chat area adds a line to it.
  function startAddText(pt) {
    var where = link.ask('locate', pt);
    noteBox(pt, 'Type new text', '', function (typed) {
      setTool('select');
      if (typed === null) return;
      where.then(function (at) {
        post({ kind: 'add', target: at.target, text: typed });
      }, fail);
    });
  }
  function patchNote(c, fields) {
    Object.assign(c, fields);
    ownPending = true;
    queue
      .add('patch', { id: c.id, fields: fields })
      .then(function () {
        return refresh();
      })
      .catch(fail);
  }
  function editNote(c, pt) {
    hiddenNote = c.id;
    sendState();
    noteBox(pt, '', c.text, function (typed) {
      hiddenNote = null;
      if (typed !== null && typed !== c.text) patchNote(c, { text: typed });
      sendState();
    });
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
  // The dictate chord, as the app around this page has it set (`pad:chord`).
  // It is the app's, so it never reaches the editor's own shortcuts — ⌘D here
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
    if (!e.fromFrame) reportKey(e, 'down');
    if (isDictChord(e)) {
      e.preventDefault();
      return;
    }
    var typing = e.target && /^(TEXTAREA|INPUT)$/.test(e.target.tagName);
    var mod = e.metaKey || e.ctrlKey,
      k = e.key.toLowerCase();
    if (mod && !e.altKey && (k === '=' || k === '+' || k === '-' || k === '0')) {
      e.preventDefault();
      if (k === '0') view.setZoom(1);
      else view.setZoom(view.zoom * (k === '-' ? 1 / 1.25 : 1.25));
      return;
    }
    if (typing) return;
    // Keys that act on the selection go to the frame half, which knows what is selected now.
    // What this page knows of it arrives a moment later, and only decides whether the
    // browser's own use of the key (Tab, the arrows, ⌘D) is taken away.
    var selecting = tool === 'select';
    if (mod && !e.altKey) {
      if (k === 'z' && !e.shiftKey) undo();
      else if ((k === 'z' && e.shiftKey) || k === 'y') redo();
      else if (k === 'd' && selecting) {
        command('duplicate');
        if (!selection) return;
      }
      // Send is pressed in this page: a key the design's frame reports never sends.
      else if (k === 'enter' && !e.fromFrame) $('send').click();
      else return;
      e.preventDefault();
      return;
    }
    if (e.altKey) return;
    var editingOn = tool !== 'interact';
    if (k === '?' || (k === '/' && e.shiftKey)) toggleHelp();
    else if (k === 'escape') {
      if (!$('help').hidden) toggleHelp(false);
      else command('deselect');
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
    } else if (!selecting) return;
    else if (k === 'delete' || k === 'backspace') command('delete');
    else if (k.indexOf('arrow') === 0) command('nudge', { key: k, step: e.shiftKey ? 10 : 1 });
    else if (k === 'enter' && e.shiftKey) command('select', { which: 'parent' });
    else if (k === 'enter') command('edit');
    else if (k === 'tab') command('select', { which: e.shiftKey ? 'prev' : 'next' });
    else return;
    if (selection) e.preventDefault();
  }

  function toggleHelp(open) {
    var h = $('help');
    h.hidden = open === undefined ? !h.hidden : !open;
  }
  document.addEventListener('keydown', onKey, true);

  // ---------- offline ----------
  // The worker keeps this page and the Pad's state readable offline, and the queue holds what
  // was changed. The design itself is not kept: its frame is sandboxed, which puts it outside
  // any worker, so offline the stage says so and the frame loads again when the link is back.
  if (navigator.serviceWorker) navigator.serviceWorker.register('../../sw.js').catch(fail);
  window.addEventListener('online', function () {
    queue.flush();
    if (!link.alive()) reloadFrame();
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
      if (FRAME_SRC === null) FRAME_SRC = d.files;
      var prevRev = state.rev;
      state = queue.overlay(d);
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
      else sendState();
      renderPanel();
      renderScreens();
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
    var sig2 = JSON.stringify([
      state.screens,
      state.changes,
      state.batches,
      sending,
      held,
      hostSends,
    ]);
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
  function send() {
    sending = true;
    renderPanel();
    queue.add('send', { batch: PadQueue.newId() }).then(function (landed) {
      sending = false;
      if (landed) toast('Sent to the chat');
      return refresh();
    }, fail);
  }
  $('send').addEventListener('click', function () {
    // An app too old to send for this page never says it can, so the press says why.
    if (!hostSends) return toast('Update Patch to send', 5000);
    // ⌘Enter with the list closed: the design can record a change too, so what goes is seen first.
    if (panel.hidden) return togglePanel(true);
    // Text still being typed into the design goes with this Send: the frame half is told to
    // finish it, and the press waits for it to say the text is in.
    if (!editingText) return send();
    afterEditing = send;
    command('commit');
  });

  function togglePanel(open) {
    panel.hidden = open === undefined ? !panel.hidden : !open;
    try {
      localStorage.setItem('pad.panel', panel.hidden ? '0' : '1');
    } catch (e) {
      /* ignore */
    }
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
      goFrame(screenUrl(screen.path));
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
