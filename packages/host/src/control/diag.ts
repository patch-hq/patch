import type { FastifyInstance } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import { chatRead, diagnostics, onChat } from '../permission/uses.js';
import { refuse } from './errors.js';
import { diagDropLink, diagFloodBuffer, diagLink, diagResume } from './hostRoutes.js';
import { asks, type RouteKit } from './kit.js';

export interface DiagDeps {
  daemon: Daemon;
  /** Live host→server link diagnostics and the spec/12 link-drop control. */
  serverLink: {
    diagnostics: () => { online: boolean; bufferSize: number; bufferMaxPerChat: number };
    dropLink: () => boolean;
    /** Push `count` synthetic outbound events for `chatId` into the offline buffer; returns the post-push total. */
    floodBuffer: (chatId: string, count: number) => number;
  };
}

/** Back `patch doctor` and the offline/reconnect e2e checks against the running host (spec/12 ## Observability). */
export function registerDiag(app: FastifyInstance, kit: RouteKit, deps: DiagDeps): void {
  const { daemon, serverLink } = deps;
  const needs = (what: string) => [diagnostics(daemon.hostId, what)];

  kit.route(
    app,
    diagLink,
    asks(() => ({
      uses: needs('Read the state of its link to the server'),
      value: 'link',
      run: () => serverLink.diagnostics(),
    })),
  );

  // Severs the upstream socket while the host stays alive; outbound events buffer and backoff reconnect fires.
  kit.route(
    app,
    diagDropLink,
    asks(() => ({
      uses: needs('Drop its link to the server'),
      value: 'drop-link',
      run: () => ({ dropped: serverLink.dropLink() }),
    })),
  );

  // Drives the bounded-buffer cap on the running host, where an organic flood is infeasible (cross-chat
  // send-to is rate-limited). Drop the link first so events buffer, then read /link to see the cap.
  // A large count holds up every chat on the host while it runs.
  kit.route(
    app,
    diagFloodBuffer,
    asks(({ body: { chatId, count } }) => ({
      uses: needs(`Fill its buffer with ${count} events for chat ${chatId}`),
      value: { chatId, count },
      run: () => ({ bufferSize: serverLink.floodBuffer(chatId, count) }),
    })),
  );

  // The resume argument handed to the SDK on the chat's latest query, so restart-resume can be observed.
  kit.route(
    app,
    diagResume,
    asks(({ params: { id }, req }) => ({
      uses: onChat(req, id, daemon, chatRead(id, 'diagnostics')),
      value: { id },
      run: () => {
        const diag = daemon.lastQuery.get(id);
        if (!diag) throw refuse(404, 'no_query_run', 'no query has run for this chat');
        return { resumeSessionId: diag.resumeSessionId ?? null, at: diag.at };
      },
    })),
  );
}
