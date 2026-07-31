import { useRef, useState } from 'react';
import { api } from '../api.js';
import { area, designColor, mm } from '../lib/format.js';

const ROTATION_LABELS = {
  none: 'Fixed',
  flip: '180° flip',
  quarter: '90° steps',
  free: 'Free',
};

function Warnings({ items }) {
  const [open, setOpen] = useState(false);
  if (!items?.length) return null;
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 text-xs font-medium text-amber-700 hover:text-amber-800"
      >
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500" />
        {items.length} note{items.length === 1 ? '' : 's'}
        <span className="text-amber-500">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <ul className="mt-1 space-y-1 rounded border border-amber-200 bg-amber-50 p-2 text-xs leading-relaxed text-amber-900">
          {items.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DesignRow({ design, index, onChange, onDelete, busy }) {
  const [preview, setPreview] = useState('artwork');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const update = (patch) => onChange(design.id, patch);

  return (
    <li className="rounded-lg border border-ink-200 bg-white p-3">
      <div className="flex gap-3">
        <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded border border-ink-100 bg-ink-50">
          <img
            src={preview === 'artwork' ? api.sourceUrl(design.id) : api.outlineUrl(design.id)}
            alt={`${design.name} ${preview}`}
            className="h-full w-full object-contain p-1"
          />
          <button
            type="button"
            onClick={() => setPreview((p) => (p === 'artwork' ? 'outline' : 'artwork'))}
            title="Toggle between the original artwork and the polygons the nester actually uses"
            className="absolute inset-x-0 bottom-0 bg-ink-900/70 py-0.5 text-[10px] font-medium text-white opacity-0 transition hover:opacity-100 focus:opacity-100"
          >
            {preview === 'artwork' ? 'show outline' : 'show artwork'}
          </button>
          <span
            className="absolute left-1 top-1 h-2 w-2 rounded-full ring-1 ring-white"
            style={{ backgroundColor: designColor(index) }}
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <input
              value={design.name}
              onChange={(e) => update({ name: e.target.value })}
              className="w-full min-w-0 truncate rounded border border-transparent bg-transparent px-1 py-0.5 text-sm font-medium text-ink-900 hover:border-ink-200 focus:border-ink-300 focus:bg-white focus:outline-none"
            />
            {confirmDelete ? (
              <span className="flex shrink-0 items-center gap-1 text-xs">
                <button
                  type="button"
                  onClick={() => onDelete(design.id)}
                  className="rounded bg-rose-600 px-1.5 py-0.5 font-medium text-white hover:bg-rose-700"
                >
                  delete
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)} className="text-ink-400 hover:text-ink-600">
                  cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="shrink-0 rounded px-1.5 py-0.5 text-xs text-ink-300 transition hover:bg-rose-50 hover:text-rose-600"
                title="Remove this design"
              >
                ✕
              </button>
            )}
          </div>

          <p className="tnum mt-0.5 text-xs text-ink-400">
            {mm(design.widthMm)} × {mm(design.heightMm)} · {area(design.areaMm2)}
            {design.contourCount > 1 && ` · ${design.contourCount} pieces`}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-ink-500">
              Qty
              <input
                type="number"
                min={0}
                max={10000}
                value={design.quantity}
                disabled={busy}
                onChange={(e) => update({ quantity: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                className="tnum w-16 rounded border border-ink-200 px-1.5 py-1 text-sm text-ink-900 focus:border-ink-400 focus:outline-none disabled:bg-ink-50"
              />
            </label>

            <label className="flex items-center gap-1 text-xs text-ink-500">
              Rotation
              <select
                value={design.rotation}
                disabled={busy}
                onChange={(e) => update({ rotation: e.target.value })}
                className="rounded border border-ink-200 px-1.5 py-1 text-sm text-ink-900 focus:border-ink-400 focus:outline-none disabled:bg-ink-50"
              >
                {Object.entries(ROTATION_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label
              className="flex items-center gap-1 text-xs text-ink-500"
              title={`Scale read from the file: ${design.scaleSource}. Change this if the size above is wrong.`}
            >
              DPI
              <select
                value={design.dpi}
                disabled={busy}
                onChange={(e) => update({ dpi: Number(e.target.value) })}
                className="rounded border border-ink-200 px-1.5 py-1 text-sm text-ink-900 focus:border-ink-400 focus:outline-none disabled:bg-ink-50"
              >
                <option value={96}>96</option>
                <option value={72}>72</option>
</select>
            </label>
          </div>

          <Warnings items={design.warnings} />
        </div>
      </div>
    </li>
  );
}

export function DesignPanel({ designs, onChange, onDelete, onUploaded, busy }) {
  const inputRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [rejected, setRejected] = useState([]);
  const [dpi, setDpi] = useState(96);

  const handleFiles = async (files) => {
    const list = Array.from(files || []);
    if (!list.length) return;
    setUploading(true);
    setRejected([]);
    try {
      const res = await api.uploadDesigns(list, dpi);
      setRejected(res.rejected || []);
      onUploaded(res.designs || []);
    } catch (err) {
      setRejected([{ filename: 'Upload', error: err.message }]);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <section className="flex min-h-0 flex-col">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-ink-800">Designs</h2>
        <label className="flex items-center gap-1 text-xs text-ink-400" title="Assumed pixels-per-inch for files with no physical size">
          new uploads at
          <select
            value={dpi}
            onChange={(e) => setDpi(Number(e.target.value))}
            className="rounded border border-ink-200 bg-white px-1 py-0.5 text-ink-600 focus:outline-none"
          >
            <option value={96}>96 DPI</option>
            <option value={72}>72 DPI</option>
          </select>
        </label>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        className={`cursor-pointer rounded-lg border-2 border-dashed p-4 text-center transition ${
          dragging ? 'border-ink-500 bg-ink-100' : 'border-ink-200 bg-white hover:border-ink-300 hover:bg-ink-50'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".svg,image/svg+xml"
          multiple
          hidden
          onChange={(e) => handleFiles(e.target.files)}
        />
        <p className="text-sm font-medium text-ink-700">{uploading ? 'Parsing…' : 'Drop SVG files here'}</p>
        <p className="mt-0.5 text-xs text-ink-400">or click to browse · convert text to outlines first</p>
      </div>

      {rejected.length > 0 && (
        <ul className="mt-2 space-y-1 rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-800">
          {rejected.map((r, i) => (
            <li key={i}>
              <span className="font-medium">{r.filename}</span> — {r.error}
            </li>
          ))}
        </ul>
      )}

      <ul className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {designs.map((design, index) => (
          <DesignRow
            key={design.id}
            design={design}
            index={index}
            onChange={onChange}
            onDelete={onDelete}
            busy={busy}
          />
        ))}
        {designs.length === 0 && !uploading && (
          <li className="py-6 text-center text-xs text-ink-400">No designs yet.</li>
        )}
      </ul>
    </section>
  );
}
