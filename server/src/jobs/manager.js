/**
 * Job queue, worker lifecycle and progress fan-out.
 *
 * An in-process queue backed by worker_threads is the right size for the MVP:
 * nesting is CPU-bound, so the useful concurrency is "a couple of cores", and
 * there is no benefit to a Redis round trip for that. The queue interface
 * (`enqueue` / `cancel` / `subscribe`) is what a BullMQ swap would have to
 * satisfy, so moving later is contained.
 */
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';

import * as store from '../store.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'worker.js');
const MAX_CONCURRENT = Math.max(1, Math.min(2, os.cpus().length - 1));

/** Live per-job state that is too chatty to persist on every tick. */
const live = new Map();
const queue = [];
let running = 0;

export const events = new EventEmitter();
events.setMaxListeners(0);

function liveState(jobId) {
  if (!live.has(jobId)) {
    live.set(jobId, { progress: null, placements: null, worker: null, cancelFlag: null, subscribers: new Set() });
  }
  return live.get(jobId);
}

export function getLive(jobId) {
  const state = live.get(jobId);
  if (!state) return null;
  return { progress: state.progress, placements: state.placements };
}

function emit(jobId, event) {
  const state = live.get(jobId);
  if (!state) return;
  const data = JSON.stringify(event);
  for (const res of state.subscribers) {
    try {
      res.write(`event: ${event.type}\ndata: ${data}\n\n`);
    } catch {
      state.subscribers.delete(res);
    }
  }
  events.emit(jobId, event);
}

export function subscribe(jobId, res) {
  const state = liveState(jobId);
  state.subscribers.add(res);
  return () => state.subscribers.delete(res);
}

export async function enqueue(job) {
  liveState(job.id);
  queue.push(job.id);
  await store.saveJob({ ...job, status: 'queued' });
  pump();
  return job;
}

export function cancel(jobId) {
  const state = live.get(jobId);
  if (state?.cancelFlag) {
    // Read by the worker between candidate layouts; it returns its best so far.
    Atomics.store(state.cancelFlag, 0, 1);
    return 'stopping';
  }
  const queued = queue.indexOf(jobId);
  if (queued >= 0) {
    queue.splice(queued, 1);
    finish(jobId, { status: 'cancelled', error: null });
    return 'cancelled';
  }
  return 'not-running';
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length) {
    const jobId = queue.shift();
    const job = store.getJob(jobId);
    if (!job || job.status === 'cancelled') continue;
    running++;
    start(job).catch((err) => {
      console.error(`[jobs] ${jobId} failed to start:`, err);
      running--;
      finish(jobId, { status: 'failed', error: err.message });
      pump();
    });
  }
}

async function start(job) {
  const state = liveState(job.id);

  // Hydrate the parsed geometry the worker needs. Kept out of the job record
  // because contour data is orders of magnitude larger than the metadata.
  const designs = [];
  for (const entry of job.designs) {
    const design = store.getDesign(entry.designId);
    const geometry = design ? await store.loadGeometry(entry.designId) : null;
    if (!design || !geometry) {
      throw new Error(`Design "${entry.name || entry.designId}" is no longer available.`);
    }
    designs.push({
      id: entry.designId,
      name: design.name,
      contours: geometry.contours,
      holes: geometry.holes,
      quantity: entry.quantity,
      rotation: entry.rotation,
    });
  }

  const cancelBuffer = new SharedArrayBuffer(4);
  state.cancelFlag = new Int32Array(cancelBuffer);

  const startedAt = new Date().toISOString();
  await store.saveJob({ ...store.getJob(job.id), status: 'running', startedAt });
  emit(job.id, { type: 'status', status: 'running', startedAt });

  const worker = new Worker(WORKER_PATH, {
    workerData: { designs, config: job.config, cancelBuffer },
  });
  state.worker = worker;

  let settled = false;
  const settle = (patch) => {
    if (settled) return;
    settled = true;
    running--;
    state.worker = null;
    state.cancelFlag = null;
    finish(job.id, patch);
    pump();
  };

  worker.on('message', (msg) => {
    if (msg.type === 'progress') {
      const { placements, ...rest } = msg.payload;
      state.progress = rest;
      if (placements) state.placements = placements;
      emit(job.id, { type: 'progress', progress: rest, placements: placements ?? undefined });
      return;
    }
    if (msg.type === 'done') {
      const output = msg.payload;
      if (!output.ok) {
        settle({ status: 'failed', error: output.errors?.[0]?.message || 'Nesting failed.', errors: output.errors });
        return;
      }
      state.placements = output.result.placements;
      settle({
        status: 'completed',
        result: output.result,
        baseline: output.baseline,
        errors: output.errors || [],
      });
      return;
    }
    if (msg.type === 'error') {
      settle({ status: 'failed', error: msg.payload.message });
    }
  });

  worker.on('error', (err) => settle({ status: 'failed', error: err.message }));
  worker.on('exit', (code) => {
    if (!settled) settle({ status: 'failed', error: `Nesting worker exited unexpectedly (code ${code}).` });
  });
}

async function finish(jobId, patch) {
  const job = store.getJob(jobId);
  if (!job) return;
  const finishedAt = new Date().toISOString();
  const state = live.get(jobId);

  const updated = {
    ...job,
    ...patch,
    finishedAt,
    progress: state?.progress ?? job.progress ?? null,
  };
  // A cancelled run still produced a usable layout — keep it.
  if (patch.status === 'cancelled' && !updated.result && state?.placements) {
    updated.result = { ...(job.result || {}), placements: state.placements };
  }
  await store.saveJob(updated);
  emit(jobId, { type: 'status', status: updated.status, error: updated.error ?? null, finishedAt });
  emit(jobId, { type: 'done', job: store.getJob(jobId) });

  // Let SSE clients read the terminal event, then close them out.
  setTimeout(() => {
    const s = live.get(jobId);
    if (!s) return;
    for (const res of s.subscribers) {
      try {
        res.end();
      } catch {
        /* client already gone */
      }
    }
    s.subscribers.clear();
  }, 250).unref?.();
}

export function stats() {
  return { running, queued: queue.length, maxConcurrent: MAX_CONCURRENT };
}
