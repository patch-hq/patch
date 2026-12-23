// spec/12 § Offline: a host-away answer is a state, never a toast.
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';

beforeEach(() => useUiStore.setState({ errors: [] }));

describe('pushError', () => {
  it('raises no toast for a host that is away', () => {
    const away = new ApiError(503, 'x', { error: 'host_offline', message: 'Mac is offline' });
    useUiStore.getState().pushError(errorCopy.failed('load'), { detail: away });
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('still raises one for any other refusal', () => {
    const other = new ApiError(400, 'x', { error: 'bad_request', message: 'no' });
    useUiStore.getState().pushError(errorCopy.failed('load'), { detail: other });
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});
