import { inches } from '../lib/format.js';

/** Common DTF / vinyl roll widths, so nobody has to remember 22" in mm. */
const ROLL_PRESETS = [
  { label: '13″', mm: 330 },
  { label: '16″', mm: 406 },
  { label: '22″', mm: 559 },
  { label: '24″', mm: 610 },
  { label: '60 cm', mm: 600 },
];

function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-xs font-medium text-ink-600">
        {label}
        {hint && <span className="font-normal text-ink-400">{hint}</span>}
      </span>
      <div className="mt-1">{children}</div>
    </label>
  );
}

function NumberInput({ value, onChange, min, max, step = 1, disabled, suffix }) {
  return (
    <div className="relative">
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
        }}
        className="tnum w-full rounded border border-ink-200 py-1.5 pl-2 pr-9 text-sm text-ink-900 focus:border-ink-400 focus:outline-none disabled:bg-ink-50 disabled:text-ink-400"
      />
      {suffix && (
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-ink-400">
          {suffix}
        </span>
      )}
    </div>
  );
}

export function MaterialPanel({ config, onChange, disabled }) {
  const set = (patch) => onChange({ ...config, ...patch });

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-ink-800">Material</h2>

      <Field label="Roll width" hint={inches(config.rollWidthMm)}>
        <NumberInput
          value={config.rollWidthMm}
          onChange={(rollWidthMm) => set({ rollWidthMm })}
          min={10}
          max={10000}
          disabled={disabled}
          suffix="mm"
        />
        <div className="mt-1.5 flex flex-wrap gap-1">
          {ROLL_PRESETS.map((preset) => (
            <button
              key={preset.mm}
              type="button"
              disabled={disabled}
              onClick={() => set({ rollWidthMm: preset.mm })}
              className={`rounded border px-1.5 py-0.5 text-xs transition ${
                config.rollWidthMm === preset.mm
                  ? 'border-ink-700 bg-ink-800 text-white'
                  : 'border-ink-200 bg-white text-ink-500 hover:border-ink-300 hover:bg-ink-50'
              } disabled:opacity-50`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Spacing" hint="between parts">
          <NumberInput
            value={config.spacingMm}
            onChange={(spacingMm) => set({ spacingMm })}
            min={0}
            max={200}
            step={0.5}
            disabled={disabled}
            suffix="mm"
          />
        </Field>
        <Field label="Edge margin" hint="roll edges">
          <NumberInput
            value={config.edgeMarginMm}
            onChange={(edgeMarginMm) => set({ edgeMarginMm })}
            min={0}
            max={500}
            step={0.5}
            disabled={disabled}
            suffix="mm"
          />
        </Field>
        <Field label="Bleed" hint="grows each part">
          <NumberInput
            value={config.bleedMm}
            onChange={(bleedMm) => set({ bleedMm })}
            min={0}
            max={100}
            step={0.25}
            disabled={disabled}
            suffix="mm"
          />
        </Field>
        <Field label="Rotation step" hint="free mode">
          <NumberInput
            value={config.rotationStepDeg}
            onChange={(rotationStepDeg) => set({ rotationStepDeg })}
            min={1}
            max={180}
            disabled={disabled}
            suffix="°"
          />
        </Field>
      </div>

      <h2 className="pt-1 text-sm font-semibold text-ink-800">Search</h2>

      <Field label="Algorithm">
        <div className="flex overflow-hidden rounded border border-ink-200 text-xs">
          {[
            { value: 'nfp', label: 'True shape (NFP)', hint: 'Interlocks concave parts' },
            { value: 'shelf', label: 'Bounding box', hint: 'Instant, less efficient' },
          ].map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={disabled}
              title={option.hint}
              onClick={() => set({ algorithm: option.value })}
              className={`flex-1 px-2 py-1.5 transition ${
                config.algorithm === option.value
                  ? 'bg-ink-800 text-white'
                  : 'bg-white text-ink-500 hover:bg-ink-50'
              } disabled:opacity-50`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </Field>

      {config.algorithm === 'nfp' && (
        <Field label="Time budget" hint="stop anytime for the best so far">
          <NumberInput
            value={Math.round(config.timeBudgetMs / 1000)}
            onChange={(s) => set({ timeBudgetMs: s * 1000 })}
            min={1}
            max={900}
            disabled={disabled}
            suffix="sec"
          />
        </Field>
      )}
    </section>
  );
}
