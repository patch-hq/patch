export const getAndroidId = (): string => 'android-app-scoped-id';
export const nativeApplicationVersion: string | null = '0.3.3';

// The running package's application id: Patch by default, Patch Voice when a test sets it.
export let applicationId: string | null = 'dev.patchhq.app';
export function __setApplicationId(id: string | null): void {
  applicationId = id;
}
