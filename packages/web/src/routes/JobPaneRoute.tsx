// JobPaneRoute — bridges any job URL to the pane/tab layout (spec/14 § Panes
// and tabs): the editor, runs, prompt and sequence tabs. `jobs/routes.ts` is
// the one place that knows which URL is which tab.

import { useEffect } from 'react';
import type { JSX } from 'react';
import { useLocation } from 'react-router-dom';
import { PaneArea } from '../components/PaneArea.js';
import { useRouteOpenTab } from '../lib/navigationOpen.js';
import { jobsDescriptor, parseJobsPath } from './jobs/routes.js';
import type { PatchWs } from '../api/ws.js';

export function JobPaneRoute({ ws }: { ws: PatchWs | null }): JSX.Element {
  const { pathname } = useLocation();
  const openTab = useRouteOpenTab();
  useEffect(() => {
    const target = parseJobsPath(pathname);
    if (target) openTab(jobsDescriptor(target));
  }, [pathname, openTab]);
  return <PaneArea ws={ws} />;
}
