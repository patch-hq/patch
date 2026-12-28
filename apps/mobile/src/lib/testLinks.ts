// Whether this build takes a credential link (src/lib/credentialLink.ts).
//
// Only a build made for a test rig does: `scripts/build-apk-local.mjs --test-links`,
// or Metro started with EXPO_PUBLIC_PATCH_TEST_LINKS set. Metro inlines the value, so a
// release bundle, which the release scripts build with it empty, can never be told otherwise.
export function takesTestLinks(): boolean {
  return Boolean(process.env['EXPO_PUBLIC_PATCH_TEST_LINKS']);
}
