// The read-only page a shared Pad opens in.
(async () => {
  const base = location.pathname.replace(/\/?$/, '/');
  const frame = document.getElementById('view');
  const say = (message) => {
    const el = document.getElementById('err');
    el.hidden = false;
    el.textContent = message;
  };
  try {
    const r = await fetch(base + 'api');
    if (!r.ok) throw new Error('This Pad is not shared (' + r.status + ')');
    const pad = await r.json();
    document.title = pad.name;
    document.getElementById('name').textContent = pad.name;
    const nav = document.getElementById('screens');
    let current = null;
    const view = PadView.create({
      stage: frame.closest('main'),
      sizer: document.getElementById('sizer'),
      wrap: document.getElementById('wrap'),
      frame,
      device: pad.device,
      screen: () => current,
    });
    // The design's frame half reports its links, its pinches and whether it scrolls as a
    // page; a shared Pad is only looked at, so the design keeps its own pointer.
    const link = PadFrameLink.connect({
      frame,
      view,
      toast: say,
      on: {},
      onDocument: () => {
        document.getElementById('err').hidden = true;
        link.send('state', {
          tool: 'interact',
          changes: [],
          hiddenNote: null,
          chord: null,
          scale: view.scale,
        });
      },
      onDead: () => say('This screen did not load'),
      onRefused: () => {
        frame.src = frame.getAttribute('src');
      },
    });
    const show = (s, btn) => {
      nav.querySelectorAll('button').forEach((b) => b.removeAttribute('aria-current'));
      btn.setAttribute('aria-current', 'true');
      const [file, hash] = s.path.split('#');
      current = s;
      view.layout();
      frame.src =
        base + 'f/' + file.split('/').map(encodeURIComponent).join('/') + (hash ? '#' + hash : '');
    };
    pad.screens.forEach((s, i) => {
      const b = document.createElement('button');
      b.textContent = s.name;
      b.onclick = () => show(s, b);
      nav.appendChild(b);
      if (i === 0) show(s, b);
    });
    if (!pad.screens.length) throw new Error('This Pad has no screens');
  } catch (e) {
    say(e.message);
  }
})();
