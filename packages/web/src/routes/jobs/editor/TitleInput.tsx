import type { JSX } from 'react';
import type { SectionProps } from './Field.js';

/** The job's name is the page's title. */
export function TitleInput({ draft, update, problems }: SectionProps): JSX.Element {
  return (
    <div className="jf-title" data-field="name">
      <input
        className="jf-name"
        value={draft.name}
        placeholder="Name"
        aria-label="Name"
        data-testid="job-name"
        onChange={(e) => update((d) => ({ ...d, name: e.target.value }))}
      />
      {problems.name ? (
        <div className="jf-problem" role="alert">
          {problems.name}
        </div>
      ) : null}
    </div>
  );
}
