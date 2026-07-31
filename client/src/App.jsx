import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from './api.js';
import { useJobStream } from './hooks/useJobStream.js';
import { DesignPanel } from './components/DesignPanel.jsx';
import { MaterialPanel } from './components/MaterialPanel.jsx';
import { ResultPanel } from './components/ResultPanel.jsx';
import { JobHistory } from './components/JobHistory.jsx';
import { NestPreview } from './components/NestPreview.jsx';
import { designColor } from './lib/format.js';

const DEFAULT_CONFIG = {
  rollWidthMm: 559,
  spacingMm: 3,
  bleedMm: 0,
  edgeMarginMm: 5,
  rotationStepDeg: 15,
  algorithm: 'nfp',
  timeBudgetMs: 45000,
};

export default function App() {
  const [designs, setDesigns] = useState([]);
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [jobs, setJobs] = useState([]);
  const [activeJobId, setActiveJobId] = useState(null);
  const [geometries, setGeometries] = useState(new Map());
  const [error, setError] = useState(null);

  const { job, progress, placements } = useJobStream(activeJobId);
  const saveTimers = useRef(new Map());

  const running = job?.status === 'running' || job?.status === 'queued';

  // --- data loading -------------------------------------------------------

  const refreshJobs = useCallback(async () => {
    try {
      const { jobs: list } = await api.listJobs();
      setJobs(list);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [{ designs: list }] = await Promise.all([api.listDesigns()]);
        setDesigns(list);
        await refreshJobs();
      } catch (err) {
        setError(`Could not reach the server: ${err.message}`);
      }
    })();
  }, [refreshJobs]);

  // Refresh history whenever a job reaches a terminal state.
  useEffect(() => {
    if (job && ['completed', 'failed', 'cancelled'].includes(job.status)) refreshJobs();
  }, [job?.status, job?.id, refreshJobs]);

  /**
   * The preview draws the parsed polygons, so fetch geometry for any design we
   * do not have yet. Cached by id — geometry only changes when the DPI does.
   */
  useEffect(() => {
    const needed = designs.filter((d) => !geometries.has(d.id));
    if (!needed.length) return;
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(
        needed.map(async (d) => {
          try {
            const { design } = await api.getDesign(d.id, true);
            return [d.id, { contours: design.contours || [], holes: design.holes || [] }];
          } catch {
            return null;
          }
        }),
      );
      if (cancelled) return;
      setGeometries((prev) => {
        const next = new Map(prev);
        for (const entry of entries) if (entry) next.set(entry[0], entry[1]);
        return next;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [designs, geometries]);

  // --- design mutations ---------------------------------------------------

  const handleDesignChange = useCallback((id, patch) => {
    // Optimistic locally, debounced to the server, so typing stays responsive.
    setDesigns((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));

    const timers = saveTimers.current;
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(async () => {
        try {
          const { design } = await api.updateDesign(id, patch);
          setDesigns((prev) => prev.map((d) => (d.id === id ? design : d)));
          // A DPI change re-parses the geometry, so drop the cached copy.
          if (patch.dpi !== undefined) {
            setGeometries((prev) => {
              const next = new Map(prev);
              next.delete(id);
              return next;
            });
          }
        } catch (err) {
          setError(err.message);
        }
      }, 400),
    );
  }, []);

  const handleDesignDelete = useCallback(async (id) => {
    try {
      await api.deleteDesign(id);
      setDesigns((prev) => prev.filter((d) => d.id !== id));
      setGeometries((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const handleUploaded = useCallback((added) => {
    if (added.length) setDesigns((prev) => [...prev, ...added]);
  }, []);

  // --- job actions --------------------------------------------------------

  const activeDesigns = useMemo(() => designs.filter((d) => d.quantity > 0), [designs]);
  const totalParts = useMemo(() => activeDesigns.reduce((s, d) => s + d.quantity, 0), [activeDesigns]);

  const generate = useCallback(async () => {
    setError(null);
    try {
      const { job: created } = await api.createJob({
        name: `Sheet ${new Date().toLocaleTimeString()}`,
        designs: activeDesigns.map((d) => ({ designId: d.id, quantity: d.quantity, rotation: d.rotation })),
        config,
      });
      setActiveJobId(created.id);
      refreshJobs();
    } catch (err) {
      setError(err.message);
    }
  }, [activeDesigns, config, refreshJobs]);

  const cancel = useCallback(async () => {
    if (!activeJobId) return;
    try {
      await api.cancelJob(activeJobId);
    } catch (err) {
      setError(err.message);
    }
  }, [activeJobId]);

  const deleteJob = useCallback(
    async (id) => {
      try {
        await api.deleteJob(id);
        if (id === activeJobId) setActiveJobId(null);
        refreshJobs();
      } catch (err) {
        setError(err.message);
      }
    },
    [activeJobId, refreshJobs],
  );

  // --- preview data -------------------------------------------------------

  const designOrder = useMemo(() => new Map(designs.map((d, i) => [d.id, i])), [designs]);

  const previewRollWidth = job?.config?.rollWidthMm ?? config.rollWidthMm;
  const previewLength =
    job?.result?.usedLengthMm ??
    progress?.bestUsedLengthMm ??
    (placements?.length ? Math.max(...placements.map((p) => p.keepoutBounds?.maxY ?? 0)) : 0);

  const legend = useMemo(() => {
    if (!placements?.length) return [];
    const counts = new Map();
    for (const p of placements) counts.set(p.designId, (counts.get(p.designId) || 0) + 1);
    return [...counts.entries()].map(([id, count]) => ({
      id,
      count,
      name: designs.find((d) => d.id === id)?.name || id,
      color: designColor(designOrder.get(id) ?? 0),
    }));
  }, [placements, designs, designOrder]);

  return (
    <div className="flex h-full flex-col bg-ink-50">
      <header className="flex shrink-0 items-center justify-between border-b border-ink-200 bg-white px-4 py-2.5">
        <div className="flex items-baseline gap-2">
          <h1 className="text-base font-semibold tracking-tight text-ink-900">film-saving</h1>
          <span className="text-xs text-ink-400">gang-sheet nesting for DTF, vinyl &amp; stickers</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="tnum text-xs text-ink-400">
            {designs.length} design{designs.length === 1 ? '' : 's'} · {totalParts} part
            {totalParts === 1 ? '' : 's'}
          </span>
          <button
            type="button"
            onClick={generate}
            disabled={running || totalParts === 0}
            className="rounded bg-emerald-600 px-3.5 py-1.5 text-sm font-medium text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-ink-300"
            title={totalParts === 0 ? 'Upload a design and set a quantity first' : 'Nest these parts onto the roll'}
          >
            {running ? 'Nesting…' : 'Generate layout'}
          </button>
        </div>
      </header>

      {error && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-800">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="shrink-0 font-medium hover:underline">
            dismiss
          </button>
        </div>
      )}

      <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-4 lg:grid-cols-[320px_minmax(0,1fr)_300px] lg:overflow-hidden">
        <div className="flex min-h-0 flex-col lg:overflow-hidden">
          <DesignPanel
            designs={designs}
            onChange={handleDesignChange}
            onDelete={handleDesignDelete}
            onUploaded={handleUploaded}
            busy={running}
          />
        </div>

        <div className="flex min-h-0 flex-col gap-3 lg:overflow-hidden">
          <div className="min-h-96 flex-1 lg:min-h-0">
            <NestPreview
              rollWidthMm={previewRollWidth}
              usedLengthMm={previewLength}
              placements={placements}
              geometries={geometries}
              designOrder={designOrder}
              isLive={running}
              emptyMessage={
                totalParts === 0
                  ? 'Upload SVG designs and set quantities to get started.'
                  : 'Press “Generate layout” to nest these parts onto the roll.'
              }
            />
          </div>
          {legend.length > 0 && (
            <div className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-ink-500">
              {legend.map((item) => (
                <span key={item.id} className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: item.color }} />
                  {item.name}
                  <span className="tnum text-ink-400">×{item.count}</span>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex min-h-0 flex-col gap-4 lg:overflow-y-auto">
          <ResultPanel
            job={job}
            progress={progress}
            placements={placements}
            onCancel={cancel}
            onRerun={generate}
          />
          <MaterialPanel config={config} onChange={setConfig} disabled={running} />
          <JobHistory jobs={jobs} activeId={activeJobId} onSelect={setActiveJobId} onDelete={deleteJob} />
        </div>
      </main>
    </div>
  );
}
