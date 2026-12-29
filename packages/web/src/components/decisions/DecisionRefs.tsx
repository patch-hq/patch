// What a card points at: links, files and Pads (spec/14 § Decision cards).

import type { JSX } from 'react';
import { FileText, Link2, PanelsTopLeft } from 'lucide-react';
import type { DecisionView } from '@patch/wire';
import { openChatFile } from '../../files/openFile.js';
import { usePad } from '../../lib/pads.js';
import { serverUrl } from '../../lib/serverOrigin.js';
import { appLinkPath, ContentLink } from '../ContentLink.js';
import { OpenableLink } from '../OpenableLink.js';

type Ref = NonNullable<DecisionView['refs']>[number];

/** Only web links and the app's own pages open from a ref; anything else shows as its label. */
const canOpen = (url: string): boolean => /^https?:\/\//i.test(url) || appLinkPath(url) !== null;

function RefChip({ chatId, r }: { chatId: string; r: Ref }): JSX.Element {
  const label = (
    <>
      {r.url !== undefined ? <Link2 size={14} aria-hidden /> : <FileText size={14} aria-hidden />}
      {r.label}
    </>
  );
  if (r.url !== undefined && canOpen(r.url)) {
    return (
      <ContentLink
        className="chip dc-ref"
        data-testid="decision-ref"
        href={r.url}
        target="_blank"
        rel="noreferrer"
      >
        {label}
      </ContentLink>
    );
  }
  const path = r.path;
  if (path === undefined) {
    return (
      <span className="chip dc-ref" data-testid="decision-ref">
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="chip dc-ref"
      data-testid="decision-ref"
      onClick={() => openChatFile(chatId, path)}
    >
      {label}
    </button>
  );
}

/** A Pad named on a card shows as its preview; it opens in a tab like any Pad link. */
function PadPreview({ padId, label }: { padId: string; label: string }): JSX.Element {
  const { pad, error } = usePad(padId);
  const thumb = pad?.thumbUrl ?? null;
  const failed = pad === undefined && error !== null;
  return (
    <OpenableLink
      className={thumb ? 'dc-pad' : 'chip dc-ref'}
      data-testid={thumb ? 'decision-pad' : 'decision-ref'}
      {...(failed ? { title: error } : {})}
      opens={{ kind: 'pad', padId }}
      intent="add"
    >
      {thumb ? <img src={serverUrl(thumb)} alt="" /> : null}
      <span className="dc-pad-name">
        <PanelsTopLeft size={14} aria-hidden />
        {label}
      </span>
      {failed ? (
        <span className="dc-ref-problem" data-testid="decision-pad-error">
          Preview failed
        </span>
      ) : null}
    </OpenableLink>
  );
}

export function DecisionRefs({
  chatId,
  refs,
}: {
  chatId: string;
  refs: readonly Ref[];
}): JSX.Element {
  const others = refs.filter((r) => r.pad === undefined);
  return (
    <>
      {refs.flatMap((r, i) =>
        r.pad !== undefined ? [<PadPreview key={`pad-${i}`} padId={r.pad} label={r.label} />] : [],
      )}
      {others.length > 0 ? (
        <div className="dc-refs">
          {others.map((r, i) => (
            <RefChip key={`${r.label}-${i}`} chatId={chatId} r={r} />
          ))}
        </div>
      ) : null}
    </>
  );
}
