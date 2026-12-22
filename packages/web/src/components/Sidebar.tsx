// Sidebar — the left rail (spec/14 ## Sidebar): brand row, then either the
// regular body (new chat, Manager, list, cold-storage icons, nav) or the batch
// view that replaces it.

import { useBatchView } from '@patch/client';
import { useRef, useState, type JSX } from 'react';
import { FilesSidebar } from '../files/explorer/FilesSidebar.js';
import { SidebarModeSwitch } from '../files/explorer/SidebarModeSwitch.js';
import { useFilesUiStore } from '../files/filesUiStore.js';
import { BatchPanel } from './BatchPanel.js';
import { SidebarNav } from './SidebarNav.js';
import { SidebarViewMenu } from './SidebarViewMenu.js';
import { ManagerRow } from './sidebar/ManagerRow.js';
import { RegularSidebar } from './sidebar/RegularSidebar.js';
import { SidebarBrandRow } from './sidebar/SidebarBrandRow.js';
import { SidebarNewRow } from './sidebar/SidebarNewRow.js';
import { useBandsScrolling } from './sidebar/useBandsScrolling.js';
import { useUiStore } from '../stores/uiStore.js';

function BatchSidebar({ standalone }: { standalone: boolean }): JSX.Element {
  const { running } = useBatchView();
  return (
    <>
      <SidebarNewRow standalone={standalone} />
      {running ? null : (
        <div className="sidebar-controls">
          <SidebarViewMenu />
        </div>
      )}
      <ManagerRow />
      <div className="sb-scroll" data-testid="sb-scroll">
        <BatchPanel />
      </div>
      <SidebarNav />
    </>
  );
}

export function Sidebar({ standalone = false }: { standalone?: boolean } = {}): JSX.Element {
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const { shown: batchMode } = useBatchView();
  // Reserve the scrollbar's gutter only while a scrolling band shows one.
  const asideRef = useRef<HTMLElement>(null);
  const scrolling = useBandsScrolling(asideRef);
  const filesMode = useFilesUiStore((s) => s.mode === 'files');
  // The explorer mounts on first use, then stays: switching back and forth keeps its scroll and rows.
  const [explorerUsed, setExplorerUsed] = useState(filesMode);
  if (filesMode && !explorerUsed) setExplorerUsed(true);
  return (
    <aside
      ref={asideRef}
      className={`sb${scrolling ? ' sb-scrolling' : ''}`}
      data-testid="sidebar"
      style={{ width: standalone ? '100%' : sidebarWidth }}
    >
      <SidebarBrandRow standalone={standalone} searchable={!batchMode} />
      <SidebarModeSwitch />
      {explorerUsed ? (
        <div className="fx-exp-slot" hidden={!filesMode}>
          <FilesSidebar />
        </div>
      ) : null}
      {filesMode ? null : batchMode ? (
        <BatchSidebar standalone={standalone} />
      ) : (
        <RegularSidebar standalone={standalone} />
      )}
    </aside>
  );
}
