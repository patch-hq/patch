#!/usr/bin/env node
// Turns a direct call's timing log (spec/07 § Direct calls: the turn timings the device sends
// to the host) into a per-turn timeline and summary numbers: how long each turn took to end,
// where the time went, and which turns ended too late or may have been cut off.
//
//   patch logs --host <host> --lines 5000 | node scripts/direct-call-turns.mjs [--call <id>] [--json]
//   node scripts/direct-call-turns.mjs host.log --call 923ecced
//
// Input is the host's daemon.log (JSON lines whose message is `direct call timing: …`) or plain
// lines. The newest call in the input is read unless `--call` names a call id (a prefix is fine).
// This only reads the log: it decides nothing about how a call behaves.
import { readFileSync } from 'node:fs';
import { isMain } from './lib/is-main.mjs';

const PREFIX = 'direct call timing: ';
/** Speech starting this soon after a send, before the reply began, is listed as a possible cut-off. */
const CUT_OFF_WITHIN_MS = 5000;

export function parseLines(text) {
  const out = [];
  for (const raw of text.split('\n')) {
    const i = raw.indexOf('{');
    if (i < 0) continue;
    let o;
    try {
      o = JSON.parse(raw.slice(i));
    } catch {
      continue;
    }
    if (typeof o.msg !== 'string' || !o.msg.startsWith(PREFIX)) continue;
    out.push({
      at: o.at ?? o.time,
      callId: o.callId ?? '',
      surface: o.surfaceKind ?? '',
      // The web's trace puts `timing ` before each line.
      line: o.msg.slice(PREFIX.length).replace(/^timing /, ''),
    });
  }
  return out;
}

const num = (s) => Number(s);

