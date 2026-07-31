/**
 * Persistence.
 *
 * Deliberately boring for the MVP: uploaded SVGs and generated sheets are files
 * on disk, metadata is one JSON document written atomically. It survives a
 * restart, needs no service to be running, and the read/write surface is small
 * enough (`listDesigns`, `saveDesign`, ...) that swapping in SQLite or Postgres
 * later is a contained change.
 *
 * Parsed geometry is kept in a sidecar file per design rather than inline,
 * because contour data dwarfs everything else in the metadata document.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const DATA_DIR = process.env.FILM_SAVING_DATA_DIR || path.resolve(process.cwd(), 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const GEOM_DIR = path.join(DATA_DIR, 'geometry');
const EXPORT_DIR = path.join(DATA_DIR, 'exports');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const EMPTY_DB = { version: 1, designs: [], jobs: [] };

let db = null;
let writeChain = Promise.resolve();

export const paths = { DATA_DIR, UPLOAD_DIR, GEOM_DIR, EXPORT_DIR, DB_FILE };

export async function init() {
  await Promise.all([
    fs.mkdir(UPLOAD_DIR, { recursive: true }),
    fs.mkdir(GEOM_DIR, { recursive: true }),
    fs.mkdir(EXPORT_DIR, { recursive: true }),
  ]);
  try {
    const raw = await fs.readFile(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    db = { ...EMPTY_DB, ...parsed };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // A corrupt database should not take the app down, but it must be loud
      // and it must not be silently overwritten.
      const backup = `${DB_FILE}.corrupt-${Date.now()}`;
      await fs.rename(DB_FILE, backup).catch(() => {});
      console.error(`[store] could not read ${DB_FILE} (${err.message}); moved it to ${backup} and started fresh.`);
    }
    db = { ...EMPTY_DB };
  }

  // Any job still marked running belongs to a process that no longer exists.
  let recovered = 0;
  for (const job of db.jobs) {
    if (job.status === 'running' || job.status === 'queued') {
      job.status = 'failed';
      job.error = 'The server restarted while this job was running.';
      job.finishedAt = job.finishedAt || new Date().toISOString();
      recovered++;
    }
  }
  if (recovered) await persist();
  return db;
}

function persist() {
  // Serialised writes + write-to-temp-then-rename, so a crash mid-write cannot
  // leave a half-written database behind.
  writeChain = writeChain.then(async () => {
    const tmp = `${DB_FILE}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await fs.rename(tmp, DB_FILE);
  });
  return writeChain;
}

function requireDb() {
  if (!db) throw new Error('store.init() has not been called');
  return db;
}

export const newId = () => randomUUID();

// --- designs --------------------------------------------------------------

export function listDesigns() {
  return requireDb().designs.map((d) => ({ ...d }));
}

export function getDesign(id) {
  const d = requireDb().designs.find((x) => x.id === id);
  return d ? { ...d } : null;
}

export async function saveDesign(design) {
  const store = requireDb();
  const i = store.designs.findIndex((d) => d.id === design.id);
  if (i >= 0) store.designs[i] = design;
  else store.designs.push(design);
  await persist();
  return { ...design };
}

export async function deleteDesign(id) {
  const store = requireDb();
  const i = store.designs.findIndex((d) => d.id === id);
  if (i < 0) return false;
  const [removed] = store.designs.splice(i, 1);
  await persist();
  await Promise.all([
    fs.rm(path.join(UPLOAD_DIR, removed.storedFilename), { force: true }),
    fs.rm(geometryPath(id), { force: true }),
  ]);
  return true;
}

export const uploadPath = (storedFilename) => path.join(UPLOAD_DIR, storedFilename);
export const geometryPath = (designId) => path.join(GEOM_DIR, `${designId}.json`);
export const exportPath = (filename) => path.join(EXPORT_DIR, filename);

export async function saveGeometry(designId, geometry) {
  await fs.writeFile(geometryPath(designId), JSON.stringify(geometry), 'utf8');
}

export async function loadGeometry(designId) {
  try {
    return JSON.parse(await fs.readFile(geometryPath(designId), 'utf8'));
  } catch {
    return null;
  }
}

export async function loadSvgText(design) {
  return fs.readFile(uploadPath(design.storedFilename), 'utf8');
}

// --- jobs -----------------------------------------------------------------

export function listJobs(limit = 50) {
  return requireDb()
    .jobs.slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, limit)
    .map((j) => summarizeJob(j));
}

/** History rows do not need the full placement list. */
function summarizeJob(job) {
  const { result, ...rest } = job;
  return {
    ...rest,
    result: result
      ? {
          algorithm: result.algorithm,
          usedLengthMm: result.usedLengthMm,
          rollWidthMm: result.rollWidthMm,
          utilization: result.utilization,
          partCount: result.partCount,
          partAreaMm2: result.partAreaMm2,
          materialAreaMm2: result.materialAreaMm2,
          generations: result.generations,
          stopReason: result.stopReason,
        }
      : null,
  };
}

export function getJob(id) {
  const j = requireDb().jobs.find((x) => x.id === id);
  return j ? { ...j } : null;
}

export async function saveJob(job) {
  const store = requireDb();
  const i = store.jobs.findIndex((j) => j.id === job.id);
  if (i >= 0) store.jobs[i] = job;
  else store.jobs.push(job);
  await persist();
  return { ...job };
}

export async function deleteJob(id) {
  const store = requireDb();
  const i = store.jobs.findIndex((j) => j.id === id);
  if (i < 0) return false;
  store.jobs.splice(i, 1);
  await persist();
  await Promise.all([
    fs.rm(exportPath(`${id}.svg`), { force: true }),
    fs.rm(exportPath(`${id}.pdf`), { force: true }),
  ]);
  return true;
}
