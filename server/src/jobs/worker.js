/**
 * Nesting worker thread.
 *
 * Nesting is a long synchronous CPU burn, so it cannot live on the HTTP thread.
 * That same fact means cancellation cannot use postMessage: the worker's event
 * loop never gets a turn while the search is running, so an inbound message
 * would sit unread until the work it was meant to stop had already finished.
 * Instead the parent flips a flag in a SharedArrayBuffer and the search reads it
 * with Atomics between candidate layouts.
 */
import { parentPort, workerData } from 'node:worker_threads';

import { nest } from '../nest/index.js';

const { designs, config, cancelBuffer } = workerData;
const cancelFlag = new Int32Array(cancelBuffer);

// Improvements can arrive in bursts. Layout payloads are throttled so a fast
// early run cannot flood the SSE stream, but the final best is always sent.
const LAYOUT_INTERVAL_MS = 400;
let lastLayoutSentAt = 0;

function onProgress(event) {
  const now = Date.now();
  const withLayout = Boolean(event.placements);
  if (withLayout && now - lastLayoutSentAt < LAYOUT_INTERVAL_MS) {
    const { placements, ...rest } = event;
    parentPort.postMessage({ type: 'progress', payload: rest });
    return;
  }
  if (withLayout) lastLayoutSentAt = now;
  parentPort.postMessage({ type: 'progress', payload: event });
}

try {
  const output = nest(designs, config, {
    shouldStop: () => Atomics.load(cancelFlag, 0) === 1,
    onProgress,
  });
  parentPort.postMessage({ type: 'done', payload: output });
} catch (err) {
  parentPort.postMessage({ type: 'error', payload: { message: err.message, stack: err.stack } });
}
