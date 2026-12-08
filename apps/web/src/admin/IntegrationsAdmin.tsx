// SPDX-License-Identifier: AGPL-3.0-only
// Administration → Integrations (PRD §6.12): bot accounts with their tokens, outgoing webhooks
// with their deliveries, and the Chat `/proof` command.
import { useEffect, useState, type FormEvent } from 'react';
import { Bot as BotIcon, Copy, Webhook as WebhookIcon } from 'lucide-react';
import {
  API_SCOPES,
  WEBHOOK_EVENTS,
  type ApiToken,
  type Bot,
  type ChatIntegration,
  type Project,
  type Webhook,
  type WebhookDelivery,
  type WebhookEvent,
} from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { fullTime, relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { toast, toastError } from '../lib/store';
import { ConfirmDialog, copyText, Field, Modal, Spinner, Switch } from '../components/ui';
import { SecretOnce, TokenForm, TokenRows } from '../settings/ApiTokens';
import { LoadError, useLoad } from './common';

export function IntegrationsAdmin() {
  return (
    <div className="stack">
      <Bots />
      <Webhooks />
      <ChatCommand />
    </div>
  );
}

/** After a row disappears, focus goes to its section's heading instead of the page. */
const focusById = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

// ----- Bots -----

function Bots() {
  const { data, error, reload } = useLoad<Bot[]>('/bots');
  const [creating, setCreating] = useState(false);
  const [tokenFor, setTokenFor] = useState<Bot | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const setActive = async (b: Bot, active: boolean) => {
    try {
      await api.patch(`/bots/${b.user.id}`, { active });
      toast(
        active
          ? t('{name} is on again', { name: b.user.displayName })
          : t('{name} is turned off; its tokens stop working', { name: b.user.displayName }),
      );
      reload();
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <section className="card" aria-labelledby="bots-h">
      <div className="row">
        <h2 id="bots-h" className="grow" tabIndex={-1}>
          {t('Bots')}
        </h2>
        <button type="button" className="btn btn-sm" onClick={() => setCreating(true)}>
          {t('New bot')}
        </button>
      </div>
      <p className="muted small">
        {t(
          'A bot is an account for a script or service, such as a build server that uploads new versions. Add it to the projects it works in, like a person, then give it a token.',
        )}
      </p>
      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Spinner label={t('Loading bots…')} />
      ) : !data.length ? (
        <p className="muted">{t('No bots yet.')}</p>
      ) : (
        <ul className="list">
          {data.map((b) => (
            <li key={b.user.id} className="stack-tight list-row-block">
              <div className="row">
                <BotIcon size={16} strokeWidth={1.75} aria-hidden="true" />
                <div className="grow">
                  <div>
                    {b.user.displayName}{' '}
                    {b.user.deactivated && <span className="tag">{t('Off')}</span>}
                  </div>
                  {b.description && <div className="muted small">{b.description}</div>}
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setTokenFor(b)}
                  disabled={b.user.deactivated}
                  aria-label={t('New token for {name}', { name: b.user.displayName })}
                >
                  {t('New token')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void setActive(b, !!b.user.deactivated)}
                  aria-label={
                    b.user.deactivated
                      ? t('Turn on {name}', { name: b.user.displayName })
                      : t('Turn off {name}', { name: b.user.displayName })
                  }
                >
                  {b.user.deactivated ? t('Turn on') : t('Turn off')}
                </button>
              </div>
              {b.tokens.length > 0 && <TokenRows tokens={b.tokens} onRevoke={setRevoking} />}
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <NewBot
          onCancel={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            reload();
          }}
        />
      )}
      {tokenFor && (
        <TokenForm
          scopes={API_SCOPES.filter((s) => s !== 'admin')}
          onCancel={() => setTokenFor(null)}
          onSubmit={async (body) => {
            const tk = await api.post<ApiToken>(`/bots/${tokenFor.user.id}/tokens`, body);
            setTokenFor(null);
            setShown(tk.token ?? null);
            reload();
          }}
        />
      )}
      {shown && (
        <SecretOnce title={t('The bot’s new token')} value={shown} onClose={() => setShown(null)} />
      )}
      {revoking && (
        <ConfirmDialog
          title={t('Revoke {name}?', { name: revoking.name })}
          confirmLabel={t('Revoke token')}
          onCancel={() => setRevoking(null)}
          onConfirm={async () => {
            try {
              await api.del(`/tokens/${revoking.id}`);
              toast(t('Token revoked'));
              reload();
            } catch (err) {
              toastError(err);
            } finally {
              setRevoking(null);
              focusById('bots-h');
            }
          }}
        >
          {t('Anything using it stops working right away. This can’t be undone.')}
        </ConfirmDialog>
      )}
    </section>
  );
}

function NewBot({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/bots', { name, description });
      toast(t('Bot created. Add it to its projects, then give it a token.'));
      onDone();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('New bot')}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button type="submit" form="bot-form" className="btn btn-primary" disabled={busy}>
            {t('Create bot')}
          </button>
        </>
      }
    >
      <form id="bot-form" className="stack" onSubmit={submit}>
        <Field
          label={t('Name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={80}
          autoFocus
        />
        <Field
          label={t('What it does (optional)')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={300}
        />
      </form>
    </Modal>
  );
}

// ----- Webhooks -----

const EVENT_LABELS: Record<WebhookEvent, () => string> = {
  'proof.created': () => t('A proof is created'),
  'version.created': () => t('A new version is uploaded'),
  'render.ready': () => t('A version’s preview is ready'),
  'render.failed': () => t('A version’s preview failed'),
  'comment.created': () => t('Someone comments'),
  'thread.resolved': () => t('A comment is resolved'),
  'decision.created': () => t('Someone records a decision'),
  'stage.completed': () => t('A review stage finishes'),
  'proof.approved': () => t('A proof is approved'),
};

function Webhooks() {
  const { data, error, reload } = useLoad<Webhook[]>('/webhooks');
  const [editing, setEditing] = useState<Webhook | 'new' | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Webhook | null>(null);
  const [deleting, setDeleting] = useState<Webhook | null>(null);
  const [rotating, setRotating] = useState<Webhook | null>(null);
  const test = async (w: Webhook) => {
    try {
      const r = await api.post<{ ok: boolean; status: number | null; error: string | null }>(
        `/webhooks/${w.id}/test`,
      );
      toast(
        r.ok
          ? t('The receiver answered HTTP {status}', { status: r.status ?? '' })
          : (r.error ?? t('The test didn’t arrive')),
        r.ok ? 'info' : 'error',
      );
    } catch (err) {
      toastError(err);
    }
  };
  const rotate = async (w: Webhook) => {
    try {
      const r = await api.post<Webhook>(`/webhooks/${w.id}/rotate`);
      setShown(r.secret ?? null);
    } catch (err) {
      toastError(err);
    }
  };
  const toggle = async (w: Webhook, active: boolean) => {
    try {
      await api.patch(`/webhooks/${w.id}`, { active });
      reload();
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <section className="card" aria-labelledby="hooks-h">
      <div className="row">
        <h2 id="hooks-h" className="grow" tabIndex={-1}>
          {t('Webhooks')}
        </h2>
        <button type="button" className="btn btn-sm" onClick={() => setEditing('new')}>
          {t('New webhook')}
        </button>
      </div>
      <p className="muted small">
        {t(
          'Tell another system when something happens here. Each request is signed with the webhook’s secret; see the API documentation for how to check it.',
        )}
      </p>
      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Spinner label={t('Loading webhooks…')} />
      ) : !data.length ? (
        <p className="muted">{t('No webhooks yet.')}</p>
      ) : (
        <ul className="list">
          {data.map((w) => (
            <li key={w.id} className="stack-tight list-row-block">
              <div className="row wrap">
                <WebhookIcon size={16} strokeWidth={1.75} aria-hidden="true" />
                <div className="grow">
                  <div>
                    {w.name} {!w.active && <span className="tag">{t('Off')}</span>}
                  </div>
                  <div className="muted small code-line">{w.url}</div>
                  <div className="muted small">
                    {plural(w.events.length, '{n} event', '{n} events')}
                  </div>
                </div>
                <Switch
                  label={t('Send to {name}', { name: w.name })}
                  checked={w.active}
                  onChange={(v) => void toggle(w, v)}
                />
              </div>
              {w.disabledReason && <p className="field-error">{w.disabledReason}</p>}
              <div className="row wrap">
                <button
                  aria-label={t('Edit {name}', { name: w.name })}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setEditing(w)}
                >
                  {t('Edit')}
                </button>
                <button
                  aria-label={t('Send a test to {name}', { name: w.name })}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void test(w)}
                >
                  {t('Send a test')}
                </button>
                <button
                  aria-label={t('Deliveries to {name}', { name: w.name })}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setDeliveries(w)}
                >
                  {t('Deliveries')}
                </button>
                <button
                  aria-label={t('New secret for {name}', { name: w.name })}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setRotating(w)}
                >
                  {t('New secret')}
                </button>
                <button
                  aria-label={t('Delete {name}', { name: w.name })}
                  type="button"
                  className="btn btn-sm btn-danger-text"
                  onClick={() => setDeleting(w)}
                >
                  {t('Delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <WebhookForm
          hook={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)}
          onDone={(secret) => {
            setEditing(null);
            if (secret) setShown(secret);
            reload();
          }}
        />
      )}
      {shown && (
        <SecretOnce title={t('Signing secret')} value={shown} onClose={() => setShown(null)} />
      )}
      {rotating && (
        <ConfirmDialog
          title={t('Replace the signing secret for {name}?', { name: rotating.name })}
          confirmLabel={t('Replace secret')}
          onCancel={() => setRotating(null)}
          onConfirm={() => {
            const w = rotating;
            setRotating(null);
            void rotate(w);
          }}
        >
          {t(
            'Requests are signed with the new secret right away. Update the receiver to match, or it will reject them.',
          )}
        </ConfirmDialog>
      )}
      {deliveries && <Deliveries hook={deliveries} onClose={() => setDeliveries(null)} />}
      {deleting && (
        <ConfirmDialog
          title={t('Delete {name}?', { name: deleting.name })}
          confirmLabel={t('Delete webhook')}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await api.del(`/webhooks/${deleting.id}`);
              toast(t('Webhook deleted'));
              reload();
            } catch (err) {
              toastError(err);
            } finally {
              setDeleting(null);
              focusById('hooks-h');
            }
          }}
        >
          {t('Nothing more is sent to {url}, and its delivery history is removed.', {
            url: deleting.url,
          })}
        </ConfirmDialog>
      )}
    </section>
  );
}

