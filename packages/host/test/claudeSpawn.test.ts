import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ABORT_KILL_GRACE_MS,
  confirmRefusal,
  linkUserConfigIntoChatDir,
  spawnClaudeInGroup,
  setFolderTrustInChatConfig,
} from '../src/claudeSpawn.js';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (f: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
};

// A stand-in for claude: prints its grandchild's pid, then sleeps.
const script = `const c=require('child_process').spawn('sleep',['300'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)`;

async function start(signal: AbortSignal) {
  const p = spawnClaudeInGroup({
    command: process.execPath,
    args: ['-e', script],
    env: process.env,
    signal,
  });
  const pid = await new Promise<number>((res) =>
    p.stdout.once('data', (d) => res(Number(String(d).trim()))),
  );
  return { p, pid };
}

describe('spawnClaudeInGroup', () => {
  it('kill() takes the grandchild with it', async () => {
    const { p, pid } = await start(new AbortController().signal);
    expect(alive(pid)).toBe(true);
    p.kill('SIGTERM');
    await until(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });

  it('abort signal reaps the grandchild', async () => {
    const ac = new AbortController();
    const { pid } = await start(ac.signal);
    ac.abort();
    await until(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });

  it('abort kills a claude that ignores SIGTERM', async () => {
    const stubborn = `process.on('SIGTERM',()=>{});console.log(process.pid);setInterval(()=>{},1000)`;
    const ac = new AbortController();
    const p = spawnClaudeInGroup({
      command: process.execPath,
      args: ['-e', stubborn],
      env: process.env,
      signal: ac.signal,
    });
    const pid = await new Promise<number>((res) =>
      p.stdout.once('data', (d) => res(Number(String(d).trim()))),
    );
    ac.abort();
    await until(() => !alive(pid), ABORT_KILL_GRACE_MS + 3000);
    expect(alive(pid)).toBe(false);
  });

  it('grandchild left running when claude exits on its own is swept', async () => {
    const quick = `const c=require('child_process').spawn('sleep',['300'],{stdio:'ignore'});console.log(c.pid);setTimeout(()=>process.exit(0),200)`;
    const p = spawnClaudeInGroup({
      command: process.execPath,
      args: ['-e', quick],
      env: process.env,
      signal: new AbortController().signal,
    });
    const pid = await new Promise<number>((res) =>
      p.stdout.once('data', (d) => res(Number(String(d).trim()))),
    );
    await until(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });
});

describe('confirmRefusal', () => {
  const errno = (code: string) => Object.assign(new Error(code), { code });
  afterEach(() => vi.restoreAllMocks());

  it('a group that was only dying is not reported', async () => {
    vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      throw errno('ESRCH');
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    confirmRefusal(-123, 'SIGKILL', [0]);
    await new Promise((r) => setTimeout(r, 20));
    expect(err).not.toHaveBeenCalled();
  });

  it('a refusal that persists is reported', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('EPERM');
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    confirmRefusal(-123, 'SIGKILL', [0, 0]);
    await new Promise((r) => setTimeout(r, 20));
    expect(process.kill).toHaveBeenCalledTimes(2);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('group 123: SIGKILL refused (EPERM)'));
  });

  it('a refusal that persists is also passed to the chat it belongs to', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('EPERM');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const told = vi.fn();
    confirmRefusal(-123, 'SIGKILL', [0, 0], told);
    await new Promise((r) => setTimeout(r, 20));
    expect(told).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledWith(
      expect.stringContaining('group 123: SIGKILL refused (EPERM)'),
    );
  });

  it('a group that was only dying tells the chat nothing', async () => {
    vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      throw errno('ESRCH');
    });
    const told = vi.fn();
    confirmRefusal(-123, 'SIGKILL', [0], told);
    await new Promise((r) => setTimeout(r, 20));
    expect(told).not.toHaveBeenCalled();
  });
});

