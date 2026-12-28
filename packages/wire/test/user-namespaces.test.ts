import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chromiumSandboxRefusal,
  provisionChromiumSandbox,
  SandboxProvisionError,
} from '../src/user-namespaces.js';

const RESTRICTED = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
/** The machine: the files that exist on it, what root was asked to run, and whether it may. */
const files = new Map<string, string>();
const ran: string[][] = [];
let sudo = true;

vi.mock('node:fs', () => ({
  existsSync: (p: string) => p === '/' || files.has(p),
  readFileSync: (p: string) => files.get(p),
  realpathSync: (p: string) => p,
}));
vi.mock('node:child_process', () => ({
  execFile: (
    file: string,
    args: string[],
    _opts: object,
    cb: (err: Error | null, out?: object) => void,
  ) => {
    ran.push([file, ...args]);
    if (!sudo) return cb(new Error('sudo: a password is required'));
    const [text, path] = args.slice(-2) as [string, string];
    files.set(path, text);
    cb(null, { stdout: '', stderr: '' });
  },
}));

const env = { HOME: '/srv/patch' };
const runAs = (uid: number) =>
  vi.spyOn(process as { getuid: () => number }, 'getuid').mockReturnValue(uid);
const profiles = () => [...files].filter(([p]) => p.startsWith('/etc/apparmor.d/'));

beforeEach(() => {
  files.clear();
  files.set(RESTRICTED, '1\n');
  ran.length = 0;
  sudo = true;
  runAs(1000);
});
afterEach(() => vi.restoreAllMocks());

describe('provisionChromiumSandbox', () => {
  it('grants userns to the Chromium in this user’s folder, once', async () => {
    await provisionChromiumSandbox(env);
    await provisionChromiumSandbox(env);
    expect(ran).toHaveLength(1);
    expect(ran[0]!.slice(0, 2)).toEqual(['sudo', '-n']);
    const [[, text]] = profiles() as [[string, string]];
    expect(text).toContain(' /srv/patch/.cache/ms-playwright/chromium*/**/{chrome,');
    expect(text).toContain('  userns,\n');
  });

  it('keeps a second user’s grant beside the first', async () => {
    await provisionChromiumSandbox(env);
    await provisionChromiumSandbox({ HOME: '/home/someone' });
    expect(profiles()).toHaveLength(2);
  });

  it('asks for nothing where AppArmor does not restrict user namespaces', async () => {
    files.set(RESTRICTED, '0\n');
    await provisionChromiumSandbox(env);
    files.delete(RESTRICTED);
    await provisionChromiumSandbox(env);
    expect(ran).toEqual([]);
  });

  it('lets no folder name write AppArmor rules of its own', async () => {
    await provisionChromiumSandbox({
      PLAYWRIGHT_BROWSERS_PATH: '/x {\n  capability,\n}\nprofile y /z',
    });
    const [[, text]] = profiles() as [[string, string]];
    expect(text).toContain(' /x*capability*profile*y*/z/chromium*/');
  });

  it('without passwordless sudo, fails with the commands that grant it', async () => {
    sudo = false;
    const err = await provisionChromiumSandbox(env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxProvisionError);
    expect((err as SandboxProvisionError).message).toContain('a password is required');
    expect(profiles()).toEqual([]);
  });
});

describe('chromiumSandboxRefusal', () => {
  const refused = new Error('browserType.launch: Chromium sandboxing failed!');
  const executable = '/srv/patch/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome';

  it('names the very commands the installer could not run', async () => {
    sudo = false;
    const err = (await provisionChromiumSandbox(env).catch(
      (e: unknown) => e,
    )) as SandboxProvisionError;
    expect(err.remedy).toHaveLength(2);
    expect(err.remedy[1]).toMatch(/^sudo apparmor_parser -r \/etc\/apparmor\.d\/patch-chromium-/);
    expect(chromiumSandboxRefusal(refused, executable)).toContain(err.remedy.join('\n'));
  });

  it('says what else can stop it, and leaves other failures alone', () => {
    expect(chromiumSandboxRefusal(new Error('Target closed'), executable)).toBeUndefined();
    files.delete(RESTRICTED);
    expect(chromiumSandboxRefusal(refused, executable)).toContain('user.max_user_namespaces');
    runAs(0);
    expect(chromiumSandboxRefusal(refused, executable)).toContain('other than root');
  });
});
