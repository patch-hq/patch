// How a Pad screen is sized, zoomed and scrolled. Shared by the editor and the shared view.
//
//   stage (scrolls)  >  sizer (the scaled size)  >  wrap (laid out at the screen's size, scaled)  >  frame
//
// A screen lays out at a set width and is never reflowed narrower: a Phone is 390 wide (or the
// real phone's own width), a Desktop screen is the width it declares or at least 1024. A stage
// narrower than that shrinks the whole screen to fit ("fit"); zoom multiplies that. The frame's
// height is the stage's, in screen units, so the screen opens filling the stage. A Desktop screen
// is also never taller than it is wide, so a narrow stage does not turn an app shell into a portrait
// strip, unless its document scrolls as a page: then it gets the whole stage height.
(function () {
  'use strict';
  var PHONE_WIDTH = 390,
    DESKTOP_WIDTH = 1024,
    ZOOM_MAX = 5;
  var narrow = matchMedia('(max-width: 760px)');

  /**
   * o: { stage, sizer, wrap, frame, device, screen(), onLayout(), toast(msg) }
   * Returns the view: { scale, zoom, device, layout, setZoom, bindGestures, scrollBy }.
   * `scale` is screen pixels per design pixel.
   */
  function create(o) {
    var stage = o.stage,
      sizer = o.sizer,
      wrap = o.wrap,
      frame = o.frame;
    var view = {
      scale: 1,
      zoom: 1,
      device: o.device || 'desktop',
      layout: layout,
      setZoom: setZoom,
      bindGestures: bindGestures,
      scrollBy: scrollBy,
    };
    var zoomScreen = null,
      page = false; // the document scrolls as a page; once seen, it stays one until the screen or file changes
    frame.addEventListener('load', function () {
      page = false;
      layout();
    });

    function layout() {
      var screen = o.screen(),
        avail = stage.clientWidth;
      if (screen && screen.id !== zoomScreen) {
        view.zoom = 1;
        page = false;
        zoomScreen = screen.id;
      }
      var w =
        view.device === 'phone'
          ? narrow.matches
            ? avail
            : PHONE_WIDTH
          : (screen && screen.width) || Math.max(DESKTOP_WIDTH, avail);
      var fit = avail > 0 ? Math.min(1, avail / w) : 1;
      var gap = 2 * (parseFloat(getComputedStyle(sizer).marginTop) || 0);
      var h = Math.max(0, stage.clientHeight - gap) / fit;
      // A sandboxed design (the shared view) can't be read, so it can't be told apart from a page.
      var d = frame.contentDocument;
      var capped = view.device === 'desktop' && !page && d !== null;
      if (capped) h = Math.min(h, w);
      view.scale = fit * view.zoom;
      wrap.style.width = w + 'px';
      wrap.style.height = h + 'px';
      wrap.style.transform = 'scale(' + view.scale + ')';
      sizer.style.width = w * view.scale + 'px';
      sizer.style.height = h * view.scale + 'px';
      wrap.dataset.scale = String(view.scale);
      if (capped && d.documentElement.scrollHeight > d.documentElement.clientHeight + 1) {
        page = true;
        return layout();
      }
      if (o.onLayout) o.onLayout();
    }
    new ResizeObserver(layout).observe(stage);

    // The content point under page position (px, py), in design pixels.
    function contentAt(px, py) {
      var r = sizer.getBoundingClientRect();
      return { x: (px - r.left) / view.scale, y: (py - r.top) / view.scale };
    }
    // Zoom multiplies the fit scale (1 = fit). The content point `at` (default: the one under
    // (cx, cy)) ends up under (cx, cy), so one call zooms and pans.
    function setZoom(z, cx, cy, at) {
      z = Math.min(ZOOM_MAX, Math.max(1, z));
      if (cx === undefined) {
        var s = stage.getBoundingClientRect();
        cx = s.left + s.width / 2;
        cy = s.top + s.height / 2;
      }
      at = at || contentAt(cx, cy);
      var changed = z !== view.zoom;
      view.zoom = z;
      if (changed) layout();
      var r = sizer.getBoundingClientRect();
      stage.scrollLeft += r.left + at.x * view.scale - cx;
      stage.scrollTop += r.top + at.y * view.scale - cy;
      if (changed && o.toast) o.toast(Math.round(z * 100) + '%');
    }

    // Pinch (two touches) and Ctrl/Cmd-wheel zoom, whatever is under the fingers. `toPage` maps
    // a point in `target`'s own coordinates to the page's (the frame's document needs it).
    function bindGestures(target, toPage) {
      var page =
        toPage ||
        function (x, y) {
          return { x: x, y: y };
        };
      var pinch = null;
      function pair(e) {
        var a = page(e.touches[0].clientX, e.touches[0].clientY),
          b = page(e.touches[1].clientX, e.touches[1].clientY);
        return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      }
      target.addEventListener(
        'touchstart',
        function (e) {
          if (e.touches.length !== 2) return;
          var p = pair(e);
          pinch = { d0: p.d, z0: view.zoom, zooming: false, at: contentAt(p.x, p.y) };
        },
        { passive: true },
      );
      target.addEventListener(
        'touchmove',
        function (e) {
          if (!pinch || e.touches.length !== 2) return;
          e.preventDefault();
          var p = pair(e),
            ratio = p.d / pinch.d0;
          // Two fingers sliding together pan the zoomed screen. Their spacing drifts a little
          // while they slide, so it only counts as a zoom once it clearly changes.
          if (Math.abs(ratio - 1) > 0.12) pinch.zooming = true;
          setZoom(pinch.zooming ? pinch.z0 * ratio : pinch.z0, p.x, p.y, pinch.at);
        },
        { passive: false },
      );
      function end(e) {
        if (e.touches.length < 2) pinch = null;
      }
      target.addEventListener('touchend', end, { passive: true });
      target.addEventListener('touchcancel', end, { passive: true });
      target.addEventListener(
        'wheel',
        function (e) {
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          var p = page(e.clientX, e.clientY);
          setZoom(view.zoom * Math.exp(-e.deltaY * 0.01), p.x, p.y);
        },
        { passive: false },
      );
    }

    // Scroll `node` by (dx, dy) input pixels, and the stage by whatever it could not take, as a
    // browser chains a scroll. `perPx` is design pixels per input pixel: a wheel turn moves the
    // design by its own pixels (1), a dragging finger moves it with the finger (1 / scale).
    function scrollBy(node, dx, dy, perPx) {
      var x = node.scrollLeft,
        y = node.scrollTop;
      node.scrollBy({ left: dx * perPx, top: dy * perPx, behavior: 'instant' });
      stage.scrollLeft += dx - (node.scrollLeft - x) / perPx;
      stage.scrollTop += dy - (node.scrollTop - y) / perPx;
    }

    return view;
  }

  // Designs that clip what a person needs to reach are let scroll: a wide table inside a card
  // that clips (overflow:hidden) would leave its right-hand columns unreachable, and a body that
  // clips (a full-screen layout) would leave a taller screen with no way to read it.
  function unclip(d) {
    var w = d.defaultView,
      root = d.documentElement;
    if (!d.body) return;
    var clipped = function (v) {
      return v === 'hidden' || v === 'clip';
    };
    Array.prototype.forEach.call(d.querySelectorAll('table'), function (t) {
      for (var n = t.parentElement; n && n !== d.body && n !== root; n = n.parentElement) {
        if (clipped(w.getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth + 1)
          n.style.overflowX = 'auto';
      }
    });
    var body = clipped(w.getComputedStyle(d.body).overflowY);
    if (
      (body || clipped(w.getComputedStyle(root).overflowY)) &&
      root.scrollHeight > root.clientHeight + 1
    ) {
      root.style.overflowY = 'auto';
      if (body) d.body.style.overflowY = 'visible';
    }
  }

  window.PadView = { create: create, unclip: unclip };
})();
