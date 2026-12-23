import { EVENT_DIRECTIONS, sentTo, type WireEventType } from '@patch/wire';

/**
 * Wire types no surface is ever sent, each with where it does travel. Any surface lists these as
 * ignored, so the only types a surface has to answer for are the ones the server can send it.
 */
export const NEVER_SENT_TO_SURFACES: Readonly<Record<string, string>> = Object.fromEntries(
  (Object.keys(EVENT_DIRECTIONS) as WireEventType[])
    .filter((type) => !sentTo('surface', type))
    .map((type) => {
      const { routes } = EVENT_DIRECTIONS[type];
      return [type, routes.length > 0 ? `travels ${routes.join(', ')} only` : 'nobody sends it'];
    }),
);
