// What a host that could not perform a spawn says back (`describeSpawnFailure`), and how long the calling host
// waits. The calling side is exercised in remote-host.test.ts.

import { describe, it, expect } from 'vitest';
import { describeSpawnFailure, REMOTE_SPAWN_TIMEOUT_MS } from '../src/remote-spawn.js';
import { FolderNotFoundError } from '../src/chat/errors.js';
import { NoModelCatalogueError } from '../src/chat/errors.js';

it('waits 30s for the named host by default', () => {
  expect(REMOTE_SPAWN_TIMEOUT_MS).toBe(30_000);
});

describe('describeSpawnFailure', () => {
  it('keeps the three refusals distinguishable — the fix differs for each', () => {
    // spec/04 § Spawn: a missing folder is fixed by naming another folder; a
    // missing catalogue by naming a model or connecting the credential there.
    expect(describeSpawnFailure(new FolderNotFoundError('/no/such'))).toEqual({
      code: 'folder_not_found',
      message: 'folder does not exist or is not a directory: /no/such',
    });
    expect(describeSpawnFailure(new NoModelCatalogueError('host-x')).code).toBe(
      'no_model_catalogue',
    );
    expect(describeSpawnFailure(new Error('the SDK fell over'))).toEqual({
      code: 'sdk_error',
      message: 'the SDK fell over',
    });
  });

  it('still says something when the failure was not an Error at all', () => {
    expect(describeSpawnFailure('not even an error')).toEqual({
      code: 'sdk_error',
      message: 'not even an error',
    });
  });
});
