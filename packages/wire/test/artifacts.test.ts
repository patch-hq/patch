import { describe, it, expect } from 'vitest';
import { deriveArtifacts, mergeArtifacts, type ArtifactEntry } from '../src/chat-status.js';

function artifactEntry(over: Partial<ArtifactEntry> = {}): ArtifactEntry {
  return {
    seq: 1,
    kind: 'artifact',
    artifactId: 'a1',
    artifactTitle: 'Bristol bus times',
    artifactUrl: '/api/chats/c1/artifact/a1',
    artifactPath: 'out/buses.html',
    ...over,
  };
}

function messageEntry(over: Partial<ArtifactEntry> = {}): ArtifactEntry {
  return { seq: 1, kind: 'message', ...over };
}

describe('deriveArtifacts', () => {
  it('returns nothing for a chat that has published no artifacts', () => {
    expect(deriveArtifacts([])).toEqual([]);
    expect(deriveArtifacts([messageEntry()])).toEqual([]);
  });

  it('reads title, path and url off an artifact entry', () => {
    const [row] = deriveArtifacts([artifactEntry()]);
    expect(row).toEqual({
      artifactId: 'a1',
      title: 'Bristol bus times',
      path: 'out/buses.html',
      url: '/api/chats/c1/artifact/a1',
      seq: 1,
      at: 0,
    });
  });

  it('orders multiple artifacts newest-published-first', () => {
    const rows = deriveArtifacts([
      artifactEntry({ seq: 1, artifactId: 'a1', artifactTitle: 'First' }),
      artifactEntry({ seq: 4, artifactId: 'a2', artifactTitle: 'Second' }),
      artifactEntry({ seq: 9, artifactId: 'a3', artifactTitle: 'Third' }),
    ]);
    expect(rows.map((r) => r.title)).toEqual(['Third', 'Second', 'First']);
  });

  it('ignores non-artifact entries mixed into the timeline', () => {
    const rows = deriveArtifacts([
      messageEntry({ seq: 1 }),
      artifactEntry({ seq: 2 }),
      { seq: 3, kind: 'tool_call' },
    ]);
    expect(rows).toHaveLength(1);
  });
});

describe('mergeArtifacts', () => {
  const served = (id: string, seq: number) => ({
    artifactId: id,
    title: id,
    path: `${id}.html`,
    url: `/u/${id}`,
    seq,
    updatedAt: 5,
  });
  const none = new Set<string>();

  it('adds the older artifacts the paged transcript lacks, newest first', () => {
    const live = deriveArtifacts([
      artifactEntry({ artifactId: 'new', seq: 9, artifactTitle: 'Live' }),
    ]);
    const rows = mergeArtifacts(live, [served('new', 9), served('old', 2), served('mid', 5)], none);
    expect(rows.map((r) => r.artifactId)).toEqual(['new', 'mid', 'old']);
    expect(rows[0]!.title).toBe('Live');
    expect(rows[1]!.at).toBe(5);
  });

  it('drops archived artifacts from both the transcript and the server list', () => {
    const live = deriveArtifacts([
      artifactEntry({ artifactId: 'a', seq: 9 }),
      artifactEntry({ artifactId: 'b', seq: 8 }),
    ]);
    const rows = mergeArtifacts(live, [served('c', 2), served('d', 1)], new Set(['a', 'd']));
    expect(rows.map((r) => r.artifactId)).toEqual(['b', 'c']);
  });
});
