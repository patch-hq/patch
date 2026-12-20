import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyse, buildTurns, parseLines, run } from './direct-call-turns.mjs';

const log = (callId, rows) =>
  rows
    .map(([at, line]) => JSON.stringify({ callId, at, msg: `direct call timing: ${line}` }))
    .join('\n');

const NEW = log('c1', [
  [1000, 'u1 speech started (vad 0.90)'],
  [2100, 'u1 paused after 1.6s of audio, 1100ms of it speech (check 1)'],
  [2300, 'u1 turn check 0.95 (finished at 0.5) after 1.6s, took 200ms: sent'],
  [3500, 'u1 transcribe 1200ms for 1.6s of audio, peak -3dBFS: "turn on the light"'],
  [3600, 'u1 send 100ms; 1300ms from the end of speech'],
  [4600, 'u1 reply text 1000ms after the turn was sent'],
  [5600, 'u1 first sound 2000ms after the turn was sent'],
  [4000, 'u2 speech started (vad 0.80), 400ms after u1 was sent and before its reply began'],
  [4500, 'u2 paused after 1s of audio, 500ms of it speech (check 1)'],
  [4600, 'u2 turn check 0.10 (finished at 0.5) after 1.0s, took 100ms: still listening'],
  [
    7500,
    'u2 turn ended by 3000ms of quiet after 3.5s (1 Smart Turn check, last 0.10, 600ms of speech)',
  ],
  [8500, 'u2 transcribe 900ms for 3.5s of audio, peak -3dBFS: "and the fan"'],
  [8600, 'u2 send 50ms; 1000ms from the end of speech'],
  [9100, 'u3 speech started (vad 0.70)'],
  [9200, 'u3 speech dropped: 32ms of speech is under the 200ms minimum'],
]);

test('rebuilds each turn, its end path and its latency breakdown', () => {
  const { turns, summary } = analyse(buildTurns(parseLines(NEW).filter((l) => l.callId === 'c1')), {
    pauseMs: 500,
  });
  assert.equal(turns.length, 2);
  const [a, b] = turns;
  assert.equal(a.endedBy, 'smart-turn');
  assert.equal(a.text, 'turn on the light');
  assert.equal(a.endLagMs, 2300 - (2100 - 512)); // last speech to decision: pause + inference
  assert.equal(a.sentLagMs, 3600 - (2100 - 512));
  assert.equal(b.endedBy, 'quiet');
  assert.equal(b.endLagMs, 3008);
  assert.equal(summary.turns, 2);
  assert.equal(summary.endedByQuiet, 1);
  assert.equal(summary.droppedSpeech, 1);
  assert.equal(summary.slowEnds[0].lastScore, 0.1);
});

test('lists a turn the person carried on from before the reply as a possible cut-off', () => {
  const { turns, summary } = analyse(buildTurns(parseLines(NEW).filter((l) => l.callId === 'c1')));
  assert.equal(turns[0].continuedBy.id, 2);
  assert.equal(summary.possibleCutOffs, 1);
});

test('reads a log from before utterances were numbered', () => {
  const old = log('c0', [
    [1000, 'speech started (vad 0.90)'],
    [2100, 'turn check 0.95 (finished at 0.5) after 1.6s: sent'],
    [3500, 'transcribe 1200ms for 1.6s of audio, peak -3dBFS'],
    [3600, 'send 100ms; 1300ms from the end of speech'],
  ]);
  const { turns } = analyse(buildTurns(parseLines(old)));
  assert.equal(turns[0].sendMs, 100);
  assert.equal(turns[0].endedBy, 'smart-turn');
});

test('names the newest call unless one is asked for, and fails on no log', () => {
  const two = `${NEW}\n${log('c2', [[1, 'u1 speech started (vad 0.9)']])}`;
  assert.match(run(two), /^call c2/);
  assert.match(run(two, { call: 'c1' }), /^call c1/);
  assert.throws(() => run('nothing'), /no direct call timing lines/);
});

test('keeps the turns of a device that took the call over apart, and reads the web trace prefix', () => {
  const rows = [
    ['mobile', 1000, 'u1 speech started (vad 0.90)'],
    ['mobile', 1600, 'u1 turn check 0.95 (finished at 0.5) after 1.0s, took 100ms: sent'],
    ['web', 9000, 'timing u1 speech started (vad 0.80)'],
    ['web', 9600, 'timing u1 turn check 0.90 (finished at 0.5) after 1.0s, took 100ms: sent'],
  ];
  const text = rows
    .map(([surfaceKind, at, line]) =>
      JSON.stringify({ callId: 'c', surfaceKind, at, msg: `direct call timing: ${line}` }),
    )
    .join('\n');
  const { turns } = analyse(buildTurns(parseLines(text)));
  assert.equal(turns.length, 2);
  assert.ok(turns.every((t) => t.endedBy === 'smart-turn'));
  assert.match(run(text), /2\.u1/);
});

const FLUX = log('c2', [
  [1000, 'u1 speech started (flux turn 0)'],
  [2500, 'u1 flux eager end of turn (confidence 0.40): "turn on the"'],
  [2700, 'u1 flux turn resumed after an eager end'],
  [
    3400,
    'u1 turn ended by flux after 2.4s (confidence 0.83, trigger model, last word 350ms before)',
  ],
  [3400, 'u1 transcribe 0ms for 2.4s of audio: "turn on the light"'],
  [3500, 'u1 send 100ms; 100ms from the end of speech'],
  [4500, 'u1 reply text 1000ms after the turn was sent'],
  [5500, 'u1 first sound 2000ms after the turn was sent'],
]);

test('reads a Flux turn: ended by Flux, last word to decision from the log, no Smart Turn', () => {
  const { turns, summary } = analyse(buildTurns(parseLines(FLUX)), { pauseMs: 500 });
  assert.equal(turns.length, 1);
  const [t] = turns;
  assert.equal(t.endedBy, 'flux');
  assert.equal(t.text, 'turn on the light');
  assert.equal(t.endLagMs, 350);
  assert.equal(t.transcribeMs, 0);
  assert.equal(t.sentLagMs, 3500 - (3400 - 350));
  assert.equal(t.toFirstSoundMs, 3500 + 2000 - (3400 - 350));
  assert.equal(summary.endedByFlux, 1);
  assert.equal(summary.fluxEagerEnds, 1);
  assert.equal(summary.fluxResumed, 1);
  assert.equal(summary.smartTurnChecks, 0);
  assert.match(run(FLUX), /ended by Flux \(confidence 0\.83, model\)/);
});
