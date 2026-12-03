// SPDX-License-Identifier: AGPL-3.0-only
// The guest's first visit (PRD S-3, skill suite-onboarding-ux §5): three short tips anchored to
// the real controls. Skippable, keyboard-operable, Esc dismisses, and never shown again for
// that email (stored on the server as guests.coached_at).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';

interface Step {
  target: string;
  text: () => string;
}

const STEPS: Step[] = [
  { target: '.stage', text: () => t('Click anywhere on the design to leave a comment.') },
  {
    target: '.viewer-panel, .comments-toggle',
    text: () => t('Reply to comments here. Your team sees them right away.'),
  },
  { target: '.decision-bar', text: () => t('When you’re ready, choose your decision here.') },
];

export function GuestCoach({ onDone }: { onDone: () => void }) {
  // Targets exist only after the viewer has rendered: look them up after mount, not during it.
  const [steps, setSteps] = useState<Step[] | null>(null);
  useEffect(() => {
    const f = requestAnimationFrame(() =>
      setSteps(STEPS.filter((s) => document.querySelector(s.target))),
    );
    return () => cancelAnimationFrame(f);
  }, []);
  const [i, setI] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const step = steps?.[i];

  useLayoutEffect(() => {
    if (!step) return;
    const el = document.querySelector(step.target) as HTMLElement | null;
    if (!el) return;
    el.classList.add('coach-target');
    const r = el.getBoundingClientRect();
    const w = Math.min(320, window.innerWidth - 24);
    const top = Math.min(
      window.innerHeight - 160,
      Math.max(12, r.top + Math.min(r.height / 2, 80)),
    );
    const left = Math.min(window.innerWidth - w - 12, Math.max(12, r.left + r.width / 2 - w / 2));
    setPos({ top, left });
    card.current?.focus();
    return () => el.classList.remove('coach-target');
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onDone();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);

  useEffect(() => {
    if (steps && !step) onDone();
  }, [steps, step, onDone]);
  if (!steps || !step) return null;
  const last = i === steps.length - 1;
  return (
    <div
      ref={card}
      className="coach"
      role="dialog"
      aria-modal="false"
      aria-labelledby="coach-text"
      tabIndex={-1}
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden' }}
    >
      <p id="coach-text">{step.text()}</p>
      <div className="row">
        <span className="small muted">
          {t('Tip {n} of {total}', { n: i + 1, total: steps.length })}
        </span>
        <span className="grow" />
        <button type="button" className="btn btn-sm" onClick={onDone}>
          {t('Skip')}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => (last ? onDone() : setI(i + 1))}
        >
          {last ? t('Got it') : t('Next')}
        </button>
      </div>
    </div>
  );
}
