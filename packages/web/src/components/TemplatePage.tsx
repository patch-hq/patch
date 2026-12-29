// TemplatePage (spec/14 § Artifacts — The library): one template's picture and what was made from it.
// Anything to do with it is done in a chat.
import type { JSX } from 'react';
import { ArrowLeft, MessageSquare, Trash2 } from 'lucide-react';
import { relativeTime, useArtifactList, useTemplates } from '@patch/client';
import { openRef } from '../lib/open.js';
import { serverUrl } from '../lib/serverOrigin.js';
import { chatAboutTemplate, confirmDeleteTemplate } from '../lib/templates.js';
import { LoadState } from './LoadState.js';
import { OpenableButton } from './OpenableLink.js';

export function TemplatePage({ templateId }: { templateId: string }): JSX.Element {
  const { templates, error, view, retry } = useTemplates();
  const { artifacts } = useArtifactList({ templateId });
  const t = templates?.find((x) => x.templateId === templateId);
  const back = (): void => openRef({ kind: 'artifacts', tab: 'templates' });

  if (t === undefined) {
    if (templates === undefined)
      return (
        <main className="pads-route">
          <LoadState view={view} failed={{ text: error ?? '' }} onRetry={() => void retry()} />
        </main>
      );
    return (
      <div className="route-error" data-testid="template-missing">
        This template has been deleted
      </div>
    );
  }
  return (
    <main className="pads-route" data-testid="template-route">
      <header className="route-head">
        <div className="template-name">
          <button type="button" className="icon-btn" aria-label="Back to templates" onClick={back}>
            <ArrowLeft size={18} aria-hidden />
          </button>
          <h1>{t.name}</h1>
        </div>
        <div className="template-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="Delete template"
            title="Delete"
            onClick={() => void confirmDeleteTemplate(t).then((gone) => gone && back())}
          >
            <Trash2 size={18} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-lg btn-primary pads-new"
            data-testid="template-chat"
            onClick={() => void chatAboutTemplate(t)}
          >
            <MessageSquare size={16} aria-hidden /> Open in chat
          </button>
        </div>
      </header>
      <div className="template-body">
        <img className="template-shot" src={serverUrl(t.thumbUrl)} alt={`The ${t.name} template`} />
        {artifacts !== undefined && artifacts.length > 0 ? (
          <section data-testid="template-made">
            <h2>Made from this</h2>
            {artifacts.map((a) => (
              <OpenableButton
                key={`${a.chatId}/${a.artifactId}`}
                opens={{ kind: 'artifact', chatId: a.chatId, artifactId: a.artifactId }}
                className="template-row"
              >
                <span className="template-row-name">{a.title}</span>
                <span className="pads-when">{relativeTime(a.updatedAt)}</span>
              </OpenableButton>
            ))}
          </section>
        ) : null}
      </div>
    </main>
  );
}
