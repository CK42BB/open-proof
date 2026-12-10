// SPDX-License-Identifier: AGPL-3.0-only
// Shortcuts that work on every page for signed-in people, and the `?` list for pages in the
// shell (the viewer has its own list, which includes these rows).
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { t } from '../lib/i18n';
import { Modal } from './ui';

/** [keys, what it does]: also listed in the viewer's `?` overlay. */
export function globalShortcutRows(): Array<[string, string]> {
  return [[t('Ctrl/⌘ + K'), t('Quick switcher: find a project, proof or comment')]];
}

/** `?` opens the list of shortcuts on pages in the shell. */
export function ShellShortcuts() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!open) return null;
  const rows: Array<[string, string]> = [['?', t('Show this list')], ...globalShortcutRows()];
  return (
    <Modal title={t('Keyboard shortcuts')} onClose={() => setOpen(false)}>
      <table className="table shortcuts">
        <thead className="sr-only">
          <tr>
            <th scope="col">{t('Keys')}</th>
            <th scope="col">{t('Action')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th scope="row">
                <kbd>{k}</kbd>
              </th>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">{t('Open a proof and press ? to see the viewer’s shortcuts.')}</p>
      <p>
        <Link to="/shortcuts" onClick={() => setOpen(false)}>
          {t('All shortcuts on one printable page')}
        </Link>
      </p>
    </Modal>
  );
}

type Row = [string, string];

/** Everything the viewer's `?` overlay lists, for one kind of proof. */
export function viewerShortcutRows(media: 'video' | 'audio' | null, isPdf: boolean): Row[] {
  const video = media === 'video';
  const mediaRows: Row[] = media
    ? [
        [t('Space'), t('Play or pause (works even with single-key shortcuts off)')],
        ['J / K / L', t('Play backwards / pause / play (press again to go faster)')],
        [
          t('K + J / K + L'),
          video ? t('Step one frame back / forward') : t('Step 0.1 s back / forward'),
        ],
        [
          ', / .',
          video
            ? t('Previous / next frame (Shift: 10 frames)')
            : t('Back / forward 0.1 s (Shift: 1 s)'),
        ],
        ['I / O', t('Mark in / out (a range to loop or comment on)')],
        ['M', t('Mute or unmute')],
        ['[ / ]', t('Previous / next comment in time')],
        [
          t('On the timeline'),
          video
            ? t(
                'Arrow keys move by a frame (Shift: 10), Page Up / Page Down by a second, Home and End jump to the ends',
              )
            : t(
                'Arrow keys move by 0.1 s (Shift: 1 s), Page Up / Page Down by 5 s, Home and End jump to the ends',
              ),
        ],
      ]
    : [];
  const artworkRows: Row[] =
    media === 'audio'
      ? []
      : [
          ['H', t('Pan tool')],
          ['C', t('Comment (pin) tool')],
          ['R', t('Rectangle tool (in the comments list: resolve or reopen)')],
          ['E', t('Ellipse tool')],
          ['A', t('Arrow tool')],
          ['D', t('Draw tool')],
          ...(isPdf ? ([['T', t('Highlight text tool')]] as Row[]) : []),
          [t('Enter'), t('On the artwork: place a comment with the keyboard')],
          [t('Arrow keys'), t('Pan, or move the crosshair (Shift: faster)')],
          [t('Space + drag'), t('Pan with any tool')],
          ['0', t('Fit to screen')],
          ['1', t('Actual size')],
          ['+ / −', t('Zoom in / out')],
          [t('Ctrl/⌘ + scroll'), t('Zoom around the pointer')],
        ];
  const rows: Row[] = [
    ['?', t('Show this list')],
    ...globalShortcutRows(),
    ...mediaRows,
    ...artworkRows,
    ...(media === 'audio' ? ([[t('Ctrl/⌘ + scroll'), t('Zoom the waveform')]] as Row[]) : []),
    ...(isPdf ? ([[t('Page Up / Page Down'), t('Previous / next page')]] as Row[]) : []),
    ...(media ? [] : ([['J / K', t('Next / previous open comment')]] as Row[])),
    ['F', t('Focus mode: hide everything but the artwork')],
    [t('Esc'), t('Cancel a comment, leave focus mode, clear the selection')],
    [t('Ctrl/⌘ + Enter'), t('Post a comment or reply')],
  ];
  return rows;
}
