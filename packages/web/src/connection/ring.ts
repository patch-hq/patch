import { getDesktopBridge } from '../lib/desktopBridge.js';

/** One short 880 Hz tone (spec/14 § Manager incoming-call UX); the 0.001 floors are not silence, since `exponentialRampToValueAtTime` cannot target 0. */
function playChime(): void {
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;
  const ctx = new Ctx();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 880;
  osc.type = 'sine';
  gain.gain.setValueAtTime(0.001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.05);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.7);
}

/** Raise the window and chime. In the desktop shell `window.focus()` cannot foreground a backgrounded window, so the main process does it. */
export function ringIncoming(): void {
  const bridge = getDesktopBridge();
  if (bridge?.requestRaise) bridge.requestRaise();
  else window.focus();
  try {
    playChime();
  } catch (err) {
    console.warn('[patch] incoming-call chime failed:', (err as Error).message);
  }
}
