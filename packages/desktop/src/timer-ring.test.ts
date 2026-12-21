import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TimerRinger, TimerSounds, ringText, type RingingTimer } from './timer-ring';

const timer = (over: Partial<RingingTimer> = {}): RingingTimer => ({
  id: 'a1',
  label: 'pasta',
  kind: 'timer',
  state: 'ringing',
  ...over,
});

function make(initiallyVisible = false) {
  const state = {
    visible: initiallyVisible,
    shown: [] as Array<{ id: string; title: string; body: string }>,
    withdrawn: [] as string[],
    ticks: [] as Array<() => void>,
    cleared: 0,
  };
  const ringer = new TimerRinger({
    windowVisible: () => state.visible,
    show: (r) => state.shown.push(r),
    withdraw: (id) => state.withdrawn.push(id),
    repeatMs: 10_000,
    setInterval: (fn) => state.ticks.push(fn),
    clearInterval: () => state.cleared++,
  });
  return { ringer, state };
}

test('rings a hidden window natively, with the timer named', () => {
  const { ringer, state } = make();
  ringer.update([timer()]);
  assert.deepEqual(state.shown, [{ id: 'a1', title: 'Timer', body: 'pasta is done' }]);
});

test('stays quiet while the window is visible: the page sounds its own alarm', () => {
  const { ringer, state } = make(true);
  ringer.update([timer()]);
  state.ticks[0]!();
  assert.equal(state.shown.length, 0);
});

test('raises it again while it keeps ringing, and picks up when the window hides later', () => {
  const { ringer, state } = make(true);
  ringer.update([timer()]);
  state.visible = false;
  state.ticks[0]!();
  state.ticks[0]!();
  assert.equal(state.shown.length, 2);
});

test('the same ring sent again is not a second ring', () => {
  const { ringer, state } = make();
  ringer.update([timer()]);
  ringer.update([timer(), timer({ id: 'b2', state: 'running' })]);
  assert.equal(state.shown.length, 1);
  assert.equal(state.ticks.length, 1);
});

test('a timer that stops ringing is withdrawn; the repeat stops with the last one', () => {
  const { ringer, state } = make();
  ringer.update([timer(), timer({ id: 'b2' })]);
  ringer.update([timer({ id: 'b2' })]);
  assert.deepEqual(state.withdrawn, ['a1']);
  assert.equal(state.cleared, 0);
  ringer.update([]);
  assert.deepEqual(state.withdrawn, ['a1', 'b2']);
  assert.equal(state.cleared, 1);
});

test('names an unlabelled alarm', () => {
  assert.deepEqual(ringText({ label: '', kind: 'alarm' }), { title: 'Alarm', body: 'Time is up' });
});

test('a timer plays one sound at a time, and every way it stops kills it', () => {
  const killed: string[] = [];
  const player = (name: string) => ({ kill: () => killed.push(name) });
  const sounds = new TimerSounds();
  sounds.play('t1', () => player('first'));
  sounds.play('t1', () => player('second'));
  assert.deepEqual(killed, ['first']);
  assert.equal(sounds.size, 1);
  sounds.play('t2', () => player('other'));
  sounds.silence('t1');
  assert.deepEqual(killed, ['first', 'second']);
  sounds.silenceAll();
  assert.deepEqual(killed, ['first', 'second', 'other']);
  assert.equal(sounds.size, 0);
});

test('a sound that could not start is not held', () => {
  const sounds = new TimerSounds();
  sounds.play('t1', () => undefined);
  assert.equal(sounds.size, 0);
  sounds.silenceAll();
});
