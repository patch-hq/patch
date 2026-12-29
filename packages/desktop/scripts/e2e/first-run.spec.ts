// The packaged app's first run on a computer with nothing on it (spec/05 §
// Desktop first run, § Keep running): a fresh data folder, a fresh home folder
// and a bare PATH — no Homebrew, no Node, no Claude Code, never signed in.
//
// "My own server" runs anywhere: it pairs with a throwaway server started from
// the release the app itself carries.
//
// "This computer" installs a host as a login service, and the service has one
// label per user account, in the account's own home (Electron's home on macOS
// is the account's, whatever HOME says), so on a computer that already runs
// Patch it would replace that Patch's host. It runs only where PATCH_E2E_THIS_COMPUTER=1 says
// the computer is disposable (the CI Mac).

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

const APP =
  process.env['PATCH_DESKTOP_APP'] ??
  resolve(__dirname, '../../release/mac-arm64/Patch.app/Contents/MacOS/Patch');
const RESOURCES = resolve(APP, '../../Resources');
/** The Node the app carries: what runs its server. The app's own binary cannot (RunAsNode is off). */
const NODE = join(RESOURCES, 'node', 'bin', 'node');
/** A copy of the app Playwright can drive: the shipped one refuses the Node inspector and a debugging port. */
let DRIVEN = APP;
const BARE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const SHOTS = process.env['PATCH_E2E_SHOTS'];
const ACCOUNT_HOME = userInfo().homedir;

test.beforeAll(async () => {
  if (!existsSync(APP)) {
    throw new Error(`No packaged app at ${APP}. Build it: node scripts/dist.cjs --dir`);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS helper shared with the node tests
  const { inspectableCopy } = require('../inspectable-copy.cjs') as {
    inspectableCopy(executable: string): Promise<string>;
  };
  DRIVEN = await inspectableCopy(APP);
});

function blankComputer(): { home: string; userData: string } {
  const root = mkdtempSync(join(tmpdir(), 'patch-blank-'));
  const home = join(root, 'home');
  mkdirSync(home);
  if (process.platform === 'darwin') {
    // Every Mac account has a login keychain; without one macOS stops the app to ask for it.
    const keychain = join(home, 'Library', 'Keychains', 'login.keychain-db');
    mkdirSync(join(home, 'Library', 'Keychains'), { recursive: true });
    mkdirSync(join(home, 'Library', 'Preferences'));
    const env = { HOME: home, PATH: BARE_PATH };
    execFileSync('security', ['create-keychain', '-p', '', keychain], { env });
    execFileSync('security', ['default-keychain', '-s', keychain], { env });
  }
  return { home, userData: join(root, 'user-data') };
}

let launches = 0;
async function launch(c: { home: string; userData: string }): Promise<ElectronApplication> {
  const app = await electron.launch({
    executablePath: DRIVEN,
    env: {
      HOME: c.home,
      PATH: BARE_PATH,
      USER: process.env['USER'] ?? 'patch',
      TMPDIR: tmpdir(),
      // A quiet instance: its own data, nothing on screen, no tray or hotkeys.
      PATCH_USER_DATA_DIR: c.userData,
      ...(process.env['PATCH_RELAY_URL']
        ? { PATCH_RELAY_URL: process.env['PATCH_RELAY_URL'] }
        : {}),
    },
    timeout: 90_000,
  });
  // What the app itself says, kept beside the screenshots for a failure to be read from.
  if (SHOTS) {
    const file = join(SHOTS, `app-${++launches}.log`);
    const keep = (d: Buffer): void => appendFileSync(file, d);
    app.process().stdout?.on('data', keep);
    app.process().stderr?.on('data', keep);
  }
  return app;
}

/** The host's and the server's own logs from a blank computer, for a failure to be read from. */
function keepLogs(c: { home: string; userData: string }, name: string): void {
  if (!SHOTS) return;
  for (const [from, to] of [
    // Only where this run installed the host: elsewhere it is another Patch's.
    ...(name === 'this-computer'
      ? ([[join(ACCOUNT_HOME, '.patch', 'logs'), `${name}-host-logs`]] as const)
      : []),
    [join(c.userData, 'server', 'logs'), `${name}-server-logs`],
  ] as const) {
    if (existsSync(from)) cpSync(from, join(SHOTS, to), { recursive: true });
  }
}

/** The app's window whose address matches, once it has one. */
async function windowAt(app: ElectronApplication, match: RegExp, timeout = 60_000): Promise<Page> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const hit = app.windows().find((w) => match.test(w.url()));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `No window at ${match} within ${timeout / 1000}s; open: ${app
      .windows()
      .map((w) => w.url())
      .join(', ')}`,
  );
}

