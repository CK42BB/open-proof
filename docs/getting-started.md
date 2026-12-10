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

### Explore the demo

On a fresh instance, `docker exec -it oproof oproof seed-demo` creates a fictional design studio (Harrow & Pine) with two clients, a dozen comments and a poster on its second version. It prints the sign-in details. Every demo account uses the same password.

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
3. **A sample project** (on unless you turn it off). It holds a web banner with three versions and a recorded decision, a four-page brochure and a 20-second video, all with comments from a fictional client, so you can see a finished review before you start your own. Delete it whenever you like.

You land on **Projects**. The card _Your first review in a minute_ ticks off four steps as you do them: upload a file, invite a reviewer, leave a comment, and record a decision. Close it when you're done.

## Review your first file

1. **New project**, give it a name. You're its manager. Use **People** to add your team as managers, contributors (upload and comment) or viewers (look only).
2. **Upload files**, drag them onto the page, or paste them. Each file becomes a proof. Large uploads can be paused and resume after a dropped connection.
3. Open a proof. Pick a tool on the left: **Comment** (C) for a pin, **Rectangle** (R), **Ellipse** (E), **Arrow** (A), **Draw** (D), or **Highlight text** (T) on PDFs. Click or drag on the artwork, write your comment, choose **Everyone** or **Internal only**, and post.
4. Everyone in the project sees new comments as they arrive. Reply, resolve or reopen from the comments panel on the right.
5. Fixed something? **New version** uploads the next version of the same proof. Comments that were still open move to it at the same spots; you choose for each one whether to keep it, resolve it, or leave it on the earlier version.

Keyboard only? Focus the artwork and press **Enter** to get a crosshair, move it with the arrow keys and press **Enter** to place the comment. Press **?** in the viewer for every shortcut.

## Next steps

- **Invite your team:** Administration → Invites → _Invite people_. Copy the link and send it; each link is shown once.
- **Turn on two-factor sign-in:** Your account → Security. Admins can require it for everyone.
- **Connect single sign-on:** see [Single sign-on](admin-guide.md#single-sign-on-oidc) in the admin guide.
- **Check the install:** `docker exec oproof oproof doctor`.
- **Install it as an app:** in Chrome or Edge, choose _Install_ in the address bar; on an iPhone or iPad, Share → _Add to Home Screen_. It opens in its own window, shows the unread count on its icon, and can show notifications.
- **Print the shortcuts:** open **/shortcuts** (or press `?` and choose _All shortcuts_) and print the page.
