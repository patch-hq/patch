// An ACP agent's own sign-in, run on this host: the logins in flight, and the
// signed-in state each agent's last probe found.

import type { AcpLoginRequestEvent, AcpLoginUpdateEvent, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { AcpAccounts } from './acpAccounts.js';
import type { AcpLogin } from './acpLogin.js';
import type { AcpRegistry } from './acpRegistry.js';
import type { FrameTable } from './link/router.js';

export interface AcpLoginsDeps {
  hostId: string;
  hostName: () => string;
  registry: Pick<
    AcpRegistry,
    'installed' | 'lastProbe' | 'agent' | 'command' | 'loginMethods' | 'login'
  >;
  accounts: Pick<AcpAccounts, 'forAgent' | 'hostLogin' | 'setLogin'>;
  logger: Logger;
}

export function createAcpLogins(deps: AcpLoginsDeps) {
  const { hostId, registry, accounts, logger } = deps;
  /** Sign-ins running here, by login id; at most one per agent. */
  const running = new Map<string, { agentId: string; login: AcpLogin }>();
  const labelFor = (agentLabel: string): string =>
    `${agentLabel} · signed in on ${deps.hostName()} only`;

  /** Each installed agent's own sign-in, as its last probe found it; not for an agent that runs on an API-key account. */
  const note = (): void => {
    for (const agent of registry.installed()) {
      const usesKeys = agent.apiKeyEnv !== undefined && accounts.forAgent(agent.id).length > 0;
      const probe = registry.lastProbe(agent.id);
      if (usesKeys || !probe) continue;
      if (accounts.hostLogin(agent.id) === undefined && !probe.loginMethods?.length) continue;
      const state = probe.state.state;
      if (state === 'ready' || state === 'near_limit')
        accounts.setLogin(agent.id, labelFor(agent.label), true);
      else if (state === 'signed_out') accounts.setLogin(agent.id, labelFor(agent.label), false);
    }
  };

  const start = async (req: AcpLoginRequestEvent, send: (e: WireEvent) => void): Promise<void> => {
    const update = (
      u: Omit<AcpLoginUpdateEvent, 'type' | 'hostId' | 'loginId' | 'agentId'>,
    ): void =>
      send({
        type: 'acp.login_update',
        hostId,
        loginId: req.loginId,
        agentId: req.agentId,
        ...u,
      });
    const fail = (message: string): void => update({ status: 'failed', message });
    const agent = registry.agent(req.agentId);
    if (!agent || !registry.command(agent))
      return fail(`${agent?.label ?? req.agentId} is not installed on ${deps.hostName()}`);
    if ([...running.values()].some((l) => l.agentId === agent.id))
      return fail(`A sign-in to ${agent.label} is already running on ${deps.hostName()}`);
    let methods: { id: string }[];
    try {
      methods = await registry.loginMethods(agent);
    } catch (err) {
      return fail(`${agent.label}: ${(err as Error).message}`);
    }
    if (!methods.some((m) => m.id === req.methodId))
      return fail(
        `${agent.label} offers no sign-in "${req.methodId}" (it offers: ${methods.map((m) => m.id).join(', ') || 'none'})`,
      );
    const login = registry.login(agent, req.methodId, (u) => {
      update({
        status: u.status,
        ...(u.url !== undefined ? { url: u.url } : {}),
        ...(u.userCode !== undefined ? { userCode: u.userCode } : {}),
        ...(u.loopback !== undefined ? { loopback: u.loopback } : {}),
        ...(u.message !== undefined ? { message: u.message } : {}),
      });
      if (u.status === 'complete') accounts.setLogin(agent.id, labelFor(agent.label), true);
    });
    running.set(req.loginId, { agentId: agent.id, login });
    logger.info({ agentId: agent.id, methodId: req.methodId }, 'ACP sign-in started on this host');
    void login.done.then((status) => {
      running.delete(req.loginId);
      logger.info({ agentId: agent.id, status }, 'ACP sign-in on this host ended');
    });
  };

  const frames: FrameTable = {
    'acp.login_request': (event, send) => start(event, send),
    'acp.login_callback': async (event, send) => {
      const run = running.get(event.loginId);
      const reply = (agentId: string, status: 'waiting' | 'failed', message: string): void =>
        send({
          type: 'acp.login_update',
          hostId,
          loginId: event.loginId,
          agentId,
          status,
          message,
        });
      if (!run)
        return reply('unknown', 'failed', 'That sign-in is not running on this host any more');
      try {
        await run.login.replay(event.url);
        reply(run.agentId, 'waiting', 'Address received; finishing the sign-in…');
      } catch (err) {
        reply(run.agentId, 'waiting', (err as Error).message);
      }
    },
    'acp.login_cancel': (event) => running.get(event.loginId)?.login.cancel(),
  };

  return { note, frames };
}
