# Agent permissions: one system

Replaces the separate checks that refuse a chat's agent: `needs_person`, `host_only`, `agentsControlChats` (server `reach-gate.ts`, host `control/caller.ts`), the webhook access list, the subagent and restricted-chat job refusals.

## Agreed behaviour

- One account setting, **Sensitive actions**: Off, Ask, Always allow. New and existing accounts are on Ask, whatever `agentsControlChats` said. Choosing Always allow shows a warning first (design: `design/agent-permissions`).
- Off refuses. Ask raises an approval card in the chat: Approve, Always allow <area> in this chat, Deny. Always allow runs it.
- One list of sensitive actions. Each has an id, an area, a fixed title and a function giving the card's detail lines from the actual request. The person sees what will run, not the tool's name. Areas: Starting work, Other chats, Jobs, Webhooks, Computers, Account.
- Every server route and every control-socket route states what an agent may do there. One that does not stops start-up, as an unlisted server route does. Changing a computer's Claude MCP servers (`claudeMcpSave`, `claudeMcpRemove`) is a Computers action.
- An agent can never change the Sensitive actions setting or its always-allowed chats, or answer an approval. These are refused in every mode, including inside a larger settings write.
- Minting a credential (pairing or approving a device, join codes, device tokens) asks every time, in Always allow too, and offers no "always".
- Work started by outside content (`restricted`, spec/08) is held to Ask under Always allow, and an always-allowed chat still asks during a restricted turn.
- A subagent's request shows on the chat a person has open: its parent, or the parent's parent when that is a subagent too. The card names the subagent.
- An approval expires after the existing fixed hour (`APPROVAL_ANSWER_TIMEOUT_MS`, no setting). The agent is told nobody saw it, to carry on with what does not depend on it, not to retry blind, and to report what was skipped (`denial.approval-expired`).
- Chats always allowed an area are listed in Settings, each removable. A deleted chat's entry goes with it.
- Phone cards say Approve, Always allow ..., Deny, as web does.
- Unchanged: a chat's own permission mode for files and commands, Screen control's per-computer mode, Agents can call you, a person's own terminal (caller `host`).

## Who owns what

- The server decides. It holds the setting and the always-allowed chats, and it alone answers "may this chat do this?" for its own routes and for a host's. A host with no link to the server refuses, and says why.
- The host draws the card through `ChatPermissions`, so expiry, stop, hidden chats and notifications are the ones every approval has.
- The person's answer counts when the server receives it on a signed-in surface's own connection. A host's word that something was approved counts for nothing, so a spoken yes, which the host parses, does not approve a sensitive action.
- An approval is for one exact request (action, target, body), works once, and ends with its hour. What was approved is what runs.
- An approved server request runs with the approving person's authority, so handlers need no second path for agents.
- A caller that has gone when the answer comes (a shell command that timed out) is told by a message in the chat, and the approval stays usable for that same request until its hour ends.
- The host settles what would run before it asks (real folder, mode, tools off, every value) and runs exactly that. The key-file check comes before the card, so nobody is asked about what is refused anyway.

## Moving over

- Chats on the webhook access list become always allowed Webhooks. The file and its page go. A list that cannot be read allows nobody, and is kept under another name.
- Older hosts and clients read `agentsControlChats`: it is still sent, true only under Always allow. An older host cannot ask, so its agents are refused with a message to update it.

## Rulings on the code plan

