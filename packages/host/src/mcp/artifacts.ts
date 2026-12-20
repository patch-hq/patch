import { z } from 'zod';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerArtifacts(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_artifact',
    {
      _meta: {
        blurb:
          'Publishes an HTML file from the chat folder as a page you can open — the artifact appears as a card in the chat.',
      },
      description:
        "Publish an HTML file from this chat's folder as a page the user can open — Patch's own Artifact tool. Use it whenever the answer is better as a page than as chat text (a report, a dashboard, a table, a rendered result): write the .html file, then publish it. Returns { artifactId, url, title }; the page appears as a card in the chat and opens in Patch's side panel. Republishing the SAME path replaces that page at the same URL, so iterate on one file instead of making new ones. path is relative to the chat folder; HTML only; 2 MB max.",
      inputSchema: {
        path: z.string().min(1),
        title: z.string().min(1).optional(),
      },
    },
    async (args) =>
      run(contract.artifact, { body: definedOnly({ ...args, callerChatId: caller.chatId }) }),
  );

  server.registerTool(
    'patch_artifact_list',
    {
      _meta: { blurb: 'Lists the artifacts this chat has published, so stale ones can be found.' },
      description:
        'List the artifacts this chat has published, newest first, as { artifactId, title, path, updatedAt }. Archived ones are hidden unless archived is true (then ONLY the archived ones are listed). Use it to find stale pages before clearing them with patch_artifact_archive.',
      inputSchema: { archived: z.boolean().optional() },
    },
    async (args) =>
      run(contract.artifactList, { body: definedOnly({ callerChatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_artifact_archive',
    {
      _meta: {
        blurb:
          "Clears stale artifacts out of the chat's Artifacts list; republishing a page brings it back.",
      },
      description:
        "Clear stale artifacts out of this chat's Artifacts list. Pass the artifactIds (from patch_artifact_list or an earlier patch_artifact result). Archiving only hides them from the list — nothing is deleted, cards already in the transcript still open, and republishing the same path brings the page back. restore: true undoes an archive. An unknown id fails the whole call.",
      inputSchema: {
        artifactIds: z.array(z.string().min(1)).min(1).max(1000),
        restore: z.boolean().optional(),
      },
    },
    async (args) =>
      run(contract.artifactArchive, {
        body: definedOnly({ ...args, callerChatId: caller.chatId }),
      }),
  );
}
