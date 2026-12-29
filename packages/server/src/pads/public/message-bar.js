// The message bar: what the user types or dictates to the chat, and Send. Its text goes with the
// pending changes, or on its own. What is not sent yet is kept on this device.
'use strict';

var PadMessageBar = (function () {
  var HINT = { rec: 'Listening…', busy: 'Transcribing…' };

  /** `key` names the unsent text in localStorage; `send()` is Send, pressed with its words all in. */
  function create(key, dictation, send) {
    var field = document.getElementById('messageField'),
      box = document.getElementById('message'),
      button = document.getElementById('send');
    var touch = matchMedia('(pointer: coarse)');
    var changes = 0,
      sending = false,
      mic = '';

    function text() {
      return box.value.trim();
    }
    function render() {
      button.disabled = sending || !(changes || text() || mic === 'rec' || mic === 'busy');
    }
    function set(value) {
      box.value = value;
      box.dispatchEvent(new Event('input'));
    }
    function press() {
      var waiting = dictation.endWhenWordsLand(box, function (heard) {
        if (heard) press();
      });
      if (!waiting) send();
    }

    box.value = localStorage.getItem(key) || '';
    box.addEventListener('input', function () {
      if (box.value) localStorage.setItem(key, box.value);
      else localStorage.removeItem(key);
      render();
    });
    box.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        dictation.cancel(box);
        box.blur();
      }
      if (e.key !== 'Enter' || e.isComposing) return;
      // A phone's keyboard has no Shift Enter, so its Enter is a new line.
      if (!(e.metaKey || e.ctrlKey) && (e.shiftKey || touch.matches)) return;
      e.preventDefault();
      button.click();
    });
    dictation.addMic(field, box, function (state) {
      mic = state;
      box.placeholder = HINT[state] || 'Message';
      field.classList.toggle('rec', state === 'rec');
      render();
    });
    document.getElementById('messageCancel').addEventListener('click', function () {
      dictation.cancel(box);
    });
    button.addEventListener('click', press);
    render();

    return {
      text: text,
      clear: function () {
        set('');
      },
      /** Words dictated into a box that has gone. */
      take: function (words) {
        PadDictation.insert(box, words);
      },
      update: function (pending, isSending) {
        changes = pending;
        sending = isSending;
        render();
      },
    };
  }

  return { create: create };
})();
