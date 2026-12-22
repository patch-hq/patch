// The server's side of MCP credentials, for tests: what it says it holds for each
// address (never the value) and what it answers when the host asks for one. A
// pasted token wins over a sign-in, and an expired sign-in is refused, as the
// server's grant does.

import { createHash } from 'node:crypto';
import type { McpOAuthCredential } from '@patch/wire';
import { setMcpCredentials } from '../../src/mcpClient.js';

let tokens: Record<string, string> = {};
let signIns: Record<string, McpOAuthCredential> = {};

const digest = (url: string): string => createHash('sha256').update(url).digest('hex');

function share(): void {
  const urls = [...new Set([...Object.keys(tokens), ...Object.keys(signIns)])];
  setMcpCredentials(
    urls.map((url) => {
      const token = tokens[url];
      return {
        urlDigest: digest(url),
        rev: token ?? signIns[url]!.accessToken,
        token: token !== undefined,
      };
    }),
    async (id) => {
      const url = urls.find((u) => digest(u) === id)!;
      const token = tokens[url];
      if (token !== undefined) return token;
      const signIn = signIns[url]!;
      if (signIn.expiresAt !== undefined && signIn.expiresAt <= Date.now()) {
        throw new Error('the sign-in has expired and could not be renewed');
      }
      return signIn.accessToken;
    },
  );
}

export function setMcpTokens(next: Record<string, string>): void {
  tokens = next;
  share();
}

export function setMcpOAuthCredentials(next: Record<string, McpOAuthCredential>): void {
  signIns = next;
  share();
}
