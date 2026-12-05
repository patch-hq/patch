// An uncaught exception ends the host: it is logged fatally and the process
// exits, and the service manager starts a new host. That is safe because turns,
// terminals, watches and jobs run as their own processes and the next host
// reattaches (spec/02 § Turns outlive the host).
//
// A write to a process that has died is not left to this last resort: every
// stream the host holds to a child answers its own 'error' event at the place it
// is opened (the runner socket in `RunnerLink`, each child's stdin where it is
// spawned), so a dead child is reported once, by its exit, not as a host crash.
interface GuardLogger {
  fatal(obj: object, msg: string): void;
}

export function handleUncaught(
  err: unknown,
  logger: GuardLogger,
  exit: (code: number) => void,
): void {
  logger.fatal({ err }, 'uncaught exception; exiting');
  exit(1);
}

export function installCrashGuard(logger: GuardLogger): void {
  process.on('uncaughtException', (err) => handleUncaught(err, logger, (c) => process.exit(c)));
}
