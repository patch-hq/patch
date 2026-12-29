// Where the account's own devices are, so a sign-in request can be judged
// against them: the public addresses of the surfaces and hosts connected right
// now. An address is recorded only once its connection has authenticated, so a
// stranger cannot make their own address look like one of yours.

import { isIP } from 'node:net';
import type { SignInJudgement } from '@patch/wire';
import { isPrivateAddress } from '@patch/wire/public-fetch';
import type { Peer } from './edge/index.js';
import type { GeoResult } from './ip-geo.js';

/** Countries remembered per address; a free lookup service must not be asked again for each request. */
const COUNTRY_CACHE_LIMIT = 256;

export class DeviceNetworks {
  private readonly live = new Map<string, number>();
  private readonly countries = new Map<string, GeoResult>();

  constructor(private readonly locate: (ip: string) => Promise<GeoResult>) {}

  /**
   * A device authenticated as `caller`; the returned function says its connection
   * closed. A caller with no address of its own (relayed, or behind a proxy that
   * names no one) is somewhere this server cannot see, so it is not recorded.
   */
  seen(peer: Peer): () => void {
    const address = peer.address;
    if (isIP(address) === 0) return () => undefined;
    this.live.set(address, (this.live.get(address) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.live.get(address) ?? 1) - 1;
      if (left === 0) this.live.delete(address);
      else this.live.set(address, left);
    };
  }

  /** How `caller` relates to where the account's devices are. */
  async judge(peer: Peer): Promise<SignInJudgement> {
    const ip = peer.address;
    if (isIP(ip) === 0) {
      return {
        relation: 'unknown',
        note:
          peer.kind === 'relay'
            ? 'Connected through the relay, so there is no network address to compare'
            : 'Connected through a proxy that did not say where from',
      };
    }
    const own = [...this.live.keys()].filter((a) => !isPrivateAddress(a));
    if (own.includes(ip)) return { relation: 'same-network' };
    const here = await this.country(ip);
    if (here.country === null) return { relation: 'unknown', note: here.note };
    if (own.length === 0) {
      return { relation: 'unknown', note: 'None of your devices has a public address to compare' };
    }
    const there = await Promise.all(own.map((a) => this.country(a)));
    const failed = there.find((r) => r.country === null);
    if (failed?.country === null) return { relation: 'unknown', note: failed.note };
    return there.some((r) => r.country === here.country)
      ? { relation: 'same-country', country: here.country }
      : { relation: 'unfamiliar-country', country: here.country };
  }

  private async country(ip: string): Promise<GeoResult> {
    const known = this.countries.get(ip);
    if (known !== undefined) return known;
    const found = await this.locate(ip);
    if (found.country !== null) {
      if (this.countries.size >= COUNTRY_CACHE_LIMIT) {
        this.countries.delete(this.countries.keys().next().value as string);
      }
      this.countries.set(ip, found);
    }
    return found;
  }
}