/** Quit as Quit Patch does, and wait for the process to be gone. */
async function quit(app: ElectronApplication, userData: string): Promise<void> {
  const proc = app.process();
  const finished = new Promise<void>((r) => {
    if (proc.exitCode !== null) return r();
    proc.once('exit', () => r());
    // The app has done all its quitting and is only held open by the test's
    // own debugger connection: Node waits for it to detach.
    proc.stderr?.on('data', (d: Buffer) => {
      if (d.toString().includes('Waiting for the debugger to disconnect')) r();
    });
  });
  // The page closes under the call as the app goes, so its answer may never come.
  void app
    .evaluate(({ app: a }) => {
      (a as unknown as { isQuitting: boolean }).isQuitting = true;
      a.quit();
    })
    .catch(() => undefined);
  await Promise.race([
    finished,
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error('Patch did not quit within 30s')), 30_000),
    ),
  ]);
  // Whatever still holds the profile is the debugger-held husk: end it, and wait
  // until the process named in Chromium's lock is gone, or the next launch of
  // this profile sees "already running" and steps aside.
  const holder = (): number | null => {
    try {
      const pid = Number(readlinkSync(join(userData, 'SingletonLock')).split('-').pop());
      process.kill(pid, 0);
      return pid;
    } catch {
      return null;
    }
  };
  if (proc.exitCode === null) proc.kill('SIGKILL');
  const deadline = Date.now() + 15_000;
  for (let pid = holder(); pid !== null; pid = holder()) {
    if (Date.now() > deadline) throw new Error(`process ${pid} still holds ${userData}`);
    process.kill(pid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 200));
  }
}

/**
 * Launch the app as a person does, with a debugging port, and return the
 * addresses of its windows once it has one at the app; then quit it.
 */
