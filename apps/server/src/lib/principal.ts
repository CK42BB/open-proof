// SPDX-License-Identifier: AGPL-3.0-only
// Who is calling: an internal user (session or API token) or a guest (an external reviewer
// with a guest session, ADR 0010). Guests reach only routes that opt in with `guests: true`.
import type { GuestSessionsTable, GuestsTable, ShareLinksTable, UsersTable } from '../db/schema.js';

export interface UserPrincipal {
  type: 'user';
  id: string;
  user: UsersTable;
}

export interface GuestPrincipal {
  type: 'guest';
  /** The guest id, or the session id while a share-link visitor is still anonymous. */
  id: string;
  /** Null for a share-link visitor who hasn't said who they are. */
  guest: GuestsTable | null;
  session: GuestSessionsTable;
  /** The active share link this session came through, if any. */
  link: ShareLinksTable | null;
}

export type Principal = UserPrincipal | GuestPrincipal;

export const principalKey = (p: { type: string; id: string }) => `${p.type}:${p.id}`;

export const userPrincipal = (user: UsersTable): UserPrincipal => ({
  type: 'user',
  id: user.id,
  user,
});