describe('spawnClaudeInGroup, signalling a group that is already dying', () => {
  // On macOS the second kill lands on a group the kernel has not reaped yet and
  // comes back EPERM; it used to be thrown and crashed the host.
  it('does not throw, and the grandchild still goes', async () => {
    const { p, pid } = await start(new AbortController().signal);
    p.kill('SIGKILL');
    expect(() => p.kill('SIGKILL')).not.toThrow();
    await until(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });
});

describe('linkUserConfigIntoChatDir', () => {
  const mk = () => {
    const root = mkdtempSync(join(tmpdir(), 'cfg-'));
    const real = join(root, 'real');
    const resume = join(root, 'claude-resume-abc');
    mkdirSync(join(real, 'skills', 'good-copy'), { recursive: true });
    mkdirSync(resume, { recursive: true });
    writeFileSync(join(real, 'settings.json'), '{}');
    return { root, real, resume };
  };

  it('links skills and settings into a chat’s config dir', () => {
    const { real, resume } = mk();
    linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: resume }, real);
    expect(existsSync(join(resume, 'skills', 'good-copy'))).toBe(true);
    expect(existsSync(join(resume, 'settings.json'))).toBe(true);
    expect(existsSync(join(resume, 'agents'))).toBe(false);
  });

  it('creates the chat’s config dir when it is not there yet', () => {
    const { root, real } = mk();
    const fresh = join(root, 'chats', 'c2', 'claude');
    linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: fresh }, real);
    expect(existsSync(join(fresh, 'skills', 'good-copy'))).toBe(true);
  });

  it('leaves the real config dir alone', () => {
    const { real } = mk();
    linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: real }, real);
    expect(existsSync(join(real, 'settings.json'))).toBe(true);
    expect(lstatSync(join(real, 'settings.json')).isSymbolicLink()).toBe(false);
  });

  it('is idempotent', () => {
    const { real, resume } = mk();
    linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: resume }, real);
    linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: resume }, real);
    expect(existsSync(join(resume, 'skills'))).toBe(true);
  });

  it('spawnClaudeInGroup links before the child starts', async () => {
    const { real, resume } = mk();
    const prev = process.env['CLAUDE_CONFIG_DIR'];
    process.env['CLAUDE_CONFIG_DIR'] = real;
    try {
      const p = spawnClaudeInGroup({
        command: process.execPath,
        args: [
          '-e',
          "console.log(require('fs').existsSync(process.env.CLAUDE_CONFIG_DIR+'/skills/good-copy'))",
        ],
        env: { ...process.env, CLAUDE_CONFIG_DIR: resume },
        signal: new AbortController().signal,
      });
      const out = await new Promise<string>((res) =>
        p.stdout.once('data', (d) => res(String(d).trim())),
      );
      expect(out).toBe('true');
    } finally {
      if (prev === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
      else process.env['CLAUDE_CONFIG_DIR'] = prev;
    }
  });
});

describe('setFolderTrustInChatConfig', () => {
  const read = (d: string) => JSON.parse(readFileSync(join(d, '.claude.json'), 'utf8'));

  it('marks the folder trusted, keeping existing config', () => {
    const root = mkdtempSync(join(tmpdir(), 'trust-'));
    const chat = join(root, 'claude');
    mkdirSync(chat);
    writeFileSync(
      join(chat, '.claude.json'),
      JSON.stringify({
        a: 1,
        projects: { '/w': { x: 2 }, '/o': { hasTrustDialogAccepted: false } },
      }),
    );
    setFolderTrustInChatConfig({ CLAUDE_CONFIG_DIR: chat }, '/w', true, join(root, 'real'));
    const cfg = read(chat);
    expect(cfg.a).toBe(1);
    expect(cfg.projects['/w']).toEqual({ x: 2, hasTrustDialogAccepted: true });
    expect(cfg.projects['/o'].hasTrustDialogAccepted).toBe(false);
  });

  it('takes the mark back when the folder is no longer trusted', () => {
    const root = mkdtempSync(join(tmpdir(), 'trust-'));
    const chat = join(root, 'claude');
    setFolderTrustInChatConfig({ CLAUDE_CONFIG_DIR: chat }, '/w', true, join(root, 'real'));
    setFolderTrustInChatConfig({ CLAUDE_CONFIG_DIR: chat }, '/w', false, join(root, 'real'));
    expect(read(chat).projects['/w'].hasTrustDialogAccepted).toBe(false);
  });

  it('creates the config when there is none', () => {
    const root = mkdtempSync(join(tmpdir(), 'trust-'));
    const chat = join(root, 'chats', 'c', 'claude');
    setFolderTrustInChatConfig({ CLAUDE_CONFIG_DIR: chat }, '/w', true, join(root, 'real'));
    expect(read(chat).projects['/w'].hasTrustDialogAccepted).toBe(true);
  });

  it('leaves the real config dir alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'trust-'));
    setFolderTrustInChatConfig({ CLAUDE_CONFIG_DIR: root }, '/w', true, root);
    expect(existsSync(join(root, '.claude.json'))).toBe(false);
  });

  it('throws on a corrupt config', () => {
    const root = mkdtempSync(join(tmpdir(), 'trust-'));
    writeFileSync(join(root, '.claude.json'), '{nope');
    expect(() =>
      setFolderTrustInChatConfig({ CLAUDE_CONFIG_DIR: root }, '/w', true, join(root, 'real')),
    ).toThrow();
  });
});