/** Builds the turns of one call from its lines, in order. Lines from before utterance ids are numbered here. */
export function buildTurns(lines) {
  const turns = new Map();
  const get = (id) => {
    if (!turns.has(id)) {
      turns.set(id, { id, checks: [], dropped: false, speechMs: null, audioS: null });
    }
    return turns.get(id);
  };
  // Older logs name no utterance: speech starts count them, and what follows belongs to the
  // newest started one until it ends, then the ended ones are matched in order.
  let counter = 0;
  let newest = 0;
  const ended = [];
  const unsent = [];
  const replyOf = [];
  // A device that takes the call over counts from u1 again, so a new surface, or an utterance
  // number seen before, starts a new run; its turns are shown as `<run>.u<n>`.
  let run = 0;
  let surface = null;
  const seenIds = new Set();
  for (const { at, line, surface: from } of lines) {
    let m = /^(?:u(\d+) )?(.*)$/.exec(line);
    let id = m[1] === undefined ? null : num(m[1]);
    if (surface !== null && from !== surface) {
      run++;
      seenIds.clear();
    }
    surface = from;
    if (id !== null && /^speech started/.test(m[2]) && seenIds.has(id)) {
      run++;
      seenIds.clear();
    }
    if (id !== null) {
      seenIds.add(id);
      id += run * 100000;
    }
    const body = m[2];
    if (
      (m =
        /^speech started \((?:vad ([\d.]+)|flux[^)]*)\)( while a reply is being read)?(?:, (\d+)ms after u(\d+) was sent and before its reply began)?/.exec(
          body,
        ))
    ) {
      if (id === null) id = ++counter;
      newest = id;
      const t = get(id);
      Object.assign(t, {
        startAt: at,
        ...(m[1] !== undefined ? { startVad: num(m[1]) } : { flux: true }),
        overReply: Boolean(m[2]),
      });
      if (m[3] !== undefined) t.afterSentMs = num(m[3]);
      if (m[4] !== undefined) t.afterTurn = num(m[4]) + run * 100000;
    } else if ((m = /^speech dropped: (\d+)ms/.exec(body))) {
      const t = get(id ?? newest);
      t.dropped = true;
      t.speechMs = num(m[1]);
    } else if ((m = /^paused after ([\d.]+)s of audio, (\d+)ms of it speech/.exec(body))) {
      get(id ?? newest).checks.push({ pausedAt: at, audioS: num(m[1]), speechMs: num(m[2]) });
    } else if (
      (m =
        /^turn check ([\d.]+) \(finished at ([\d.]+)\) after ([\d.]+)s(?:, took (\d+)ms)?: (.*)$/.exec(
          body,
        ))
    ) {
      const t = get(id ?? newest);
      const last = t.checks.at(-1);
      const c =
        last && last.score === undefined
          ? last
          : t.checks[t.checks.push({ audioS: num(m[3]) }) - 1];
      Object.assign(c, {
        score: num(m[1]),
        threshold: num(m[2]),
        tookMs: m[4] === undefined ? null : num(m[4]),
        verdictAt: at,
        result: m[5],
      });
      if (m[5] === 'sent') {
        Object.assign(t, { endedBy: 'smart-turn', endAt: at, audioS: num(m[3]) });
        ended.push(t.id);
      }
    } else if (
      (m =
        /^turn ended by flux after ([\d.]+)s \(confidence ([\d.]+), trigger (\w+)(?:, last word (\d+)ms before)?\)/.exec(
          body,
        ))
    ) {
      const t = get(id ?? newest);
      Object.assign(t, {
        endedBy: 'flux',
        endAt: at,
        audioS: num(m[1]),
        fluxConfidence: num(m[2]),
        fluxTrigger: m[3],
        ...(m[4] !== undefined ? { fluxLastWordMs: num(m[4]) } : {}),
      });
      ended.push(t.id);
    } else if ((m = /^flux eager end of turn \(confidence ([\d.]+)\)/.exec(body))) {
      const t = get(id ?? newest);
      t.eagerEnds = (t.eagerEnds ?? 0) + 1;
    } else if (/^flux turn resumed/.test(body)) {
      const t = get(id ?? newest);
      t.resumed = (t.resumed ?? 0) + 1;
    } else if ((m = /^turn ended by (\d+)ms of quiet after ([\d.]+)s/.exec(body))) {
      const t = get(id ?? newest);
      Object.assign(t, { endedBy: 'quiet', endAt: at, quietMs: num(m[1]), audioS: num(m[2]) });
      ended.push(t.id);
    } else if (
      (m =
        /^transcribe (\d+)ms for ([\d.]+)s of audio(?:, peak (\S+?)dBFS)?(?:, (no words)|: (".*"))?$/.exec(
          body,
        ))
    ) {
      const t = get(id ?? ended.shift());
      Object.assign(t, {
        transcribeMs: num(m[1]),
        transcribeAt: at,
        text: m[5] ? JSON.parse(m[5]) : '',
      });
      if (m[4]) t.noWords = true;
      else if (id === null) unsent.push(t.id);
    } else if ((m = /^send (\d+)ms; (\d+)ms from the end of speech/.exec(body))) {
      const t = get(id ?? unsent.shift() ?? replyOf.at(-1));
      Object.assign(t, { sendMs: num(m[1]), sentAt: at, cutToSentMs: num(m[2]) });
      replyOf.push(t.id);
    } else if ((m = /^reply text (\d+)ms after/.exec(body))) {
      get(id ?? replyOf.at(-1)).replyTextMs = num(m[1]);
    } else if ((m = /^first sound (\d+)ms after/.exec(body))) {
      get(id ?? replyOf.at(-1)).firstSoundMs = num(m[1]);
    }
  }
  return [...turns.values()];
}

