// This Pad's outbox. A change is stored here before anything else happens to
// it, drawn at once through `overlay`, and sent in order when the server can be
// reached. Every entry is safe to send twice: a change and a batch carry an id
// the device chose, and a patch or remove names the change it acts on.
// An entry unsent an hour after it was made, or refused by the server, is held:
// it is listed with its reason and sent again or discarded only by the user.
'use strict';

var PadQueue = (function () {
  var HOUR = 3600000;
  var FOLDS = ['move', 'resize', 'text'];

  function newId() {
    var b = crypto.getRandomValues(new Uint8Array(6));
    return Array.prototype.map
      .call(b, function (x) {
        return ('0' + x.toString(16)).slice(-2);
      })
      .join('');
  }

  // How each operation reaches the server, and how it reads on the editor's state.
  var SEND = {
    add: function (e) {
      return ['POST', '/changes', e.change];
    },
    patch: function (e) {
      return ['PATCH', '/changes/' + e.id, e.fields];
    },
    remove: function (e) {
      return ['DELETE', '/changes/' + e.id];
    },
    send: function (e) {
      return ['POST', '/send', { id: e.batch, message: e.message }];
    },
  };
  var SHOW = {
    add: function (s, e) {
      var c = e.change;
      var prior =
        FOLDS.indexOf(c.kind) >= 0 &&
        s.changes.filter(function (p) {
          return (
            p.status === 'pending' &&
            p.kind === c.kind &&
            p.screen === c.screen &&
            p.target.selector === c.target.selector
          );
        })[0];
      if (!prior)
        return s.changes.push(Object.assign({}, c, { status: 'pending', createdAt: e.at }));
      var kept = { id: prior.id, createdAt: prior.createdAt };
      if (c.kind === 'text') kept.before = prior.before;
      if (c.kind === 'resize') {
        kept.fromWidth = prior.fromWidth;
        kept.fromHeight = prior.fromHeight;
      }
      Object.assign(prior, c, kept);
    },
    patch: function (s, e) {
      s.changes.forEach(function (c) {
        if (c.id === e.id) Object.assign(c, e.fields);
      });
    },
    remove: function (s, e) {
      s.changes = s.changes.filter(function (c) {
        return c.id !== e.id;
      });
    },
    send: function (s, e) {
      var ids = [];
      s.changes.forEach(function (c) {
        if (c.status !== 'pending') return;
        ids.push(c.id);
        c.status = 'sent';
        c.batch = e.batch;
      });
      s.batches.push({
        id: e.batch,
        sentAt: e.at,
        message: e.message,
        changeIds: ids,
        status: 'sending',
        queued: true,
      });
    },
  };

  /**
   * `key` names the Pad's list in localStorage. `request(method, path, body)`
   * rejects with an error carrying `status` when the server answered with a
   * refusal, and with anything else when it did not answer at all.
   * `onexpire` is called when an entry reaches its hour.
XX
   */
  function create(key, request, onexpire) {
    var running = null;
    var expiry = null;

    function load() {
      return JSON.parse(localStorage.getItem(key) || '[]');
    }
    function save(list) {
      localStorage.setItem(key, JSON.stringify(list));
      var live = list.filter(isLive);
      clearTimeout(expiry);
      if (live.length) {
        expiry = setTimeout(onexpire, Math.min.apply(null, live.map(due)) - Date.now() + 1);
      }
    }
    function due(e) {
      return e.at + HOUR;
    }
    function isLive(e) {
      return !e.error && Date.now() <= due(e);
    }
    function drain() {
      var e = load().filter(isLive)[0];
      if (!e) return Promise.resolve();
      var r = SEND[e.op](e);
      return request(r[0], r[1], r[2]).then(
        function () {
          save(
            load().filter(function (x) {
              return x.n !== e.n;
            }),
          );
          return drain();
        },
        function (err) {
          if (err.status === undefined) return; // no answer: stays, goes again when the link is back
          save(
            load().map(function (x) {
              return x.n === e.n ? Object.assign(x, { error: err.message }) : x;
            }),
          );
          return drain();
        },
      );
    }
    function flush() {
      if (!running) {
        running = drain().then(
          function () {
            running = null;
          },
          function (err) {
            running = null;
            throw err;
          },
        );
      }
      return running;
    }

    return {
      /** Store an operation, try to send, and say whether it has reached the server. */
      add: function (op, fields) {
        var e = Object.assign({ n: newId(), op: op, at: Date.now() }, fields);
        save(load().concat(e));
        return flush().then(function () {
          return !load().some(function (x) {
            return x.n === e.n;
          });
        });
      },
      flush: flush,
      /** The editor's state with everything still held on this device applied. */
      overlay: function (state) {
        var s = {
          changes: state.changes.map(function (c) {
            return Object.assign({}, c);
          }),
          batches: state.batches.slice(),
        };
        load()
          .filter(isLive)
          .forEach(function (e) {
            SHOW[e.op](s, e);
          });
        return Object.assign({}, state, s);
      },
      /** Entries that will not be sent on their own, each with why. */
      held: function () {
        return load()
          .filter(function (e) {
            return !isLive(e);
          })
          .map(function (e) {
            return Object.assign({}, e, { reason: e.error || 'Not sent within an hour' });
          });
      },
      again: function (n) {
        save(
          load().map(function (e) {
            if (e.n !== n) return e;
            delete e.error;
            e.at = Date.now();
            return e;
          }),
        );
        return flush();
      },
      discard: function (n) {
        save(
          load().filter(function (e) {
            return e.n !== n;
          }),
        );
      },
    };
  }

  return { create: create, newId: newId };
})();
