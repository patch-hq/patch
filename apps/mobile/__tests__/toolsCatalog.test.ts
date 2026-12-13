// Mirrors packages/web/src/__tests__/tools.test.tsx's completeness gate (same
// duplication convention as toolsCatalog.ts itself — mobile depends on
// @patch/wire, not @patch/web). Every tool `buildPatchToolsServer`
// (packages/host/src/mcp.ts) registers must have a catalog entry here too,
// or the mobile Tools sheet leaves it invisible and un-toggleable.

import { describe, it, expect } from 'vitest';
import { TOOL_CATALOG, patchToolId, PATCH_MCP_PREFIX, describeTool } from '../src/lib/toolsCatalog';

// Pinned against packages/host/test/mcp-tools.test.ts's own
// "listTools returns the full tool catalogue" gate — update both together.
const EXPECTED_PATCH_TOOLS = [
  'patch_agent',
  'patch_peek',
  'patch_send_to',
  'patch_send_back',
  'patch_spawn',
  'patch_wake_me',
  'patch_set_timer',
  'patch_update_timer',
  'patch_cancel_timer',
  'patch_list_timers',
  'patch_list_screens',
  'patch_show_on_screen',
  'patch_update_screen',
  'patch_remove_from_screen',
  'patch_show_card',
  'patch_list_cards',
  'patch_dismiss_card',
  'patch_tv_status',
  'patch_tv_open',
  'patch_tv_control',
  'patch_tv_show',
  'patch_tv_limits',
  'patch_cancel_wake',
  'patch_watch',
  'patch_watch_list',
  'patch_watch_output',
  'patch_watch_stop',
  'patch_watch_webhook',
  'patch_watch_webhook_list',
  'patch_watch_webhook_cancel',
  'patch_webhooks',
  'patch_webhook_get',
  'patch_webhook_create',
  'patch_webhook_update',
  'patch_webhook_rotate_secret',
  'patch_webhook_end_previous_secret',
  'patch_webhook_delete',
  'patch_webhook_groups',
  'patch_webhook_group_create',
  'patch_webhook_group_rename',
  'patch_webhook_group_delete',
  'patch_webhook_group_add',
  'patch_webhook_group_remove',
  'patch_webhook_requests',
  'patch_webhook_request',
  'patch_subscribe',
  'patch_subscription_update',
  'patch_subscriptions',
  'patch_unsubscribe',
  'patch_history',
  'patch_list_chats',
  'patch_stop',
  'patch_notify',
  'patch_speak',
  'patch_phone',
  'patch_ask_human',
  'patch_surface',
  'patch_artifact',
  'patch_artifact_archive',
  'patch_artifact_list',
  'link_file',
  'view_file',
  'patch_call',
  'patch_browser_open',
  'patch_browser_read',
  'patch_browser_click',
  'patch_browser_type',
  'patch_browser_fill_form',
  'patch_browser_select',
  'patch_browser_upload',
  'patch_browser_screenshot',
  'patch_browser_tabs',
  'patch_browser_close',
  'patch_browser_mouse',
  'patch_browser_key',
  'patch_browser_handoff',
  'patch_browser_navigate',
  'patch_browser_switch_tab',
  'patch_browser_wait',
  'patch_browser_interact',
  'patch_browser_dialog',
  'patch_browser_downloads',
  'patch_browser_state',
  'patch_browser_eval',
  'patch_browser_console',
  'patch_browser_network',
  'patch_browser_viewport',
  'patch_screen_status',
  'patch_screen_open',
  'patch_screen_look',
  'patch_screen_act',
  'patch_screen_screenshot',
  'patch_screen_mouse',
  'patch_screen_keys',
  'patch_screen_type',
];

describe('toolsCatalog', () => {
  it('lists native tools first, then patch tools, each with a full definition', () => {
    expect(TOOL_CATALOG.length).toBeGreaterThan(0);
    for (const t of TOOL_CATALOG) {
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.label.length).toBeGreaterThan(0);
      expect(t.description.length).toBeGreaterThan(0);
      expect(t.params.length).toBeGreaterThan(0);
      expect(['native', 'patch']).toContain(t.category);
    }
    const firstPatchIdx = TOOL_CATALOG.findIndex((t) => t.category === 'patch');
    const lastNativeIdx = TOOL_CATALOG.map((t) => t.category).lastIndexOf('native');
    expect(lastNativeIdx).toBeLessThan(firstPatchIdx);
  });

  it('gates patch tools by their mcp__patch__ id but labels them with the bare name', () => {
    const spawn = TOOL_CATALOG.find((t) => t.label === 'patch_spawn');
    expect(spawn?.name).toBe('mcp__patch__patch_spawn');
    expect(patchToolId('patch_spawn')).toBe(`${PATCH_MCP_PREFIX}patch_spawn`);
  });

  it('describes each tool in exactly one sentence, starting with the verb', () => {
    for (const t of TOOL_CATALOG) {
      expect(t.description, `${t.label}: one sentence only`).not.toMatch(/[.!?]\s+[A-Z]/);
      expect(t.description, `${t.label}: ends in a full stop`).toMatch(/\.$/);
      expect(t.description, `${t.label}: starts with a verb`).toMatch(/^[A-Z][a-z]+s\b/);
    }
  });

  it('describeTool resolves a known native tool', () => {
    expect(describeTool('Bash').description).toMatch(/shell command/i);
  });

  it('describeTool resolves a known patch tool by its full id', () => {
    const e = describeTool('mcp__patch__patch_spawn');
    expect(e.label).toBe('patch_spawn');
    expect(e.category).toBe('patch');
  });

  it('describeTool falls back gracefully for an unknown MCP tool (strips prefix, keeps id)', () => {
    const e = describeTool('mcp__patch__patch_mystery');
    expect(e.name).toBe('mcp__patch__patch_mystery');
    expect(e.label).toBe('patch_mystery');
    expect(e.category).toBe('patch');
    expect(e.params).toMatch(/unavailable/i);
  });

  it('describeTool falls back gracefully for an unknown native tool', () => {
    const e = describeTool('SomeFutureTool');
    expect(e.name).toBe('SomeFutureTool');
    expect(e.label).toBe('SomeFutureTool');
    expect(e.category).toBe('native');
    expect(e.description).toMatch(/no catalog description/i);
  });

  describe('completeness (patch/todo.md "nothing invisible or unexplained")', () => {
    it('lists every tool the patch-tools MCP server registers', () => {
      const catalogLabels = TOOL_CATALOG.filter((t) => t.category === 'patch').map((t) => t.label);
      for (const tool of EXPECTED_PATCH_TOOLS) {
        expect(catalogLabels, `${tool} missing from toolsCatalog.ts`).toContain(tool);
      }
    });

    it('carries no patch entry the MCP server does not actually expose', () => {
      const expected = new Set(EXPECTED_PATCH_TOOLS);
      for (const t of TOOL_CATALOG.filter((e) => e.category === 'patch')) {
        expect(expected, `${t.label} is stale — not registered by mcp.ts`).toContain(t.label);
      }
    });
  });
});
