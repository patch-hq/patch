// SignInContextPanel — what the server saw of the device asking to sign in, so
// the person approving can judge whether it is really them: when, where (the place
// the address is in), which network and whether the device is known.

import type { JSX } from 'react';
import { signInFacts, signInPlaceName, type SignInContext } from '@patch/wire';

export function SignInContextPanel({
  context,
  now,
}: {
  context: SignInContext | undefined;
  now: number;
}): JSX.Element {
  if (context === undefined) {
    return (
      <p className="signin-ctx-note" data-testid="signin-context-loading">
        Loading where this came from…
      </p>
    );
  }
  const place = context.place;
  return (
    <div className="signin-ctx" data-testid="signin-context">
      {place !== null ? (
        <>
          <div className="signin-place" data-testid="signin-place">
            {signInPlaceName(place)}
          </div>
          <div className="signin-place-note">Approximate, from the address</div>
        </>
      ) : (
        <div className="signin-place-note" data-testid="signin-place-note">
          {context.placeNote}
        </div>
      )}
      <dl className="signin-facts">
        {signInFacts(context, now).map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
