import { describe, it, expect } from 'vitest';
import { resolveSkillEditTarget } from '../src/lib/skillEditTarget';

describe('resolveSkillEditTarget', () => {
  it('is null when no skill is chosen — nothing to link to or explain', () => {
    expect(resolveSkillEditTarget({ skill: '', paths: { a: '/p/a' }, hostId: 'd1' })).toBeNull();
  });

  it('gives a reason when no host is known yet', () => {
    expect(resolveSkillEditTarget({ skill: 'life-coach', paths: undefined, hostId: '' })).toEqual({
      reason: 'pick a host first',
    });
  });

  it('gives a reason when the host answers with no paths at all (an older host)', () => {
    expect(resolveSkillEditTarget({ skill: 'life-coach', paths: undefined, hostId: 'd1' })).toEqual(
      { reason: 'host does not report skill files' },
    );
  });

  // Todoist 6hfrrmrhG6GM3V36 — distinct from "no paths at all" above: the host
  // DID answer (plant resolves), this one skill (e.g. a host-level one
  // like chrome-cdp) just isn't on it. Conflating the two read as the host
  // being incapable even when it answered fine for every other skill.
  it('gives a DIFFERENT reason when the host answered but this skill is missing from it', () => {
    expect(
      resolveSkillEditTarget({ skill: 'life-coach', paths: { plant: '/p/plant' }, hostId: 'd1' }),
    ).toEqual({ reason: 'skill not found on this host' });
  });

  it('resolves the host + absolute path for a skill the host reports', () => {
    expect(
      resolveSkillEditTarget({
        skill: 'life-coach',
        paths: { 'life-coach': '/home/tom/.claude/skills/life-coach/SKILL.md' },
        hostId: 'd1',
      }),
    ).toEqual({ hostId: 'd1', path: '/home/tom/.claude/skills/life-coach/SKILL.md' });
  });
});
