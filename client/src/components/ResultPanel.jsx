import { useState } from 'react';
import { api, downloadExport } from '../api.js';
import { area, duration, length, percent } from '../lib/format.js';

function Stat({ label, value, hint, tone = 'default' }) {
  const tones = {
    default: 'text-ink-900',
    good: 'text-emerald-700',
    muted: 'text-ink-400',
  };
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-ink-400">{label}</p>
      <p className={`tnum text-lg font-semibold leading-tight ${tones[tone]}`}>{value}</p>
      {hint && <p className="text-[11px] text-ink-400">{hint}</p>}
    </div>
  );
}

function UtilizationBar({ value }) {
  const pct = Math.max(0, Math.min(1, value || 0));
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100">
      <div
        className="h-full rounded-full bg-emerald-500 transition-all duration-500"
        style={{ width: `${pct * 100}%` }}
      />
    </div>
  );
}

export function ResultPanel({ job, progress, placements, onCancel, onRerun }) {
  const [exporting, setExporting] = useState(null);
  const [exportNote, setExportNote] = useState(null);
  const [exportError, setExportError] = useState(null);

  if (!job) {
    return (
      <section className="rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-400">
        No layout yet. Set your quantities and material, then generate one.
      </section>
    );
  }

  const running = job.status === 'running' || job.status === 'queued';
  const result = job.result;
  const baseline = job.baseline;
  const live = progress;

  const usedLengthMm = result?.usedLengthMm ?? live?.bestUsedLengthMm;
  const utilization = result?.utilization ?? live?.utilization;
  const saving =
    baseline?.usedLengthMm && result?.usedLengthMm
      ? 1 - result.usedLengthMm / baseline.usedLengthMm
      : null;

  const runExport = async (format) => {
    setExporting(format);
    setExportError(null);
    setExportNote(null);
    try {
      const filename = `${(job.name || 'gang-sheet').replace(/[^a-z0-9._-]+/gi, '-')}.${format}`;
      const { warnings, mode } = await downloadExport(api.exportUrl(job.id, format), filename);
      const notes = [...warnings];
      if (mode === 'outline') notes.unshift('PDF fell back to outline rendering.');
      if (notes.length) setExportNote(notes.join(' '));
    } catch (err) {
      setExportError(err.message);
    } finally {
      setExporting(null);
    }
  };

  return (
    <section className="space-y-3 rounded-lg border border-ink-200 bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-ink-800">{job.name}</h2>
          <p className="text-xs text-ink-400">
            {job.status === 'running' && `Generation ${live?.generation ?? 0} · ${duration(live?.elapsedMs)}`}
            {job.status === 'queued' && 'Waiting for a free worker…'}
            {job.status === 'completed' &&
              `${result?.algorithm === 'shelf' ? 'Bounding box' : 'True shape'} · ${
                result?.generations ?? 0
              } generations · ${result?.stopReason ?? ''}`}
            {job.status === 'cancelled' && 'Stopped early — showing the best layout found.'}
            {job.status === 'failed' && 'Failed'}
          </p>
        </div>
        {running ? (
          <button
            type="button"
            onClick={onCancel}
            className="shrink-0 rounded border border-ink-300 bg-white px-2.5 py-1 text-xs font-medium text-ink-700 transition hover:bg-ink-50"
          >
            Stop & keep best
          </button>
        ) : (
          <button
            type="button"
            onClick={onRerun}
            className="shrink-0 rounded border border-ink-300 bg-white px-2.5 py-1 text-xs font-medium text-ink-700 transition hover:bg-ink-50"
          >
            Run again
          </button>
        )}
      </div>

      {job.status === 'failed' && (
        <p className="rounded border border-rose-200 bg-rose-50 p-2 text-xs leading-relaxed text-rose-800">
          {job.error}
        </p>
      )}

      {(usedLengthMm != null || running) && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Film used" value={length(usedLengthMm)} hint={`${job.config.rollWidthMm} mm wide`} />
            <Stat label="Utilisation" value={percent(utilization)} tone="good" hint="artwork ÷ material" />
            <Stat label="Parts" value={placements?.length ?? job.partCount ?? '—'} hint={`of ${job.partCount}`} />
            <Stat
              label="vs. bounding box"
              value={saving != null ? percent(saving) : '—'}
              tone={saving > 0 ? 'good' : 'muted'}
              hint={baseline ? `was ${length(baseline.usedLengthMm)}` : 'baseline pending'}
            />
          </div>

          <div className="space-y-1">
            <UtilizationBar value={utilization} />
            {result && (
              <p className="tnum text-[11px] text-ink-400">
                {area(result.partAreaMm2)} of artwork on {area(result.materialAreaMm2)} of film
                {saving > 0 && baseline
                  ? ` · saved ${length(baseline.usedLengthMm - result.usedLengthMm)}`
                  : ''}
              </p>
            )}
          </div>
        </>
      )}

      {job.errors?.length > 0 && (
        <ul className="space-y-1 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
          {job.errors.map((e, i) => (
            <li key={i}>{e.message}</li>
          ))}
        </ul>
      )}

      {placements?.length > 0 && (
        <div className="space-y-2 border-t border-ink-100 pt-3">
          <div className="flex flex-wrap gap-2">
            {['svg', 'pdf'].map((format) => (
              <button
                key={format}
                type="button"
                disabled={exporting !== null}
                onClick={() => runExport(format)}
                className="rounded bg-ink-800 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-ink-900 disabled:opacity-50"
              >
                {exporting === format ? 'Preparing…' : `Download ${format.toUpperCase()}`}
              </button>
            ))}
            {running && <span className="self-center text-xs text-ink-400">exports the best layout so far</span>}
          </div>
          {exportNote && (
            <p className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">{exportNote}</p>
          )}
          {exportError && (
            <p className="rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-800">{exportError}</p>
          )}
        </div>
      )}
    </section>
  );
}
