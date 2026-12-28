# Agent permissions: one system

Replaces the separate checks that refuse a chat's agent: `needs_person`, `host_only`, `agentsControlChats` (server `reach-gate.ts`, host `control/caller.ts`, `chat/confinement.ts`), `start_exceeds_parent`, the webhook access list, the subagent and restricted-chat job refusals.

## Agreed behaviour

- One account setting, **Sensitive actions**: Off, Ask, Always allow. New and existing accounts are on Ask, whatever the old reach switch said. Choosing Always allow shows a warning first (design: `design/agent-permissions`).
- Off refuses. Ask raises an approval card in the chat: Approve, Always allow <area> in this chat, Deny. Always allow runs it.
- One list of sensitive actions. Each has an id, an area and a function giving the card's title and its detail lines from the actual request. The person sees what will run, not the tool's name. Areas: Starting work, Other chats, Jobs, Webhooks, Computers, Account.
- A server route an agent may not simply call, and a control-socket route an agent may not simply call, names its action from the list. A route with neither an open scope nor an action stops start-up, as an unlisted server route does today. Changing a computer's Claude MCP servers (`claudeMcpSave`, `claudeMcpRemove`), open to any agent today, is a Computers action.
- An agent can never change the Sensitive actions setting or its always-allowed chats, or answer an approval. These are refused in every mode, including inside a larger settings write.
- Minting a credential (pairing or approving a device, join codes, device tokens) asks every time, in Always allow too, and offers no "always".
- Work started by outside content (`restricted`, spec/08) is held to Ask under Always allow, and an always-allowed chat still asks during a restricted turn.
- A subagent's request shows on its parent chat's card, naming the subagent.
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

## Moving over

- Chats on the webhook access list become always allowed Webhooks. The file and its page go. A pending webhook subscription card is replaced by the ordinary one.
- Older hosts and clients read `agentsControlChats`: it is still sent, true only under Always allow. An older host cannot ask, so its agents are refused with a message to update it.

## Judged on

Less code than before, or a clear reason; one owner per fact; no special cases, sweeps, timers or fallbacks where an event will do; no comments that only narrate; large files split; works with 1000 times the chats; no way to exploit it.
