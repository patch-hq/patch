// Starts Smart Turn's real worker on a stand-in model and records what it says,
// for smart-turn-csp.spec.ts. The stand-in is the smallest ONNX graph with
// Smart Turn's input and one output (the mean of the features), so the test
// needs no download and still runs onnxruntime-web's WebAssembly end to end.

import { startSmartTurn } from '../../src/lib/direct/smartTurn.js';

const enc = new TextEncoder();
const varint = (n: number): number[] => {
  const out: number[] = [];
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  return [...out, n];
};
const int = (field: number, n: number): number[] => [field << 3, ...varint(n)];
const bytes = (field: number, b: number[] | Uint8Array): number[] => [
  (field << 3) | 2,
  ...varint(b.length),
  ...b,
];
const str = (field: number, s: string): number[] => bytes(field, enc.encode(s));
const floatTensor = (name: string): number[] => [...str(1, name), ...bytes(2, bytes(1, int(1, 1)))];

const model = new Uint8Array([
  ...int(1, 8),
  ...bytes(8, int(2, 13)),
  ...bytes(7, [
    ...bytes(1, [...str(1, 'input_features'), ...str(2, 'p'), ...str(4, 'ReduceMean')]),
    ...str(2, 'probe'),
    ...bytes(11, floatTensor('input_features')),
    ...bytes(12, floatTensor('p')),
  ]),
]);

const w = window as unknown as { __smartTurn?: { p: number } | { error: string } };
startSmartTurn(model.buffer)
  .then((turn) => turn.probability(new Int16Array(16000)))
  .then(
    (p) => (w.__smartTurn = { p }),
    (err: Error) => (w.__smartTurn = { error: err.message }),
  );
