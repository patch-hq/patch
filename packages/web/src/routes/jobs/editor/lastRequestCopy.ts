// What the Last request section says, in plain words.

import type { WebhookCheck, WebhookLastRequest } from '@patch/wire/jobs';

/** "Today 18:42", "Yesterday 18:42", or the date. */
export function whenText(at: number, now = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const days = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

const proof = (check: WebhookCheck): string => (check.type === 'token' ? 'token' : 'signature');

/** One line: what happened to the latest request. */
export function outcomeText(req: WebhookLastRequest, check: WebhookCheck): string {
  const r = req.rejected;
  if (r) {
    const why = {
      missing: `${r.field ?? 'a required value'} is missing`,
      mismatch: `the ${proof(check)} doesn't match`,
      stale: 'it is too old',
      malformed: `${r.field ?? 'a value'} isn't in the expected form`,
      'no-secret': 'there is no secret yet',
      'handshake-closed': 'the time for the sender to hand over its secret has passed',
      'replay-memory-full': 'too many deliveries are being remembered to take another',
    }[r.code];
    return `Rejected: ${why}`;
  }
  return {
    fired: 'Received. The job ran',
    'filtered-out': "Received. It didn't match Only when",
    handshake: 'Received. Answered the sender',
    error: "Received. The job couldn't start",
  }[req.handled ?? 'fired'];
}

/** One short line: what to do about it, or nothing. */
export function adviceText(req: WebhookLastRequest, check: WebhookCheck, sender: string): string {
  const r = req.rejected;
  if (!r) return req.handled === 'filtered-out' ? 'Change Only when if this should have run.' : '';
  return {
    missing: `Check the sender is set to send ${r.field ?? 'it'}.`,
    mismatch: `Check the secret is the one ${sender} shows for this endpoint.`,
    stale: "Check this server's clock, or raise the age limit under Verification.",
    malformed: 'Check the Verification settings match what the sender sends.',
    'no-secret': 'Add the secret above.',
    'handshake-closed':
      'Let the sender verify again from the webhook, then repeat its verification.',
    'replay-memory-full':
      'Lower the age limit under Verification, or wait for older deliveries to run out.',
  }[r.code];
}
