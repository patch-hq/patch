// SignInContextPanel — what the server saw of the device asking to sign in, so
// the person approving can judge whether it is really them: when, where (a map
// of where the address is), which network and whether the device is known.

import type { JSX } from 'react';
import { signInFacts, signInMapGrid, signInPlaceName, type SignInContext } from '@patch/wire';

const MAP_WIDTH = 296;
const MAP_HEIGHT = 132;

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
  const grid = place === null ? null : signInMapGrid(place.latitude, place.longitude);
  return (
    <div className="signin-ctx" data-testid="signin-context">
      {place !== null && grid !== null ? (
        <>
          <div
            className="signin-map"
            data-testid="signin-map"
            style={{ width: MAP_WIDTH, height: MAP_HEIGHT }}
          >
            <div
              className="signin-map-grid"
              style={{
                width: grid.size,
                height: grid.size,
                left: MAP_WIDTH / 2 - grid.pointX,
                top: MAP_HEIGHT / 2 - grid.pointY,
              }}
            >
              {grid.tiles.map((t) => (
                <img
                  key={t.url}
                  src={t.url}
                  alt=""
                  width={256}
                  height={256}
                  style={{ left: t.left, top: t.top }}
                />
              ))}
            </div>
            <span className="signin-map-pin" aria-hidden="true" />
            <span className="signin-map-credit">© OpenStreetMap contributors</span>
          </div>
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
