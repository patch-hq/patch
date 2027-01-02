// Plain CommonJS, so no transform renames anything: what the profile names is what is written here.

function holdTheLoopInANamedFunction(ms, argument) {
  const until = Date.now() + ms;
  let spins = 0;
  while (Date.now() < until) spins += argument.length;
  return spins;
}

function outerFunctionThatCallsTheLongLoop(ms, argument) {
  return holdTheLoopInANamedFunction(ms, argument) + 1;
}

function blockOnASynchronousChild(seconds) {
  return require('node:child_process').spawnSync('sleep', [String(seconds)]).status;
}

function oneSmallStepOfChainedWork() {
  let x = 0;
  for (let i = 0; i < 20000; i++) x += Math.sqrt(i);
  return x;
}

async function chainedWorkThatNeverYields(ms) {
  const until = Date.now() + ms;
  // Each step is short and every await is already settled, so timers and sockets never get a turn.
  while (Date.now() < until) {
    oneSmallStepOfChainedWork();
    await Promise.resolve();
  }
}

module.exports = {
  outerFunctionThatCallsTheLongLoop,
  blockOnASynchronousChild,
  holdTheLoopInANamedFunction,
  chainedWorkThatNeverYields,
};

function hashItSynchronously(ms) {
  const crypto = require('node:crypto');
  const until = Date.now() + ms;
  while (Date.now() < until) crypto.pbkdf2Sync('x', 'y', 200000, 32, 'sha512');
}

function readTheBigFileSynchronously(path, times) {
  let n = 0;
  for (let i = 0; i < times; i++) n += require('node:fs').readFileSync(path).length;
  return n;
}
module.exports.hashItSynchronously = hashItSynchronously;
module.exports.readTheBigFileSynchronously = readTheBigFileSynchronously;

function blockOnAnAtomicsWait(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** A read that waits in the kernel until a writer opens the other end of a named pipe. */
function blockOnASynchronousRead(fifoPath) {
  return require('node:fs').readFileSync(fifoPath).length;
}

module.exports.blockOnAnAtomicsWait = blockOnAnAtomicsWait;
module.exports.blockOnASynchronousRead = blockOnASynchronousRead;