const median = (xs) => {
  const s = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return s.length === 0 ? null : s[Math.floor((s.length - 1) / 2)];
};
const pct = (xs, p) => {
  const s = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return s.length === 0 ? null : s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

/** Derives each turn's timings and the call's summary. `pauseMs` is the account's directCallPauseMs. */
export function analyse(turns, { pauseMs = 500 } = {}) {
  const real = turns.filter((t) => !t.dropped && t.startAt !== undefined);
  const quietBy32 = (ms) => Math.ceil(ms / 32) * 32;
  for (const t of real) {
    // Silero reports the stop `pauseMs` of quiet after the last speech window; the quiet path ends `quietMs` after it.
    const sent = t.endedBy === 'smart-turn' ? t.checks.find((c) => c.result === 'sent') : null;
    const speechEnd =
      t.endedBy === 'flux'
        ? t.fluxLastWordMs === undefined
          ? undefined
          : t.endAt - t.fluxLastWordMs
        : t.endedBy === 'quiet'
          ? t.endAt - quietBy32(t.quietMs)
          : sent?.pausedAt !== undefined
            ? sent.pausedAt - quietBy32(pauseMs)
            : sent?.verdictAt !== undefined
              ? sent.verdictAt - (sent.tookMs ?? 0) - quietBy32(pauseMs)
              : undefined;
    t.speechEndAt = speechEnd;
    if (speechEnd !== undefined) {
      t.endLagMs = t.endAt - speechEnd; // from the last speech to the decision to send
      t.sentLagMs = t.sentAt === undefined ? null : t.sentAt - speechEnd;
      if (t.sentAt !== undefined && t.firstSoundMs !== undefined) {
        t.toFirstSoundMs = t.sentAt + t.firstSoundMs - speechEnd;
      }
    }
  }
  const byId = new Map(real.map((t) => [t.id, t]));
  for (const t of real) {
    if (t.afterTurn !== undefined && t.afterSentMs <= CUT_OFF_WITHIN_MS && byId.has(t.afterTurn)) {
      byId.get(t.afterTurn).continuedBy = { id: t.id, afterMs: t.afterSentMs, text: t.text ?? '' };
    }
  }
  const sentTurns = real.filter((t) => t.sentAt !== undefined);
  const stat = (f) => ({ median: median(sentTurns.map(f)), p90: pct(sentTurns.map(f), 0.9) });
  const summary = {
    turns: sentTurns.length,
    droppedSpeech: turns.filter((t) => t.dropped).length,
    endedBySmartTurn: real.filter((t) => t.endedBy === 'smart-turn').length,
    endedByQuiet: real.filter((t) => t.endedBy === 'quiet').length,
    endedByFlux: real.filter((t) => t.endedBy === 'flux').length,
    fluxEagerEnds: real.reduce((n, t) => n + (t.eagerEnds ?? 0), 0),
    fluxResumed: real.reduce((n, t) => n + (t.resumed ?? 0), 0),
    possibleCutOffs: real.filter((t) => t.continuedBy).length,
    smartTurnChecks: real.reduce((n, t) => n + t.checks.length, 0),
    // Smart Turn said "not finished" and the quiet then ended the turn: the slow ends.
    slowEnds: real
      .filter((t) => t.endedBy === 'quiet')
      .map((t) => ({
        id: t.id,
        lastScore: t.checks.at(-1)?.score ?? null,
        endLagMs: t.endLagMs,
        text: t.text,
      })),
    endLagMs: stat((t) => t.endLagMs),
    transcribeMs: stat((t) => t.transcribeMs),
    sendMs: stat((t) => t.sendMs),
    speechEndToSentMs: stat((t) => t.sentLagMs),
    replyTextMs: stat((t) => t.replyTextMs),
    firstSoundMs: stat((t) => t.firstSoundMs),
    speechEndToFirstSoundMs: stat((t) => t.toFirstSoundMs),
  };
  return { turns: real, summary };
}

const label = (id) => (id >= 100000 ? `${Math.floor(id / 100000) + 1}.u${id % 100000}` : `u${id}`);
const f = (n) => (n === null || n === undefined ? '-' : `${Math.round(n)}`);

export function render({ turns, summary }, callId) {
  const out = [`call ${callId}`, ''];
  for (const t of turns) {
    const scores =
      t.checks.map((c) => (c.score === undefined ? '?' : c.score.toFixed(2))).join(' → ') || 'none';
    out.push(
      t.endedBy === 'flux'
        ? `${label(t.id)}  ${t.audioS ?? '?'}s  ended by Flux (confidence ${t.fluxConfidence.toFixed(2)}, ${t.fluxTrigger})${t.eagerEnds ? `  ${t.eagerEnds} eager` : ''}${t.resumed ? `  ${t.resumed} resumed` : ''}${t.overReply ? '  (over a reply)' : ''}`
        : `${label(t.id)}  ${t.audioS ?? '?'}s  ended by ${t.endedBy ?? 'nothing'}  Smart Turn ${scores}${t.overReply ? '  (over a reply)' : ''}`,
    );
    out.push(
      `     end ${f(t.endLagMs)}ms · transcribe ${f(t.transcribeMs)}ms · send ${f(t.sendMs)}ms · speech end→sent ${f(t.sentLagMs)}ms · reply text ${f(t.replyTextMs)}ms · first sound ${f(t.firstSoundMs)}ms (speech end→sound ${f(t.toFirstSoundMs)}ms)`,
    );
    if (t.text) out.push(`     "${t.text}"`);
    if (t.continuedBy) {
      out.push(
        `     ! possible cut-off: ${label(t.continuedBy.id)} began ${t.continuedBy.afterMs}ms after this was sent, before the reply: "${t.continuedBy.text}"`,
      );
    }
    if (t.endedBy === 'quiet')
      out.push(
        `     ! slow end: Smart Turn never said finished; the ${t.quietMs}ms quiet ended it`,
      );
  }
  const s = summary;
  const row = (name, x) =>
    `  ${name.padEnd(26)} median ${f(x.median).padStart(6)}ms   p90 ${f(x.p90).padStart(6)}ms`;
  out.push(
    '',
    `${s.turns} turns sent · ${s.endedBySmartTurn} ended by Smart Turn · ${s.endedByQuiet} by the quiet timer · ${s.endedByFlux} by Flux (${s.fluxEagerEnds} eager ends, ${s.fluxResumed} resumed) · ${s.possibleCutOffs} possible cut-offs · ${s.droppedSpeech} dropped bursts · ${s.smartTurnChecks} Smart Turn checks`,
    row('last speech → decision', s.endLagMs),
    row('transcribe', s.transcribeMs),
    row('send', s.sendMs),
    row('last speech → sent', s.speechEndToSentMs),
    row('sent → reply text', s.replyTextMs),
    row('sent → first sound', s.firstSoundMs),
    row('last speech → first sound', s.speechEndToFirstSoundMs),
  );
  return out.join('\n');
}

export function run(text, { call, pauseMs, json } = {}) {
  const lines = parseLines(text);
  const ids = [...new Set(lines.map((l) => l.callId))];
  const id = call ? ids.find((c) => c.startsWith(call)) : ids.at(-1);
  if (id === undefined)
    throw new Error(
      call ? `no call starting ${call} in the log` : 'no direct call timing lines in the log',
    );
  const result = analyse(buildTurns(lines.filter((l) => l.callId === id)), { pauseMs });
  return json ? JSON.stringify({ callId: id, ...result }, null, 2) : render(result, id);
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args.splice(i, 2)[1];
  };
  const json = args.includes('--json');
  if (json) args.splice(args.indexOf('--json'), 1);
  const call = opt('--call');
  const pause = opt('--pause-ms');
  const text = readFileSync(args[0] ?? 0, 'utf8');
  try {
    console.log(run(text, { call, pauseMs: pause === undefined ? 500 : Number(pause), json }));
  } catch (e) {
    console.error(`direct-call-turns: ${e.message}`);
    process.exit(1);
  }
}
