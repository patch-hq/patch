"""Every permission request a person can be shown: (title, details, what can be allowed without asking, and for whom; None = asked every time)."""
EVERYONE, FROM_JOB = ['this chat', 'all agents'], ['this chat', 'this job']
ALL = ('control Patch', EVERYONE)
DEVICES = ('use your phone, speakers and TV', EVERYONE)
only = lambda what: (what, ['this chat'])
PLAN = [('Start', 'yes', 'check'), ('Keep planning', 'no', 'x')]
TRUST = [('Trust', 'yes', 'check'), ('Not now', 'no', 'x')]
kv = lambda *v: ('kv', list(v))
code = lambda s: ('code', s)
REQUESTS = [
 ('files', 'Files and commands', [
  ('Run a command', [code('pnpm test --filter=web')], only('run commands')),
  ('Change a file', [kv(('File', '~/projects/shop/src/cart.ts')), code("- const TAX = 0.175\n+ const TAX = 0.2")], only('change files')),
  ('Open a web page', [kv(('Page', 'https://docs.stripe.com/refunds'))], only('open web pages')),
  ('Use a connected tool', [kv(('Tool', 'Linear: create issue'), ('Title', 'Refund button does nothing'))], only('use Linear')),
  ('Start on this plan', [kv(('Plan', 'Move the tax rate into settings, then update the cart and its tests'))], PLAN),
  ('Trust this folder', [kv(('Folder', '~/projects/shop'), ('Loads', 'Settings, hooks, tools and skills'))], TRUST),
 ]),
 ('screen', 'Screen, browser and devices', [
  ('Use the screen, mouse and keyboard', [kv(('Computer', 'Laptop, in use now'))], ('use this screen', EVERYONE)),
  ('Use your signed-in browser', [kv(('Computer', 'Laptop'), ('Site', 'github.com'))], ('use your signed-in browser', EVERYONE)),
  ('Use your phone', [kv(('Does', 'Opens the Maps app'))], DEVICES),
  ('Speak out loud', [kv(('Device', 'Kitchen speaker'), ('Says', 'The oven timer has finished'))], DEVICES),
  ('Show something on a screen', [kv(('Screen', 'Living room TV'), ('Shows', 'Weekly menu'))], DEVICES),
  ('Copy sign-ins from your browser', [kv(('Computer', 'Laptop'), ('Site', 'github.com'), ('Goes to', 'This agent'))], None),
 ]),
 ('chats', 'Chats', [
  ('See your chats', [kv(('Sees', 'Names, folders and messages'))], ALL),
  ('Read a chat', [kv(('Chat', 'Checkout totals'), ('Reads', 'The whole history'))], ALL),
  ('Send a message to a chat', [kv(('Chat', 'Checkout totals'), ('Message', 'The tax rate is now 20%. Please rerun the tests.'))], ALL),
  ('Start a chat', [kv(('Name', 'Fix refund button'), ('Computer', 'Home server'), ('Folder', '~/projects/shop'), ('Mode', 'Never ask. This chat has Auto'), ('Prompt', 'Find out why the refund button does nothing'))], ALL),
  ('Change a chat', [kv(('Chat', 'Checkout totals'), ('Change', 'Archive it'))], ALL),
  ('Stop a chat', [kv(('Chat', 'Checkout totals'), ('Working on', 'Running the tests'))], ALL),
  ('Delete a chat', [kv(('Chat', 'Checkout totals'))], ALL),
  ('Move your voice call', [kv(('From', 'Checkout totals'), ('To', 'Holiday photos'))], ALL),
  ('Change your voice call', [kv(('Call', 'Checkout totals'), ('Change', 'End it'))], ALL),
  ('Change a saved template', [kv(('Template', 'Weekly menu'), ('Change', 'Replace it'))], ALL),
  ('Share a page by public link', [kv(('Page', 'Weekly menu'), ('Opens for', 'Anyone with the link'))], ALL),
 ]),
 ('jobs', 'Jobs and webhooks', [
  ('See your jobs', [kv(('Sees', 'What each job does, when, and its past runs'))], ALL),
  ('Create a job', [kv(('Job', 'Nightly PR sweep'), ('Runs', 'Every day at 02:00'), ('Folder', '~/projects/shop'), ('Chats', 'Hidden'), ('Prompt', 'Review the open pull requests'))], ALL),
  ('Change a job', [kv(('Job', 'Weekly shop'), ('Runs', 'Every Friday at 17:00. Was Thursday'))], ALL),
  ('Run a job now', [kv(('Job', 'Weekly shop'))], ALL),
  ('Delete a job', [kv(('Job', 'Weekly shop'))], ALL),
  ('See what a webhook received', [kv(('Webhook', 'Todoist'), ('Sees', 'The last 20 requests'))], ALL),
  ('Change a webhook', [kv(('Webhook', 'Todoist'), ('Change', 'Turn it off'))], ALL),
  ('Wake this chat from a webhook', [kv(('Webhook', 'GitHub'), ('When', 'A pull request is merged'))], ALL),
  ('See a webhook’s secret', [kv(('Webhook', 'Todoist'), ('Goes to', 'This agent'))], None),
 ]),
 ('computers', 'Computers', [
  ('See your computers and settings', [kv(('Sees', 'Computers, folders, models and settings. Never keys'))], ALL),
  ('Read a file on another computer', [kv(('Computer', 'Home server'), ('File', '~/notes/menu.md'))], ALL),
  ('Write a file on another computer', [kv(('Computer', 'Home server'), ('File', '~/notes/menu.md')), code('Friday: fish pie')], ALL),
  ('Delete a file on another computer', [kv(('Computer', 'Home server'), ('File', '~/notes/menu.md'))], ALL),
  ('Change a computer', [kv(('Computer', 'Home server'), ('Change', 'Add the project folder ~/projects/garden'))], ALL),
  ('Update Patch on a computer', [kv(('Computer', 'Home server'), ('Stops', '2 running chats'))], ALL),
  ('Stop Patch on a computer', [kv(('Computer', 'Home server'), ('Stops', '2 running chats'))], ALL),
  ('Clear old chat history', [kv(('Computer', 'Home server'), ('Clears', 'Archived chats'))], ALL),
  ('Add a connected tool', [kv(('Computer', 'Home server'), ('Tool', 'Linear')), code('npx linear-mcp')], ALL),
  ('Add a computer', [kv(('Account', 'Your Patch account'))], None),
  ('Remove a computer', [kv(('Computer', 'Home server'))], None),
 ]),
 ('account', 'Account', [
  ('Change a setting', [kv(('Setting', 'Model for new chats'), ('To', 'Opus. Was Sonnet'))], ALL),
  ('Change a memory', [kv(('Memory', 'Shopping'), ('Change', 'Delete it'))], ALL),
  ('Report a bug on GitHub', [kv(('Title', 'Refund button does nothing'), ('Seen by', 'Anyone. The page is public'))], ALL),
  ('Change agent access', [kv(('Setting', 'Control Patch'), ('To', 'Allow. Was Ask'))], None),
  ('Change an AI account', [kv(('Account', 'Claude, work'), ('Change', 'Sign it out'))], None),
  ('Change a key', [kv(('Provider', 'OpenAI'), ('Change', 'Replace the key'))], None),
  ('Add a command that runs by itself', [kv(('Runs', 'Before every message')), code('node check.js')], None),
  ('Connect an app', [kv(('App', 'Shop dashboard'), ('Can', 'Send messages as you, and start chats'))], None),
  ('Let a device sign in', [kv(('Device', 'Pixel tablet'))], None),
  ('Sign a device out', [kv(('Device', 'Pixel tablet'))], None),
  ('Move the Patch server', [kv(('To', 'Home server'))], None),
 ]),
]
