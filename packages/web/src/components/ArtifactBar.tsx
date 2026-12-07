// ArtifactBar — every artifact this chat has published, in the status list
// above the transcript (spec/14 § Artifacts — Artifact bar).
//
// The transcript already carries each artifact as its own card, but finding an
// earlier one again means scrolling back to find it. This row is the standing
// index: plain links, newest first, clicking one opens exactly what clicking
// its card would. Nothing to show when the chat has published nothing.
//
// Drawn through the shared StatusRow. Folded, it shows as many links as fit on
// one line and "+N more" in the meta column; when they do not all fit, that
// link (or the "N published" pill) opens one child row per artifact with its
// publish time.

import { formatClock } from '../lib/formatDateTime.js';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { LayoutTemplate, X } from 'lucide-react';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import {
  deriveArtifacts,
  mergeArtifacts,
  type ArtifactRow,
  type ServerArtifact,
} from '../lib/artifacts.js';
import { artifactDescriptor, openArtifact } from '../lib/openArtifact.js';
import { OpenableButton } from './OpenableLink.js';
import { StatusPill, StatusRow } from './StatusRow.js';

/**
 * How many of the links fit on the row's single line. Every link is laid out
 * (those past the edge are clipped and visibility-hidden) so each can be
 * measured; a container with no width yet has nothing to measure against and
 * reports them all.
 */
function useFitCount(
  count: number,
  deps: unknown,
): [React.RefObject<HTMLSpanElement | null>, number] {
  const ref = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(count);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => {
      const width = el.clientWidth;
      if (width === 0) {
        setFit(count);
        return;
      }
      let n = 0;
      for (const child of Array.from(el.children) as HTMLElement[]) {
        if (child.offsetLeft + child.offsetWidth > width) break;
        n += 1;
      }
      setFit(Math.max(1, n));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [count, deps]);
  return [ref, fit];
}

export function ArtifactBar({ chatId }: { chatId: string }): JSX.Element | null {
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const live = deriveArtifacts(timeline ?? []);
  // The transcript is paged: the server's list supplies the older ones. It is
  // fetched again whenever the chat publishes something new.
  const [served, setServed] = useState<ServerArtifact[]>([]);
  // Ids the server has archived: the transcript still holds their cards, so the
  // list drops them by id rather than by absence.
  const [archivedIds, setArchivedIds] = useState<ReadonlySet<string>>(new Set());
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getChatArtifacts(chatId), api.getChatArtifacts(chatId, true)])
      .then(([shown, archived]) => {
        if (cancelled) return;
        setServed(shown.artifacts);
        setArchivedIds(new Set(archived.artifacts.map((a) => a.artifactId)));
      })
      .catch((err) => console.error('artifact bar: could not load the artifact list', err));
    return () => {
      cancelled = true;
    };
  }, [chatId, live.length, reload]);
  const artifacts = mergeArtifacts(live, served).filter((a) => !archivedIds.has(a.artifactId));
  const archive = (artifactId: string): void => {
    api
      .archiveChatArtifacts(chatId, [artifactId])
      .then(() => setReload((n) => n + 1))
      .catch((err) => console.error('artifact bar: could not archive the artifact', err));
  };
  const open = useUiStore((s) => s.artifactsOpen);
  const setOpen = useUiStore((s) => s.setArtifactsOpen);
  const titles = artifacts.map((a) => a.title).join('\u0000');
  const [linksRef, fit] = useFitCount(artifacts.length, titles);
  if (artifacts.length === 0) return null;

  const hidden = artifacts.length - fit;
  const overflowing = hidden > 0;
  const grouped = artifacts.length > 1 && (overflowing || open);
  const icon = <LayoutTemplate size={16} aria-hidden />;

  function link(a: ArtifactRow, index?: number): JSX.Element {
    const clipped = index !== undefined && index >= fit;
    return (
      <OpenableButton
        key={a.artifactId}
        opens={artifactDescriptor(a.url, chatId)}
        className="artifact-link"
        data-testid="artifact-bar-chip"
        title={a.path}
        tabIndex={clipped ? -1 : undefined}
        style={clipped ? { visibility: 'hidden' } : undefined}
        onOpen={() => openArtifact(a.url, chatId)}
      >
        {a.title}
      </OpenableButton>
    );
  }

  const links = (
    <span className="artifact-links" ref={linksRef}>
      {artifacts.map((a, i) => link(a, i))}
    </span>
  );

  if (!grouped) {
    const only = artifacts.length === 1 ? artifacts[0]! : null;
    return (
      <div data-testid="artifact-bar" role="toolbar">
        <StatusRow icon={icon} label="Artifacts" meta={only ? formatClock(only.at) : null}>
          {links}
        </StatusRow>
      </div>
    );
  }

  const summary = `${artifacts.length} published`;
  return (
    <div data-testid="artifact-bar" data-collapsed={open ? 'false' : 'true'} role="toolbar">
      <StatusRow
        icon={icon}
        label="Artifacts"
        meta={
          open ? null : (
            <button
              type="button"
              className="status-link status-link-underline"
              data-testid="artifact-bar-more"
              onClick={() => setOpen(true)}
            >
              {`+${hidden} more`}
            </button>
          )
        }
      >
        {open ? (
          <StatusPill
            open
            onToggle={() => setOpen(false)}
            testId="artifact-bar-toggle"
            label={`Collapse ${summary}`}
          >
            {summary}
          </StatusPill>
        ) : (
          links
        )}
      </StatusRow>
      {open
        ? artifacts.map((a) => (
            <Fragment key={a.artifactId}>
              <StatusRow
                nested
                meta={formatClock(a.at)}
                action={
                  <button
                    type="button"
                    data-testid="artifact-bar-archive"
                    aria-label={`Archive ${a.title}`}
                    title="Archive"
                    onClick={() => archive(a.artifactId)}
                  >
                    <X size={16} aria-hidden />
                  </button>
                }
              >
                <span className="artifact-links">{link(a)}</span>
              </StatusRow>
            </Fragment>
          ))
        : null}
    </div>
  );
}