- Refused in every mode, and nothing else: changing Sensitive actions or the always-allowed chats, answering an approval, and an agent or host acting as a chat it is not. Everything else an agent is refused today is an action it can ask for. That includes starting hidden chats and jobs, account settings, provider keys, accounts, hooks, memories, removing a computer, showing a webhook's secret, a job's full access to outside content, a script or gate job from a restricted chat, and the host's diagnostic routes.
- Only pairing (minting a credential) and restricted work ask under Always allow. Starting work in a wider mode than the chat's own follows the setting like any other action.
- An answer counts only from an app a person drives (web, desktop, phone; not a screen, which anyone in the house may touch), the rule `PUT /api/jobs/:id/outside-access` already has. A terminal's does not: its credential is a file an agent on that computer may read. A mint also needs the answering app to hold `mint`.
- An older app's "allow for this session" on a sensitive card counts as Approve, once: its card never named an area.
- Webhook access `list` becomes Webhooks allowances for those chats. `any` becomes nothing: an allowance per existing chat does not scale and was never chosen chat by chat. Existing subscriptions keep running; a pending one is removed and its chat told to ask again.
- A card for an MCP server shows its whole command and every environment variable with its value. A value is left out only when its variable is named as a secret, it looks like one (a long run of letters and digits, or a JWT), and the command does not name the variable; anything else is shown. The same holds for the query of a server's address. A command in a job is always shown whole. A value that is hidden is still part of what was approved.
- The reply to a message a chat sent comes with the sending, unasked.
- A call with a message is one request and one card, asked by the server alone. A request about a chat unrelated to the caller, or another device's log, goes to the server alone too.
- Listings stay limited to a chat's lineage unless the setting is Always allow or the chat is always allowed Other chats. They never raise a card.
- An older app that writes `agentsControlChats` is refused with a message to update.
- Identical requests waiting at once share one card. One runs; the others are told it ran once.
- One request is one card, whatever number of actions it needs (a hidden chat in another folder, in a wider mode). The first gives the title and the rest are named under it. An approval covers all of them or none. One that crosses areas offers no Always allow, and an allowance covers a request only if every area it touches is allowed.
- A card shows the whole of what is approved, or nobody is asked: a command or message up to 20,000 characters in a box that scrolls, and 12 settings at once. Longer is refused, saying so. Hidden characters are shown as marks.
- A terminal's credential cannot make itself an app. Once the account has an app, a new one signs in by approval from an app already signed in; a terminal pairs only the first. A local credential never answers a card. Someone who can read the server's own data folder already holds the account: that is outside this.
- Whoever holds the facts names the actions; the server always decides. Only the host knows a start's or a job's resolved folder and mode, so it makes one check for those, and the server does not gate the message that follows from a host that can ask (`SENSITIVE_ACTIONS_PROTOCOL`).
- The host's own key files stay a flat refusal: they are acting as someone else.
- A file a chat shows, publishes or links with a preview is judged by its real path, in one place, and what is read is the file that was judged. Outside the chat's own folders it is a Computers action whose card shows the real path.
- Always reaching its own chats does not let a chat widen its own freedom: a wider permission mode or trusting a folder asks, for its own chat too.
- Where the old switch was the only thing stopping an agent, "open" means what an agent could do with it off.
- An approved update or stop of a computer carries through the restart it causes: it runs once, and the chat that asked is told how it went. A repeat while an allowed update waits raises no second card.
- Ten cards may wait on a chat, and 100 on the account. The server owns the limit.
- Someone who can use none of their apps runs `patch-server pair --recover` on the server's machine: every app is signed out and one is paired.

## Cutover

- `spec/10-auth.md` § Callers describes the system and what it does not protect against. Every other spec points to it.
- `needs_person` is left for what a host's own command line, or a credential in a file, may not do. `host_only` and the words of the old switch are gone. `start_exceeds_parent` is left for one refusal, a command started from a chat whose shell tool is off; `chat/confinement.ts` makes it, and works out what else a start needs asking about.
- A chat has the browser sign-ins of the sites its own tabs are on. Any other site, or the whole profile, is a Computers action whose card names the sites and what is done, never a value. A restricted run asks for its own sites too, and asks once a site and turn to use the signed-in browser there: the one action whose approval lasts, stated on it in the list as `lasts`.
- `agentsControlChats` stays on the wire, worked out from the setting, until the minimum protocols reach 27.
- End-to-end tests run a real server and a real host with a connected app (`packages/server/test/e2e/`).

## Judged on

Less code than before, or a clear reason; one owner per fact; no special cases, sweeps, timers or fallbacks where an event will do; no comments that only narrate; large files split; works with 1000 times the chats; no way to exploit it.