async function plainLaunch(c: { home: string; userData: string }): Promise<string[]> {
  const port = await freePort();
  // The same copy as `launch`: to the keychain another signature is another app, and it would ask.
  const child = spawn(DRIVEN, ['--inspect=0', `--remote-debugging-port=${port}`], {
    env: {
      HOME: c.home,
      PATH: BARE_PATH,
      USER: process.env['USER'] ?? 'patch',
      TMPDIR: tmpdir(),
      PATCH_USER_DATA_DIR: c.userData,
    },
    stdio: 'ignore',
  });
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  try {
    let pages: string[] = [];
    await expect
      .poll(
        async () => {
          const r = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null);
          if (!r?.ok) return false;
          pages = ((await r.json()) as Array<{ type: string; url: string }>)
            .filter((t) => t.type === 'page')
            .map((t) => t.url);
          return pages.some((u) => /\/app\//.test(u));
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    return pages;
  } finally {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

/** What the page is signed in with, as the shell gives it. */
const signedIn = (page: Page): Promise<{ credential: string; serverOrigin: string }> =>
  page.evaluate(() => {
    const { signIn, serverOrigin } = (
      window as unknown as {
        patch: { signIn: { credential(): string }; serverOrigin: string };
      }
    ).patch;
    return { credential: signIn.credential(), serverOrigin };
  });

/** The files under `dir` an agent running as this person could read `secret` out of. */
function filesHolding(dir: string, secret: string): string[] {
  const forms = [Buffer.from(secret), Buffer.from(secret, 'utf16le')];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((f) => forms.some((form) => readFileSync(f).includes(form)));
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return port;
}

/** A Patch server of its own, from the release the app carries, and a pairing code for it. */
async function throwawayServer(): Promise<{ code: string; stop: () => void; origin: string }> {
  const home = mkdtempSync(join(tmpdir(), 'patch-own-server-'));
  for (const d of ['data', 'downloads', 'logs']) mkdirSync(join(home, d));
  // Joining sets this computer up as a host, which the installer downloads from the server.
  cpSync(join(RESOURCES, 'host'), join(home, 'downloads'), { recursive: true });
  const port = await freePort();
  writeFileSync(join(home, 'server.env'), `PORT=${port}\nHOST=127.0.0.1\n`);
  const env = {
    PATH: BARE_PATH,
    // The app's own server runs with the user's HOME. On macOS the server reads its
    // secrets key through the login keychain, which a made-up HOME does not have: the
    // read waits for a prompt nobody answers and the server never listens.
    HOME: process.env['HOME'] ?? home,
    PATCH_SERVER_HOME: home,
    PATCH_NODE: NODE,
    PORT: String(port),
    HOST: '127.0.0.1',
  };
  const launcher = join(RESOURCES, 'server', 'patch-server');
  const logPath = join(home, 'logs', 'e2e-server.log');
  // The first run of an unsigned binary on a CI runner is held up by macOS before any
  // code runs. Take that wait here, alone and timed, so the server's own start-up is measured
  // without it and a hang is told apart from a slow first launch.
  const warmStart = Date.now();
  execFileSync(NODE, ['-e', '0'], { env: { PATH: BARE_PATH, HOME: home }, timeout: 170_000 });
  console.log(`node warm-up took ${Date.now() - warmStart}ms`);
  const log = openSync(logPath, 'w');
  const child: ChildProcess = spawn('/bin/sh', [launcher], { env, stdio: ['ignore', log, log] });
  const origin = `http://127.0.0.1:${port}`;
  // The first launch of a freshly unpacked, unsigned app can take minutes on a CI runner;
  // an exited server is a failure now, with its own output, not a timeout later.
  try {
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null) {
            throw new Error(
              `patch-server exited ${child.exitCode} before it was healthy:\n${readFileSync(logPath, 'utf8')}`,
            );
          }
          return (await fetch(`${origin}/api/healthz`).catch(() => null))?.ok ?? false;
        },
        {
          timeout: 180_000,
          message: `patch-server never became healthy (log: ${logPath})`,
        },
      )
      .toBe(true);
  } catch (e) {
    throw new Error(
      `${(e as Error).message}\n--- server log ---\n${readFileSync(logPath, 'utf8')}`,
    );
  }
  const out = execFileSync('/bin/sh', [launcher, 'pair', '--url', origin], {
    env,
    encoding: 'utf8',
  });
  const code = /patch-pair:\/\/\S+/.exec(out)?.[0];
  if (!code) throw new Error(`patch-server pair printed no code:\n${out}`);
  return { code, origin, stop: () => child.kill('SIGTERM') };
}

/**
 * Skip the AI step as a newcomer might: Later is a real button, and one
 * click carries on.
 */
async function skipAi(page: Page): Promise<void> {
  await expect(page.getByTestId('welcome-skip-note')).toHaveCount(0);
  await expect(page.getByTestId('welcome-skip')).toHaveText('Later');
  await shot(page, 'providers-skipped');
  await page.getByTestId('welcome-skip').click();
}

/** Walk the welcome steps that are the same on both paths, with no AI connected. */
async function permissions(page: Page): Promise<void> {
  await expect(page.getByTestId('welcome-permissions')).toBeVisible();
  // The mode that asks first is called what it does, not "Default".
  await expect(page.getByTestId('welcome-mode-default')).toContainText('Ask');
  await page.getByTestId('welcome-mode-default').click();
  await expect(page.getByTestId('welcome-mode-default')).toHaveClass(/checked/);
  await shot(page, 'permissions');
  await page.getByTestId('welcome-next').click();
  // No AI, no models to choose between: the model step is left out, so the next
  // step is the one after it.
  await expect(page.getByTestId('welcome-permissions')).toBeHidden();
  await expect(page.getByTestId('welcome-model')).toHaveCount(0);
}

/** The notifications step (the desktop shell can always ask): declined, so no system prompt appears. */
async function notifications(page: Page): Promise<void> {
  await expect(page.getByTestId('welcome-notifications')).toBeVisible();
  await shot(page, 'notifications');
  await page.getByTestId('welcome-skip').click();
  await expect(page.getByTestId('welcome-notifications')).toBeHidden();
}

/** The phone step: the app download first, then on its own the pairing code. */
async function phone(page: Page): Promise<void> {
  await expect(page.getByTestId('welcome-phone')).toHaveAttribute('data-phase', 'app');
  await expect(page.getByTestId('welcome-apk-qr')).toHaveAttribute(
    'data-payload',
    'https://github.com/patch-hq/patch/releases/latest/download/Patch-android.apk',
  );
  await expect(page.getByTestId('welcome-qr')).toHaveCount(0);
  await shot(page, 'phone-app');
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-qr')).toBeVisible();
  await expect(page.getByTestId('welcome-apk-qr')).toHaveCount(0);
  await shot(page, 'phone-pair');
  // Until a phone pairs the only way on is Later; Done appears once it has.
  await page.getByTestId('welcome-skip').click();
}

/** What a newcomer's sidebar holds: nothing empty or unexplained. */
async function newcomerSidebar(page: Page): Promise<void> {
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(page.getByTestId('channels-toggle')).toHaveCount(0);
  // Snoozed is always drawn; the other cold-storage icons wait for something in them.
  for (const id of ['hidden', 'archived', 'deleted']) {
    await expect(page.getByTestId(`${id}-toggle`)).toHaveCount(0);
  }
  await expect(page.getByTestId('snoozed-toggle')).toHaveCount(1);
}

/**
 * The first minutes in the app with no AI connected: nothing asks for meeting
 * permissions, the new chat says why it can't send, and its link goes straight
 * to connecting an AI.
 */
async function firstChat(page: Page): Promise<void> {
  // Setup ends on a new chat, ready to type into — not on the Manager.
  await expect(page).toHaveURL(/\/chats\/new/);
  // The new chat mounts after the local server and host finish starting, which
  // is slow on a CI runner.
  await expect(page.getByTestId('composer-input')).toBeVisible({ timeout: 30_000 });
  // With no AI at all, the new-chat panel says so once, with one link; the
  // composer adds no second notice.
  const notice = page.getByTestId('new-chat-setup-reason');
  await expect(notice).toHaveText(/Connect a provider to send\./);
  await expect(page.getByTestId('composer-signed-out')).toHaveCount(0);
  // Said once: no banner as well.
  await expect(page.getByTestId('claude-disconnected-banner')).toHaveCount(0);
  // Meeting permissions wait until a meeting is started.
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('meeting-setup')).toHaveCount(0);
  await shot(page, 'new-chat');
  await notice.getByRole('link', { name: 'Connect a provider' }).click();
  await expect(page).toHaveURL(/\/connect/);
  await expect(page.getByTestId('claude-signin-start')).toBeVisible();
  await shot(page, 'connect');
  await page.getByTestId('connect-close').click();
  await expect(page).toHaveURL(/\/chats\/new/);
}

