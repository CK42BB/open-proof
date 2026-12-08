// SPDX-License-Identifier: AGPL-3.0-only
// Verify an approval certificate (PRD D-8, Appendix A footer): the live record, and whether it
// still matches what the certificate shows. The verdict is an icon plus a sentence, not color.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Download, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  ruleLabel,
  type CertificateRecord,
  type Decision,
  type Outcome,
  type StageStatus,
} from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../lib/api';
import { formatBytes, fullTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { Alert, EmptyState, Spinner, useTitle } from '../components/ui';
import { StatusChip } from '../components/StatusChip';
import './verify.css';

const DECISION: Record<Decision, () => string> = {
  approved: () => t('Approved'),
  approved_with_changes: () => t('Approved with changes'),
  changes_required: () => t('Changes required'),
  not_relevant: () => t('Not relevant'),
};
const OUTCOME: Record<Outcome, () => string> = {
  approved: () => t('Approved'),
  approved_with_changes: () => t('Approved with changes'),
  changes_required: () => t('Changes required'),
};
const STAGE: Record<StageStatus, () => string> = {
  pending: () => t('Not started'),
  active: () => t('In progress'),
  complete: () => t('Complete'),
  skipped: () => t('Skipped'),
};

const When = ({ iso }: { iso: string | null }) =>
  iso ? (
    <time dateTime={iso} title={iso}>
      {fullTime(iso)}
    </time>
  ) : (
    <span className="muted">{t('Not yet')}</span>
  );

/** A wide table that scrolls inside its own box (keyboard focusable) on narrow screens. */
function TableBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="table-box" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

export function VerifyPage() {
  const { id = '' } = useParams();
  const [rec, setRec] = useState<CertificateRecord | null>(null);
  const [error, setError] = useState<unknown>(null);
  useTitle(t('Verify a certificate'));

  const load = useCallback(() => {
    setError(null);
    api.get<CertificateRecord>(`/certificates/${encodeURIComponent(id)}`).then(setRec, setError);
  }, [id]);
  useEffect(load, [load]);

  if (error instanceof ApiError && (error.status === 404 || error.status === 400))
    return (
      <div className="page">
        <EmptyState title={t('Certificate not found')}>
          {t(
            'There’s no certificate with this ID, or you don’t have access to its proof. Check the link, or ask the proof’s owner to add you to the project.',
          )}
        </EmptyState>
      </div>
    );
  if (error)
    return (
      <div className="page">
        <Alert kind="error">
          {errorMessage(error)}{' '}
          <button type="button" className="link-btn" onClick={load}>
            {t('Try again')}
          </button>
        </Alert>
      </div>
    );
  if (!rec)
    return (
      <div className="page">
        <Spinner label={t('Checking the certificate…')} />
      </div>
    );

  const coveredVersion = rec.versionId ? rec.versions.find((v) => v.id === rec.versionId) : null;

  return (
    <div className="page verify">
      <header className="page-head">
        <h1>{t('Verify a certificate')}</h1>
        <p className="muted">
          {t('Certificate {id}, made {when}.', { id: rec.id, when: fullTime(rec.createdAt) })}
        </p>
      </header>

      <div className={rec.matches ? 'verdict ok' : 'verdict changed'} role="status">
        {rec.matches ? (
          <ShieldCheck size={24} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <ShieldAlert size={24} strokeWidth={1.75} aria-hidden="true" />
        )}
        <div>
          <strong>
            {rec.matches
              ? t('This certificate matches the live record')
              : t('The record has changed since this certificate was made')}
          </strong>
          <p className="small">
            {rec.matches
              ? t(
                  'The versions, stages and decisions below are exactly what the certificate shows.',
                )
              : t(
                  'Something was added or changed after {when}: a decision, a stage or a version. Below is the live record; the PDF shows the record as it was.',
                  { when: fullTime(rec.createdAt) },
                )}
          </p>
        </div>
      </div>

      <div className="row wrap">
        <a className="btn" href={`/api/v1/certificates/${encodeURIComponent(rec.id)}/pdf`} download>
          <Download size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Download the PDF')}
        </a>
        <Link className="btn" to={`/proofs/${rec.proof.id}`}>
          {t('Open the proof')}
        </Link>
      </div>

      <section className="card" aria-labelledby="v-summary">
        <h2 id="v-summary">{t('Summary')}</h2>
        <dl className="info-list">
          <div>
            <dt>{t('Proof')}</dt>
            <dd>{rec.proof.name}</dd>
          </div>
          <div>
            <dt>{t('Project')}</dt>
            <dd>{rec.proof.projectName}</dd>
          </div>
          <div>
            <dt>{t('Status')}</dt>
            <dd>
              <StatusChip status={rec.proof.status} />
            </dd>
          </div>
          <div>
            <dt>{t('Covers')}</dt>
            <dd>
              {coveredVersion
                ? t('Version {n}', { n: coveredVersion.number })
                : t('The whole proof')}
            </dd>
          </div>
          <div>
            <dt>{t('Organization')}</dt>
            <dd>{rec.orgName}</dd>
          </div>
          <div>
            <dt>{t('Made by')}</dt>
            <dd>{rec.createdBy}</dd>
          </div>
          <div>
            <dt>{t('Record fingerprint (SHA-256)')}</dt>
            <dd className="mono break">{rec.digest}</dd>
          </div>
        </dl>
      </section>

      <section className="card" aria-labelledby="v-versions">
        <h2 id="v-versions">{t('Versions')}</h2>
        <TableBox label={t('Versions')}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('Version')}</th>
                <th scope="col">{t('File')}</th>
                <th scope="col">{t('Size')}</th>
                <th scope="col">{t('SHA-256')}</th>
                <th scope="col">{t('Uploaded')}</th>
              </tr>
            </thead>
            <tbody>
              {rec.versions.map((v) => (
                <tr key={v.id}>
                  <td>{t('v{n}', { n: v.number })}</td>
                  <td className="break">{v.originalName}</td>
                  <td className="tabular">{formatBytes(v.size)}</td>
                  <td className="mono break">{v.sha256}</td>
                  <td>
                    {t('{name}, {when}', {
                      name: v.uploadedBy,
                      when: fullTime(v.createdAt),
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      </section>

      <section className="card" aria-labelledby="v-stages">
        <h2 id="v-stages">{t('Stages')}</h2>
        {rec.stages.length === 0 ? (
          <p className="muted">{t('No review stages ran for this proof.')}</p>
        ) : (
          <TableBox label={t('Stages')}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('Stage')}</th>
                  <th scope="col">{t('Rule')}</th>
                  <th scope="col">{t('Status')}</th>
                  <th scope="col">{t('Outcome')}</th>
                  <th scope="col">{t('Started')}</th>
                  <th scope="col">{t('Completed')}</th>
                </tr>
              </thead>
              <tbody>
                {rec.stages.map((s, i) => (
                  <tr key={i}>
                    <td>{s.name}</td>
                    <td>{t(ruleLabel(s.rule, s.quorumN))}</td>
                    <td>{STAGE[s.status]()}</td>
                    <td>{s.outcome ? OUTCOME[s.outcome]() : <span className="muted">—</span>}</td>
                    <td>
                      <When iso={s.startedAt} />
                    </td>
                    <td>
                      <When iso={s.completedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </section>

      <section className="card" aria-labelledby="v-decisions">
        <h2 id="v-decisions">{t('Decisions')}</h2>
        {rec.decisions.length === 0 ? (
          <p className="muted">{t('No decisions recorded yet.')}</p>
        ) : (
          <ol className="verify-decisions">
            {rec.decisions.map((d) => (
              <li key={d.id} className="verify-decision">
                <div className="row wrap">
                  <strong>{DECISION[d.decision]()}</strong>
                  <span>
                    {d.principalType === 'guest' ? t('{name} (guest)', { name: d.name }) : d.name}
                  </span>
                  {d.email && <span className="muted small">{d.email}</span>}
                  {d.imported && <span className="tag">{t('Imported')}</span>}
                  {d.supersededBy && (
                    <span className="tag">{t('Replaced by a later decision')}</span>
                  )}
                </div>
                <div className="small muted">
                  {t('v{n} · {stage} · {when}', {
                    n: d.versionNumber,
                    stage: d.stageName,
                    when: fullTime(d.createdAt),
                  })}
                </div>
                {d.recordedBy && (
                  <div className="small">
                    {d.onBehalfReason
                      ? t('Recorded by {by} on behalf of {name}: “{reason}”', {
                          by: d.recordedBy.name,
                          name: d.name,
                          reason: d.onBehalfReason,
                        })
                      : t('Recorded by {by} on behalf of {name}', {
                          by: d.recordedBy.name,
                          name: d.name,
                        })}
                  </div>
                )}
                {d.imported && (
                  <div className="small muted">
                    {t('Brought in by an import: a historical decision, not made here.')}
                  </div>
                )}
                {d.note && <p className="comment-body">{d.note}</p>}
                <div className="small muted">
                  {d.openThreadsCount > 0
                    ? plural(
                        d.openThreadsCount,
                        '{n} open comment at the time',
                        '{n} open comments at the time',
                      )
                    : t('No open comments at the time')}
                  {d.ip && ` · ${t('IP {ip}', { ip: d.ip })}`}
                </div>
                <div className="small muted mono break">
                  {t('Version SHA-256: {hash}', { hash: d.versionSha256 })}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
