// Synchronous mirror of the "Update automatically" preference for modules
// (api/ws.ts) that cannot statically import the preferences store. The client
// platform keeps this in step with the store.
let autoUpdate = true;
export const getAutoUpdateHosts = (): boolean => autoUpdate;
export const setAutoUpdateHosts = (next: boolean): void => {
  autoUpdate = next;
};
