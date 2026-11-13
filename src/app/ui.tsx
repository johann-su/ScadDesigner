// Small shared controls.

import type { ReactNode } from "react";

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  disabledValues = [],
}: {
  label: string;
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange(v: T): void;
  disabled?: boolean;
  disabledValues?: T[];
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label} data-disabled={disabled || undefined}>
      <span className="segmented-label">{label}</span>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? "is-on" : undefined}
          title={o.title}
          disabled={disabled || disabledValues.includes(o.value)}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel-section">
      <header className="panel-section-head">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function mm(v: number, digits = 2): string {
  return `${v.toFixed(digits)} mm`;
}
