import { length, percent, timestamp } from '../lib/format.js';

const STATUS_STYLES = {
  completed: 'bg-emerald-100 text-emerald-800',
  running: 'bg-sky-100 text-sky-800',
  queued: 'bg-ink-100 text-ink-600',
  cancelled: 'bg-amber-100 text-amber-800',
  failed: 'bg-rose-100 text-rose-800',
};

export function JobHistory({ jobs, activeId, onSelect, onDelete }) {
  if (!jobs.length) return null;

  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-ink-800">History</h2>
      <ul className="space-y-1">
        {jobs.map((job) => (
          <li key={job.id}>
            <div
              className={`group flex items-center gap-2 rounded border px-2 py-1.5 transition ${
                job.id === activeId
                  ? 'border-ink-400 bg-ink-50'
                  : 'border-ink-200 bg-white hover:border-ink-300 hover:bg-ink-50'
              }`}
            >
              <button type="button" onClick={() => onSelect(job.id)} className="min-w-0 flex-1 text-left">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-medium text-ink-800">{job.name}</span>
                  <span
                    className={`shrink-0 rounded px-1 py-px text-[10px] font-medium ${
                      STATUS_STYLES[job.status] || STATUS_STYLES.queued
                    }`}
                  >
                    {job.status}
                  </span>
                </span>
                <span className="tnum mt-0.5 block text-[11px] text-ink-400">
                  {timestamp(job.createdAt)} · {job.partCount} parts
                  {job.result ? ` · ${length(job.result.usedLengthMm)} · ${percent(job.result.utilization)}` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(job.id)}
                title="Delete this job"
                className="shrink-0 rounded px-1 text-xs text-ink-300 opacity-0 transition group-hover:opacity-100 hover:bg-rose-50 hover:text-rose-600"
              >
                ✕
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
