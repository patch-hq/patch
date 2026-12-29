// These tests are a person's terminal wherever they run, a chat's agent running them included: nothing
// is above this process for `startedByChat` to find.
Object.defineProperty(process, 'ppid', { value: 1, configurable: true });
