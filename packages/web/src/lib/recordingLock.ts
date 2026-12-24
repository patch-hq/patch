// A page holds a recording's lock for as long as it is making or reading it, so another page of the same
// browser leaves it alone (spec/07 § Nothing said is lost). The browser lets go of a lock when its page
// dies, so a recording whose page is gone is free to take up with no timer or heartbeat.

/** Takes the lock named by the recording's id; resolves to its release, or null when another page holds it. */
export function holdRecording(id: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(`patch-recording-${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return undefined;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
