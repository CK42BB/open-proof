# Getting started

This page gets OpenProof running and gets you signed in, in about five minutes.

## What you need

- A Linux server or VM with Docker. 1 vCPU and 2 GB RAM is enough for image and PDF review; plan on 2 vCPU and 4 GB if you review video.
- For HTTPS: a domain name pointing at the server, with ports 80 and 443 open.

## Try it locally

```sh
docker run -d --name oproof -p 8081:8081 -v oproof-data:/data \
  -e OPROOF_PUBLIC_URL=http://localhost:8081 ghcr.io/ck42bb/oproof:latest
```

Open http://localhost:8081.

## Install for your team (HTTPS)

```sh
git clone https://github.com/CK42BB/open-proof.git
cd open-proof/deploy/compose
cp .env.example .env        # set OPROOF_DOMAIN=proof.yourcompany.com
docker compose up -d
```

Caddy gets a certificate automatically. Open `https://proof.yourcompany.com`.

## First run

The setup wizard asks for:

1. **Your organization and owner account.** You'll sign in with this email and password. Use a password manager.
2. **What you review most:** images, documents, video and audio, or a mix. This sets defaults such as the viewer background. You can change it later in **Administration → Organization**.

You land on the home page with a short checklist.

## Next steps

- **Invite your team:** Administration → Invites → _Invite people_. Copy the link and send it; each link is shown once.
- **Turn on two-factor sign-in:** Your account → Security. Admins can require it for everyone.
- **Connect single sign-on:** see [Single sign-on](admin-guide.md#single-sign-on-oidc) in the admin guide.
- **Check the install:** `docker exec oproof oproof doctor`.
