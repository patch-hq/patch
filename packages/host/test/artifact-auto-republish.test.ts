// spec/14 § Artifacts — editing the source file of a published artifact
// republishes it, so an open panel / viewer refreshes without the agent
// having to call patch_artifact again.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactTabRef, WireEvent } from '@patch/wire';
import { ArtifactAutoRepublisher } from '../src/artifacts.js';

const published = (
  chatId: string,
  artifactId: string,
  path: string,
  ref: ArtifactTabRef = { kind: 'artifact', chatId, artifactId },
): WireEvent =>
  ({
    type: 'chat.artifact',
    chatId,
    artifactId,
    title: 'Page',
    url: 'u',
    path,
    ref,
    updatedAt: 1,
    seq: 1,
  }) as WireEvent;
const changed = (path: string): WireEvent =>
  ({ type: 'patch.host_file_changed', hostId: 'h1', path, at: 1 }) as WireEvent;
const agentDone = (chatId: string, path: string): WireEvent =>
  ({
    type: 'patch.host_file_activity',
    hostId: 'h1',
    chatId,
    path,
    state: 'done',
    at: 1,
  }) as WireEvent;

describe('ArtifactAutoRepublisher', () => {
  let folder: string;
  const publish = vi.fn(async () => ({ url: '/new?sig=x' }));
  const emitArtifact = vi.fn();
  const error = vi.fn();
  let r: ArtifactAutoRepublisher;

  beforeEach(() => {
    vi.useFakeTimers();
    folder = mkdtempSync(join(tmpdir(), 'patch-aar-'));
    writeFileSync(join(folder, 'page.html'), '<p>v2</p>');
    publish.mockClear();
    emitArtifact.mockClear();
    error.mockClear();
    r = new ArtifactAutoRepublisher({
      rootsOf: (id) => (id === 'c1' ? { folder, extraRoots: [], barred: () => false } : undefined),
      publish,
      emitArtifact,
      logger: { error },
      debounceMs: 100,
    });
    r.observe(published('c1', 'aa', 'page.html'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(folder, { recursive: true, force: true });
  });

  it('republishes the page when its source file changes, once per burst', async () => {
    r.observe(changed(join(folder, 'page.html')));
    r.observe(agentDone('c1', join(folder, 'page.html')));
    await vi.advanceTimersByTimeAsync(150);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: 'c1',
        artifactId: 'aa',
        path: 'page.html',
        title: 'Page',
        vouched: true,
      }),
    );
    expect(emitArtifact).toHaveBeenCalledWith('c1', {
      artifactId: 'aa',
      title: 'Page',
      url: '/new?sig=x',
      path: 'page.html',
      ref: { kind: 'artifact', chatId: 'c1', artifactId: 'aa' },
    });
  });

  it('ignores files that were never published, Pad cards, and an edit still in progress', async () => {
    r.observe(published('c1', 'pad-1', 'pad', { kind: 'pad', padId: '1' }));
    r.observe(changed(join(folder, 'other.html')));
    r.observe(changed(join(folder, 'pad')));
    r.observe(changed(join(tmpdir(), 'page.html')));
    r.observe({ ...agentDone('c1', join(folder, 'page.html')), state: 'editing' } as WireEvent);
    await vi.advanceTimersByTimeAsync(150);
    expect(publish).not.toHaveBeenCalled();
  });

  it('logs loudly, never throws, when the republish fails', async () => {
    publish.mockRejectedValueOnce(new Error('link down'));
    r.observe(changed(join(folder, 'page.html')));
    await vi.advanceTimersByTimeAsync(150);
    expect(error).toHaveBeenCalledTimes(1);
    expect(emitArtifact).not.toHaveBeenCalled();
  });

  it("republishes a page published from the chat's config dir by its absolute path", async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'patch-aar-config-'));
    const page = join(configDir, 'map.html');
    writeFileSync(page, '<p>v2</p>');
    const own = new ArtifactAutoRepublisher({
      rootsOf: () => ({ folder, extraRoots: [configDir], barred: () => false }),
      publish,
      emitArtifact,
      logger: { error },
      debounceMs: 100,
    });
    own.observe(published('c1', 'bb', page));
    own.observe(changed(page));
    await vi.advanceTimersByTimeAsync(150);
    expect(error).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ artifactId: 'bb', path: page }));
    rmSync(configDir, { recursive: true, force: true });
  });

  it('logs loudly when the source is gone', async () => {
    rmSync(join(folder, 'page.html'));
    r.observe(changed(join(folder, 'page.html')));
    await vi.advanceTimersByTimeAsync(150);
    expect(error).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });
});
