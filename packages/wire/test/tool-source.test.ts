import { describe, expect, it } from 'vitest';
import { toolSource } from '../src/index.js';

describe('toolSource', () => {
  it('names an MCP tool by its server', () => {
    expect(toolSource('mcp__home_assistant__turn_on')).toBe('Home Assistant');
    expect(toolSource('mcp__homeassistant__turn_on')).toBe('Home Assistant');
    expect(toolSource('mcp__todoist__add_task')).toBe('Todoist');
  });
  it('names Patch tools by what they act on', () => {
    expect(toolSource('mcp__patch__patch_send_to')).toBe('Chats');
    expect(toolSource('mcp__patch__patch_job_create')).toBe('Jobs');
    expect(toolSource('mcp__patch__view_file')).toBe('Files');
    expect(toolSource('mcp__patch__something_new')).toBe('Patch');
  });
  it('names built-in agent tools', () => {
    expect(toolSource('Read')).toBe('Files');
    expect(toolSource('Bash')).toBe('Terminal');
    expect(toolSource('WebSearch')).toBe('Web');
  });
  it('names a voice tool by its settings group', () => {
    expect(toolSource('set_timer')).toBe('Timers');
    expect(toolSource('find_chats')).toBe('Chats');
  });
  it('says Tools when there is nothing to name', () => {
    expect(toolSource(undefined)).toBe('Tools');
    expect(toolSource('mystery')).toBe('Tools');
  });
});
