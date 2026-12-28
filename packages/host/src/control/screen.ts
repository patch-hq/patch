// `/internal/screen/*` (spec/06 § Screen tools): the patch_screen_* tools' calls, each answered
// `{ ok: true, ...result }` or refused with the error's own code.

import type { FastifyInstance } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import {
  ScreenBlockedError,
  ScreenDriverError,
  ScreenRefNotFoundError,
  ScreenUnavailableError,
} from '../screen/driver.js';
import {
  ScreenBusyError,
  ScreenDeniedError,
  ScreenDisabledError,
  ScreenReleasedError,
  ScreenStillDrivingError,
  ScreenStoppedError,
  ScreenUserDrivingError,
} from '../screen/errors.js';
import { callerChat } from './caller.js';
import { refuse, Refusal } from './errors.js';
import {
  screenAct,
  screenKeys,
  screenLook,
  screenMouse,
  screenOpen,
  screenScreenshot,
  screenStatus,
  screenType,
  type RouteDef,
  type RouteParts,
  type RouteResult,
} from '@patch/wire/control';
import { open, type RouteKit } from './kit.js';

/** Never a 5xx: the tool's transport retries those, which would wait for nothing or repeat an action. */
function screenFailure(err: unknown): Refusal {
  if (err instanceof Refusal) return err;
  if (err instanceof ScreenDisabledError || err instanceof ScreenDeniedError) {
    return refuse(403, err.code, err);
  }
  if (err instanceof ScreenUnavailableError || err instanceof ScreenBlockedError) {
    return refuse(409, err.code, err);
  }
  if (err instanceof ScreenRefNotFoundError) return refuse(404, err.code, err);
  if (
    err instanceof ScreenStoppedError ||
    err instanceof ScreenUserDrivingError ||
    err instanceof ScreenStillDrivingError ||
    err instanceof ScreenBusyError ||
    err instanceof ScreenReleasedError
  ) {
    return refuse(409, err.code, err);
  }
  if (err instanceof ScreenDriverError) return refuse(422, err.code, err);
  return refuse(400, 'screen_error', err);
}

export function registerScreen(
  app: FastifyInstance,
  kit: RouteKit,
  deps: { daemon: Daemon },
): void {
  const screen = () => deps.daemon.screen;
  const screenRoute = <D extends RouteDef & { body: object }>(
    entry: D,
    run: (chatId: string, body: RouteParts<D>['body']) => Promise<unknown>,
  ): void => {
    kit.route(
      app,
      entry,
      open(async ({ body, req }) => {
        try {
          const result = await run(callerChat(req), body);
          return {
            ok: true,
            ...(result && typeof result === 'object' ? result : {}),
          } as RouteResult<D>;
        } catch (err) {
          throw screenFailure(err);
        }
      }),
    );
  };

  screenRoute(screenStatus, () => screen().statusFor());
  screenRoute(screenOpen, (chatId, target) => screen().open(chatId, target));
  screenRoute(screenLook, (chatId, opts) => screen().look(chatId, opts));
  screenRoute(screenAct, (chatId, { ref, action, value }) =>
    screen().actOn(chatId, ref, action, value),
  );
  screenRoute(screenScreenshot, (chatId) => screen().screenshot(chatId));
  screenRoute(screenMouse, (chatId, req) => screen().mouse(chatId, req));
  screenRoute(screenKeys, (chatId, { keys }) => screen().keys(chatId, keys));
  screenRoute(screenType, (chatId, { text }) => screen().type(chatId, text));
}
