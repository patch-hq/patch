import { describe, expect, it } from 'vitest';
import { addressOrigin, encodePairingUri, parsePairingUri, serverOrigin } from '../src/pairing.js';

describe('pairing URI (spec/05 § Canonical QR payload)', () => {
  it('direct: the host, no scheme, defaults to https', () => {
    const uri = encodePairingUri({ nonce: 'abc_DEF-123', server: 'https://patch.example.com/' });
    expect(uri).toBe('patch-pair://patch.example.com?nonce=abc_DEF-123');
    expect(parsePairingUri(uri)).toEqual({
      nonce: 'abc_DEF-123',
      server: 'https://patch.example.com',
      relay: null,
    });
  });

  it('direct over plain http says so, and keeps the port', () => {
    const uri = encodePairingUri({ nonce: 'n', server: 'http://192.168.1.20:3000' });
    expect(uri).toBe('patch-pair://192.168.1.20:3000?nonce=n&s=http');
    expect(parsePairingUri(uri).server).toBe('http://192.168.1.20:3000');
  });

  it('relayed: no host, the relay, the channel and the server key travel instead', () => {
    const uri = encodePairingUri({
      nonce: 'n',
      relay: { url: 'wss://relay.example.com', channel: 'ch1', serverKey: 'KEY_abc-123' },
    });
    expect(uri.startsWith('patch-pair://?')).toBe(true);
    expect(parsePairingUri(uri)).toEqual({
      nonce: 'n',
      server: null,
      relay: { url: 'wss://relay.example.com', channel: 'ch1', serverKey: 'KEY_abc-123' },
    });
  });

  it('refuses to encode a payload that names neither a server nor a relay', () => {
    expect(() => encodePairingUri({ nonce: 'n' })).toThrow(/server nor a relay/);
  });

  it('refuses to encode one that names both — a scanner could not tell which to trust', () => {
    expect(() =>
      encodePairingUri({
        nonce: 'n',
        server: 'https://a.example',
        relay: { url: 'wss://r.example', channel: 'c', serverKey: 'k' },
      }),
    ).toThrow(/both/);
  });

  it.each([
    ['not a pairing code', /patch-pair/],
    ['{"nonce":"x"}', /patch-pair/],
    ['patch-pair://host.example', /nonce/],
    ['patch-pair://?nonce=n', /server nor a relay/],
    ['patch-pair://?nonce=n&relay=wss://r&ch=c', /server key/],
    ['patch-pair://?nonce=n&relay=https://r&ch=c&pk=k', /wss/],
    ['patch-pair://h.example?nonce=n&relay=wss://r&ch=c&pk=k', /both/],
    ['patch-pair://real.example@evil.example?nonce=n', /plain address/],
    ['patch-pair://evil.example/real.example?nonce=n', /plain address/],
    ['patch-pair://evil.example\\@real.example?nonce=n', /plain address/],
    ['patch-pair://?nonce=n&relay=wss://real.example@evil.example&ch=c&pk=k', /plain address/],
  ])('rejects %s', (raw, why) => {
    expect(() => parsePairingUri(raw)).toThrow(why);
  });
});

describe('the address a person is shown before pairing', () => {
  it.each([
    ['https://Patch.Example/', 'https://patch.example'],
    ['https://patch.example:443', 'https://patch.example'],
    ['http://10.0.2.2:23000', 'http://10.0.2.2:23000'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
  ])('%s is %s', (raw, origin) => expect(serverOrigin(raw)).toBe(origin));

  it.each([
    'https://real.example@evil.example',
    'https://real.example:pw@evil.example',
    'https://evil.example\\@real.example',
    'https://evil.example?real.example',
    'https://evil.example#real.example',
    'https://evil.example/real.example',
    'https://re\u0430l.example',
    'wss://relay.example',
    'ftp://a.example',
    'real.example',
    '',
  ])('%s is no server address', (raw) => expect(serverOrigin(raw)).toBeNull());

  it('a relay may sit under a path, which is not part of its origin', () => {
    expect(addressOrigin('wss://relay.example:443/patch')).toBe('wss://relay.example');
  });
});

describe('short pairing code (spec/10 § Surface linking)', () => {
  it('is eight characters from the unambiguous alphabet, split slot and secret', async () => {
    const { shortCodeFromBytes, SHORT_CODE_ALPHABET, formatShortCode } =
      await import('../src/pairing.js');
    const code = shortCodeFromBytes(Uint8Array.from([0, 1, 2, 30, 31, 32, 33, 34]));
    expect(code.slot).toHaveLength(3);
    expect(code.secret).toHaveLength(5);
    for (const ch of code.slot + code.secret) expect(SHORT_CODE_ALPHABET).toContain(ch);
    expect(formatShortCode(code)).toBe(`${code.slot}–${code.secret}`);
    expect(SHORT_CODE_ALPHABET).not.toMatch(/[01OIL]/);
  });

  it('skips biased bytes and refuses too little randomness', async () => {
    const { shortCodeFromBytes } = await import('../src/pairing.js');
    expect(() => shortCodeFromBytes(Uint8Array.from([1, 2, 3]))).toThrow(/needs 8 random bytes/);
    expect(() =>
      shortCodeFromBytes(Uint8Array.from([255, 255, 255, 255, 255, 255, 255, 1])),
    ).toThrow(/usable random bytes/);
  });

  it('reads what a person types: any case, any dash, spaces', async () => {
    const { parseShortCode } = await import('../src/pairing.js');
    expect(parseShortCode('7kq-m4x2p')).toEqual({ slot: '7KQ', secret: 'M4X2P' });
    expect(parseShortCode(' 7KQ – M4X2P ')).toEqual({ slot: '7KQ', secret: 'M4X2P' });
    expect(parseShortCode('7KQM4X2P')).toEqual({ slot: '7KQ', secret: 'M4X2P' });
  });

  it('names the relay whose slot directory resolves a code when none is configured', async () => {
    const { DEFAULT_RELAY_URL } = await import('../src/pairing.js');
    expect(DEFAULT_RELAY_URL).toMatch(/^wss:\/\//);
  });

  it('says in words why a code cannot be one', async () => {
    const { parseShortCode } = await import('../src/pairing.js');
    expect(() => parseShortCode('7KQ')).toThrow(/eight characters/);
    expect(() => parseShortCode('7KQ-M4X')).toThrow(/from an older Patch/);
    expect(() => parseShortCode('7KQ-M4X20')).toThrow(/never uses/);
  });
});

describe('the release a joining machine fetches from', () => {
  const relay = { url: 'wss://relay.example', channel: 'ch', serverKey: 'pk' };
  it('rides a relayed code and comes back out', () => {
    const uri = encodePairingUri({ nonce: 'n', relay, release: 'dev-1.2.3' });
    expect(parsePairingUri(uri)).toEqual({ nonce: 'n', server: null, relay, release: 'dev-1.2.3' });
  });
  it('rides a direct code', () => {
    const uri = encodePairingUri({ nonce: 'n', server: 'https://p.example', release: 'dev-1.2.3' });
    expect(parsePairingUri(uri).release).toBe('dev-1.2.3');
  });
  it('is absent when none was named', () => {
    expect('release' in parsePairingUri(encodePairingUri({ nonce: 'n', relay }))).toBe(false);
  });
});
