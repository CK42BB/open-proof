// SPDX-License-Identifier: AGPL-3.0-only
// File and color information (PRD F-17, U-5): what was uploaded, by whom, and the facts a
// designer checks first. Values describe the source file; the preview is always sRGB.
import { AlertTriangle } from 'lucide-react';
import { formatMs, fpsLabel, type User, type Version } from '@opensuite/proof-shared';
import { nameOf } from '../lib/directory';
import { formatBytes, fullTime, ptToIn, ptToMm, relativeTime } from '../lib/format';
import { t } from '../lib/i18n';
import { RenderState } from '../components/RenderState';
import { FollowSwitch } from './FollowSwitch';
import { ProofLabels } from './ProofLabels';

export function InfoPanel({
  version: v,
  page,
  users,
}: {
  version: Version;
  page: number;
  users: Record<string, User>;
}) {
  const p = v.pages[page];
  const rows: Array<[string, string | null]> = [
    [t('Version'), t('v{n}', { n: v.number })],
    [t('Uploaded by'), nameOf(users, v.uploadedBy)],
    [t('Uploaded'), `${relativeTime(v.createdAt)} (${fullTime(v.createdAt)})`],
    [t('File'), v.originalName],
    [t('Size'), formatBytes(v.size)],
    [t('Type'), v.mime],
    ...(v.media
      ? ([
          [t('Duration'), formatMs(v.media.durationMs)],
          [
            t('Dimensions'),
            v.width && v.height ? t('{w} × {h} px', { w: v.width, h: v.height }) : null,
          ],
          [
            t('Frame rate'),
            v.media.fpsNum && v.media.fpsDen
              ? v.media.vfr
                ? t('{fps} fps, variable', { fps: fpsLabel(v.media.fpsNum, v.media.fpsDen) })
                : t('{fps} fps', { fps: fpsLabel(v.media.fpsNum, v.media.fpsDen) })
              : null,
          ],
          [t('Frames'), v.media.frameCount ? String(v.media.frameCount) : null],
          [
            t('Start timecode'),
            v.media.startTimecode
              ? v.media.dropFrame
                ? t('{tc} (drop frame)', { tc: v.media.startTimecode })
                : v.media.startTimecode
              : null,
          ],
          [t('Video codec'), v.media.videoCodec],
          [t('Audio codec'), v.media.audioCodec],
          [
            t('Previews made by'),
            v.media.producedBy === 'server'
              ? t('This server (ffmpeg)')
              : t('{name}’s browser', {
                  name: nameOf(users, v.media.producedBy.replace(/^client:/, '')) ?? t('Someone'),
                }),
          ],
        ] as Array<[string, string | null]>)
      : v.viewer === 'pdf'
        ? ([
            [t('Pages'), String(v.pageCount)],
            [
              t('Page size'),
              p
                ? t('{w} × {h} mm ({wi} × {hi} in)', {
                    w: ptToMm(p.w),
                    h: ptToMm(p.h),
                    wi: ptToIn(p.w),
                    hi: ptToIn(p.h),
                  })
                : null,
            ],
          ] as Array<[string, string | null]>)
        : ([
            [
              t('Dimensions'),
              v.width && v.height ? t('{w} × {h} px', { w: v.width, h: v.height }) : null,
            ],
            [t('Resolution'), v.dpi ? t('{n} dpi', { n: v.dpi }) : null],
            [t('Color mode'), v.colorMode],
            [t('Color profile'), v.iccProfileName ?? (v.colorMode ? t('None embedded') : null)],
            [t('Bit depth'), v.bitDepth ? t('{n}-bit', { n: v.bitDepth }) : null],
            ...(v.pageCount > 1
              ? ([[t('Pages'), String(v.pageCount)]] as Array<[string, string | null]>)
              : []),
          ] as Array<[string, string | null]>)),
    [t('SHA-256'), v.sha256],
  ];
  return (
    <section className="info-panel stack">
      <h2>{t('File information')}</h2>
      <RenderState version={v} detailed />
      {v.colorMode === 'CMYK' && (
        <p className="thread-warning small">
          <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
          {t('On-screen color is approximate: this CMYK file is shown converted to sRGB.')}
        </p>
      )}
      {v.note && (
        <div>
          <h3>{t('Version note')}</h3>
          <p className="comment-body">{v.note}</p>
        </div>
      )}
      <ProofLabels />
      <FollowSwitch proofId={v.proofId} />
      <dl className="info-list">
        {rows
          .filter(([, val]) => val)
          .map(([k, val]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className={k === t('SHA-256') ? 'mono break' : undefined}>{val}</dd>
            </div>
          ))}
      </dl>
      <a className="btn" href={v.sourceUrl} download>
        {t('Download the original')}
      </a>
    </section>
  );
}
