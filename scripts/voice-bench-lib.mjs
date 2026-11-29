// Pure helpers for scripts/voice-bench.mjs: reading a call's cost off the
// summary line the host writes into the chat, and a call's per-turn context
// off the host log. Kept apart from the runner so they can be tested.

/** Median of a list of numbers; null for an empty list. */
export function median(xs) {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The p-th percentile (0-100, nearest rank); null for an empty list. */
export function percentile(xs, p) {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

const num = (s) => Number(s.replaceAll(',', ''));

/**
 * Parse the quiet call line (`packages/host/src/audio/voiceCost.ts`
 * `callSummaryLine`): `[call] Call ended · 0:52 · Gemini Flash · $0.012 ·
 * 1,234 tokens in / 56 out`, or for ElevenLabs `… · 1,200 credits · $0.20 · 9,000
 * left this month`, with `· 1 job still running` last when the call owes one. A part the line leaves off is null, never guessed.
 */
export function parseCallLine(content) {
  if (!content.startsWith('[call] Call ended · '))
    throw new Error(`not a call summary line: ${content}`);
  const parts = content.slice('[call] '.length).split(' · ');
  const out = {
    engine: parts[2] ?? null,
    usd: null,
    credits: null,
    tokensIn: null,
    tokensOut: null,
  };
  for (const p of parts.slice(3)) {
    let m;
    if ((m = /^\$([\d.]+)$/.exec(p))) out.usd = Number(m[1]);
    else if ((m = /^([\d,]+) credits$/.exec(p))) out.credits = num(m[1]);
    else if ((m = /^([\d,]+) tokens in \/ ([\d,]+) out$/.exec(p))) {
      out.tokensIn = num(m[1]);
      out.tokensOut = num(m[2]);
    }
  }
  return out;
}

/**
 * The context size the provider held at each turn of one session, in order,
 * from the host's JSON log lines. Gemini and OpenAI log it; ElevenLabs Agents
 * reports none, which is an empty list.
 */
export function contextPerTurn(logText, sessionId) {
  const out = [];
  for (const line of logText.split('\n')) {
    if (!line.includes(sessionId) || !line.includes('contextTokens')) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue; // a log line cut off by the tail window
    }
    if (rec.sessionId === sessionId && typeof rec.contextTokens === 'number')
      out.push(rec.contextTokens);
  }
  return out;
}

/**
 * ElevenLabs bills in credits and the Starter plan's price is $5 for 30,000
 * (`ELEVENLABS_USD_PER_CREDIT` in the host's voiceCost.ts). When the call line
 * has credits and no dollars (the key cannot read the plan), dollars are credits
 * at that rate. Everything else is the dollars the host reported.
 */
export const USD_PER_CREDIT = 5 / 30_000;
export function callUsd(line) {
  if (line.usd != null) return line.usd;
  if (line.credits != null) return line.credits * USD_PER_CREDIT;
  return null;
}

/** One table row per provider from its recorded calls. */
export function summarise(calls) {
  const ok = calls.filter((c) => c.error === undefined);
  const lat = ok.flatMap((c) => c.turns.map((t) => t.firstAudioMs));
  const costs = ok.flatMap((c) => (c.line && callUsd(c.line) != null ? [callUsd(c.line)] : []));
  const credits = ok.flatMap((c) => (c.line?.credits != null ? [c.line.credits] : []));
  // Growth: how much bigger the last turn's context is than the first, per call.
  const growth = ok.flatMap((c) =>
    c.context.length >= 2 ? [c.context[c.context.length - 1] - c.context[0]] : [],
  );
  const tokensIn = ok.flatMap((c) => (c.line?.tokensIn != null ? [c.line.tokensIn] : []));
  const firstCtx = ok.flatMap((c) => (c.context.length ? [c.context[0]] : []));
  return {
    calls: calls.length,
    failed: calls.length - ok.length,
    turns: lat.length,
    firstAudioMedianMs: median(lat),
    firstAudioP90Ms: percentile(lat, 90),
    usdTotal: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
    usdPerCall: costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null,
    creditsTotal: credits.length ? credits.reduce((a, b) => a + b, 0) : null,
    tokensInPerCall: median(tokensIn),
    firstTurnContext: median(firstCtx),
    contextGrowthPerCall: median(growth),
  };
}

const ms = (n) => (n === null ? 'n/a' : `${(n / 1000).toFixed(1)} s`);
const usd = (n) => (n === null ? 'n/a' : `$${n.toFixed(3)}`);
const tok = (n) => (n === null ? 'not reported' : Math.round(n).toLocaleString('en-GB'));

/** The results as the markdown table docs/voice-bench.md and the PR carry. */
export function markdownTable(providers) {
  const rows = Object.entries(providers).map(([name, r]) => {
    const s = r.summary ?? summarise(r.calls);
    return `| ${name} | ${r.model} | ${s.calls - s.failed}/${s.calls} | ${ms(s.firstAudioMedianMs)} | ${ms(s.firstAudioP90Ms)} | ${usd(s.usdPerCall)} | ${tok(s.firstTurnContext)} | ${s.contextGrowthPerCall === null ? 'not reported' : `+${tok(s.contextGrowthPerCall)}`} |`;
  });
  return [
    '| Provider | Model | Calls ok | First audio, median | First audio, p90 | Cost per call | Context at first turn (tokens) | Context growth over a call (tokens) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}