function WebhookForm({
  hook,
  onCancel,
  onDone,
}: {
  hook: Webhook | null;
  onCancel: () => void;
  onDone: (secret?: string) => void;
}) {
  const [name, setName] = useState(hook?.name ?? '');
  const [url, setUrl] = useState(hook?.url ?? '');
  const [events, setEvents] = useState<WebhookEvent[]>(hook?.events ?? ['proof.approved']);
  const [projectId, setProjectId] = useState<string>(hook?.projectId ?? '');
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<{ items: Project[] }>('/projects').then(
      (r) => setProjects(r.items),
      () => setProjects([]),
    );
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!events.length) return setEventsError(t('Choose at least one event.'));
    setEventsError(null);
    setBusy(true);
    const body = { name, url, events, projectId: projectId || null };
    try {
      if (hook) {
        await api.patch(`/webhooks/${hook.id}`, body);
        toast(t('Webhook saved'));
        onDone();
      } else {
        const w = await api.post<Webhook>('/webhooks', body);
        onDone(w.secret);
      }
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={hook ? t('Edit webhook') : t('New webhook')}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button type="submit" form="hook-form" className="btn btn-primary" disabled={busy}>
            {hook ? t('Save') : t('Create webhook')}
          </button>
        </>
      }
    >
      <form id="hook-form" className="stack" onSubmit={submit}>
        <Field
          label={t('Name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={80}
          autoFocus
        />
        <Field
          label={t('URL')}
          type="url"
          hint={t(
            'Where to send it. It must be reachable from this server; private network addresses are refused unless your admin allowed them.',
          )}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
          maxLength={2000}
        />
        <label className="field">
          <span>{t('Projects')}</span>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">{t('All projects')}</option>
            {projects?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="stack-tight">
          <legend>{t('Send when')}</legend>
          {WEBHOOK_EVENTS.map((ev) => (
            <label key={ev} className="row">
              <input
                type="checkbox"
                checked={events.includes(ev)}
                onChange={(e) =>
                  setEvents((c) => (e.target.checked ? [...c, ev] : c.filter((x) => x !== ev)))
                }
              />
              <span>
                {EVENT_LABELS[ev]()} <code className="muted small">{ev}</code>
              </span>
            </label>
          ))}
          {eventsError && (
            <p className="field-error" role="alert">
              {eventsError}
            </p>
          )}
        </fieldset>
      </form>
    </Modal>
  );
}

const DELIVERY_STATUS: Record<WebhookDelivery['status'], () => string> = {
  pending: () => t('Waiting to retry'),
  delivered: () => t('Delivered'),
  failed: () => t('Failed'),
};

function Deliveries({ hook, onClose }: { hook: Webhook; onClose: () => void }) {
  const { data, setData, error, reload } = useLoad<WebhookDelivery[]>(
    `/webhooks/${hook.id}/deliveries`,
  );
  const retry = async (d: WebhookDelivery) => {
    try {
      const next = await api.post<WebhookDelivery>(`/webhooks/${hook.id}/deliveries/${d.id}/retry`);
      setData((list) => list?.map((x) => (x.id === d.id ? next : x)) ?? null);
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <Modal title={t('Deliveries to {name}', { name: hook.name })} onClose={onClose}>
      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Spinner label={t('Loading deliveries…')} />
      ) : !data.length ? (
        <p className="muted">{t('Nothing has been sent in the last 30 days.')}</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('Event')}</th>
                <th scope="col">{t('When')}</th>
                <th scope="col">{t('Result')}</th>
                <th scope="col">
                  <span className="sr-only">{t('Actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.id}>
                  <td>
                    <code className="small">{d.event}</code>
                  </td>
                  <td>
                    <time dateTime={d.createdAt} title={fullTime(d.createdAt)}>
                      {relativeTime(d.createdAt)}
                    </time>
                  </td>
                  <td>
                    {DELIVERY_STATUS[d.status]()}
                    {d.lastStatus ? ` · ${t('HTTP {status}', { status: d.lastStatus })}` : ''}
                    {d.status !== 'delivered' && d.lastError && (
                      <div className="muted small">{d.lastError}</div>
                    )}
                    <div className="muted small">
                      {plural(d.attempts, '{n} attempt', '{n} attempts')}
                    </div>
                  </td>
                  <td>
                    {d.status === 'failed' && (
                      <button type="button" className="btn btn-sm" onClick={() => void retry(d)}>
                        {t('Send again')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// ----- Chat -----

function ChatCommand() {
  const { data, error, reload } = useLoad<ChatIntegration>('/integrations/chat');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (value: string) => {
    setBusy(true);
    try {
      await api.put('/integrations/chat', { slashSecret: value });
      setSecret('');
      toast(value ? t('The /proof command is on') : t('The /proof command is off'));
      reload();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" aria-labelledby="chat-h">
      <h2 id="chat-h">{t('Chat command')}</h2>
      <p className="muted small">
        {t(
          'Let people type /proof in your team chat to see what’s waiting for them, and to open a proof to approve it. In your chat’s administration, add a custom slash command named “proof” with the URL below, then paste the signing secret it shows here.',
        )}
      </p>
      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Spinner label={t('Loading…')} />
      ) : (
        <div className="stack">
          <div className="secret-box row">
            <code className="grow code-line">{data.commandUrl}</code>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () =>
                toast(
                  (await copyText(data.commandUrl))
                    ? t('Copied')
                    : t('Couldn’t copy. Select the text and copy it.'),
                )
              }
            >
              <Copy size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Copy URL')}
            </button>
          </div>
          <p className="small">
            {data.configured
              ? plural(
                  data.linkedPeople,
                  'On. {n} person has connected their chat account.',
                  'On. {n} people have connected their chat accounts.',
                )
              : t('Off. Paste the signing secret to turn it on.')}
          </p>
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void save(secret);
            }}
          >
            <div className="grow">
              <Field
                label={data.configured ? t('Replace the signing secret') : t('Signing secret')}
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                minLength={16}
                maxLength={200}
              />
            </div>
            <button type="submit" className="btn" disabled={busy || !secret}>
              {t('Save')}
            </button>
            {data.configured && (
              <button
                type="button"
                className="btn btn-danger-text"
                disabled={busy}
                onClick={() => void save('')}
              >
                {t('Turn off')}
              </button>
            )}
          </form>
        </div>
      )}
    </section>
  );
}
