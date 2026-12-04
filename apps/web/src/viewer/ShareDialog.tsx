// SPDX-License-Identifier: AGPL-3.0-only
// Share links for a proof or a folder (PRD S-2): what visitors may do, an optional password
// and expiry, copy, revoke (immediate), and how often each link was opened.
import { useEffect, useState } from 'react';
import { Copy, Link2, Lock } from 'lucide-react';
import type { ShareLink } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { plural, t } from '../lib/i18n';
import { toast, toastError } from '../lib/store';
import { Alert, ConfirmDialog, Modal, Spinner, Switch } from '../components/ui';

export function ShareDialog({
  proofId,
  folderId,
  onClose,
}: {
  proofId?: string;
  folderId?: string;
  onClose: () => void;
}) {
  const target = proofId
    ? { targetType: 'proof' as const, targetId: proofId }
    : { targetType: 'folder' as const, targetId: folderId! };
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState('');
  const [canComment, setCanComment] = useState(true);
  const [canDecide, setCanDecide] = useState(false);
  const [canDownload, setCanDownload] = useState(false);
  const [password, setPassword] = useState('');
  const [expires, setExpires] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState<ShareLink | null>(null);

  const load = () =>
    api
      .get<{ items: ShareLink[] }>(
        `/share-links?targetType=${target.targetType}&targetId=${target.targetId}`,
      )
      .then((r) => setLinks(r.items))
      .catch((err) => setLoadError(errorMessage(err)));
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = (url: string) =>
    void navigator.clipboard
      ?.writeText(url)
      .then(() => toast(t('Link copied')))
      .catch(() => {});

  const create = async () => {
    setError(null);
    try {
      const link = await api.post<ShareLink>('/share-links', {
        ...target,
        label,
        canComment,
        canDecide,
        canDownload,
        ...(password ? { password } : {}),
        expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
      });
      setLinks([link, ...(links ?? [])]);
      if (link.url) copy(link.url);
      setCreating(false);
      setLabel('');
      setPassword('');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const revoke = async (l: ShareLink) => {
    try {
      const r = await api.patch<ShareLink>(`/share-links/${l.id}`, { revoked: true });
      setLinks((links ?? []).map((x) => (x.id === r.id ? r : x)));
      toast(t('Link turned off. Anyone using it loses access now.'));
    } catch (err) {
      toastError(err);
    }
  };

  const active = (l: ShareLink) =>
    !l.revokedAt && (!l.expiresAt || l.expiresAt > new Date().toISOString());

  return (
    <Modal title={t('Share link')} onClose={onClose}>
      <div className="stack">
        <p className="small muted">
          {t(
            'Anyone with the link can open it. People who comment or decide give their name and confirm their email first. Internal comments are never shown.',
          )}
        </p>
        {!creating ? (
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Link2 size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Create a link')}
          </button>
        ) : (
          <form
            className="stack card"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <label className="stack-tight">
              {t('Name (only you see it)')}
              <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} />
            </label>
            <Switch
              label={t('Visitors can comment')}
              checked={canComment}
              onChange={setCanComment}
            />
            <Switch
              label={t('Visitors can decide')}
              hint={t('Only project managers can create these.')}
              checked={canDecide}
              onChange={setCanDecide}
            />
            <Switch
              label={t('Visitors can download the original')}
              hint={t('Only project managers can create these.')}
              checked={canDownload}
              onChange={setCanDownload}
            />
            <label className="stack-tight">
              {t('Password (optional)')}
              <input
                type="password"
                autoComplete="new-password"
                value={password}
                minLength={6}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label className="stack-tight">
              {t('Stops working after (optional)')}
              <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
            </label>
            {error && <Alert kind="error">{error}</Alert>}
            <div className="row">
              <button type="submit" className="btn btn-primary">
                {t('Create and copy')}
              </button>
              <button type="button" className="btn" onClick={() => setCreating(false)}>
                {t('Cancel')}
              </button>
            </div>
          </form>
        )}
        {loadError && <Alert kind="error">{loadError}</Alert>}
        {!links && !loadError && <Spinner label={t('Loading links…')} />}
        {links && links.length === 0 && <p className="small muted">{t('No links yet.')}</p>}
        {links && links.length > 0 && (
          <ul className="share-links stack-tight">
            {links.map((l) => (
              <li key={l.id} className={active(l) ? 'share-link' : 'share-link inactive'}>
                <div className="row wrap small">
                  <strong>{l.label || t('Untitled link')}</strong>
                  {l.hasPassword && (
                    <span className="tag">
                      <Lock size={12} strokeWidth={1.75} aria-hidden="true" /> {t('Password')}
                    </span>
                  )}
                  <span className="tag">
                    {new Intl.ListFormat(navigator.language, { type: 'conjunction' }).format(
                      [
                        t('View'),
                        l.canComment ? t('comment') : null,
                        l.canDecide ? t('decide') : null,
                        l.canDownload ? t('download') : null,
                      ].filter((x): x is string => !!x),
                    )}
                  </span>
                  {!active(l) && (
                    <span className="tag">{l.revokedAt ? t('Turned off') : t('Expired')}</span>
                  )}
                </div>
                <div className="row wrap small muted">
                  <span>{plural(l.visits, 'Opened {n} time', 'Opened {n} times')}</span>
                  {l.expiresAt && active(l) && (
                    <span>
                      {t('Works until {date}', {
                        date: new Date(l.expiresAt).toLocaleDateString(),
                      })}
                    </span>
                  )}
                  <span className="grow" />
                  {active(l) && l.url && (
                    <button type="button" className="btn btn-sm" onClick={() => copy(l.url!)}>
                      <Copy size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Copy')}
                    </button>
                  )}
                  {active(l) && (
                    <button type="button" className="btn btn-sm" onClick={() => setConfirmOff(l)}>
                      {t('Turn off')}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {confirmOff && (
        <ConfirmDialog
          title={t('Turn off {name}?', { name: confirmOff.label || t('this link') })}
          confirmLabel={t('Turn off')}
          onCancel={() => setConfirmOff(null)}
          onConfirm={() => {
            const l = confirmOff;
            setConfirmOff(null);
            void revoke(l);
          }}
        >
          {t(
            'Anyone using it loses access right away, even with the proof open. This can’t be undone; you can create a new link.',
          )}
        </ConfirmDialog>
      )}
    </Modal>
  );
}
