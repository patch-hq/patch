// spec/15 § Visual language — monospace is for code, and only code.
//
// The phone used JetBrains Mono for section headers, folder crumbs, status
// words, timestamps, ids, paths and settings values, and it read like a 90s
// terminal next to the desktop app. This gate fails on any mono face named
// outside the components that genuinely render code. A new entry here needs a
// reason that names the code it draws, and the count is exact — so a file that
// is allowed mono for its code block cannot quietly grow a mono label too.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';

const ROOT = resolve(__dirname, '..');
const SCANNED = ['app', 'src'];

/** Every way a file can put text in a monospace face. */
const MONO = /fonts\.mono\b|typography\.code\b|['"`]monospace['"`]|JetBrainsMono/g;

/** file → [exact number of mono references, what code they render]. */
const ALLOWED: Record<string, [number, string]> = {
  'src/lib/theme.ts': [3, 'names the mono face (Android and iOS) and the `code` type style'],
  'src/components/ChatMarkdown.tsx': [3, 'inline code, code blocks and fences'],
  'src/components/UnifiedDiff.tsx': [1, 'diff lines'],
  'src/components/chat/timeline/toolParts.tsx': [
    1,
    "a tool call's raw args and a patch_delegate row's own raw-args fallback before its ack lands",
  ],
  'src/components/chat/timeline/ToolResultBody.tsx': [1, "a tool call's folded result"],
  'src/components/chat/timeline/LineRow.tsx': [1, "a line's raw text body"],
  'src/components/chat/timeline/AskHumanCard.tsx': [1, "a patch_ask_human card's device code"],
  'src/components/chat/status/details/BackgroundTaskDetail.tsx': [
    2,
    "a background task's shell command and its output log",
  ],
  'src/components/chat/status/StatusRow.tsx': [
    1,
    'the shell command of a background process the chat left running',
  ],
  'app/hosts/[hostId]/edit.tsx': [1, 'the file editor'],
  'src/components/settings/ReportProblemSection.tsx': [
    1,
    'a log line, previewed exactly as Report a problem will send it',
  ],
  'app/chats/[chatId]/doc.tsx': [1, 'the document editor text area, which shows the file verbatim'],
  'src/components/DocToolsPanel.tsx': [1, "a document version's preview in History"],
  'app/hosts/[hostId]/terminal.tsx': [1, 'terminal key buttons (Esc, Tab, ^C)'],
  'src/lib/terminalPage.ts': [1, 'the xterm terminal'],
  'src/components/jobEditor/fields.tsx': [1, 'the gate script and the command script bodies'],
  'src/components/settings/ui.tsx': [1, "Field's `code` variant, for JSON input"],
  'src/components/settings/AddHost.tsx': [1, 'the add-host shell command'],
  'src/components/ToolsList.tsx': [1, "a tool's definition"],
  'src/components/settings/PromptsPage.tsx': [
    3,
    "a prompt's one-line preview, its slot names ({goals}) and its word diff, all prompt text shown verbatim",
  ],
  'src/components/webhooks/RequestsTab.tsx': [
    3,
    "a webhook request's one-line body, the filter expression typed over them and a request opened as JSON",
  ],
  'src/components/chat/SubscribedRows.tsx': [1, "a subscription's filter expression"],
  'src/components/chat/ContextSheet.tsx': [
    3,
    "an item's source path, a model and tool list, and the text of what the agent was handed, shown verbatim",
  ],
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/** file → number of mono references outside comments. */
function monoUses(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const root of SCANNED) {
    for (const file of sources(join(ROOT, root))) {
      let n = 0;
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) continue;
        n += (line.match(MONO) ?? []).length;
      }
      if (n > 0) found[relative(ROOT, file)] = n;
    }
  }
  return found;
}

describe('spec/15 § Visual language — mono is for code only', () => {
  const uses = monoUses();

  it('scans a real tree', () => {
    expect(Object.keys(uses).length).toBeGreaterThan(3);
  });

  it('no file outside the code-rendering allowlist names a mono face', () => {
    const offenders = Object.keys(uses).filter((f) => ALLOWED[f] === undefined);
    expect(offenders).toEqual([]);
  });

  it('an allowed file uses mono exactly as often as its code needs', () => {
    const drift = Object.entries(ALLOWED)
      .filter(([file, [count]]) => uses[file] !== count)
      .map(([file, [count]]) => `${file}: expected ${count}, found ${uses[file] ?? 0}`);
    expect(drift).toEqual([]);
  });
});
