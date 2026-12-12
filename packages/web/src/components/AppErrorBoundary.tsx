// Catches a render crash (in a pane, or anywhere above the panes when mounted
// at the root) so it reads as an error page instead of
// a blank window. NO FALLBACK: nothing is rendered in the crashed pane's place
// except the failure itself, with the stack kept under Details and the console.
// `resetKey` (the pathname) clears it on navigation so one bad pane does not
// pin the whole app to the error.

import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { ErrorPage } from './ErrorPage.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { reloadNow } from '../lib/liveUpdate.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

interface Props {
  resetKey: string;
  children: ReactNode;
}
interface State {
  error: Error | null;
  key: string;
}

export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.key ? null : { error: null, key: props.resetKey };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('render crashed', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    // A browser tab open across a deploy can crash on a chunk of the release it
    // booted from, so a crash while an update is staged is the stale page. The
    // desktop app runs screens it carries itself: they never go stale mid-run,
    // so a crash there is a crash.
    const updateStaged =
      getDesktopBridge() === undefined && useWebUpdateStore.getState().bundle !== null;
    return (
      <ErrorPage
        testId="app-error"
        title={updateStaged ? 'Patch has updated' : 'Something broke'}
        sentence={
          updateStaged
            ? 'This screen belongs to the previous version. Restart to load the new one.'
            : 'This screen hit an error. Reload to try again.'
        }
        detail={error.stack ?? error.message}
      >
        <button
          type="button"
          className="btn btn-lg btn-primary"
          data-testid="app-error-reload"
          onClick={() => reloadNow()}
        >
          {updateStaged ? 'Restart' : 'Reload'}
        </button>
      </ErrorPage>
    );
  }
}
