import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  callUsd,
  contextPerTurn,
  markdownTable,
  median,
  parseCallLine,
  percentile,
  summarise,
} from './voice-bench-lib.mjs';

test('parses a token-billed call line', () => {
  assert.deepEqual(
    parseCallLine('[call] Call ended · 0:52 · Gemini Flash · $0.012 · 1,234 tokens in / 56 out'),
    {
      engine: 'Gemini Flash',
      usd: 0.012,
      credits: null,
      tokensIn: 1234,
      tokensOut: 56,
    },
  );
});

test('parses an ElevenLabs call line and leaves off what it omits', () => {
  const l = parseCallLine(
    '[call] Call ended · 1:02 · ElevenLabs · 1,200 credits · $0.20 · 9,000 left this month',
  );
  assert.equal(l.credits, 1200);
  assert.equal(l.usd, 0.2);
  assert.equal(l.tokensIn, null);
});

test('ignores the owed-jobs part and refuses the start line', () => {
  const l = parseCallLine(
    '[call] Call ended · 0:43 · claude-sonnet-5-5 · 432 credits · 1 job still running',
  );
  assert.equal(l.engine, 'claude-sonnet-5-5');
  assert.equal(l.credits, 432);
  assert.throws(() => parseCallLine('[call] Call started'), /not a call summary/);
});

test('refuses a line that is not a call summary', () => {
  assert.throws(() => parseCallLine('[call] handed off'), /not a call summary/);
});

test('reads one session’s context sizes in order, ignoring other sessions and cut lines', () => {
  const log = [
    JSON.stringify({ sessionId: 's1', contextTokens: 900 }),
    JSON.stringify({ sessionId: 's2', contextTokens: 5 }),
    '{"sessionId":"s1","contextTok',
    JSON.stringify({ sessionId: 's1', contextTokens: 1400 }),
  ].join('\n');
  assert.deepEqual(contextPerTurn(log, 's1'), [900, 1400]);
});

test('dollars are the reported ones, else credits at the Starter rate', () => {
  assert.equal(callUsd({ usd: 0.5, credits: 10 }), 0.5);
  assert.ok(Math.abs(callUsd({ usd: null, credits: 30000 }) - 5) < 1e-9);
  assert.equal(callUsd({ usd: null, credits: null }), null);
});

test('the markdown table has one row per provider and says what is not reported', () => {
  const t = markdownTable({
    gemini: {
      model: 'm',
      calls: [{ turns: [{ firstAudioMs: 1000 }], line: { usd: 0.03 }, context: [100, 150] }],
    },
    elevenlabs: {
      model: 'e',
      calls: [{ turns: [{ firstAudioMs: 2000 }], line: { usd: 0.1 }, context: [] }],
    },
  });
  assert.match(t, /\| gemini \| m \| 1\/1 \| 1\.0 s \| 1\.0 s \| \$0\.030 \| 100 \| \+50 \|/);
  assert.match(
    t,
    /\| elevenlabs \| e \| 1\/1 \| 2\.0 s \| 2\.0 s \| \$0\.100 \| not reported \| not reported \|/,
  );
});

test('median and percentile', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
});

test('summarises calls, leaving failed ones out of the numbers but counting them', () => {
  const s = summarise([
    {
      turns: [{ firstAudioMs: 800 }, { firstAudioMs: 1000 }],
      line: { usd: 0.02 },
      context: [1000, 1600],
    },
    { turns: [{ firstAudioMs: 900 }], line: { usd: 0.04 }, context: [] },
    { error: 'boom', turns: [], context: [] },
  ]);
  assert.equal(s.calls, 3);
  assert.equal(s.failed, 1);
  assert.equal(s.firstAudioMedianMs, 900);
  assert.ok(Math.abs(s.usdTotal - 0.06) < 1e-9);
  assert.equal(s.contextGrowthPerCall, 600);
});

test('parses a Local voice agent call line, and reads its context per turn from the host log', () => {
  const line = parseCallLine(
    '[call] Call ended · 1:10 · Local GPT-5.4 nano · $0.021 · 31,000 tokens in / 240 out',
  );
  assert.deepEqual(line, {
    engine: 'Local GPT-5.4 nano',
    usd: 0.021,
    credits: null,
    tokensIn: 31000,
    tokensOut: 240,
  });
  const log = [
    JSON.stringify({ sessionId: 's1', contextTokens: 9500, msg: 'cascade: context' }),
    JSON.stringify({ sessionId: 's1', contextTokens: 9800, msg: 'cascade: context' }),
  ].join('\n');
  assert.deepEqual(contextPerTurn(log, 's1'), [9500, 9800]);
});
