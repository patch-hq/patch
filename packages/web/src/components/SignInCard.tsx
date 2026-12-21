// SignInCard — the browser hand-off, in the transcript (spec/14 § Browser).
// When the agent asks the person to sign in, the card sits at the end of the
// live transcript: the site, one line saying why, Open browser and Done. It
// reads the same hand-off state as the Needs-you bar and sends the same
// actions; a typed message ends the hand-off too (the composer says so).

import type { JSX } from 'react';
import { CardActions } from './CardActions.js';
import { useBrowserHandoffStore } from '@patch/client';
import { driveState, siteOf, viewedTab } from '../lib/browserHandoff.js';
import { expandBrowser } from '../lib/browserLayout.js';
import { sendBrowser } from '../lib/browserView.js';

export function SignInCard({ chatId }: { chatId: string }): JSX.Element | null {
  const handoff = useBrowserHandoffStore((s) => s.handoffs[chatId]);
  const frame = useBrowserHandoffStore((s) => s.frames[chatId]);
  const status = useBrowserHandoffStore((s) => s.status[chatId]);
  if (!handoff) return null;
  const tabId = viewedTab(handoff, frame, status);
  if (driveState(handoff, status, tabId) !== 'needs') return null;
  const site = siteOf(status?.tabs.find((t) => t.tabId === tabId)?.url ?? frame?.url ?? '');
  return (
    <div className="signin-card" data-testid="signin-card" role="group" aria-label="Sign in needed">
      <span className="favicon" aria-hidden="true">
        {(site[0] ?? '·').toUpperCase()}
      </span>
      <div className="si-body">
        <div className="si-site" data-testid="signin-site">
          {site}
        </div>
        <div className="si-why" data-testid="signin-reason">
          {handoff.reason}
        </div>
      </div>
      <CardActions>
        <button
          type="button"
          className="btn btn-lg btn-primary"
          data-testid="signin-open"
          onClick={() => expandBrowser(chatId)}
        >
          Open browser
        </button>
        <button
          type="button"
          className="btn btn-lg"
          data-testid="signin-done"
          onClick={() =>
            sendBrowser({
              type: 'patch.browser_handoff.control',
              chatId,
              handoffId: handoff.handoffId,
              action: 'done',
            })
          }
        >
          Done
        </button>
      </CardActions>
    </div>
  );
}
