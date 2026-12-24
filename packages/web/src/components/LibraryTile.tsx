// A picture of a page with its name under it and a ⋯ menu: an artifact or a template on the
// Artifacts page (spec/14 § Artifacts — The library).
import type { JSX } from 'react';
import { Ellipsis } from 'lucide-react';
import { TAB_KINDS } from '../layout/tabKinds.js';
import { serverUrl } from '../lib/serverOrigin.js';
import type { Ref } from '../model/types.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { OpenableButton } from './OpenableLink.js';

export function LibraryTile({
  opens,
  name,
  thumbUrl,
  about,
  when,
  menu,
  testId,
}: {
  opens: Ref;
  name: string;
  thumbUrl: string;
  about: string;
  when?: string;
  menu: ContextMenuItem[];
  testId: string;
}): JSX.Element {
  const { anchor, openAt, close } = useContextMenu();
  const Icon = TAB_KINDS[opens.kind].icon;
  return (
    <div className={`library-tile${anchor ? ' menu-open' : ''}`} data-testid={testId}>
      <OpenableButton opens={opens} className="pads-tile">
        <div className="pads-thumb">
          <img src={serverUrl(thumbUrl)} alt="" loading="lazy" />
        </div>
        <span className="pads-tile-body">
          <span className="pads-tile-row">
            <span className="pads-tile-title">
              <Icon size={14} aria-hidden />
              <span className="pads-tile-name" title={name}>
                {name}
              </span>
            </span>
          </span>
          <span className="pads-tile-meta">
            <span className="pads-chat">{about}</span>
            {when === undefined ? null : <span className="pads-when">{when}</span>}
          </span>
        </span>
      </OpenableButton>
      <button
        type="button"
        className="library-more"
        aria-label={`More for ${name}`}
        aria-haspopup="menu"
        onClick={openAt}
      >
        <Ellipsis size={16} aria-hidden />
      </button>
      <ContextMenu
        anchor={anchor}
        items={menu}
        onClose={close}
        label={name}
        testId="library-menu"
      />
    </div>
  );
}
