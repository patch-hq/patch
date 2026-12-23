// One MCP server's row: its state, where it is reached, its switches, and a
// Sign in button when a remote server is waiting for one. Patch's own servers
// and Claude Code's are drawn by this one component.

import type { JSX, ComponentProps } from 'react';
import { Row } from '../ui.js';
import { McpSignIn } from './McpSignIn.js';
import { McpSwitches } from './McpSwitches.js';

export interface McpServerRowProps {
  testid: string;
  title: string;
  /** What the row says first: why it is unusable, else what it offers. */
  state: { text: string; error: boolean } | null;
  /** The scope, when the server has one (Claude Code's). */
  scope?: string;
  /** Its command line or address. */
  target: string;
  /** The address to show Sign in for. */
  signInUrl?: string;
  switches: ComponentProps<typeof McpSwitches>;
  onOpen: () => void;
}

export function McpServerRow({
  testid,
  title,
  state,
  scope,
  target,
  signInUrl,
  switches,
  onOpen,
}: McpServerRowProps): JSX.Element {
  return (
    <Row
      title={title}
      sub={
        <>
          {state !== null ? (
            <>
              <span
                className={state.error ? 'set-error' : undefined}
                data-testid={`${testid}-${state.error ? 'problem' : 'summary'}`}
              >
                {state.text}
              </span>
              {' · '}
            </>
          ) : null}
          {scope !== undefined ? <>{scope} · </> : null}
          <span className="mono">{target}</span>
        </>
      }
      testid={testid}
      onClick={onOpen}
    >
      {signInUrl !== undefined ? <McpSignIn url={signInUrl} /> : null}
      <McpSwitches {...switches} />
    </Row>
  );
}
