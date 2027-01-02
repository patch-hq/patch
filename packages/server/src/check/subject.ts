import { createHash } from 'node:crypto';

export type Subject =
  | {
      for: 'answer';
      value: {
        approvalId: string;
        digest: string;
        card: unknown;
        decision: string;
        level?: string;
      };
    }
  | {
      for: 'route';
      value: { method: string; route: string; params: unknown; query: unknown; body: unknown };
    }
  | { for: 'join'; value: Record<string, never> };

export interface Frame {
  accountId: string;
  surfaceId: string;
  id: string;
  nonce: string;
  expiresAt: number;
}

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value ?? null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, sorted(v)]),
  );
};

export const digestOfSubject = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(sorted(value)))
    .digest('hex');

/** The bytes an app signs (spec/10 § Device check). */
export const messageOf = (frame: Frame, subject: Subject): string =>
  [
    'patch-check 1',
    `account ${frame.accountId}`,
    `device ${frame.surfaceId}`,
    `challenge ${frame.id} ${frame.nonce}`,
    `expires ${frame.expiresAt}`,
    `for ${subject.for}`,
    `subject ${digestOfSubject(subject.value)}`,
  ].join('\n');
