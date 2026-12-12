import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import { Icon } from './Icons';
import { clamp } from '../engine/math';

// ---------------------------------------------------------------------------
// Numeric field
// ---------------------------------------------------------------------------

interface NumberFieldProps {
  label?: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  suffix?: string;
  disabled?: boolean;
  id?: string;
  dataProp?: string;
  axis?: 'x' | 'y' | 'z';
  title?: string;
  slider?: boolean;
}

/** Drag-to-scrub numeric input with keyboard support and label association. */
export function NumberField({
  label, value, onChange, min = -Infinity, max = Infinity, step = 0.1,
  precision = 3, suffix, disabled, id, dataProp, axis, title, slider,
}: NumberFieldProps) {
  const [text, setText] = useState(formatNumber(value, precision));
  const [editing, setEditing] = useState(false);
  const inputId = id ?? (label ? `nf-${label.replace(/\s+/g, '-').toLowerCase()}` : undefined);

  useEffect(() => {
    if (!editing) setText(formatNumber(value, precision));
  }, [value, precision, editing]);

  const commit = (raw: string) => {
    const parsed = Number.parseFloat(raw);
    if (Number.isNaN(parsed)) {
      setText(formatNumber(value, precision));
      return;
    }
    const next = clamp(parsed, min, max);
    onChange(roundTo(next, precision));
    setText(formatNumber(next, precision));
  };

  const onScrub = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (disabled) return;
    e.preventDefault();
    const startX = e.clientX;
    const startValue = value;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const delta = (ev.clientX - startX) * step * (ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1);
      onChange(roundTo(clamp(startValue + delta, min, max), precision));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const input = (
    <div className={`vec3-cell ${axis ?? ''}`} style={{ width: '100%' }}>
      {axis && <span>{axis}</span>}
      <input
        id={inputId}
        className="input num"
        type="number"
        inputMode="decimal"
        value={text}
        step={step}
        min={Number.isFinite(min) ? min : undefined}
        max={Number.isFinite(max) ? max : undefined}
        disabled={disabled}
        data-prop={dataProp}
        title={title ?? label}
        aria-label={label ?? title}
        onFocus={() => setEditing(true)}
        onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
        onBlur={(e) => {
          setEditing(false);
          commit(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit((e.target as HTMLInputElement).value);
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === 'Escape') {
            setText(formatNumber(value, precision));
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            const next = clamp(value + step * (e.shiftKey ? 10 : 1), min, max);
            onChange(roundTo(next, precision));
            setText(formatNumber(next, precision));
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            const next = clamp(value - step * (e.shiftKey ? 10 : 1), min, max);
            onChange(roundTo(next, precision));
            setText(formatNumber(next, precision));
          }
        }}
      />
      {suffix && <span style={{ position: 'absolute', right: 5, fontSize: 9, color: 'var(--text-4)' }}>{suffix}</span>}
    </div>
  );
  void onScrub;
  if (!label) return input;
  return (
    <div className="prop-row">
      <span className="prop-label" title={label} onPointerDown={onScrub} style={{ cursor: 'ew-resize' }}>{label}</span>
      <div className="row gap-4 grow" style={{ minWidth: 0 }}>
        {slider && Number.isFinite(min) && Number.isFinite(max) && (
          <input
            className="range"
            type="range"
            aria-label={`${label} slider`}
            min={min}
            max={max}
            step={step}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(roundTo(clamp(Number(e.target.value), min, max), precision))}
          />
        )}
        <div style={{ width: slider ? 62 : '100%', flex: slider ? 'none' : '1 1 auto', minWidth: 0 }}>{input}</div>
      </div>
    </div>
  );
}

function formatNumber(v: number, precision: number) {
  if (!Number.isFinite(v)) return '0';
  const rounded = roundTo(v, Math.min(precision, 4));
  return String(rounded);
}
function roundTo(v: number, p: number) {
  const f = 10 ** p;
  return Math.round(v * f) / f;
}

// ---------------------------------------------------------------------------
// Slider field
// ---------------------------------------------------------------------------

