import { useEffect, useRef, useState } from 'react';

/**
 * Subscribes to a job's SSE stream.
 *
 * The server replays a snapshot on connect, so mounting this mid-run (or after
 * a page reload) still yields the current best layout rather than an empty view.
 */
export function useJobStream(jobId) {
  const [job, setJob] = useState(null);
  const [progress, setProgress] = useState(null);
  const [placements, setPlacements] = useState(null);
  const [connected, setConnected] = useState(false);
  const sourceRef = useRef(null);

  useEffect(() => {
    setJob(null);
    setProgress(null);
    setPlacements(null);
    setConnected(false);
    if (!jobId) return undefined;

    const source = new EventSource(`/api/jobs/${jobId}/events`);
    sourceRef.current = source;

    const parse = (event) => {
      try {
        return JSON.parse(event.data);
      } catch {
        return null;
      }
    };

    source.addEventListener('open', () => setConnected(true));

    source.addEventListener('snapshot', (event) => {
      const data = parse(event);
      if (!data) return;
      setConnected(true);
      setJob(data.job);
      if (data.progress) setProgress(data.progress);
      if (data.placements) setPlacements(data.placements);
    });

    source.addEventListener('progress', (event) => {
      const data = parse(event);
      if (!data) return;
      if (data.progress) setProgress(data.progress);
      // Layouts are throttled server-side; keep the last one we were sent.
      if (data.placements) setPlacements(data.placements);
    });

    source.addEventListener('status', (event) => {
      const data = parse(event);
      if (!data) return;
      setJob((prev) => (prev ? { ...prev, status: data.status, error: data.error ?? prev.error } : prev));
    });

    source.addEventListener('done', (event) => {
      const data = parse(event);
      if (data?.job) {
        setJob(data.job);
        if (data.job.result?.placements) setPlacements(data.job.result.placements);
      }
      source.close();
      setConnected(false);
    });

    source.onerror = () => {
      // EventSource retries on its own; only reflect the disconnect in the UI.
      setConnected(false);
    };

    return () => {
      source.close();
      sourceRef.current = null;
    };
  }, [jobId]);

  return { job, progress, placements, connected, setJob };
}
