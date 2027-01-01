# Agent access: how it is built

The rule is `spec/10-auth.md` § Agent access and § Asking a person. The screens are `design/permissions-v2`, and the words of every request are `design/permissions-v2/permission_requests.py`. This file says who owns each fact and what passes between the parts.

## Who owns what

| Fact                                           | Owner                                           | How the others learn it                                       |
| ---------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| What an agent can ask for, its group and words | wire, `access/`                                 | imported                                                      |
| May this agent do this?                        | server, one `decide`                            | the answer to the request or to `POST /api/permissions/check` |
| The settings and the levels given to chats     | server, account settings and one store          | settings broadcast; nobody else keeps a copy                  |
| Who may answer, and that they did              | server                                          | passes the checked answer to the host                         |
| The open request, whole enough to run          | host, `open-requests.json`                      | `chat.permission_request`                                     |
| What the turn is waiting on, and how it ended  | host, turn control                              | `host.chat_facts`; the record in the chat                     |
| Which wider levels a request has               | whoever decides it (server; host for its tools) | `request.levels`                                              |
| A job or subscription's Always ask             | server                                          | `restricted` on the run                                       |
| Which card is showing, folded or not           | the surface                                     | nobody needs it                                               |

## Interfaces

- Setting `agentAccess: {patch, accounts, browser, devices}`, each `off | ask | allow`. `sensitiveActions` is still sent, worked out from `patch`, and refused when written.
- Setting `permissionModes: {[provider]: mode}`. `permissionModeDefault` is its start, and still sent for older apps and hosts.
- `chat.permission_request.request.levels?: {level: 'chat' | 'all-agents' | 'job', label}[]`.
- `chat.permission_response.level?`, with `decision: 'approve'`. The host's echo adds `at` and, for one nobody answered, `cause: 'stopped' | 'ended'`.
- `approval_required` carries `levels`. An older host still needs `expiresAt`, so it is sent one a year away.
- Line `permission`: `{title, outcome, level?, ran, reason?, body}`; `body` is what the agent was sent.
- The contract is `@patch/wire/access`.
- `DELETE /api/permissions/chats/:chatId/:group`.
- A host request is kept as `{method, path, body, restricted}` and run again through the control app as the chat with its `approvalId`. That one path serves a call that timed out and a host that restarted.

## Parts

1. **Contract and server** (`packages/wire`, `packages/server`). The groups and the request list replace areas, `interface.ts`'s route words and `everyTime`. `decide` takes the group's setting, `restricted`, the chat's level and the lineage. Levels replace `Allowances`; `runs-everywhere` goes if the list can say it. Migration once, as the account loads. The contract is committed first, so the other parts start from it.
2. **Host** (`packages/host`). No expiry, `untilAnswered`, `approval_waiting` or `isAttended` split for Patch requests. A tool call's own time limits at their maximum, so the pause lasts. The late answer runs the kept request and writes the Permission line, and the finished update uses the same line. `chat/permissions.ts` is split: the open requests, questions' clock, and answers.
3. **Web** (`packages/client`, `packages/web`). One request card in the dock, the record, the settings page, the job row. `SensitiveCard`, `SensitivePermission`, `PermissionCard`'s approval half, `ScreenControlCard`, `EndMark`, `shownText`, `cardArrow`, approve-all and `AllowancesGroup` go.
4. **Phone** (`apps/mobile`). The same with the shared logic from `packages/client`.

Each part ends with its own unit and integration tests, and has fewer lines than before or says why not. Part 3 owns the browser tests that go through the whole system.
