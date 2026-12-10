/** The address this server is reached at, as configured; empty when it has none. */
export function configuredPublicUrl(): string {
  return process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? '';
}
