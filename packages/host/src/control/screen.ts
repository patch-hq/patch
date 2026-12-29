// `/internal/screen/*` (spec/06 § Screen tools): the patch_screen_* tools' calls, each answered
// `{ ok: true, ...result }` or refused with the error's own code.

import type { FastifyInstance } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import {
  ScreenBlockedError,
  ScreenDriverError,
  ScreenPatchError,
  ScreenRefNotFoundError,
  ScreenUnavailableError,
  type ScreenAim,
} from '../screen/driver.js';
import {
  ScreenBusyError,
  ScreenCardWaitingError,
  ScreenDeniedError,
  ScreenDisabledError,
  ScreenReleasedError,
  ScreenStillDrivingError,
  ScreenStoppedError,
  ScreenUserDrivingError,
} from '../screen/errors.js';
import {
  actWords,
  keysWords,
  lookWords,
  mouseWords,
  openWords,
  typeWords,
} from '../screen/words.js';
import type { Leave } from '../screen/service.js';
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
    err instanceof ScreenCardWaitingError ||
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
  // A restricted turn asks about each call, in `words`, whatever the computer's mode, and so does any turn whose
  // input (`aim`) would reach the Patch app. What is allowed is that call alone.
  const screenRoute = <D extends RouteDef & { body: object }>(
    entry: D,
    words: (body: RouteParts<D>['body'], chatId: string) => string,
    run: (
      chatId: string,
      body: RouteParts<D>['body'],
      leave: Leave | undefined,
    ) => Promise<unknown>,
    aim?: (body: RouteParts<D>['body']) => ScreenAim,
  ): void => {
    kit.route(
      app,
      entry,
      switchedOn<D>(async ({ body, req }, restricted) => {
        const chatId = callerChat(req);
        let patch: boolean;
        try {
          if (restricted) screen().mayAsk(chatId);
          const { keys } = body as { keys?: string[] };
          patch = aim !== undefined && (await screen().reachesPatch(chatId, aim(body), keys));
        } catch (err) {
          throw screenFailure(err);
        }
        const change = words(body, chatId);
        const subject = {
          computer: deps.daemon.hostId,
          change,
          ...(patch ? { patch: true as const } : {}),
        };
        const leave = patch ? 'patch' : restricted ? 'once' : undefined;
        return {
          use: { action: 'computer.screen', subject },
          run: () =>
            answer<D>(async () => {
              try {
                return await run(chatId, body, leave);
              } catch (err) {
                if (err instanceof ScreenPatchError) throw refused('approval_not_given', change);
                throw err;
              }
            }),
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
  screenRoute(screenOpen, openWords, (chatId, target, leave) =>
    screen().open(chatId, target, leave),
  );
  screenRoute(screenLook, lookWords, (chatId, opts, leave) => screen().look(chatId, opts, leave));
  screenRoute(
    screenAct,
    (body, chatId) => actWords(body, screen().seen(chatId, body.ref)),
    (chatId, { ref, action, value }, leave) => screen().actOn(chatId, ref, action, value, leave),
    ({ ref }) => ({ ref }),
  );
  screenRoute(
    screenScreenshot,
    () => 'Take a picture of the screen',
    (chatId, _body, leave) => screen().screenshot(chatId, leave),
  );
  screenRoute(
    screenMouse,
    mouseWords,
    (chatId, req, leave) => screen().mouse(chatId, req, leave),
    (pointer) => ({ pointer }),
  );
  screenRoute(
    screenKeys,
    keysWords,
    (chatId, { keys }, leave) => screen().keys(chatId, keys, leave),
    () => 'keyboard',
  );
  screenRoute(
    screenType,
    typeWords,
    (chatId, { text }, leave) => screen().type(chatId, text, leave),
    () => 'keyboard',
  );
}
