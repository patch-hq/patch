import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import type { IssueFiler } from '../src/issue-filer.js';
import { registerErrorEnvelope } from '../src/http/error-handler.js';
import { createLogging } from '../src/logging.js';

describe('an unhandled route error', () => {
  it('is reported with its own message and stack, not just the log line', async () => {
    const logging = createLogging({ level: 'error', stream: { write: () => {} } });
    const reports: Array<{ message: string; stack?: string }> = [];
    logging.fileErrorsWith(
      {
        reportAuto: (r: { message: string; stack?: string }) => reports.push(r),
      } as unknown as IssueFiler,
      {
        onEvent: () => () => {},
      } as never,
    );
    const app = Fastify({ logger: logging.option as object });
    registerErrorEnvelope(app);
    app.get('/boom', async () => {
      throw new Error('disk exploded');
    });

    const res = await app.inject({ method: 'GET', url: '/boom' });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal' });
    expect(reports).toHaveLength(1);
    expect(reports[0]!.message).toContain('disk exploded');
    expect(reports[0]!.stack).toContain('Error: disk exploded');
  });
});
