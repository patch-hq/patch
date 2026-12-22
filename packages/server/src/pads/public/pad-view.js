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
   * Returns the view. `scale` is screen pixels per design pixel. The design is in an opaque
   * origin, so what the view needs from it (whether it scrolls as a page, a pinch made inside
   * it) arrives through `newDocument`, `pageScrolls` and `frameGesture` (see frame-link.js).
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
      scrollStage: scrollStage,
      newDocument: function () {
        page = false;
        layout();
      },
      pageScrolls: function () {
        if (page) return;
        page = true;
        layout();
      },
      frameGesture: frameGesture,
    };
    var zoomScreen = null,
      page = false; // the document scrolls as a page; once seen, it stays one until the screen or file changes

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
      if (view.device === 'desktop' && !page) h = Math.min(h, w);
      view.scale = fit * view.zoom;
      wrap.style.width = w + 'px';
      wrap.style.height = h + 'px';
      wrap.style.transform = 'scale(' + view.scale + ')';
      sizer.style.width = w * view.scale + 'px';
      sizer.style.height = h * view.scale + 'px';
      wrap.dataset.scale = String(view.scale);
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

    // Pinch (two touches) and Ctrl/Cmd-wheel zoom, whatever is under the fingers. A pinch is
    // { x, y, d }: the midpoint in page coordinates and the distance between the fingers.
    var pinch = null;
    function pinchStart(p) {
      pinch = { d0: p.d, z0: view.zoom, zooming: false, at: contentAt(p.x, p.y) };
    }
    function pinchMove(p) {
      var ratio = p.d / pinch.d0;
      // Two fingers sliding together pan the zoomed screen. Their spacing drifts a little
      // while they slide, so it only counts as a zoom once it clearly changes.
      if (Math.abs(ratio - 1) > 0.12) pinch.zooming = true;
      setZoom(pinch.zooming ? pinch.z0 * ratio : pinch.z0, p.x, p.y, pinch.at);
    }
    function wheelZoom(x, y, deltaY) {
      setZoom(view.zoom * Math.exp(-deltaY * 0.01), x, y);
    }
    function bindGestures(target) {
      function pair(e) {
        var a = e.touches[0],
          b = e.touches[1];
        return {
          d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
          x: (a.clientX + b.clientX) / 2,
          y: (a.clientY + b.clientY) / 2,
        };
      }
      target.addEventListener(
        'touchstart',
        function (e) {
          if (e.touches.length === 2) pinchStart(pair(e));
        },
        { passive: true },
      );
      target.addEventListener(
        'touchmove',
        function (e) {
          if (!pinch || e.touches.length !== 2) return;
          e.preventDefault();
          pinchMove(pair(e));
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
          wheelZoom(e.clientX, e.clientY, e.deltaY);
        },
        { passive: false },
      );
    }
    // The same gestures made inside the design, reported by its frame half in the design's
    // own pixels: { kind, x, y, d } where d is the finger distance or the wheel's deltaY.
    function frameGesture(g) {
      var r = frame.getBoundingClientRect();
      var x = r.left + g.x * view.scale,
        y = r.top + g.y * view.scale;
      if (g.kind === 'wheel') wheelZoom(x, y, g.d);
      else if (g.kind === 'pinch-start') pinchStart({ x: x, y: y, d: g.d * view.scale || 1 });
      else if (pinch) pinchMove({ x: x, y: y, d: g.d * view.scale || 1 });
    }

    // What the design could not take of a scroll, in input pixels: the stage scrolls on.
    function scrollStage(dx, dy) {
      stage.scrollLeft += dx;
      stage.scrollTop += dy;
    }

    return view;
  }

  window.PadView = { create: create };
})();
