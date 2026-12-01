// SPDX-License-Identifier: AGPL-3.0-only
// Request-body schemas. The server validates with these; clients may use them for forms.
import { z } from 'zod';

export const password = z.string().min(10, 'Passwords must be at least 10 characters').max(256);
export const email = z.string().trim().toLowerCase().email().max(254);
export const displayName = z.string().trim().min(1).max(80);
export const id = z.string().min(1).max(64);
export const role = z.enum(['owner', 'admin', 'member', 'bot']);
export const reviewFocus = z.enum(['images', 'documents', 'video', 'mixed']);
export const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Enter a domain such as example.com');

export const SetupInput = z.object({
  orgName: z.string().trim().min(1).max(80),
  email,
  displayName,
  password,
  reviewFocus: reviewFocus.default('mixed'),
  sampleProject: z.boolean().default(true),
});

export const LoginInput = z.object({
  email: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(256),
  totp: z.string().trim().max(32).optional(),
});

export const RegisterInput = z.object({
  inviteCode: z.string().min(1).max(128),
  email,
  displayName,
  password,
});

export const ChangePasswordInput = z.object({
  currentPassword: z.string().max(256).optional(),
  newPassword: password,
});

export const TotpEnableInput = z.object({
  secret: z.string().min(16).max(64),
  code: z.string().max(12),
});
export const TotpDisableInput = z.object({ code: z.string().max(32) });

export const UpdateProfileInput = z
  .object({
    displayName,
    timezone: z.string().trim().max(64),
    preferences: z
      .object({
        theme: z.enum(['system', 'light', 'dark']),
        density: z.enum(['comfortable', 'compact']),
      })
      .partial(),
  })
  .partial();

export const CreateInviteInput = z.object({
  role: z.enum(['admin', 'member']).default('member'),
  email: email.optional(),
  maxUses: z.number().int().min(1).max(1000).optional(),
  expiresInDays: z.number().int().min(1).max(90).default(7),
});

export const UpdateUserInput = z
  .object({
    role: z.enum(['owner', 'admin', 'member']),
    deactivated: z.boolean(),
  })
  .partial();

export const UpdateOrgSettingsInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    allowSignupDomains: z.array(domain).max(50),
    require2fa: z.boolean(),
    ssoOnly: z.boolean(),
    reviewFocus,
    defaultCanvas: z.enum(['neutral-gray', 'dark-gray', 'black', 'white', 'checker']),
    maxUploadMb: z.number().int().min(1).max(1_048_576),
  })
  .partial();
