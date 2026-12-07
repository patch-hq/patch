// The wire compatibility contract (spec/03 § Compatibility contract).
//
// Fails when a change to the wire schemas would break a build that is still
// allowed to connect: a removed or retyped field, a field made required, a
// value added to a closed list. Each failure names the path and why.
//
// Commands (from packages/wire):
//   pnpm contract:update      record additions (new events, optional fields,
//                             open-list values) once nothing breaks
//   pnpm contract:rebaseline  start the contract again from these schemas;
//                             refused unless a minimum protocol was raised,
//                             which is what tells the older builds to update

import { describe, test, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  WireEvent,
  shapesOf,
  breaksAgainst,
  extendContract,
  MIN_HOST_PROTOCOL,
  MIN_SERVER_PROTOCOL,
  MIN_SURFACE_PROTOCOL,
  WIRE_PROTOCOL_VERSION,
  type Contract,
  type Shapes,
} from '../src/index.js';

const FILE = fileURLToPath(new URL('../compat/contract.json', import.meta.url));
const MODE = process.env.WIRE_CONTRACT; // 'update' | 'rebaseline' | undefined
const lowestMin = Math.min(MIN_HOST_PROTOCOL, MIN_SERVER_PROTOCOL, MIN_SURFACE_PROTOCOL);

/** One path per line, so a change to the contract reads as a diff of the paths it touched. */
function write(contract: Contract): void {
  const lines = Object.entries(contract.paths).map(
    ([path, shape]) => `    ${JSON.stringify(path)}: ${JSON.stringify(shape)}`,
  );
  writeFileSync(
    FILE,
    `{\n  "minProtocol": ${contract.minProtocol},\n  "since": ${JSON.stringify(contract.since)},\n  "paths": {\n${lines.join(',\n')}\n  }\n}\n`,
  );
}

function sorted(paths: Shapes): Shapes {
  return Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const now = shapesOf(WireEvent);

if (MODE === 'rebaseline') {
  test('rebaseline', () => {
    const current = JSON.parse(readFileSync(FILE, 'utf8')) as Contract;
    if (lowestMin <= current.minProtocol) {
      throw new Error(
        `refused: the contract covers protocol ${current.minProtocol} and the lowest minimum is still ${lowestMin}. ` +
          'Builds on that protocol are still allowed to connect, so their shape cannot be dropped. ' +
          'Raise the minimum protocol (and WIRE_PROTOCOL_VERSION) first.',
      );
    }
    write({
      minProtocol: lowestMin,
      since: `protocol ${WIRE_PROTOCOL_VERSION}`,
      paths: sorted(now),
    });
  });
} else {
  describe('wire compatibility contract', () => {
    const contract = JSON.parse(readFileSync(FILE, 'utf8')) as Contract;

    test('covers exactly the builds still allowed to connect', () => {
      // A raised minimum without a rebaseline leaves the contract guarding
      // builds that can no longer connect: harmless, but it blocks changes it
      // no longer needs to, so it is said.
      expect(
        contract.minProtocol,
        `a minimum protocol was raised to ${lowestMin}: run \`pnpm contract:rebaseline\` in packages/wire`,
      ).toBe(lowestMin);
    });

    test('nothing an older supported build relies on has changed', () => {
      const breaks = breaksAgainst(contract.paths, now);
      const said = breaks.map((b) => `  ${b.path}: ${b.why}`).join('\n');
      expect(
        breaks,
        `\nThese changes would break builds still allowed to connect (protocol ${contract.minProtocol}+):\n${said}\n\n` +
          'Make the change compatible (a new optional field, an open list, a new event), ' +
          'or raise the minimum protocol and run `pnpm contract:rebaseline`.\n',
      ).toEqual([]);
    });

    test('every addition is recorded', () => {
      const extended = extendContract(contract.paths, now);
      if (MODE === 'update') {
        if (breaksAgainst(contract.paths, now).length > 0) {
          throw new Error('refused: the contract is not updated while a change breaks it');
        }
        write({ ...contract, paths: extended });
        return;
      }
      const added = Object.keys(extended).filter((p) => contract.paths[p] === undefined);
      const widened = Object.keys(extended).filter(
        (p) =>
          contract.paths[p] !== undefined &&
          JSON.stringify(contract.paths[p]) !== JSON.stringify(extended[p]),
      );
      expect(
        [...added, ...widened],
        '\nThe wire has additions the contract does not record yet. Run `pnpm contract:update` in packages/wire and commit compat/contract.json.\n',
      ).toEqual([]);
    });
  });
}
