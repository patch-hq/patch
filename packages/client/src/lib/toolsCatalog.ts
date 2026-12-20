import { GENERATED_TOOL_PROMPTS, patchToolId } from '@patch/wire';

export type ToolCategory = 'native' | 'patch';

/** One tool in the Tools panel: `name` is the id the host gates on (SDK `disallowedTools`). */
export interface ToolCatalogEntry {
  name: string;
  label: string;
  category: ToolCategory;
  /** One sentence on what the tool does. */
  description: string;
  /** The parameters as a compact signature. */
  params: string;
}

const NATIVE_TOOLS: ToolCatalogEntry[] = [
  {
    name: 'Bash',
    label: 'Bash',
    category: 'native',
    description: 'Runs a shell command in the chat folder.',
    params: 'command: string, timeout?: number, run_in_background?: boolean',
  },
  {
    name: 'Read',
    label: 'Read',
    category: 'native',
    description:
      'Reads a file from disk (text, images, PDFs, notebooks) so the agent can see its contents.',
    params: 'file_path: string, offset?: number, limit?: number',
  },
  {
    name: 'Edit',
    label: 'Edit',
    category: 'native',
    description: 'Makes an exact string replacement inside an existing file.',
    params: 'file_path: string, old_string: string, new_string: string, replace_all?: boolean',
  },
  {
    name: 'Write',
    label: 'Write',
    category: 'native',
    description: 'Creates a new file or overwrites an existing one with new contents.',
    params: 'file_path: string, content: string',
  },
  {
    name: 'Glob',
    label: 'Glob',
    category: 'native',
    description: 'Finds files by name pattern (e.g. `src/**/*.ts`).',
    params: 'pattern: string, path?: string',
  },
  {
    name: 'Grep',
    label: 'Grep',
    category: 'native',
    description: 'Searches file contents with a regular expression across the project.',
    params: 'pattern: string, path?: string, glob?: string, output_mode?: string',
  },
  {
    name: 'WebSearch',
    label: 'WebSearch',
    category: 'native',
    description: 'Searches the web and returns results the agent can read.',
    params: 'query: string, allowed_domains?: string[]',
  },
  {
    name: 'WebFetch',
    label: 'WebFetch',
    category: 'native',
    description: 'Fetches a URL and extracts its content for the agent to read.',
    params: 'url: string, prompt: string',
  },
  {
    name: 'Monitor',
    label: 'Monitor',
    category: 'native',
    description:
      'Runs a script in the background and turns every line it prints into an event in this chat — a log tail, a file watch, a poll loop.',
    params: 'command: string, description: string, timeout_ms?: number, persistent?: boolean',
  },
  {
    name: 'TaskStop',
    label: 'TaskStop',
    category: 'native',
    description: 'Stops a running background task — the way a monitor is cancelled early.',
    params: 'task_id: string',
  },
];

const PATCH_TOOLS: ToolCatalogEntry[] = GENERATED_TOOL_PROMPTS.patch.map((t) => ({
  name: patchToolId(t.name),
  label: t.name,
  category: 'patch',
  description: t.blurb,
  params: t.signature,
}));

/** The full toggleable inventory shown in the Tools panel, native first. */
export const TOOL_CATALOG: ToolCatalogEntry[] = [...NATIVE_TOOLS, ...PATCH_TOOLS];
