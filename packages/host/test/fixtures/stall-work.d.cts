export function holdTheLoopInANamedFunction(ms: number, argument: string): number;
export function chainedWorkThatNeverYields(ms: number): Promise<void>;
export function outerFunctionThatCallsTheLongLoop(ms: number, argument: string): number;
export function blockOnASynchronousChild(seconds: number): number | null;
export function hashItSynchronously(ms: number): void;
export function readTheBigFileSynchronously(path: string, times: number): number;
export function blockOnAnAtomicsWait(ms: number): void;
export function blockOnASynchronousRead(fifoPath: string): number;
