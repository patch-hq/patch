import type { JSX } from 'react';
import { Plus } from 'lucide-react';
import { OpenableLink } from '../../../components/OpenableLink.js';
import { shortcutTitle } from '../../../lib/shortcuts.js';
import { JobsSeg } from '../../webhooks/JobsSeg.js';
import { FilterMenu } from './FilterMenu.js';

type FilterProps = Parameters<typeof FilterMenu>[0];

export function JobsToolbar({
  query,
  setQuery,
  ...filter
}: { query: string; setQuery(q: string): void } & FilterProps): JSX.Element {
  return (
    <header className="jl-toolbar">
      <JobsSeg />
      <input
        type="search"
        className="jl-search"
        data-testid="jobs-search"
        data-search-input
        placeholder="Search jobs"
        aria-label="Search jobs"
        title={shortcutTitle('Search jobs', '⌘K')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <FilterMenu {...filter} />
      <OpenableLink
        opens={{ kind: 'job', jobId: 'new' }}
        className="btn btn-primary btn-lg jl-new"
        data-testid="jobs-new"
      >
        <Plus size={16} aria-hidden />
        <span className="jl-new-label">New job</span>
      </OpenableLink>
    </header>
  );
}
