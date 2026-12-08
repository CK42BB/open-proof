// SPDX-License-Identifier: AGPL-3.0-only
// Shortcuts that work on every page for signed-in people, and the `?` list for pages in the
// shell (the viewer has its own list, which includes these rows).
import { useEffect, useState } from 'react';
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
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td>
                <kbd>{k}</kbd>
              </td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">{t('Open a proof and press ? to see the viewer’s shortcuts.')}</p>
    </Modal>
  );
}
