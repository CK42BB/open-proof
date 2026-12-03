// SPDX-License-Identifier: AGPL-3.0-only
// One annotation shape in page units. Every mark is drawn twice, a dark underlay and then the
// color, so it reads on any artwork (PRD A-9). Strokes don't scale with zoom
// (non-scaling-stroke); their on-screen width is clamped to 1.5–8 px.
import { memo } from 'react';
import {
  normToPage,
  strokePx,
  DEFAULT_WIDTH_REL,
  type Shape,
  type Size,
} from '@opensuite/proof-shared';

export const ShapeSvg = memo(function ShapeSvg({
  shape,
  page,
  zoom,
  color,
  className = '',
}: {
  shape: Shape;
  page: Size;
  zoom: number;
  color: number;
  className?: string;
}) {
  const P = (n: { x: number; y: number }) => normToPage(n, page);
  const width = strokePx(
    shape.type === 'freehand' ? shape.widthRel : DEFAULT_WIDTH_REL,
    page.w,
    zoom,
  );
  let body: React.ReactNode;
  switch (shape.type) {
    case 'rect': {
      const a = P(shape.a);
      const b = P(shape.b);
      body = (
        <rect
          x={Math.min(a.x, b.x)}
          y={Math.min(a.y, b.y)}
          width={Math.abs(b.x - a.x)}
          height={Math.abs(b.y - a.y)}
        />
      );
      break;
    }
    case 'ellipse': {
      const a = P(shape.a);
      const b = P(shape.b);
      body = (
        <ellipse
          cx={(a.x + b.x) / 2}
          cy={(a.y + b.y) / 2}
          rx={Math.abs(b.x - a.x) / 2}
          ry={Math.abs(b.y - a.y) / 2}
        />
      );
      break;
    }
    case 'arrow': {
      const f = P(shape.from);
      const to = P(shape.to);
      const ang = Math.atan2(to.y - f.y, to.x - f.x);
      const head = (width * 4 + 6) / zoom; // page units, so the head stays a constant size on screen
      const l = { x: to.x - head * Math.cos(ang - 0.45), y: to.y - head * Math.sin(ang - 0.45) };
      const r = { x: to.x - head * Math.cos(ang + 0.45), y: to.y - head * Math.sin(ang + 0.45) };
      body = (
        <path d={`M${f.x} ${f.y}L${to.x} ${to.y}M${l.x} ${l.y}L${to.x} ${to.y}L${r.x} ${r.y}`} />
      );
      break;
    }
    case 'freehand':
      body = (
        <polyline points={shape.points.map((p) => `${p.x * page.w},${p.y * page.h}`).join(' ')} />
      );
      break;
    case 'highlight':
      return (
        <g className={`shape shape-highlight c-${color} ${className}`}>
          {shape.rects.map((rc, i) => {
            const a = P(rc.a);
            const b = P(rc.b);
            return (
              <rect
                key={i}
                x={Math.min(a.x, b.x)}
                y={Math.min(a.y, b.y)}
                width={Math.abs(b.x - a.x)}
                height={Math.abs(b.y - a.y)}
              />
            );
          })}
        </g>
      );
    default:
      return null;
  }
  return (
    <g
      className={`shape c-${color} ${className}`}
      style={{ '--sw': `${width}px` } as React.CSSProperties}
    >
      <g className="shape-under">{body}</g>
      <g className="shape-line">{body}</g>
    </g>
  );
});
