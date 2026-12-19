// The small local log every install keeps (spec/21 § Default): what went wrong,
// newest last, the last 200 entries. Failures only, one line each: the code and
// the host's own message where it sent one, which can name a host. It stays on
// the phone; Settings → Logs shows it and the person decides whether it is ever
// shared.

import { store } from './credential';

const LOG_KEY = 'patch.problemLog.v1';
export const MAX_PROBLEMS = 200;

export type ProblemKind = 'call' | 'dictation' | 'update' | 'voice';

export interface Problem {
  at: number;
  kind: ProblemKind;
  detail: string;
}

export function readProblems(): Problem[] {
  const raw = store().getString(LOG_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as Problem[];
  } catch (err) {
    const reset: Problem[] = [
      {
        at: Date.now(),
        kind: 'update',
        detail: `problem log was unreadable and was reset: ${String(err)}`,
      },
    ];
    store().set(LOG_KEY, JSON.stringify(reset));
    return reset;
  }
}

export function recordProblem(kind: ProblemKind, detail: string, at = Date.now()): void {
  store().set(
    LOG_KEY,
    JSON.stringify([...readProblems(), { at, kind, detail }].slice(-MAX_PROBLEMS)),
  );
}

export function clearProblems(): void {
  store().remove(LOG_KEY);
}

export function problemsText(problems: Problem[] = readProblems()): string {
  return problems.map((p) => `${new Date(p.at).toISOString()}  ${p.kind}  ${p.detail}`).join('\n');
}
