// The sound of a ringing timer: three short beeps, repeated until stopped.
// Returns the stop function. A browser that has not yet let the page make sound
// leaves the context suspended; resume() rejecting is not swallowed.

export function startAlarm(): () => void {
  const ctx = new window.AudioContext();
  const beepBurst = (): void => {
    const t0 = ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.2, t0 + i * 0.3);
      gain.gain.setValueAtTime(0, t0 + i * 0.3 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + i * 0.3);
      osc.stop(t0 + i * 0.3 + 0.2);
    }
  };
  void ctx.resume().then(beepBurst);
  const h = setInterval(beepBurst, 1500);
  return () => {
    clearInterval(h);
    void ctx.close();
  };
}
