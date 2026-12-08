// SPDX-License-Identifier: AGPL-3.0-only
// A proof's labels in the info panel (PRD O-4): chips for everyone, and a checkbox list for
// people who can edit the project's content. Each change saves at once.
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { canLabelProof, isAdmin, type Proof } from '@opensuite/proof-shared';
import { errorMessage, request } from '../lib/api';
import { t } from '../lib/i18n';
import { useLabels } from '../lib/labels';
import { useProjects } from '../lib/projects';
import { useReview } from '../lib/review';
import { useStore } from '../lib/store';
import { LabelChips, LabelDot } from '../components/Labels';
import { Alert } from '../components/ui';

export function ProofLabels() {
  const proof = useReview((s) => s.proof);
  const me = useStore((s) => s.me);
  const project = useProjects((s) => (proof ? s.details[proof.projectId]?.project : undefined));
  const labels = useLabels((s) => s.items);
  const [editing, setEditing] = useState(false);
  // Optimistic: the boxes show what was asked for until the server answers (latest wins).
  const [pending, setPending] = useState<Set<string> | null>(null);
  const seq = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();

  const canEdit =
    !!me &&
    !!proof &&
    !!project &&
    canLabelProof(me, { memberRole: project.myRole, archived: project.status === 'archived' });

  useEffect(() => {
    if (canEdit && editing)
      void useLabels
        .getState()
        .load()
        .catch((e) => setError(errorMessage(e)));
  }, [canEdit, editing]);

  if (!proof || !me) return null;

  const chosen = pending ?? new Set(proof.labels.map((l) => l.id));
  const toggle = async (id: string, on: boolean) => {
    const ids = new Set(chosen);
    if (on) ids.add(id);
    else ids.delete(id);
    const n = ++seq.current;
    setPending(ids);
    setError(null);
    try {
      const p = await request<Proof>('PUT', `/proofs/${proof.id}/labels`, {
        labelIds: [...ids],
      });
      if (n !== seq.current) return;
      useReview.getState().setProof(p);
      useProjects.getState().upsertProof(p);
      setPending(null);
    } catch (err) {
      if (n !== seq.current) return;
      setPending(null);
      setError(errorMessage(err));
    }
  };

  return (
    <div className="stack-tight">
      <h3>{t('Labels')}</h3>
      {proof.labels.length ? (
        <LabelChips labels={proof.labels} />
      ) : (
        <p className="small muted">{t('No labels yet.')}</p>
      )}
      {canEdit && (
        <button
          type="button"
          className="btn btn-sm"
          aria-expanded={editing}
          aria-controls={listId}
          onClick={() => setEditing(!editing)}
        >
          {editing ? t('Done') : t('Change labels')}
        </button>
      )}
      {canEdit && editing && (
        <div id={listId}>
          {error && <Alert kind="error">{error}</Alert>}
          {!labels ? null : labels.length === 0 ? (
            <p className="small muted">
              {isAdmin(me) ? (
                <>
                  {t('Your organization has no labels yet.')}{' '}
                  <Link to="/admin/labels">{t('Add labels in Administration')}</Link>
                </>
              ) : (
                t('Your organization has no labels yet. Ask an administrator to add some.')
              )}
            </p>
          ) : (
            <fieldset className="color-picker" aria-busy={!!pending}>
              <legend className="sr-only">{t('Labels for {name}', { name: proof.name })}</legend>
              <ul className="label-options">
                {labels.map((l) => (
                  <li key={l.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={chosen.has(l.id)}
                        onChange={(e) => void toggle(l.id, e.target.checked)}
                      />
                      <LabelDot color={l.color} />
                      {l.name}
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
        </div>
      )}
    </div>
  );
}