export function SliderField({
  label, value, onChange, min = 0, max = 1, step = 0.01, format, disabled, id,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  format?: (v: number) => string;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <div className="col gap-2">
      <div className="row-between">
        <label className="prop-label" htmlFor={id ?? `sl-${label.replace(/\s+/g, '-')}`}>{label}</label>
        <span className="mono dim">{format ? format(value) : value.toFixed(2)}</span>
      </div>
      <input
        id={id ?? `sl-${label.replace(/\s+/g, '-')}`}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(Number.parseFloat(e.target.value))}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toggle / checkbox
// ---------------------------------------------------------------------------

export function Toggle({
  label, checked, onChange, disabled, id,
}: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; id?: string }) {
  return (
    <label className="prop-row" htmlFor={id} style={{ cursor: disabled ? 'default' : 'pointer' }}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        aria-checked={checked}
        style={{ display: 'none' }}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={`switch ${checked ? 'on' : ''}`} aria-hidden>
        <span className="knob" />
      </span>
      <span className="grow" style={{ fontSize: 11, color: 'var(--text-2)' }}>{label}</span>
    </label>
  );
}

export function Checkbox({
  label, checked, onChange, disabled, id,
}: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; id?: string }) {
  return (
    <label className="checkbox" htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Select
// ---------------------------------------------------------------------------

export function SelectField<T extends string>({
  label, value, options, onChange, id, disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  id?: string;
  disabled?: boolean;
}) {
  return (
    <div className="prop-row">
      <label className="prop-label" htmlFor={id ?? `sel-${label.replace(/\s+/g, '-')}`}>{label}</label>
      <select
        id={id ?? `sel-${label.replace(/\s+/g, '-')}`}
        className="select"
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Color field
// ---------------------------------------------------------------------------

export function ColorField({
  label, value, onChange, dataProp,
}: {
  label: string;
  value: [number, number, number];
  onChange: (v: [number, number, number]) => void;
  /** Stable hook for agents: exposed on the hex text input. */
  dataProp?: string;
}) {
  const hex = rgbToHex(value);
  return (
    <div className="prop-row">
      {label ? <span className="prop-label">{label}</span> : null}
      <div className="row gap-4">
        <input
          type="color"
          value={hex}
          aria-label={`${label} colour`}
          onChange={(e) => onChange(hexToRgb(e.target.value))}
          style={{ width: 34 }}
        />
        <input
          className="input mono"
          value={hex.toUpperCase()}
          aria-label={`${label} hex`}
          data-prop={dataProp}
          onChange={(e) => {
            const v = e.target.value.trim();
            if (/^#[0-9a-f]{6}$/i.test(v)) onChange(hexToRgb(v));
          }}
        />
      </div>
    </div>
  );
}

function rgbToHex(c: [number, number, number]) {
  const f = (v: number) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0');
  return `#${f(c[0])}${f(c[1])}${f(c[2])}`;
}
function hexToRgb(hex: string): [number, number, number] {
  const v = hex.replace('#', '');
  return [parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255];
}

// ---------------------------------------------------------------------------
// Section (collapsible)
// ---------------------------------------------------------------------------

export function Section({
  title, children, defaultOpen = true, actions, right, id,
}: { title: string; children: ReactNode; defaultOpen?: boolean; actions?: ReactNode; right?: ReactNode; id?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="section" id={id}>
      <div
        className="section-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((o) => !o);
          }
        }}
      >
        <span className="row gap-4" style={{ fontSize: 'inherit', fontWeight: 'inherit', letterSpacing: 'inherit', color: 'inherit' }}>
          <Icon.ChevronRight size={12} style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }} />
          {title}
        </span>
        {(right ?? actions) && <span onClick={(e) => e.stopPropagation()}>{right ?? actions}</span>}
      </div>
      {open && <div className="section-body">{children}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function Modal({
  title, children, footer, onClose, size = 'md', labelledBy,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg';
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className={`modal ${size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy ?? 'modal-title'}
        ref={ref}
        tabIndex={-1}
      >
        <div className="modal-head">
          <div className="modal-title" id={labelledBy ?? 'modal-title'}>{title}</div>
          <button className="icon-btn" onClick={onClose} aria-label="Close dialog"><Icon.Close size={14} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export function EmptyState({ icon, title, hint, action }: { icon?: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      {icon && <div style={{ opacity: 0.4 }}>{icon}</div>}
      <div style={{ color: 'var(--text-3)', fontWeight: 600 }}>{title}</div>
      {hint && <div style={{ maxWidth: '34ch' }}>{hint}</div>}
      {action}
    </div>
  );
}

export function Segmented<T extends string>({
  value, options, onChange, label,
}: { value: T; options: { value: T; label: string; title?: string }[]; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="row gap-2" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          className={`btn xs ${value === o.value ? 'active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Triangular drag handle used by the dockable panel splitters. */
export function Splitter({
  orientation, onDrag,
}: { orientation: 'vertical' | 'horizontal'; onDrag: (delta: number, final: boolean) => void }) {
  const [dragging, setDragging] = useState(false);
  const last = useRef(0);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const pos = orientation === 'vertical' ? e.clientX : e.clientY;
      onDrag(pos - last.current, false);
      last.current = pos;
    };
    const up = () => {
      setDragging(false);
      onDrag(0, true);
      document.body.style.cursor = '';
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    document.body.style.cursor = orientation === 'vertical' ? 'col-resize' : 'row-resize';
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [dragging, orientation, onDrag]);

  return (
    <div
      className={`splitter ${orientation} ${dragging ? 'dragging' : ''}`}
      role="separator"
      aria-orientation={orientation === 'vertical' ? 'vertical' : 'horizontal'}
      tabIndex={0}
      onPointerDown={(e) => {
        last.current = orientation === 'vertical' ? e.clientX : e.clientY;
        setDragging(true);
        e.preventDefault();
      }}
      onKeyDown={(e) => {
        const step = 16;
        if (orientation === 'vertical') {
          if (e.key === 'ArrowLeft') onDrag(-step, true);
          if (e.key === 'ArrowRight') onDrag(step, true);
        } else {
          if (e.key === 'ArrowUp') onDrag(step, true);
          if (e.key === 'ArrowDown') onDrag(-step, true);
        }
      }}
    />
  );
}

export function Sparkline({
  values, height = 42, color = 'var(--accent)', max,
}: { values: number[]; height?: number; color?: string; max?: number }) {
  if (values.length < 2) return <div style={{ height }} />;
  const hi = max ?? Math.max(...values, 1);
  // Downsamples to ~120 points: the profiler can accumulate thousands of
  // samples and a huge `points` string would thrash SVG layout every frame.
  const stride = Math.max(1, Math.ceil(values.length / 120));
  const sampled = values.filter((_, i) => i % stride === 0 || i === values.length - 1);
  const step = 100 / (sampled.length - 1);
  const points = sampled.map((v, i) => `${(i * step).toFixed(2)},${(100 - Math.min(1, v / hi) * 100).toFixed(2)}`).join(' ');
  const area = `0,100 ${points} 100,100`;
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ width: '100%', height, display: 'block' }} aria-hidden="true">
      <polygon points={area} fill={color} opacity={0.13} />
      <polyline points={points} fill="none" stroke={color} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Vector field (x / y / z)
// ---------------------------------------------------------------------------

/**
 * Three linked numeric inputs with per-axis `data-prop` attributes
 * (`<base>.x`, `<base>.y`, `<base>.z`). This is the contract browser agents use
 * to set transforms without knowing the DOM order of the fields.
 */
export function VectorField({
  label,
  value,
  onChange,
  dataProp,
  step = 0.1,
  min = -Infinity,
  max = Infinity,
  precision = 3,
}: {
  label?: string;
  value: [number, number, number];
  onChange: (v: [number, number, number]) => void;
  dataProp?: string;
  step?: number;
  min?: number;
  max?: number;
  precision?: number;
}) {
  const axes = ['x', 'y', 'z'] as const;
  const text = (
    <div className="vec3">
      {axes.map((axis, i) => (
        <div className={`vec3-cell ${axis}`} key={axis}>
          <span>{axis}</span>
          <input
            className="input num"
            type="number"
            inputMode="decimal"
            step={step}
            aria-label={label ? `${label} ${axis}` : `Vector ${axis}`}
            data-prop={dataProp ? `${dataProp}.${axis}` : undefined}
            value={Number.isFinite(value[i]) ? Number(value[i].toFixed(precision)) : 0}
            onChange={(e) => {
              const parsed = Number.parseFloat(e.target.value);
              const next: [number, number, number] = [value[0], value[1], value[2]];
              next[i] = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : 0;
              onChange(next);
            }}
          />
        </div>
      ))}
    </div>
  );
  if (!label) return text;
  return (
    <div className="prop-row">
      <span className="prop-label">{label}</span>
      {text}
    </div>
  );
}
