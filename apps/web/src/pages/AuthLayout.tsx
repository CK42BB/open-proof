// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import { product } from '@opensuite/brand';
import { Glyph } from '../components/ui';

/** Centered card used by sign-in, setup and registration. */
export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="auth">
      <div className="auth-card">
        <div className="auth-brand" aria-label={product.name}>
          <Glyph name="suite" size={24} />
          <Glyph name="proof" size={24} />
          <span>{product.name}</span>
        </div>
        <h1>{title}</h1>
        {subtitle && <p className="auth-sub">{subtitle}</p>}
        {children}
      </div>
    </main>
  );
}
