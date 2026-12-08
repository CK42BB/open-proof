// SPDX-License-Identifier: AGPL-3.0-only
// Connect a chat account (the link the Chat `/proof` command replies with): the code is in the
// URL fragment, so it never reaches server logs. Nothing is linked until you confirm.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquare } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useStore } from '../lib/store';
import { Alert, EmptyState, Spinner, useTitle } from '../components/ui';

export const CHAT_LINK_KEY = 'chat-link';

export function ChatLinkPage() {
  useTitle(t('Connect your chat account'));
  const me = useStore((s) => s.me)!;
  const [code] = useState(
    () =>
      new URLSearchParams(
        window.location.hash.slice(1) || sessionStorage.getItem(CHAT_LINK_KEY) || '',
      ).get('c') ?? '',
  );
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!code)
      return setError(
        t('This link is incomplete. Type /proof inbox in your chat to get a new one.'),
      );
    api
      .get<{ chatUserName: string }>(`/integrations/chat/link?code=${encodeURIComponent(code)}`)
      .then(
        (r) => setName(r.chatUserName),
        (e) => setError(errorMessage(e)),
      );
  }, [code]);
  const connect = async () => {
    setBusy(true);
    try {
      await api.post('/integrations/chat/link', { code });
      history.replaceState(null, '', window.location.pathname);
      sessionStorage.removeItem(CHAT_LINK_KEY);
      setDone(true);
      requestAnimationFrame(() => document.getElementById('chat-link-h')?.focus());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="page narrow">
      <header className="page-head">
        <h1 id="chat-link-h" tabIndex={-1}>
          {t('Connect your chat account')}
        </h1>
      </header>
      {error ? (
        <div className="stack">
          <Alert kind="error">{error}</Alert>
          <p>
            {t('Type /proof inbox in your chat to get a new link.')}{' '}
            <Link to="/reviews">{t('Go to my reviews')}</Link>
          </p>
        </div>
      ) : done ? (
        <EmptyState
          icon={<MessageSquare size={32} strokeWidth={1.5} aria-hidden="true" />}
          title={t('Connected')}
          action={
            <Link to="/reviews" className="btn">
              {t('Go to my reviews')}
            </Link>
          }
        >
          {t('Type /proof in your chat to see what’s waiting for you.')}
        </EmptyState>
      ) : !name ? (
        <Spinner label={t('Checking the link…')} />
      ) : (
        <EmptyState
          icon={<MessageSquare size={32} strokeWidth={1.5} aria-hidden="true" />}
          title={t('Check the names')}
          action={
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void connect()}
            >
              {t('Connect')}
            </button>
          }
        >
          {t(
            'The chat account {chat} will see the reviews waiting for {name} ({email}). Only connect it if it’s yours.',
            {
              chat: name,
              name: me.displayName,
              email: me.email,
            },
          )}
        </EmptyState>
      )}
    </div>
  );
}
