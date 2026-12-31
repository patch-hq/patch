// A link someone wrote into content: a message, a card, a notification (spec/14 § Message links).
import type { AnchorHTMLAttributes, JSX } from 'react';
import { ExternalLink } from 'lucide-react';
import { appPath } from '@patch/wire';
import { openLink } from '../lib/open.js';
import { serverOrigin } from '../lib/serverOrigin.js';

// Root-relative paths that are real routes of the SPA.
const APP_ROUTE = /^\/(?:new-chat|chats|pads|jobs|settings|lifecycle)(?:[/?#]|$)/;

/** The in-app path of a link to one of the app's own pages, else null. */
export function appLinkPath(href: string): string | null {
  const path = appPath(href, serverOrigin());
  return path !== null && APP_ROUTE.test(path) ? path : null;
}

/** Whether an address an agent gave opens at all: only web links and the app's own pages do. */
export const canOpenLink = (href: string): boolean =>
  /^https?:\/\//i.test(href) || appLinkPath(href) !== null;

/** One of the app's own pages opens in place; a modified or middle click, and any other link, is the browser's. */
export function ContentLink({
  href,
  target,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>): JSX.Element {
  const path = href === undefined ? null : appLinkPath(href);
  if (path === null) return <a href={href} target={target} {...props} />;
  return (
    <a
      {...props}
      href={path}
      data-chat-link=""
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openLink(path);
      }}
    />
  );
}

/** A link in a message. One to a web page is followed by an icon that always opens the real browser. */
export function MessageLink({
  href,
  children,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>): JSX.Element {
  const link = (
    <ContentLink href={href} {...props}>
      {children}
    </ContentLink>
  );
  if (href === undefined || !/^https?:\/\//i.test(href) || appLinkPath(href) !== null) return link;
  return (
    <>
      {link}
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="md-link-external"
        aria-label="Open in browser"
        title="Open in browser"
      >
        <ExternalLink size={13} aria-hidden />
      </a>
    </>
  );
}
