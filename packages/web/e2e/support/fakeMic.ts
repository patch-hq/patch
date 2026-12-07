/**
 * An init script that stands in for the microphone: a real MediaStream from Web
 * Audio. Like a real mic it never stops delivering audio, so a tone of `toneMs`,
 * spoken once frames are flowing (`window.__spokeAt` says when), is followed by continuing silence (a graph with nothing running emits
 * no frames at all, and dictation would never see the quiet that ends an utterance).
 */
export function fakeMicScript(toneMs = 0): string {
  return `
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    await ctx.resume(); // a suspended context emits no frames
    const dest = ctx.createMediaStreamDestination();
    const quiet = ctx.createConstantSource();
    quiet.offset.value = 0;
    quiet.connect(dest);
    quiet.start();
    if (${toneMs} > 0) {
      // A track takes a while to start delivering. Speak once it does, or the
      // tone is over before anything is listening.
      const reader = new MediaStreamTrackProcessor({ track: dest.stream.getAudioTracks()[0] }).readable.getReader();
      let spoke = false;
      (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          value.close();
          if (spoke) continue;
          spoke = true;
          window.__spokeAt = Date.now();
          const osc = ctx.createOscillator();
          osc.frequency.value = 220;
          const gain = ctx.createGain();
          gain.gain.value = 0.5;
          osc.connect(gain).connect(dest);
          osc.start();
          setTimeout(() => osc.stop(), ${toneMs});
        }
      })();
    }
    return dest.stream;
  };
`;
}
