// What a WebView in the app may load.

import type { WebViewProps } from 'react-native-webview';
import { openUntappedLink } from './openLink';

/**
 * Props that hold a WebView to addresses starting with `pages` (none, for a page given as text).
 * Any other goes through the link router as untapped: a WebView does not say whether a tap or a
 * script went there. A frame inside the page may show any website.
 */
export function heldTo(
  pages: string | null,
): Required<Pick<WebViewProps, 'originWhitelist' | 'onShouldStartLoadWithRequest'>> {
  return {
    // What this list leaves out, react-native-webview hands to the OS without asking.
    originWhitelist: ['*'],
    onShouldStartLoadWithRequest: ({ url, isTopFrame }) => {
      const framed = isTopFrame === false && /^https?:/i.test(url);
      if (framed || url.startsWith('about:') || (pages !== null && url.startsWith(pages))) {
        return true;
      }
      openUntappedLink(url);
      return false;
    },
  };
}
