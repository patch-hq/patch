import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextPerTurn, parseCallLine, summarise } from './voice-bench-lib.mjs';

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

test('ignores the owed-jobs part and refuses the start line', () => {
  const l = parseCallLine(
    '[call] Call ended · 0:43 · claude-sonnet-5-5 · 432 credits · 1 job still running',
  );
  assert.equal(l.engine, 'claude-sonnet-5-5');
  assert.equal(l.credits, 432);
  assert.throws(() => parseCallLine('[call] Call started'), /not a call summary/);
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
