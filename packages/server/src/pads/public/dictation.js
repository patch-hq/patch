// The mic on every box typed in on this page: the note boxes and the message bar. Recording and
// transcription live in the surface framing the editor, which owns the mic permission and the
// API credential; this page asks it to start and stop, and puts the words it sends back in the
// box. One recording at a time, as there is one microphone.
'use strict';

var PadDictation = (function () {
  var ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/></svg>';

  function ask(action) {
    window.parent.postMessage({ type: 'pad:dictate', action: action }, '*');
  }

  /** Put words at the caret, spaced from what is before them. */
  function insert(ta, words) {
    var a = ta.selectionStart,
      v = ta.value;
    var lead = a > 0 && !/\s$/.test(v.slice(0, a)) ? ' ' : '';
    ta.value = v.slice(0, a) + lead + words + v.slice(ta.selectionEnd);
    ta.selectionStart = ta.selectionEnd = a + lead.length + words.length;
    ta.dispatchEvent(new Event('input'));
    ta.focus();
  }

  /**
   * `toast(text, ms)` says why a dictation failed. `unclaimed(words)` takes words whose box has
   * gone: it was closed, or the page was left and has come back.
   */
  function create(toast, unclaimed) {
    var live = null; // the dictation under way: { ta, btn, state, onState, watch, then }

    function show(d, cls) {
      d.btn.className = cls ? 'mic ' + cls : 'mic';
      if (d.onState) d.onState(cls);
    }
    function stop() {
      live.state = 'transcribing';
      show(live, 'busy');
      ask('stop');
    }
    // Scrolled out of this frame's view, the box's dictation shows in the app's pop-up instead.
    function watchInView(ta) {
      var io = new IntersectionObserver(function (entries) {
        window.parent.postMessage(
          { type: 'pad:dictate-visible', visible: entries[entries.length - 1].isIntersecting },
          '*',
        );
      });
      io.observe(ta);
      return io;
    }

    /** A mic for `ta`, added to `host`. `onState` is told 'rec', 'busy', 'err' or '' as it changes. */
    function addMic(host, ta, onState) {
      var b = document.createElement('button');
      b.className = 'mic';
      b.type = 'button';
      b.title = 'Dictate';
      b.setAttribute('aria-label', 'Dictate');
      b.innerHTML = ICON;
      host.appendChild(b);
      // The box keeps the focus it has: leaving a note box ends the note.
      b.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        e.stopPropagation();
      });
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (live) {
          if (live.ta === ta && live.state === 'recording') stop();
          return;
        }
        live = { ta: ta, btn: b, state: 'recording', onState: onState, watch: watchInView(ta) };
        show(live, 'rec');
        ask('start');
      });
    }

    /** Throw away the dictation into `ta`, if there is one. */
    function cancel(ta) {
      if (!live || live.ta !== ta) return;
      ask('cancel');
      end('');
    }
    function end(cls) {
      var d = live;
      live = null;
      d.watch.disconnect();
      show(d, cls);
      return d;
    }

    /**
     * What is typed in `ta` is wanted now, with a dictation into it still in flight: the recording
     * stops and `then(heard)` runs once its words are in the box, or it has ended without any.
     * False when there is nothing to wait for.
     */
    function endWhenWordsLand(ta, then) {
      if (!live || live.ta !== ta) return false;
      if (live.state === 'recording') stop();
      live.then = then;
      return true;
    }

    /** The mic the dictate chord means: the one recording, else the focused box's. */
    function micInHand() {
      if (live) return live.btn;
      var box = document.activeElement;
      return box && box.tagName === 'TEXTAREA' ? box.parentNode.querySelector('button.mic') : null;
    }

    window.addEventListener('message', function (e) {
      var d = e.data;
      if (e.source !== window.parent || !d) return;
      if (d.type === 'pad:dictate-toggle' || d.type === 'pad:dictate-chord') {
        var btn = micInHand();
        var result = !btn ? 'no-box' : live && live.state === 'recording' ? 'stopped' : 'started';
        if (btn) btn.click();
        if (d.type === 'pad:dictate-chord')
          window.parent.postMessage({ type: 'pad:dictate-chord-result', result: result }, '*');
        return;
      }
      if (d.type !== 'pad:dictation') return;
      var failed = d.status === 'error';
      var words = failed ? '' : d.text || '';
      var was = live && end(failed ? 'err' : '');
      if (failed) {
        if (was) was.btn.title = 'Dictation failed: ' + d.message;
        toast('Dictation failed: ' + d.message, 6000);
      }
      if (words) {
        if (was && was.ta.isConnected) insert(was.ta, words);
        else unclaimed(words);
      }
      if (was && was.then) was.then(words !== '');
    });

    return {
      addMic: addMic,
      cancel: cancel,
      endWhenWordsLand: endWhenWordsLand,
      /** Whether the dictate chord has a mic here to toggle. */
      ready: function () {
        return micInHand() !== null;
      },
    };
  }

  return { create: create, insert: insert };
})();
