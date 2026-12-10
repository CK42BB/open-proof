// SPDX-License-Identifier: AGPL-3.0-only
// Every keyboard shortcut on one page, laid out to print on a single sheet (PRD B-7).
import { Printer } from 'lucide-react';
import { globalShortcutRows, viewerShortcutRows } from '../components/GlobalShortcuts';
import { useTitle } from '../components/ui';
import { t } from '../lib/i18n';

type Row = [string, string];

function Table({ id, title, rows }: { id: string; title: string; rows: Row[] }) {
  return (
    <section aria-labelledby={id} className="shortcut-group">
      <h2 id={id}>{title}</h2>
      <table className="table shortcuts">
        <thead className="sr-only">
          <tr>
            <th scope="col">{t('Keys')}</th>
            <th scope="col">{t('Action')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k + v}>
              <th scope="row">
                <kbd>{k}</kbd>
              </th>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function ShortcutsPage() {
  useTitle(t('Keyboard shortcuts'));
  const general: Row[] = [['?', t('Show the shortcuts for this page')], ...globalShortcutRows()];
  const seen = new Set(general.map(([k, v]) => k + v));
  const only = (rows: Row[]) =>
    rows.filter(([k, v]) => !seen.has(k + v) && (seen.add(k + v), true));
  const images = only(viewerShortcutRows(null, true));
  const video = only(viewerShortcutRows('video', false));
  const audio = only(viewerShortcutRows('audio', false));
  return (
    <div className="page shortcuts-page">
      <header className="page-head row">
        <h1 className="grow" tabIndex={-1}>
          {t('Keyboard shortcuts')}
        </h1>
        <button type="button" className="btn no-print" onClick={() => window.print()}>
          <Printer size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Print')}
        </button>
      </header>
      <p className="muted">
        {t(
          'Single-letter shortcuts can be turned off in the viewer’s ? list, for example if you use speech input.',
        )}
      </p>
      <div className="shortcut-groups">
        <Table id="sc-general" title={t('Everywhere')} rows={general} />
        <Table id="sc-images" title={t('Images and PDFs')} rows={images} />
        <Table id="sc-video" title={t('Video')} rows={video} />
        <Table id="sc-audio" title={t('Audio')} rows={audio} />
      </div>
    </div>
  );
}