test('my own server: pairs by code, runs the welcome steps, and is remembered', async () => {
  test.skip(
    process.env['PATCH_E2E_THIS_COMPUTER'] !== '1',
    'Joining installs a host as a login service, replacing any Patch host on this computer. Set PATCH_E2E_THIS_COMPUTER=1 on a disposable computer.',
  );
  const server = await throwawayServer();
  const computer = blankComputer();
  try {
    const app = await launch(computer);
    const setup = await windowAt(app, /setup\.html/);
    await expect(setup.getByRole('heading', { name: 'Welcome to Patch' })).toBeVisible();
    await shot(setup, 'welcome');
    // Add to my Patch: name this device, then paste the full code instead of typing six characters.
    await setup.getByTestId('choose-join').click();
    await setup.getByTestId('start').click();
    await setup.getByTestId('toggle-paste').click();
    await setup.getByTestId('pairing-code').fill(server.code);
    await shot(setup, 'pairing-code');
    await setup.getByTestId('connect').click();

    const welcome = await windowAt(app, /\/app\/welcome\?machine=joined/);
    await expect(welcome.getByTestId('welcome-providers')).toBeVisible();
    await shot(welcome, 'providers');
    await skipAi(welcome);
    await permissions(welcome);
    await notifications(welcome);
    // The server is elsewhere, so there is no "where agents run" step.
    await expect(welcome.getByTestId('machines-step')).toHaveCount(0);
    await phone(welcome);
    await expect(welcome).not.toHaveURL(/welcome/);
    await firstChat(welcome);
    await newcomerSidebar(welcome);

    // The permission mode chosen was written to the server's shared settings.
    const { credential, serverOrigin } = await signedIn(welcome);
    const shared = await welcome.evaluate(
      async ([origin, cred]) => {
        const r = await fetch(`${origin}/api/settings/shared`, {
          headers: { authorization: `Bearer ${cred}` },
        });
        return (await r.json()) as { settings: { permissionModeDefault: string } };
      },
      [serverOrigin, credential],
    );
    expect(filesHolding(computer.userData, credential)).toEqual([]);
    expect(shared.settings.permissionModeDefault).toBe('default');
    expect(existsSync(join(computer.userData, 'connection.json'))).toBe(true);
    await quit(app, computer.userData);

    // The next launch goes straight in: no question, no welcome. Started as a
    // plain process and read over its debugging port: Playwright's Electron
    // launcher does not return for a second launch of a profile that opens
    // its window at once, though the app is up (seen on CI and here).
    const pages = await plainLaunch(computer);
    expect(pages.some((u) => /\/app\//.test(u))).toBe(true);
    expect(pages.filter((u) => /welcome|setup\.html/.test(u))).toEqual([]);
  } finally {
    keepLogs(computer, 'own-server');
    server.stop();
  }
});

test('the question can be declined: closing it quits, and nothing is remembered', async () => {
  const computer = blankComputer();
  const app = await launch(computer);
  const setup = await windowAt(app, /setup\.html/);
  const exited = new Promise((r) => app.process().once('exit', r));
  await setup.close();
  await exited;
  expect(existsSync(join(computer.userData, 'connection.json'))).toBe(false);
});

test('this computer: its own server and host, no CLI installed until a provider is picked, kept running', async () => {
  test.skip(
    process.env['PATCH_E2E_THIS_COMPUTER'] !== '1',
    'Installs a host as a login service, replacing any Patch host on this computer. Set PATCH_E2E_THIS_COMPUTER=1 on a disposable computer.',
  );
  const computer = blankComputer();
  try {
    await thisComputer(computer);
  } finally {
    keepLogs(computer, 'this-computer');
  }
});

async function thisComputer(computer: { home: string; userData: string }): Promise<void> {
  const app = await launch(computer);
  const setup = await windowAt(app, /setup\.html/);
  await setup.getByTestId('choose-setup').click();
  await setup.getByTestId('where-here').click();
  await setup.getByTestId('start').click();

  const welcome = await windowAt(app, /\/app\/welcome\?machine=local/, 10 * 60_000);
  // A computer that runs Patch itself opens on where agents run; this one is
  // listed as Always, so the person just continues.
  await expect(welcome.getByTestId('machine-this')).toBeVisible();
  await welcome.getByTestId('welcome-next').click();
  await expect(welcome.getByTestId('welcome-providers')).toBeVisible();

  // Nothing is picked yet, so no provider's CLI is installed: a host installs
  // Claude Code or Codex only once the person connects that provider. Electron's
  // home on macOS is the account's own, whatever HOME says, so that is where it
  // would land (another reason this path only runs on a disposable computer).
  const claude = join(ACCOUNT_HOME, '.local', 'bin', 'claude');
  await expect(welcome.getByTestId('welcome-claude-installing')).toHaveCount(0);
  await expect(welcome.getByTestId('welcome-claude-install-failed')).toHaveCount(0);
  expect(existsSync(claude)).toBe(false);

  // Claude sign-in starts in the browser with no terminal: a claude.ai address.
  const { credential, serverOrigin } = await signedIn(welcome);
  const signin = await welcome.evaluate(
    async ([origin, cred]) => {
      const r = await fetch(`${origin}/api/accounts/claude-code/signin`, {
        method: 'POST',
        headers: { authorization: `Bearer ${cred}` },
      });
      return (await r.json()) as { url: string };
    },
    [serverOrigin, credential],
  );
  expect(new URL(signin.url).hostname).toBe('claude.com');

  // ChatGPT sign-in runs Codex, installed with no npm: it reaches the device code.
  await welcome.getByTestId('chatgpt-signin').click();
  await expect(welcome.getByTestId('chatgpt-login-pending')).toBeVisible({ timeout: 5 * 60_000 });
  await shot(welcome, 'chatgpt-pending');
  await welcome.getByTestId('chatgpt-login-cancel').click();

  await skipAi(welcome);
  await permissions(welcome);
  await notifications(welcome);

  // A brand-new host invents no folder: the person chooses one.
  expect(existsSync(join(ACCOUNT_HOME, 'My first project'))).toBe(false);

  await phone(welcome);
  await firstChat(welcome);
  await newcomerSidebar(welcome);
  // With a host: no folder is chosen for the first chat (the invite asks, with no
  // second folder control beside it), and the model reads by the name setup
  // used, never as an id.
  await expect(welcome.getByTestId('folder-invite')).toBeVisible();
  await expect(welcome.getByTestId('new-chat-folder-pill')).toHaveCount(0);
  await expect(welcome.getByTestId('new-chat-setup')).not.toContainText('claude-');
  await shot(welcome, 'new-chat-this-computer');

  // The Manager says what it is, shows no empty Threads panel, and names the
  // model it starts on rather than "Choose a model…".
  // Its sidebar row only shows with Settings → Experimental features on, so
  // open it by address.
  await welcome.goto('patch://app/app/chats/thread_manager');
  await expect(welcome.getByTestId('empty-chat-line')).toHaveText(
    'Ask about any of your chats, or have it message them for you.',
  );
  await expect(welcome.getByTestId('threads-strip')).toHaveCount(0);
  await expect(welcome.getByTestId('chat-model')).not.toContainText('Choose a model');
  await shot(welcome, 'manager-this-computer');

  // Closing every window leaves the server answering: the phone can still reach it.
  // The server the page talks to, which the window's own address no longer is.
  const origin = await welcome.evaluate(
    () => (window as unknown as { patch: { serverOrigin: string } }).patch.serverOrigin,
  );
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(welcome.url()).toMatch(/^patch:\/\/app\/app\//);
  for (const w of app.windows()) await w.close();
  await new Promise((r) => setTimeout(r, 2000));
  expect(app.process().exitCode).toBeNull();
  expect((await fetch(`${origin}/api/healthz`)).ok).toBe(true);
  await quit(app, computer.userData);
}
