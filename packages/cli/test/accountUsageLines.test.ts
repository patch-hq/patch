import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usageLine } from '../src/commands/accountUsageLines.js';

const NOW = 1_000_000_000_000;
const HOUR = 3_600_000;

test('an account the server said nothing about has no line', () => {
  assert.equal(usageLine({}, NOW), undefined);
});

test('a ready account with no reading says so', () => {
  assert.equal(usageLine({ state: { state: 'ready' } }, NOW), 'ready · no usage reading yet');
});

test('session and week show utilisation, reset and the age of the reading', () => {
  assert.equal(
    usageLine(
      {
        state: { state: 'near_limit' },
        usage: {
          session: {
            status: 'allowed_warning',
            utilization: 0.87,
            resetsAt: NOW + 2 * HOUR + 600_000,
          },
          week: { status: 'allowed', utilization: 0.4, resetsAt: NOW + 76 * HOUR },
          at: NOW - 180_000,
        },
      },
      NOW,
    ),
    'near limit · session 87% used, resets in 2h 10m · week 40% used, resets in 3d 4h · read 3m ago',
  );
});

test('a limited account says when it clears; overage shows only when extra usage is on', () => {
  assert.equal(
    usageLine(
      {
        state: { state: 'limited', until: NOW + HOUR },
        usage: {
          session: { status: 'rejected', utilization: 1, resetsAt: NOW + HOUR },
          overage: { status: 'rejected', disabledReason: 'org_level_disabled_until' },
        },
      },
      NOW,
    ),
    'limited, clears in 1h 0m · session 100% used, resets in 1h 0m',
  );
});
