# 7. Render isolation

- **Status:** Proposed (from PRD §13; accept before M1)
- **Date:** 2026-12-01

## Context

Proof parses files that people upload: images, SVG, PDF, PSD, Illustrator files and, later, office documents and HTML packages. Parsers are the largest attack surface in the product (PRD §16), and a crafted file can exhaust memory or CPU, or exploit a parser bug.

## Decision

- Every parser runs in a **resource-capped child process**, never in a request handler. Each job gets a wall-clock timeout, a heap cap, a maximum input pixel count, a maximum PDF page count, zip-bomb guards and a temporary directory that is wiped afterwards (PRD §8.6).
- The production compose file runs renderers in a **separate container with no network and a read-only root filesystem** (`OPROOF_RENDER_MODE=container`).
- Renditions are a **cache**: they can be deleted and regenerated (`oproof render --rebuild`) and are never needed for a restore.

## Rejected

- Rendering in request handlers: one bad file takes down the server.
- A third-party render service: violates "no outbound calls" and data ownership.

## Consequences

- A small per-job process start-up cost.
- A fuzz corpus of malformed files runs in CI (M1 exit criterion).
