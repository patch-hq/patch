// An agent's REST request, from the route table's word on it to the caller it runs as.

import { allowedAgent, type AgentJudge } from '../caller/caller.js';
import { routeOf } from '../logging.js';
import { invalidUse, type Permissions, type Uses } from './permit.js';
import { agentRequest, meaningOf, wasRead, type Lookups } from './stance.js';

const SECRET_NAME = /secret|token|password|passwd|key|credential|authorization/i;

/** A value without what its names say is secret, at any depth. */
const kept = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(kept)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value).map(([name, v]) => [
            name,
            SECRET_NAME.test(name) ? 'Kept private' : kept(v),
          ]),
        )
      : value;

/** The fields of one of the two, as words, but for what a subject read (its card has a row) and the asking chat's own id. */
const fieldsOf = (from: unknown, rows: readonly unknown[], chatId: string) =>
  from !== null && typeof from === 'object'
    ? Object.entries(kept(from) as object).filter(
        ([name, value]) =>
          value !== undefined &&
          value !== null &&
          !(name === 'chatId' && value === chatId) &&
          !rows.some((shown) => wasRead(shown, name)),
      )
    : [];

/**
 * What the agent sent that the card has no row for, as words: a secret by its name only, and the secrets of webhooks
 * hidden. A name sent in both the query and the body is shown for each. `rows`: what the subject read them from.
 */
const sentOf = (
  query: unknown,
  body: unknown,
  rows: readonly unknown[],
  hide: (text: string) => string,
  chatId: string,
): Record<string, string> => {
  const fromQuery = fieldsOf(query, rows, chatId);
  const fromBody = fieldsOf(body, rows, chatId);
  const both = (name: string) =>
    fromQuery.some(([n]) => n === name) && fromBody.some(([n]) => n === name);
  const words = (value: unknown) => hide(typeof value === 'string' ? value : JSON.stringify(value));
  return Object.fromEntries([
    ...fromQuery.map(([name, v]) => [both(name) ? `${name} (query)` : name, words(v)]),
    ...fromBody.map(([name, v]) => [both(name) ? `${name} (body)` : name, words(v)]),
  ]);
};

/** `checkRequired`: whether a person's app is held to its device's check, which makes a route it covers ask every time. */
export function agentJudge(
  permissions: Permissions,
  look: Lookups,
  checkRequired: () => boolean,
): AgentJudge {
  return async (req, agent, { scopes, agent: stance, check }) => {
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

    const given = {
      ...(wants.query === undefined ? {} : { query: wants.query }),
      ...(wants.body === undefined ? {} : { body: wants.body }),
    };
    const [first, ...more] = wants.uses;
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
      uses,
      asker: agent,
      runs: {
        route: `${req.method} ${routeOf(req)}`,
        params: request.params,
        query: wants.query ?? request.query,
        body: meaningOf(body) ?? null,
      },
      sent: sentOf(
        wants.query ?? request.query,
        body,
        [request.query, request.body, wants.query, wants.body],
        look.hideSecrets,
        agent.chatId,
      ),
      ...(wants.lineage === undefined ? {} : { lineage: wants.lineage }),
      ...(wants.freeInOrdinary ? { freeInOrdinary: true } : {}),
      ...(check === 'always' && checkRequired() ? { every: true } : {}),
    });
    if (!permission.ok) return { status: 403, refusal: permission.refusal };
    return {
      caller: forApps.length === 0 ? agent : allowedAgent(agent, permission.approver),
      ...given,
    };
  };
}
