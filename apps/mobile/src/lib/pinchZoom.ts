// Injected into the artifact WebView so pages that ship a fixed viewport (or
// user-scalable=no) can still be pinch-zoomed: a later value overrides an earlier
// one. The page's width and scale stay its own, as it is laid out for them. Runs
// before the content loads and again on load, since a page may add its meta late.
export const PINCH_ZOOM_JS = `(function () {
  var ZOOM = ', maximum-scale=10, user-scalable=yes';
  function apply() {
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) {
      m = document.createElement('meta');
      m.name = 'viewport';
      m.content = 'width=device-width, initial-scale=1';
      (document.head || document.documentElement).appendChild(m);
    }
    if (!m.content.endsWith(ZOOM)) m.content += ZOOM;
  }
  apply();
  document.addEventListener('DOMContentLoaded', apply);
  window.addEventListener('load', apply);
})(); true;`;
