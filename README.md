<h1 align="center">OpenProof</h1>

<p align="center">
  <strong>Self-hosted, open-source creative review and approval for teams of up to ~200 people.</strong><br>
  Version stacks, pinned and frame-accurate comments, compare, staged approvals and a decision record you own, in one container.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/CK42BB/open-proof/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/CK42BB/open-proof/actions/workflows/ci.yml/badge.svg"></a>
</p>

> **Status: early preview (milestone M1).** Upload images, SVGs and PDFs, review them in a zoomable viewer, and comment with pins and shapes in real time; open comments follow each new version. Accounts, SSO and the admin console are in place. External reviewers, approvals and compare arrive in M2. See the [build plan](docs/PLAN.md) and [status](docs/STATUS.md).

---

## Why

Agencies, in-house creative teams and marketing departments send work out for review all day. Feedback ends up in email threads and screenshots, or in a proofing service priced per seat that keeps your approval history on its servers.

OpenProof is built to be:

- **Complete for small teams.** No paid tier and no features held back.
- **Easy for reviewers.** An external reviewer opens a link and comments within a minute. No account, no install.
- **Trustworthy as evidence.** Every decision is tied to the exact file reviewed (SHA-256), the reviewer and the time, and you can export the record.
- **Trivial to operate.** SQLite and local disk by default. Postgres, S3, SMTP and an admin-supplied ffmpeg are optional.
- **Legally clean.** Original code, open formats, browser-native codecs, documented-API importers only.

OpenProof is part of the Open Suite, a family of independent, self-hosted products that share a design language and conventions. Each one runs on its own; you only install what you need.

## Quick start

```sh
docker run -d --name oproof -p 8081:8081 -v oproof-data:/data \
  -e OPROOF_PUBLIC_URL=http://localhost:8081 ghcr.io/ck42bb/oproof:latest
```

Open http://localhost:8081. The setup wizard creates your organization and owner account.

For a real deployment with HTTPS, use [`deploy/compose`](deploy/compose) (OpenProof behind Caddy). The [getting started guide](docs/getting-started.md) walks through it in about five minutes.

## Documentation

| Read this                                  | To                                                  |
| ------------------------------------------ | --------------------------------------------------- |
| [Getting started](docs/getting-started.md) | Install OpenProof and sign in for the first time    |
| [Admin guide](docs/admin-guide.md)         | Configure, secure, back up and upgrade an instance  |
| [API](docs/api/README.md)                  | Automate OpenProof with the REST and WebSocket APIs |
| [Architecture](docs/architecture.md)       | Understand how the code is organized                |
| [Development](docs/development.md)         | Run the code, add a feature, write tests            |
| [Product requirements](docs/PRD.md)        | See the full scope and the decisions behind it      |
| [Build plan](docs/PLAN.md)                 | See what ships in each milestone                    |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: every commit is signed off (DCO), and every dependency must pass the AGPL license gate. Security issues go through [SECURITY.md](SECURITY.md), never public issues.

## License

[AGPL-3.0-only](LICENSE). If you run a modified version for others over a network, offer them your source (the About link uses `OPROOF_SOURCE_URL`). Third-party notices are in [NOTICE](NOTICE).
