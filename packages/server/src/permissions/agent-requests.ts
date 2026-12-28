// An agent's REST request, from the route table's word on it to the caller it runs as.

import { allowedAgent, type AgentJudge } from '../caller/caller.js';
import { routeOf } from '../logging.js';
import { invalidUse, type Permissions, type Uses } from './permit.js';
import { agentRequest, meaningOf, unshown, use, type Lookups } from './stance.js';

export function agentJudge(permissions: Permissions, look: Lookups): AgentJudge {
  return async (req, agent, { scopes, agent: stance }) => {
    const never = { status: 403, refusal: permissions.refusal('never_for_agents') };
    const request = agentRequest(req, agent);
    const wants = typeof stance === 'string' ? stance : await stance(request, look);
    if (wants === 'never' || !(await permissions.isItself(agent))) return never;
    // A handler the table gives no host takes a surface.
    if (wants === 'open') return { caller: scopes.includes('host') ? agent : allowedAgent(agent) };

    if (wants.tells && permissions.isRestricted(agent)) return never;

    const { lineage } = wants;
    const rest = unshown(request.body, wants.shows);
    const uses: Uses =
      rest === undefined
        ? wants.uses
        : [
            ...wants.uses,
            use('account.interface', { method: req.method, path: req.url, body: rest }),
          ];
    const invalid = invalidUse(uses);
    if (invalid !== undefined) {
      return { status: 400, refusal: { error: 'invalid_input', message: invalid } };
    }
    const body = wants.body ?? request.body;
    // A route only a host calls is handed the agent's host, and no app holds a scope for it.
    const forApps = scopes.filter((scope) => scope !== 'host');
    const permission = await permissions.permit({
      asker: agent,
      uses,
      runs: {
        route: `${req.method} ${routeOf(req)}`,
        params: request.params,
        query: request.query,
        body: meaningOf(body) ?? null,
      },
      ...(lineage === undefined ? {} : { lineage }),
      ...(forApps.length === 0 ? {} : { scopes: forApps }),
    });
    if (!permission.ok) return { status: 403, refusal: permission.refusal };
    return {
      caller: forApps.length === 0 ? agent : allowedAgent(agent, permission.approver),
      ...(wants.body === undefined ? {} : { body: wants.body }),
    };
  };
}
