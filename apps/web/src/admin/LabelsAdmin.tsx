// SPDX-License-Identifier: AGPL-3.0-only
// Administration › Labels (PRD O-4): create, rename, recolor and delete the organization's proof
// labels. Colors come from the annotation palette; every swatch has a name.
import { useEffect, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import type { Label } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useLabels } from '../lib/labels';
import { toast, toastError } from '../lib/store';
import { Alert, ConfirmDialog, Field, Spinner } from '../components/ui';
import { ColorPicker, LabelChip } from '../components/Labels';
import { LoadError } from './common';

export function LabelsAdmin() {
  const labels = useLabels((s) => s.items);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState(1);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Label | null>(null);

  const load = () => {
    setError(null);
    useLabels
      .getState()
      .load(true)
      .catch((e) => setError(errorMessage(e)));
  };
  useEffect(load, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    try {
      const l = await api.post<Label>('/labels', { name: name.trim(), color });
      useLabels.getState().upsert(l);
      toast(t('Added the label {name}', { name: l.name }));
      setName('');
    } catch (err) {
      setCreateError(errorMessage(err));
    }
  };

  const remove = async (l: Label) => {
    setDeleting(null);
    try {
      await api.del(`/labels/${l.id}`);
      useLabels.getState().remove(l.id);
      toast(t('Deleted the label {name}', { name: l.name }));
      document.getElementById('labels-list')?.focus();
    } catch (err) {
      toastError(err);
    }
  };

  if (error) return <LoadError message={error} retry={load} />;
  if (!labels) return <Spinner label={t('Loading labels…')} />;
  return (
    <div className="stack">
      <section className="card" aria-labelledby="labels-new">
        <h2 id="labels-new">{t('Add a label')}</h2>
        <p className="muted">
          {t(
            'Labels sort proofs across projects: “Print”, “Social”, “Needs legal”. People who can upload to a project can label its proofs, and anyone can filter by them.',
          )}
        </p>
        <form className="stack narrow" onSubmit={create}>
          {createError && <Alert kind="error">{createError}</Alert>}
          <Field
            label={t('Name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            required
          />
          <ColorPicker legend={t('Color')} value={color} onChange={setColor} />
          <div>
            <button className="btn btn-primary" disabled={!name.trim()}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Add label')}
            </button>
          </div>
        </form>
      </section>

      <section className="card" aria-labelledby="labels-list">
        <h2 id="labels-list" tabIndex={-1}>
          {t('Labels')}
        </h2>
        {labels.length === 0 ? (
          <p className="muted">{t('No labels yet. Add the first one above.')}</p>
        ) : (
          <ul className="list">
            {labels.map((l) =>
              editing === l.id ? (
                <li key={l.id} className="list-row">
                  <EditLabel
                    label={l}
                    onDone={() => {
                      setEditing(null);
                      // Focus goes back to the row's Edit button.
                      requestAnimationFrame(() =>
                        document.getElementById(`label-edit-${l.id}`)?.focus(),
                      );
                    }}
                  />
                </li>
              ) : (
                <li key={l.id} className="list-row">
                  <div className="grow">
                    <LabelChip label={l} />
                  </div>
                  <button
                    type="button"
                    id={`label-edit-${l.id}`}
                    className="btn btn-sm"
                    aria-label={t('Edit {name}', { name: l.name })}
                    onClick={() => setEditing(l.id)}
                  >
                    {t('Edit')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-text"
                    aria-label={t('Delete {name}', { name: l.name })}
                    onClick={() => setDeleting(l)}
                  >
                    {t('Delete')}
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
      </section>

      {deleting && (
        <ConfirmDialog
          title={t('Delete the label {name}?', { name: deleting.name })}
          confirmLabel={t('Delete label')}
          onCancel={() => setDeleting(null)}
          onConfirm={() => void remove(deleting)}
        >
          {t(
            'It’s removed from every proof that has it. The proofs themselves stay. This can’t be undone.',
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

function EditLabel({ label, onDone }: { label: Label; onDone: () => void }) {
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState(label.color);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const l = await api.patch<Label>(`/labels/${label.id}`, { name: name.trim(), color });
      useLabels.getState().upsert(l);
      toast(t('Label saved'));
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <form
      className="stack grow"
      onSubmit={save}
      aria-label={t('Edit {name}', { name: label.name })}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onDone();
        }
      }}
    >
      {error && <Alert kind="error">{error}</Alert>}
      <Field
        label={t('Name')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={40}
        required
        autoFocus
      />
      <ColorPicker legend={t('Color')} value={color} onChange={setColor} />
      <div className="row">
        <button className="btn btn-sm" disabled={!name.trim()}>
          {t('Save')}
        </button>
        <button type="button" className="btn btn-sm" onClick={onDone}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}
