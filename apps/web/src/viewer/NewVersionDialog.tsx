// SPDX-License-Identifier: AGPL-3.0-only
// Upload the next version of a proof with a "What changed" note (PRD U-3, §10 "New version"):
// reviewers see the note in their invitation and in the file information.
import { useId, useState, type FormEvent } from 'react';
import { formatBytes } from '../lib/format';
import { t } from '../lib/i18n';
import { useUploads } from '../lib/uploads';
import { Modal } from '../components/ui';

export function NewVersionDialog({
  file,
  proofId,
  proofName,
  onClose,
}: {
  file: File;
  proofId: string;
  proofName: string;
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  const hintId = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    useUploads.getState().add([file], { proofId, note: note.trim() || undefined });
    onClose();
  };
  return (
    <Modal
      title={t('New version of {name}', { name: proofName })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" form="new-version-form" className="btn btn-primary">
            {t('Upload version')}
          </button>
        </>
      }
    >
      <form id="new-version-form" className="stack" onSubmit={submit}>
        <p>
          <strong className="break">{file.name}</strong>{' '}
          <span className="muted small">{formatBytes(file.size)}</span>
        </p>
        <label className="field">
          <span>{t('What changed (optional)')}</span>
          <textarea
            rows={3}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('For example: bigger headline, price fixed')}
            aria-describedby={hintId}
            autoFocus
          />
          <span className="field-hint" id={hintId}>
            {t('Reviewers see this with the new version. Open comments follow it.')}
          </span>
        </label>
      </form>
    </Modal>
  );
}
