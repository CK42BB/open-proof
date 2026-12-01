# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Foundation (milestone M0): first-run setup wizard that asks what your team reviews most and sets the default viewer background; email and password sign-in; invites (email-bound or open, with domain restrictions); TOTP two-factor sign-in with recovery codes, which an organization can require (enforced by the server, not only the web app); session management; OpenID Connect single sign-on with PKCE; admin console for people, invites, organization settings and the audit log; light, dark and compact themes; a layout that works at 360 px.
- `oproof` CLI: `migrate`, `create-admin`, `reset-password`, `doctor`.
- REST API with a generated OpenAPI 3.1 document at `/api/v1/openapi.json`, and a WebSocket endpoint at `/api/v1/ws`.
- Container image, Docker Compose setup with Caddy, health (`/healthz`) and readiness (`/readyz`) endpoints.
- Brand corpus with generated design tokens and a `brand:check` lint that fails on color literals, hard-coded product names, banned words and low-contrast status colors.
