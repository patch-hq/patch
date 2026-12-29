import type { JSX } from 'react';
import { requestView, type AskedRequest } from '@patch/wire';
import { CardDetails } from './CardDetails.js';
import { EndMark } from './EndMark.js';

/** What an ordinary approval is for: the tool, and all it was given. */
export function RequestBody({
  request,
  ...how
}: {
  request: AskedRequest;
  /** The change is drawn beside this, on the file itself. */
  diffDrawn?: boolean;
  answered?: boolean;
}): JSX.Element {
  const { tool, about, details } = requestView(request, how);
  return (
    <>
      <p className="permission-tool">
        <strong>{tool}</strong>
      </p>
      {about === undefined ? null : <p className="permission-what">{about}</p>}
      {details.length > 0 ? <CardDetails details={details} /> : <EndMark />}
    </>
  );
}
