// An agent's REST request, from the route table's word on it to the caller it runs as.

import { allowedAgent, type AgentJudge } from '../caller/caller.js';
import { routeOf } from '../logging.js';
import { invalidUse, type Permissions } from './permit.js';
import { agentRequest, askingAll, meaningOf, use, wordsOf, type Lookups } from './stance.js';

export function agentJudge(permissions: Permissions, look: Lookups): AgentJudge {
  return async (req, agent, { scopes, agent: stance }) => {
    const never = { status: 403, refusal: permissions.refusal('never_for_agents') };
    if (!(await permissions.isItself(agent))) return never;
    const request = agentRequest(req, agent);
    const wants = typeof stance === 'string' ? stance : await stance(request, look);
    if (wants === 'never') return never;
    // A handler the table gives no host takes a surface.
    const unasked = scopes.includes('host') ? agent : allowedAgent(agent);
    if (wants === 'open') return { caller: unasked };
    if ('refusal' in wants) return wants;

    if (wants.narrows && permissions.isTooOld(agent)) return { caller: agent };

    const { lineage } = wants;
    const { method, url: path, body: sent, query } = request;
    // What would go unasked is still seen first when outside content is behind it.
    const telling = wants.tells && wants.uses.length === 0 && permissions.isRestricted(agent);
    const asking = askingAll(
      telling
        ? { ...wants, uses: [use('account.interface', { method, path, body: wordsOf(sent) })] }
        : wants,
      { reads: method === 'GET', method, path, body: sent, query },
      look.hideSecrets,
    );
    const given = {
      ...(wants.query === undefined ? {} : { query: wants.query }),
      ...(wants.body === undefined ? {} : { body: wants.body }),
    };
    if (asking === undefined) return { caller: unasked, ...given };
    const invalid = invalidUse(asking.uses);
    if (invalid !== undefined) {
      return { status: 400, refusal: { error: 'invalid_input', message: invalid } };
    }
    const body = wants.body ?? request.body;
    // A route only a host calls is handed the agent's host, and no app holds a scope for it.
    const forApps = scopes.filter((scope) => scope !== 'host');
    const permission = await permissions.permit({
      ...asking,
      asker: agent,
      runs: {
        route: `${req.method} ${routeOf(req)}`,
        params: request.params,
        query: wants.query ?? request.query,
        body: meaningOf(body) ?? null,
      },
      ...(lineage === undefined ? {} : { lineage }),
      ...(forApps.length === 0 ? {} : { scopes: forApps }),
    });
    if (!permission.ok) return { status: 403, refusal: permission.refusal };
    return {
      caller: forApps.length === 0 ? agent : allowedAgent(agent, permission.approver),
      ...given,
    };
  };
}
