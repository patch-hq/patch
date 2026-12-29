// The sandbox every agent- or host-authored document runs in: scripts run, but
// in an opaque origin, so they cannot read the app's stored credential or call
// the API as the user. Popups are allowed, and escape the sandbox, so a
// `target=_blank` link opens a working page (an MCP app's frame drops them:
// spec/14 § MCP Apps). One definition for the server's response header and the
// `sandbox` attribute of the frames clients embed.

/** The `sandbox` attribute value of an `<iframe>` showing served content. */
export const CONTENT_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';

/** The `Content-Security-Policy` served with the content itself. */
export const CONTENT_CSP = `sandbox ${CONTENT_SANDBOX}`;
