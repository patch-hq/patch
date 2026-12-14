import html
sections = [
 ('Webhooks', [
  ('patch_webhooks', 'List every webhook, with its groups and how many requests it took today.',
   [('group', 'string', 'optional', 'Only webhooks in this group.')]),
  ('patch_webhook_get', 'One webhook in full: sender, URL, how requests are checked, groups, the last request it turned away and why, and the jobs and chats listening to it.',
   [('webhook', 'string', 'required', 'Webhook name.'),
    ('show_secret', 'boolean', 'optional', 'Include the secret, and the previous one while it is still accepted. Needs chat access.')]),
  ('patch_webhook_create', 'Make a new webhook. Returns the URL and secret.',
   [('name', 'string', 'required', 'What sends to it, e.g. "Phone".'),
    ('sender', 'string', 'required', 'A preset (GitHub, GitLab, Home Assistant, Linear, Notion, Slack, Standard Webhooks, Stripe, Svix, Telegram, Todoist), "bearer", "none" or "other". Sets how requests are checked.'),
    ('secret', 'string', 'optional', 'The sender\'s own secret, for senders that make it themselves (Stripe\'s whsec_…, Linear). Omitted: Patch makes one.'),
    ('check', 'object', 'optional', 'Only with sender "other": how a request proves it is genuine. A token in a header, query or body field, or an HMAC signature (header, hash, encoding, signed text, timestamp tolerance).'),
    ('handshake', 'object', 'optional', 'Only with sender "other": for senders that verify the receiver first (an echo reply, or saving the secret they offer).'),
    ('groups', 'string[]', 'optional', 'Groups to put it in.')]),
  ('patch_webhook_update', 'Change a webhook. A new check applies from the next request.',
   [('webhook', 'string', 'required', 'Webhook name.'),
    ('name', 'string', 'optional', 'New name.'),
    ('sender', 'string', 'optional', 'New sender.'),
    ('secret', 'string', 'optional', 'Replace the secret with the sender\'s own. To make a new one, use patch_webhook_rotate_secret.'),
    ('check', 'object', 'optional', 'Only with sender "other": the new check.'),
    ('handshake', 'object', 'optional', 'Only with sender "other": the new handshake, or null to remove it.')]),
  ('patch_webhook_rotate_secret', 'Replace a webhook\'s secret with a new one and return it.',
   [('webhook', 'string', 'required', 'Webhook name.'),
    ('keep_old_for', 'string', 'optional', 'How long the old secret still works, so the sender can be updated without losing requests: "none", "1h", "24h" or "7d". Default "none".')]),
  ('patch_webhook_end_previous_secret', 'Stop accepting the old secret now, before its overlap runs out.',
   [('webhook', 'string', 'required', 'Webhook name.')]),
  ('patch_webhook_delete', 'Delete a webhook. Its URL stops working and everything listening to it is told.',
   [('webhook', 'string', 'required', 'Webhook name.')]),
 ]),
 ('Groups', [
  ('patch_webhook_groups', 'List the groups and the webhooks in each.', []),
  ('patch_webhook_group_create', 'Make a group. A webhook can be in any number of groups.',
   [('name', 'string', 'required', 'Group name, e.g. "Personal messages".'),
    ('webhooks', 'string[]', 'optional', 'Webhooks to put in it.')]),
  ('patch_webhook_group_rename', 'Rename a group. Its webhooks and subscriptions stay.',
   [('group', 'string', 'required', 'Group name.'), ('name', 'string', 'required', 'New name.')]),
  ('patch_webhook_group_delete', 'Delete a group. Its webhooks stay; subscriptions to the group end.',
   [('group', 'string', 'required', 'Group name.')]),
  ('patch_webhook_group_add', 'Put webhooks in a group.',
   [('group', 'string', 'required', 'Group name.'), ('webhooks', 'string[]', 'required', 'Webhook names.')]),
  ('patch_webhook_group_remove', 'Take webhooks out of a group.',
   [('group', 'string', 'required', 'Group name.'), ('webhooks', 'string[]', 'required', 'Webhook names.')]),
 ]),
 ('Requests', [
  ('patch_webhook_requests', 'Read requests newest first, with the total that match and a cursor for the next page. Bodies are cut short; use patch_webhook_request for one in full.',
   [('webhook', 'string', 'one of', 'Webhook name.'),
    ('group', 'string', 'one of', 'Group name: requests from all its webhooks.'),
    ('filter', 'string', 'optional', 'JSONata over {payload, headers, now}. Only matching requests.'),
    ('since', 'string', 'optional', 'ISO time. Only requests after it.'),
    ('last', 'number', 'optional', 'Just the most recent N. Replaces limit and cursor.'),
    ('limit', 'number', 'optional', 'Page size. Default 20, most 100.'),
    ('cursor', 'string', 'optional', 'From the previous page.')]),
  ('patch_webhook_request', 'One request in full: headers, body, when it arrived, whether it was accepted, and if not, why (missing, mismatch, stale, malformed, no secret) with the signature it got and the one it expected.',
   [('id', 'string', 'required', 'Request id.')]),
 ]),
 ('Subscriptions', [
  ('patch_subscribe', 'Wake this chat with each matching request. Asks the user to allow it unless this chat has access. Lasts until you unsubscribe.',
   [('webhook', 'string', 'one of', 'Webhook name.'),
    ('group', 'string', 'one of', 'Group name.'),
    ('filter', 'string', 'required', 'JSONata over {payload, headers, now}. True means wake.'),
    ('description', 'string', 'required', 'One line saying what you are waiting for. Shown on the chat and on each wake.')]),
  ('patch_subscription_update', 'Change a subscription.',
   [('subscription', 'string', 'required', 'Subscription id.'),
    ('filter', 'string', 'optional', 'New filter.'),
    ('description', 'string', 'optional', 'New description.')]),
  ('patch_subscriptions', 'List this chat\'s subscriptions.', []),
  ('patch_unsubscribe', 'End a subscription. Call it when you no longer need to be woken.',
   [('subscription', 'string', 'required', 'Subscription id.')]),
 ]),
]
e = html.escape
out = []
for title, tools in sections:
    out.append(f'<h2>{e(title)}</h2>')
    for n, d, ps in tools:
        rows = ''.join(f'<tr><td class="p">{e(p)}</td><td class="t">{e(t)}</td><td class="r">{e(r)}</td><td>{e(x)}</td></tr>' for p, t, r, x in ps)
        out.append(f'<section><div class="n">{e(n)}</div><p class="d">{e(d)}</p>' + (f'<table>{rows}</table>' if rows else '') + '</section>')
