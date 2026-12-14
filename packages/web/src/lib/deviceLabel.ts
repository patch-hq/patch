// A human name for this browser, shown on the device that is asked to approve
// its sign-in ("Sign in on Chrome on a Mac?"). The desktop app is an Electron
// shell around Chrome, so it names itself before the browser check.

export function deviceLabel(ua: string = navigator.userAgent): string {
  const browser = /Electron\//.test(ua)
    ? 'the Patch app'
    : /HeadlessChrome/.test(ua)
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
