// SPDX-License-Identifier: AGPL-3.0-only
// Request-body schemas. The server validates with these; clients may use them for forms.
import { z } from 'zod';
import { Shape } from './geometry.js';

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

// ----- Proof domain (M1) -----

const name = z.string().trim().min(1, 'Enter a name').max(120);
const description = z.string().trim().max(4000);
const isoDate = z.iso.datetime({ offset: true });
export const projectRole = z.enum(['manager', 'contributor', 'viewer']);

export const CreateProjectInput = z.object({
  name,
  description: description.default(''),
  dueAt: isoDate.nullable().optional(),
});
export const UpdateProjectInput = z
  .object({ name, description, dueAt: isoDate.nullable(), archived: z.boolean() })
  .partial();

export const AddProjectMemberInput = z.object({ userId: id, role: projectRole });
export const UpdateProjectMemberInput = z.object({ role: projectRole });

export const CreateFolderInput = z.object({ name, parentId: id.nullable().optional() });
export const UpdateFolderInput = z
  .object({ name, parentId: id.nullable(), position: z.number().int().min(0).max(100_000) })
  .partial();

export const UpdateProofInput = z
  .object({ name, description, folderId: id.nullable(), dueAt: isoDate.nullable() })
  .partial();

/** Metadata a client sends when it starts a resumable upload (tus `Upload-Metadata`). */
export const UploadMetadata = z
  .object({
    filename: z.string().trim().min(1).max(255),
    projectId: id.optional(),
    folderId: id.optional(),
    proofId: id.optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .refine((m) => !!m.projectId !== !!m.proofId, {
    message: 'Send either projectId (new proof) or proofId (new version)',
  });

export const commentBody = z.string().trim().min(1, 'Write a comment').max(10_000);
export const annotationColor = z.number().int().min(1).max(8);

export const CreateThreadInput = z.object({
  page: z.number().int().min(0).max(100_000).default(0),
  /** Omit for a general comment that isn't placed on the artwork. */
  at: z
    .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
    .nullable()
    .default(null),
  shape: Shape.nullable().default(null),
  color: annotationColor.default(1),
  visibility: z.enum(['everyone', 'internal']).default('everyone'),
  body: commentBody,
});

export const UpdateThreadInput = z
  .object({
    status: z.enum(['open', 'resolved']),
    visibility: z.enum(['everyone', 'internal']),
    at: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
    shape: Shape.nullable(),
    color: annotationColor,
  })
  .partial();

export const CreateCommentInput = z.object({ body: commentBody });
export const UpdateCommentInput = z.object({ body: commentBody });

export const CarryForwardInput = z.object({
  items: z
    .array(z.object({ threadId: id, action: z.enum(['carry', 'resolve', 'leave']) }))
    .max(5000),
});