css = '''
@font-face{font-family:Figtree;src:url(fonts/figtree-latin-wght-normal.woff2) format("woff2");font-weight:100 900}
@font-face{font-family:Fraunces;src:url(fonts/fraunces-latin-full-normal.woff2) format("woff2");font-weight:100 900}
@font-face{font-family:JBM;src:url(fonts/jetbrains-mono-latin-wght-normal.woff2) format("woff2");font-weight:100 900}
*{box-sizing:border-box}body{margin:0;background:#f6f3ec;color:#1f1d1a;font:16px/1.5 Figtree,system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:40px 24px 80px}
h1{font:600 34px/1.2 Fraunces,serif;margin:0 0 8px}
h2{font:600 22px/1.3 Fraunces,serif;margin:40px 0 14px}
section{background:#fff;border:1px solid #e4dfd3;border-radius:12px;padding:18px 20px;margin-bottom:12px}
.n{font:600 15px JBM,monospace;color:#3b6e22}
.d{margin:8px 0 0;font-size:16px}
table{width:100%;border-collapse:collapse;margin-top:14px;font-size:14px}
td{padding:8px 10px 8px 0;border-top:1px solid #eee9de;vertical-align:top}
td.p{font-family:JBM,monospace;white-space:nowrap;width:1%}
td.t{color:#6b665c;font-family:JBM,monospace;white-space:nowrap;width:1%}
td.r{color:#6b665c;white-space:nowrap;width:1%}
@media(max-width:600px){main{padding:24px 14px 60px}h1{font-size:28px}table,tbody,tr,td{display:block;width:auto!important}tr{border-top:1px solid #eee9de;padding:8px 0}td{border:0;padding:0 0 2px;white-space:normal!important}td.p,td.t,td.r{display:inline;margin-right:8px}}
'''
open('index.html', 'w').write(f'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Webhook tools</title><style>{css}</style></head><body><main><h1>Webhook tools</h1>{"".join(out)}</main></body></html>')
print(sum(len(t) for _, t in sections), 'tools')
