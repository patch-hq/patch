// A human name for this browser, shown on the device that is asked to approve
// its sign-in ("Approve a Patch sign-in from Chrome on a Mac?").

export function deviceLabel(ua: string = navigator.userAgent): string {
  const browser = /HeadlessChrome/.test(ua)
    ? 'Headless Chrome'
    : /Edg\//.test(ua)
      ? 'Edge'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Mac OS X/.test(ua)
        ? 'Mac'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  return os === null ? browser : `${browser} on ${os}`;
}
