// An agent's REST request, from the route table's word on it to the caller it runs as.

import { allowedAgent, type AgentJudge } from '../caller/caller.js';
import { routeOf } from '../logging.js';
import { invalidUse, type Permissions, type Uses } from './permit.js';
import { agentRequest, meaningOf, unshown, unshownQuery, use, type Lookups } from './stance.js';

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

    if (wants.tells && permissions.isRestricted(agent)) return never;
    if (wants.narrows && permissions.isTooOld(agent)) return { caller: agent };

    const { lineage } = wants;
    const rest = unshown(request.body, wants.shows);
    const asks = unshownQuery(request.query, wants.showsQuery);
    // A read is of what its uses name, and its query only picks a part of that. Anything else may do more by it.
    const reads = req.method === 'GET';
    const [first, ...more] = [
      ...wants.uses,
      ...(rest === undefined && (reads || asks === undefined)
        ? []
        : [use('account.interface', { method: req.method, path: req.url, body: rest })]),
    ];
    const given = {
      ...(wants.query === undefined ? {} : { query: wants.query }),
      ...(wants.body === undefined ? {} : { body: wants.body }),
    };
    if (first === undefined) return { caller: unasked, ...given };
    const uses: Uses = [first, ...more];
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
      ...(reads && asks !== undefined ? { part: asks } : {}),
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
