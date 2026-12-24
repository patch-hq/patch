// The page's end of the link to a design. The design runs in an opaque origin with its frame
// half (pad-frame.js) beside it, and its own scripts share that window, so everything arriving
// here is untrusted: a message is taken only from the frame's own window, only if its type is
// listed in SHAPES, and only the listed fields are kept, each checked and capped in size.
(function () {
  'use strict';

  function str(max) {
    return function (v) {
      return typeof v === 'string' && v.length <= max;
    };
  }
  function num(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function bool(v) {
    return typeof v === 'boolean';
  }
  function oneOf(list) {
    return function (v) {
      return list.indexOf(v) >= 0;
    };
  }
  function optional(check) {
    return function (v) {
      return v === undefined || v === null || check(v);
    };
  }
  function listOf(max, check) {
    var list = function (v) {
      return Array.isArray(v) && v.length <= max && v.every(check);
    };
    if (check.read) {
      list.read = function (v) {
        return v.map(check.read);
      };
    }
    return list;
  }
  /** A plain object with these fields; `read` returns a copy holding nothing else. */
  function shape(spec) {
    var keys = Object.keys(spec);
    var check = function (v) {
      return (
        typeof v === 'object' &&
        v !== null &&
        !Array.isArray(v) &&
        keys.every(function (k) {
          return spec[k](v[k]);
        })
      );
    };
    check.read = function (v) {
      if (!check(v)) return null;
      var out = {};
      keys.forEach(function (k) {
        var field = spec[k];
        if (v[k] !== undefined && v[k] !== null) out[k] = field.read ? field.read(v[k]) : v[k];
      });
      return out;
    };
    return check;
  }

  var id = str(64);
  var target = shape({ selector: str(2000), label: str(300), context: str(400) });
  var point = function (v) {
    return Array.isArray(v) && v.length === 2 && num(v[0]) && num(v[1]);
  };
  // The changes a design's frame half may record. Notes and added text are typed into the
  // page's own boxes, so they never arrive from the frame.
  var CHANGES = {
    move: shape({ kind: oneOf(['move']), target: target, dx: num, dy: num }),
    resize: shape({
      kind: oneOf(['resize']),
      target: target,
      fromWidth: num,
      fromHeight: num,
      width: num,
      height: num,
      fontSize: optional(num),
    }),
    text: shape({ kind: oneOf(['text']), target: target, before: str(20000), after: str(20000) }),
    delete: shape({ kind: oneOf(['delete']), target: target }),
    duplicate: shape({ kind: oneOf(['duplicate']), target: target }),
    draw: shape({
      kind: oneOf(['draw']),
      target: target,
      color: function (v) {
        return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
      },
      width: function (v) {
        return num(v) && v > 0 && v <= 64;
      },
      over: listOf(8, str(300)),
      shape: optional(oneOf(['rectangle', 'ellipse', 'line', 'arrow'])),
      points: listOf(1500, point),
    }),
  };
  var change = function (v) {
    return (
      typeof v === 'object' && v !== null && CHANGES.hasOwnProperty(v.kind) && CHANGES[v.kind](v)
    );
  };
  change.read = function (v) {
    return CHANGES[v.kind].read(v);
  };

  var SHAPES = {
    hello: shape({}),
    location: shape({ path: str(2000), hash: str(2000) }),
    metrics: shape({ scrollbar: num, pageScrolls: bool }),
    selection: shape({ label: optional(str(300)) }),
    editing: shape({ on: bool }),
    pass: shape({ on: bool }),
    change: shape({ change: change }),
    'note-moved': shape({ id: id, offset: shape({ x: num, y: num }) }),
    'note-open': shape({ id: id, x: num, y: num }),
    'note-remove': shape({ id: id }),
    located: shape({ id: id, target: target, left: num, top: num }),
    scroll: shape({
      id: id,
      positions: listOf(100, shape({ sel: optional(str(2000)), top: num })),
    }),
    'scroll-rest': shape({ dx: num, dy: num }),
    gesture: shape({
      kind: oneOf(['pinch-start', 'pinch-move', 'wheel']),
      x: num,
      y: num,
      d: num,
    }),
    key: shape({
      key: str(32),
      code: str(32),
      meta: bool,
      ctrl: bool,
      alt: bool,
      shift: bool,
    }),
    open: shape({ url: str(4000) }),
  };

  /** The checked copy of a message from the frame, or null. */
  function read(data) {
    if (typeof data !== 'object' || data === null || typeof data.type !== 'string') return null;
    var name = data.type.replace(/^padframe:/, '');
    if (name === data.type || !SHAPES.hasOwnProperty(name)) return null;
    var body = SHAPES[name].read(data);
    return body && { name: name, body: body };
  }

  /**
   * o: { frame, view, toast(msg, ms), on: { <name>(body) }, onDocument(), onDead(), onRefused(where) }
   * `onDocument` is called when a new design document says hello, `onDead` when the frame
   * finishes loading something that never did (no connection, or not a design page), and
   * `onRefused` when the design sent its own frame to another site and the browser refused
   * it. After either, nothing can be asked of the frame until a design loads in it again.
   * Returns { send(name, fields), ask(name, fields), alive() }.
   */
  function connect(o) {
    var frame = o.frame;
    var greeted = false; // by the document now loading
    var refused = false; // the frame holds the browser's own page for an address it refused
    var alive = false; // the frame holds a design that has said hello
    var asked = {};
    var askId = 0;
    function dropAsked(why) {
      var waiting = asked;
      asked = {};
      Object.keys(waiting).forEach(function (n) {
        waiting[n].reject(new Error(why));
      });
    }
    function send(name, fields) {
      frame.contentWindow.postMessage(Object.assign({ type: 'padframe:' + name }, fields), '*');
    }
    var own = {
      hello: function () {
        greeted = alive = true;
        dropAsked('The screen changed');
        o.view.newDocument();
        o.onDocument();
      },
      metrics: function (m) {
        if (m.pageScrolls) o.view.pageScrolls();
      },
      gesture: function (m) {
        o.view.frameGesture(m);
      },
      'scroll-rest': function (m) {
        o.view.scrollStage(m.dx, m.dy);
      },
      open: function (m) {
        openOutside(m.url, o.toast);
      },
    };
    function answer(m) {
      var waiting = asked[m.id];
      delete asked[m.id];
      if (waiting) waiting.resolve(m);
    }
    own.located = own.scroll = answer;
    window.addEventListener('message', function (e) {
      if (e.source !== frame.contentWindow) return;
      var m = read(e.data);
      if (!m) return;
      if (own[m.name]) own[m.name](m.body);
      if (o.on[m.name]) o.on[m.name](m.body);
    });
    frame.addEventListener('load', function () {
      if (!greeted && !refused) {
        alive = false;
        dropAsked('This screen did not load');
        o.onDead();
      }
      greeted = refused = false;
    });
    // The page is served with `frame-src 'self'`, so the frame can only ever hold this
    // server's pages. Whatever the frame half did not cancel (a script setting location) is
    // refused by the browser, which names only the site it was headed for.
    document.addEventListener('securitypolicyviolation', function (e) {
      if (e.effectiveDirective !== 'frame-src') return;
      refused = true;
      alive = false;
      dropAsked('The screen was left');
      o.onRefused(e.blockedURI);
    });
    return {
      send: send,
      alive: function () {
        return alive;
      },
      /** A request the frame answers with the same id (`locate` → `located`, `save-scroll` → `scroll`). */
      ask: function (name, fields) {
        return new Promise(function (resolve, reject) {
          if (!alive) return reject(new Error('This screen has not loaded'));
          var n = 'q' + ++askId;
          asked[n] = { resolve: resolve, reject: reject };
          send(name, Object.assign({ id: n }, fields));
        });
      },
    };
  }

  // A design's link opens in a new window: a new tab on the web, the system browser on
  // desktop and Android. Only an http(s) address, and only while the person's tap is live.
  function openOutside(url, toast) {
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

  window.PadFrameLink = { connect: connect, read: read };
})();
