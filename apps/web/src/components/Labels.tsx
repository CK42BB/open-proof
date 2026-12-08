// SPDX-License-Identifier: AGPL-3.0-only
// Label chips and the label color picker. A chip is always a colored dot plus the label's name,
// never color alone (brand §3); each color swatch has a name for screen readers.
import { useId } from 'react';
import type { Label } from '@opensuite/proof-shared';
import { t } from '../lib/i18n';
import { colorName, LABEL_COLORS } from '../lib/labels';
import './labels.css';

export function LabelDot({ color }: { color: number }) {
  return <span className={`label-dot c-${color}`} aria-hidden="true" />;
}

export function LabelChip({ label }: { label: Label }) {
  return (
    <span className="label-chip">
      <LabelDot color={label.color} />
      <span className="truncate">{label.name}</span>
    </span>
  );
}

/** A proof's labels as a list (screen readers hear "Labels, list, 2 items"). */
export function LabelChips({ labels }: { labels: readonly Label[] }) {
  if (!labels.length) return null;
  return (
    <ul className="label-chips" aria-label={t('Labels')}>
      {labels.map((l) => (
        <li key={l.id}>
          <LabelChip label={l} />
        </li>
      ))}
    </ul>
  );
}

/** Seven named swatches as a radio group. */
export function ColorPicker({
  value,
  onChange,
  legend,
}: {
  value: number;
  onChange: (c: number) => void;
  legend: string;
}) {
  const name = useId();
  return (
    <fieldset className="color-picker">
      <legend>{legend}</legend>
      <div className="row wrap">
        {LABEL_COLORS.map((c) => (
          <label key={c} className="swatch" title={colorName(c)}>
            <input
              type="radio"
              name={name}
              value={c}
              checked={value === c}
              onChange={() => onChange(c)}
            />
            <span className={`label-dot c-${c}`} aria-hidden="true" />
            <span className="sr-only">{colorName(c)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
