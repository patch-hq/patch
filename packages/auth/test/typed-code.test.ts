import { describe, expect, it } from 'vitest';
import {
  answerTypedCode,
  beginTypedCode,
  checkTypedCode,
  openTypedCode,
  proveTypedCode,
  registerTypedCode,
  sealTypedCode,
  type TypedCodeParties,
} from '../src/typed-code.js';

const parties: TypedCodeParties = { slot: '7KQ', server: { serverKey: 'key' } };

/** One exchange: a server showing `shown`, a device that typed `typed` and believes it connected to `seen`. */
async function exchange(shown: string, typed: string, seen: TypedCodeParties = parties) {
  const held = await registerTypedCode(shown, parties);
  const begun = await beginTypedCode(typed);
  const answered = await answerTypedCode(held, parties, begun.request);
  const proved = await proveTypedCode(begun.state, typed, seen, answered.response);
  return { answered, proved };
}

describe('typed pairing code', () => {
  it('gives both ends the same session key for the right code', async () => {
    const { answered, proved } = await exchange('7KQM4X2P', '7KQM4X2P');
    expect(proved).not.toBeNull();
    expect(await checkTypedCode(answered.state, parties, proved!.proof)).toBe(proved!.sessionKey);
  });

  it('gives the device nothing for a wrong code', async () => {
    expect((await exchange('7KQM4X2P', '7KQAAAAA')).proved).toBeNull();
  });

  it('fails when the device connected to a different server from the one showing the code', async () => {
    for (const server of [{ serverKey: 'other' }, { server: 'https://other.example' }]) {
      const { proved } = await exchange('7KQM4X2P', '7KQM4X2P', { slot: '7KQ', server });
      expect(proved).toBeNull();
    }
  });

  it('refuses a proof it did not ask for', async () => {
    const { answered } = await exchange('7KQM4X2P', '7KQM4X2P');
    expect(await checkTypedCode(answered.state, parties, 'AAAA')).toBeNull();
  });

  it('seals to one direction and one key, and notices a change', () => {
    const key = Buffer.alloc(64, 1).toString('base64url');
    const sealed = sealTypedCode(key, 'device', { a: 1 });
    expect(openTypedCode(key, 'device', sealed)).toEqual({ a: 1 });
    expect(() => openTypedCode(key, 'server', sealed)).toThrow();
    const other = Buffer.alloc(64, 2).toString('base64url');
    expect(() => openTypedCode(other, 'device', sealed)).toThrow();
    const changed = Buffer.from(sealed, 'base64url');
    changed[14] = changed[14]! ^ 1;
    expect(() => openTypedCode(key, 'device', changed.toString('base64url'))).toThrow();
  });
});
