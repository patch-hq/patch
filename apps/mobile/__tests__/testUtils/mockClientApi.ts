import { api as shared } from '@patch/client';
import { vi } from 'vitest';
import { api } from '../../src/api/rest';

/** Stand in for these endpoints; the rest stay real. A shared endpoint is replaced where everyone reaches it. */
export function mockClientApi(methods: Record<string, unknown>): void {
  for (const [name, fn] of Object.entries(methods)) {
    const owner = name in shared ? shared : api;
    vi.spyOn(owner as never, name as never).mockImplementation(fn as never);
  }
}
