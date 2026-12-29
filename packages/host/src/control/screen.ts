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
import type { AllowedOnce } from '../screen/session.js';
import {
  actWords,
  keysWords,
  lookWords,
  mouseWords,
  openWords,
  typeWords,
} from '../screen/words.js';
import { refused } from '../permission/gate.js';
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
import { open, switchedOn, type RouteKit } from './kit.js';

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
  const answer = async <D extends RouteDef>(
    work: () => Promise<unknown>,
  ): Promise<RouteResult<D>> => {
    try {
      const result = await work();
      return {
        ok: true,
        ...(result && typeof result === 'object' ? result : {}),
      } as RouteResult<D>;
    } catch (err) {
      throw screenFailure(err);
    }
  };
  // A restricted turn asks about each call, in `words`, whatever the computer's mode. What is allowed is that
  // call alone, and it touches nothing while another card is open: it could be pressing Approve on it.
  const screenRoute = <D extends RouteDef & { body: object }>(
    entry: D,
    words: (body: RouteParts<D>['body'], chatId: string) => string,
    run: (chatId: string, body: RouteParts<D>['body'], once?: AllowedOnce) => Promise<unknown>,
  ): void => {
    kit.route(
      app,
      entry,
      switchedOn<D>(({ body, req }, restricted) => {
        const chatId = callerChat(req);
        if (!restricted) return { run: () => answer<D>(() => run(chatId, body)) };
        try {
          screen().mayAsk(chatId);
        } catch (err) {
          throw screenFailure(err);
        }
        const change = words(body, chatId);
        const clear = (): void => {
          if (deps.daemon.permissions.anyPending()) throw refused('approval_not_given', change);
        };
        return {
          use: { action: 'computer.screen', subject: { computer: deps.daemon.hostId, change } },
          run: () => answer<D>(() => run(chatId, body, { clear })),
        };
      }),
    );
  };

  kit.route(
    app,
    screenStatus,
    open(({ req }) => {
      callerChat(req);
      return answer<typeof screenStatus>(() => screen().statusFor());
    }),
  );
  screenRoute(screenOpen, openWords, (chatId, target, once) => screen().open(chatId, target, once));
  screenRoute(screenLook, lookWords, (chatId, opts, once) => screen().look(chatId, opts, once));
  screenRoute(
    screenAct,
    (body, chatId) => actWords(body, screen().seen(chatId, body.ref)),
    (chatId, { ref, action, value }, once) => screen().actOn(chatId, ref, action, value, once),
  );
  screenRoute(
    screenScreenshot,
    () => 'Take a picture of the screen',
    (chatId, _body, once) => screen().screenshot(chatId, once),
  );
  screenRoute(screenMouse, mouseWords, (chatId, req, once) => screen().mouse(chatId, req, once));
  screenRoute(screenKeys, keysWords, (chatId, { keys }, once) => screen().keys(chatId, keys, once));
  screenRoute(screenType, typeWords, (chatId, { text }, once) => screen().type(chatId, text, once));
}
