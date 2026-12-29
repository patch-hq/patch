import type { PanelSource } from '@patch/wire';
import type { ChatPart } from './context.js';

/** `view` is a View and a published page; an MCP app goes by the tool whose result it draws. */
const panelKey = (panel: PanelSource): string => {
  switch (panel.kind) {
    case 'pad':
      return `pad:${panel.padId}`;
    case 'view':
      return `view:${panel.viewId}`;
    case 'mcp-app':
      return `mcp__${panel.server}__${panel.tool}`;
  }
};

/**
 * Which of a chat's panels hold what a restricted turn wrote. What one sends back is that turn's words
 * whoever presses Send and whenever, so it starts restricted work, as a decision card's answer does (spec/08).
 */
export class ChatPanels {
  constructor(private readonly host: ChatPart<'permissionMode'>) {}

  /**
   * An agent starts writing a panel, `there` if it exists already. Call what is returned once it is written;
   * `whole` when nothing it held before is left.
   */
  writing(chatId: string, there?: PanelSource): (panel: PanelSource, whole: boolean) => void {
    const restricted = this.host.permissionMode.restrictedNow(chatId);
    if (restricted && there) this.set(chatId, panelKey(there), true);
    return (panel, whole) => {
      if (restricted || whole) this.set(chatId, panelKey(panel), restricted);
    };
  }

  /** A tool that may draw an MCP app was called. */
  toolCalled(chatId: string, tool: string): void {
    if (!tool.startsWith('mcp__') || tool.startsWith('mcp__patch__')) return;
    if (this.host.permissionMode.restrictedNow(chatId)) this.set(chatId, tool, true);
  }

  isRestricted(chatId: string, panel: PanelSource): boolean {
    return this.marked(chatId).includes(panelKey(panel));
  }

  private marked(chatId: string): string[] {
    return this.host.metaStore.read(chatId)?.restrictedPanels ?? [];
  }

  private set(chatId: string, key: string, restricted: boolean): void {
    const marked = this.marked(chatId);
    if (marked.includes(key) === restricted) return;
    const restrictedPanels = restricted ? [...marked, key] : marked.filter((k) => k !== key);
    this.host.metaStore.update(chatId, (m) => ({ ...m, restrictedPanels }));
  }
}
