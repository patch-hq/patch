// What a <webview> may be, as the shell lets the renderer create one — spec/14 § "Links and web
// tabs". A web tab is a plain browser page: no preload, no Node, only http(s), and the one
// session the agent browser uses so logins are shared. Whatever the renderer asked for, this
// decides. Electron-free so it is unit-testable under plain node.

import { routeWindowOpen } from './link-policy';

/** The slice of Electron's `will-attach-webview` webPreferences this guard rewrites. */
export interface WebviewPreferences {
  preload?: string;
  preloadURL?: string;
  nodeIntegration?: boolean;
  contextIsolation?: boolean;
  sandbox?: boolean;
  webSecurity?: boolean;
  allowRunningInsecureContent?: boolean;
  /** The session the guest loads in. Electron reads it from here, not from the element's `partition` attribute. */
  partition?: string;
}

/** The attributes of the `<webview>` element, as Electron hands them over. */
export type WebviewParams = Record<string, string>;

/** Harden the webview in place; false means refuse to attach it at all. */
export function guardWebview(
  prefs: WebviewPreferences,
  params: WebviewParams,
  partition: string,
): boolean {
  delete prefs.preload;
  delete prefs.preloadURL;
  prefs.nodeIntegration = false;
  prefs.contextIsolation = true;
  prefs.sandbox = true;
  prefs.webSecurity = true;
  prefs.allowRunningInsecureContent = false;
  prefs.partition = partition;
  // The app sets no preference of its own, so an element that carries some was not made by it.
  return !params['webpreferences'] && routeWindowOpen(params['src'] ?? '').kind === 'external';
}
