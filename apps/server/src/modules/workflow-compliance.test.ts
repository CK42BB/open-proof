// SPDX-License-Identifier: AGPL-3.0-only
// Workflow and compliance (M4) over the public API: multi-stage reviews, waiting stages,
// on-behalf decisions, locks, templates (incl. apply on upload), reminders and escalation,
// labels, the activity timeline, search, approval certificates and retention.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeImage, makePdf } from '../test/fixtures.js';
import {
  Client,
  codeFrom,
  invite,
  lastMail,
  outbox,
  renders,
  setupOrg,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../test/helpers.js';
import { runRetention } from '../jobs/retention.js';
import { sendReminders } from '../jobs/workflow.js';
import { indexPdfText } from './search/service.js';
import { truncateIp } from './workflow/service.js';

let srv: TestServer;
let owner: Client;
let ana: { client: Client; me: { id: string } }; // project manager
let ben: { client: Client; me: { id: string } }; // contributor
let rita: { client: Client; me: { id: string } }; // internal reviewer, not in the project
let otto: { client: Client; me: { id: string } }; // not in the project at all
let projectId: string;

async function upload(c: Client, meta: Record<string, string>, file?: Buffer, name = 'banner.png') {
  const r = await tusUpload(c, { filename: name, ...meta }, file ?? (await makeImage(400, 300)));
  expect(r.status?.status).toBe('done');
  await renders(srv);
  return r.status!;
}

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const H = 3_600_000;

beforeAll(async () => {
  srv = await startTestServer({ RENDER_CONCURRENCY: '2' }, { SMTP_URL: 'outbox:' });
  owner = await setupOrg(srv);
  ana = await invite(owner, srv, 'ana');
  ben = await invite(owner, srv, 'ben');
  rita = await invite(owner, srv, 'rita');
  otto = await invite(owner, srv, 'otto');
  projectId = (await ana.client.post('/projects', { name: 'Harbour campaign' })).body.id;
  await ana.client.post(`/projects/${projectId}/members`, {
    userId: ben.me.id,
    role: 'contributor',
  });
}, 90_000);

afterAll(async () => {
  await srv?.close();
});

describe('multi-stage reviews', () => {
  let proofId: string;
  let versionId: string;
  let review: any;

  it('sends a proof through two stages; the second waits for its owner', async () => {
    const up = await upload(ben.client, { projectId });
    proofId = up.proofId;
    versionId = up.versionId;
    const r = await ben.client.post(`/proofs/${proofId}/review`, {
      stages: [
        { name: 'Internal', rule: 'any', reviewers: [{ userId: rita.me.id }] },
        {
          name: 'Client',
          rule: 'all',
          autoStart: false,
          lockOnApprove: true,
          deadlineHours: 48,
          reviewers: [{ email: 'cleo@client.test', name: 'Cleo Client' }],
        },
      ],
      onNewVersion: 'restart_stage',
      message: 'First round.',
    });
    expect(r.status).toBe(200);
    review = r.body.review;
    expect(review.stages.map((s: any) => [s.name, s.status])).toEqual([
      ['Internal', 'active'],
      ['Client', 'pending'],
    ]);
    expect(review.participants.map((p: any) => [p.person.name, p.stagePosition]).sort()).toEqual([
      ['Cleo Client', 1],
      ['Rita', 0],
    ]);
    // Only the first stage's reviewers are asked now.
    expect(outbox(srv).some((m) => m.to === 'cleo@client.test')).toBe(false);
    const d = await rita.client.post(`/proofs/${proofId}/decisions`, {
      versionId,
      decision: 'approved',
    });
    expect(d.status).toBe(200);
    // PRD C-2: the decision is in the audit log with the file's hash.
    const logged = await srv.ctx.db
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'decision.record')
      .where('target_id', '=', proofId)
      .executeTakeFirstOrThrow();
    expect(logged.actor_id).toBe(rita.me.id);
    expect(JSON.parse(logged.metadata)).toMatchObject({ decision: 'approved', version: 1 });
    review = (await ben.client.get(`/proofs/${proofId}/review`)).body;
    expect(review.stages.map((s: any) => s.status)).toEqual(['complete', 'pending']);
    expect(review.status).toBe('in_review');
  });

  it('refuses to move started stages or put a person in two stages', async () => {
    const [internal, client] = review.stages;
    const moved = await ben.client.put(`/proofs/${proofId}/workflow`, {
      stages: [
        { id: client.id, name: 'Client', reviewers: [{ email: 'cleo@client.test' }] },
        { id: internal.id, name: 'Internal', reviewers: [{ userId: rita.me.id }] },
      ],
    });
    expect(moved.status).toBe(409);
    const twice = await ben.client.put(`/proofs/${proofId}/workflow`, {
      stages: [
        { id: internal.id, name: 'Internal', reviewers: [{ userId: rita.me.id }] },
        {
          id: client.id,
          name: 'Client',
          reviewers: [{ userId: ana.me.id }, { userId: ana.me.id }],
        },
      ],
    });
    expect(twice.status).toBe(400);
    const stages = { stages: [{ name: 'X', reviewers: [] }] };
    // A reviewer sees the proof but can't change its review; an outsider doesn't see it.
    expect((await rita.client.put(`/proofs/${proofId}/workflow`, stages)).status).toBe(403);
    expect((await otto.client.put(`/proofs/${proofId}/workflow`, stages)).status).toBe(404);
  });

  it('starts the waiting stage by hand, with a due date from its deadline', async () => {
    const client = review.stages[1];
    const r = await ben.client.post(`/proofs/${proofId}/stages/${client.id}/start`, {
      message: 'Over to you.',
    });
    expect(r.status).toBe(200);
    const st = r.body.review.stages[1];
    expect(st.status).toBe('active');
    expect(Date.parse(st.dueAt) - Date.parse(st.startedAt)).toBe(48 * H);
    const mail = await lastMail(srv, 'cleo@client.test');
    expect(mail.text).toContain('Over to you.');
    expect(codeFrom(mail.text)).not.toBe('');
  });

  it('records a decision given by phone, then locks on final approval', async () => {
    const guest = review.participants.find((p: any) => p.person.name === 'Cleo Client').person;
    // Contributors who don't own the proof can't record for others.
    const nope = await rita.client.post(`/proofs/${proofId}/decisions/on-behalf`, {
      principalType: 'guest',
      principalId: guest.id,
      versionId,
      decision: 'approved',
      reason: 'Phone call',
    });
    expect(nope.status).toBe(403);
    // Someone outside the running stage can't be recorded.
    const wrong = await ana.client.post(`/proofs/${proofId}/decisions/on-behalf`, {
      principalType: 'user',
      principalId: rita.me.id,
      versionId,
      decision: 'approved',
      reason: 'Phone call',
    });
    expect(wrong.status).toBe(400);
    const r = await ana.client.post(`/proofs/${proofId}/decisions/on-behalf`, {
      principalType: 'guest',
      principalId: guest.id,
      versionId,
      decision: 'approved_with_changes',
      note: 'Fine, nudge the logo.',
      reason: 'Told me on the phone, 10:15',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      name: 'Cleo Client',
      email: 'cleo@client.test',
      recordedBy: { id: ana.me.id, name: 'Ana' },
      onBehalfReason: 'Told me on the phone, 10:15',
      stageName: 'Client',
    });
    const after = (await ben.client.get(`/proofs/${proofId}/review`)).body;
    expect(after.status).toBe('approved_with_changes');
    expect(after.lockedAt).not.toBeNull();
    expect(after.me.canUnlock).toBe(false); // ben is a contributor
    expect((await ana.client.get(`/proofs/${proofId}/review`)).body.me.canUnlock).toBe(true);
  });

  it('managers unlock and lock approved proofs; the timeline shows it all', async () => {
    expect((await ben.client.post(`/proofs/${proofId}/lock`, { reason: '' })).status).toBe(403);
    const u = await ana.client.post(`/proofs/${proofId}/unlock`, { reason: 'Typo fix' });
    expect(u.body.lockedAt).toBeNull();
    expect(u.body.me.canLock).toBe(true);
    const l = await ana.client.post(`/proofs/${proofId}/lock`, { reason: 'Sent to print' });
    expect(l.status).toBe(200);
    expect(l.body.lockedAt).not.toBeNull();
    // A second lock is refused (already locked).
    expect((await ana.client.post(`/proofs/${proofId}/lock`, {})).status).toBe(403);
    const types = (await ben.client.get(`/proofs/${proofId}/activity`)).body.items
      .map((a: any) => a.type)
      .reverse();
    for (const t of [
      'proof.created',
      'participant.added',
      'review.started',
      'stage.started',
      'decision.recorded',
      'stage.completed',
      'proof.locked',
      'proof.unlocked',
    ])
      expect(types).toContain(t);
    const onBehalf = (await ben.client.get(`/proofs/${proofId}/activity`)).body.items.find(
      (a: any) => a.type === 'decision.recorded' && a.data.onBehalf,
    );
    expect(onBehalf.actor.name).toBe('Ana');
    expect(onBehalf.data.reviewer).toBe('Cleo Client');
    // Paging.
    const first = (await ben.client.get(`/proofs/${proofId}/activity?limit=2`)).body.items;
    const next = (await ben.client.get(`/proofs/${proofId}/activity?before=${first[1].id}&limit=2`))
      .body.items;
    expect(next[0].id < first[1].id).toBe(true);
  });

  it('activity and certificates are internal: guests and outsiders get 404', async () => {
    const mail = await lastMail(srv, 'cleo@client.test');
    const g = new Client(srv);
    expect((await g.post('/guest/redeem', { code: codeFrom(mail.text) })).status).toBe(200);
    // Guests can't call these routes at all (401), so nothing reveals the proof's history.
    expect((await g.get(`/proofs/${proofId}/activity`)).status).toBe(401);
    expect((await g.post(`/proofs/${proofId}/certificates`, {})).status).toBe(401);
    expect((await otto.client.get(`/proofs/${proofId}/activity`)).status).toBe(404);
  });

  it('makes an approval certificate that verifies against the live record', async () => {
    const c = await ben.client.post(`/proofs/${proofId}/certificates`, {});
    expect(c.status).toBe(200);
    expect(c.body.matches).toBe(true);
    expect(c.body.decisions).toHaveLength(2);
    expect(c.body.versions[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    const pdf = await ben.client.get(`/certificates/${c.body.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.raw.headers['content-type']).toBe('application/pdf');
    expect(pdf.raw.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.raw.rawPayload.length).toBeGreaterThan(2000);
    const v = await ana.client.get(`/certificates/${c.body.id}`);
    expect(v.body).toMatchObject({ id: c.body.id, matches: true, digest: c.body.digest });
    expect((await otto.client.get(`/certificates/${c.body.id}`)).status).toBe(404);
    expect((await otto.client.get(`/certificates/${c.body.id}/pdf`)).status).toBe(404);
    expect((await ben.client.get(`/proofs/${proofId}/certificates`)).body.items).toHaveLength(1);
    // The record changes (unlock, then a new decision): the certificate no longer matches.
    await ana.client.post(`/proofs/${proofId}/unlock`, { reason: 'Re-check' });
    const internal = review.stages[0];
    void internal;
    const up = await upload(ben.client, { proofId });
    const rv = (await ben.client.get(`/proofs/${proofId}/review`)).body;
    expect(rv.stages[1].status).toBe('active'); // restart_stage reopened the last stage
    expect(up.versionId).not.toBe(versionId);
    const again = await ana.client.get(`/certificates/${c.body.id}`);
    expect(again.body.matches).toBe(false);
  });
});

describe('templates', () => {
  let orgTemplate: string;

  it('admins save org templates; project managers save project templates', async () => {
    const body = {
      name: 'Agency standard',
      stages: [
        { name: 'Creative lead', rule: 'any', reviewers: [{ userId: rita.me.id }] },
        { name: 'Client', autoStart: true, reviewers: [{ email: 'dana@client.test' }] },
      ],
    };
    expect((await ana.client.post('/workflow-templates', body)).status).toBe(403);
    const o = await owner.post('/workflow-templates', body);
    expect(o.status).toBe(200);
    expect(o.body).toMatchObject({ scope: 'org', canEdit: true });
    orgTemplate = o.body.id;
    const p = await ana.client.post('/workflow-templates', {
      ...body,
      name: 'Harbour quick',
      projectId,
      startOnUpload: true,
      stages: [{ name: 'Review', rule: 'all', reviewers: [{ userId: rita.me.id }] }],
    });
    expect(p.status).toBe(200);
    expect(p.body.scope).toBe('project');
    expect((await ben.client.post('/workflow-templates', { ...body, projectId })).status).toBe(403);
    const mine = (await ben.client.get(`/workflow-templates?projectId=${projectId}`)).body.items;
    expect(mine.map((t: any) => [t.name, t.canEdit])).toEqual([
      ['Agency standard', false],
      ['Harbour quick', false],
    ]);
    expect((await otto.client.get(`/workflow-templates/${p.body.id}`)).status).toBe(404);
    // Project default: applied (and started) on the next new proof.
    const d = await ana.client.patch(`/projects/${projectId}`, { defaultTemplateId: p.body.id });
    expect(d.body.defaultTemplateId).toBe(p.body.id);
  });

  it('a new proof gets the project default and starts its review on upload', async () => {
    const before = (await rita.client.get('/me/reviews')).body.items.length;
    const up = await upload(ben.client, { projectId }, await makeImage(320, 200), 'flyer.png');
    const r = (await ben.client.get(`/proofs/${up.proofId}/review`)).body;
    expect(r.stages.map((s: any) => [s.name, s.status])).toEqual([['Review', 'active']]);
    expect((await rita.client.get('/me/reviews')).body.items.length).toBe(before + 1);
  });

  it('applies a template to a proof whose review hasn’t started', async () => {
    await ana.client.patch(`/projects/${projectId}`, { defaultTemplateId: null });
    const up = await upload(ben.client, { projectId }, await makeImage(300, 300), 'poster.png');
    const a = await ben.client.post(`/proofs/${up.proofId}/workflow/apply`, {
      templateId: orgTemplate,
    });
    expect(a.status).toBe(200);
    expect(a.body.review.stages.map((s: any) => [s.name, s.status])).toEqual([
      ['Creative lead', 'pending'],
      ['Client', 'pending'],
    ]);
    expect(a.body.review.status).toBe('draft');
    // Org default template, set by admins, must be an org template.
    expect((await owner.patch('/admin/settings', { defaultTemplateId: 'nope' })).status).toBe(400);
    expect((await owner.patch('/admin/settings', { defaultTemplateId: orgTemplate })).status).toBe(
      200,
    );
    // Deleting a template clears defaults that pointed at it.
    expect((await owner.del(`/workflow-templates/${orgTemplate}`)).status).toBe(204);
    expect((await owner.get('/admin/settings')).body.defaultTemplateId).toBeNull();
  });
});

describe('reminders', () => {
  it('reminds undecided reviewers before, at and after the due date, then escalates once', async () => {
    const up = await upload(ben.client, { projectId }, await makeImage(200, 200), 'card.png');
    await ben.client.post(`/proofs/${up.proofId}/review`, {
      reviewers: [{ userId: rita.me.id }, { email: 'eve@client.test', name: 'Eve' }],
      dueAt: iso(20 * H),
    });
    // Nothing is due for this stage yet (it just started); flush other proofs' reminders.
    await sendReminders(srv.ctx);
    // The stage began 10 hours ago, so the "a day ahead" reminder (4 hours ago) is due.
    await srv.ctx.db
      .updateTable('proof_stages')
      .set({ started_at: iso(-10 * H) })
      .where('proof_id', '=', up.proofId)
      .execute();
    const count = () => outbox(srv).filter((m) => m.to === 'eve@client.test').length;
    await srv.ctx.tasks.idle(); // the invitation itself
    const base = count();
    expect(await sendReminders(srv.ctx)).toBe(1); // a day ahead
    await srv.ctx.tasks.idle();
    expect(count()).toBe(base + 1);
    expect((await lastMail(srv, 'eve@client.test')).subject).toMatch(/Reminder: card is due/);
    expect(await sendReminders(srv.ctx)).toBe(0); // only once
    // Rita decides; she's no longer reminded.
    await rita.client.post(`/proofs/${up.proofId}/decisions`, {
      versionId: up.versionId,
      decision: 'approved',
    });
    // Move the due date into the past: overdue and (after 72 hours) escalation.
    await srv.ctx.db
      .updateTable('proof_stages')
      .set({ due_at: iso(-80 * H), started_at: iso(-100 * H) })
      .where('proof_id', '=', up.proofId)
      .execute();
    const ritaBefore = outbox(srv).length;
    expect(await sendReminders(srv.ctx)).toBe(2); // overdue + escalate
    await srv.ctx.tasks.idle();
    expect((await lastMail(srv, 'eve@client.test')).subject).toMatch(/card is overdue/);
    const notes = (await ben.client.get('/notifications')).body.items;
    expect(notes[0].title).toMatch(/card is overdue in “Review”/);
    expect(notes[0].text).toMatch(/1 reviewer hasn’t decided/);
    expect(
      outbox(srv)
        .slice(ritaBefore)
        .some((m) => /rita/i.test(m.to)),
    ).toBe(false);
    expect(await sendReminders(srv.ctx)).toBe(0);
    const act = (await ben.client.get(`/proofs/${up.proofId}/activity`)).body.items;
    expect(act.filter((a: any) => a.type === 'reminder.sent')).toHaveLength(2);
  });
});

describe('labels', () => {
  it('admins define labels; contributors set them on proofs', async () => {
    expect((await ana.client.post('/labels', { name: 'Print', color: 2 })).status).toBe(403);
    const print = (await owner.post('/labels', { name: 'Print', color: 2 })).body;
    const social = (await owner.post('/labels', { name: 'Social', color: 6 })).body;
    expect((await owner.post('/labels', { name: 'Print', color: 3 })).status).toBe(409);
    expect((await owner.post('/labels', { name: 'White', color: 8 })).status).toBe(400);
    const up = await upload(ben.client, { projectId }, await makeImage(220, 200), 'label.png');
    const r = await ben.client.put(`/proofs/${up.proofId}/labels`, {
      labelIds: [social.id, print.id],
    });
    expect(r.status).toBe(200);
    expect(r.body.labels.map((l: any) => l.name)).toEqual(['Print', 'Social']);
    expect((await rita.client.put(`/proofs/${up.proofId}/labels`, { labelIds: [] })).status).toBe(
      404,
    );
    expect(
      (await ben.client.put(`/proofs/${up.proofId}/labels`, { labelIds: ['missing'] })).status,
    ).toBe(400);
    await owner.del(`/labels/${print.id}`);
    expect((await ben.client.get(`/proofs/${up.proofId}`)).body.labels).toEqual([
      { id: social.id, name: 'Social', color: 6 },
    ]);
    expect((await otto.client.get('/labels')).body.items.map((l: any) => l.name)).toEqual([
      'Social',
    ]);
  });
});

describe('search', () => {
  it('finds proofs, comments and PDF text the caller may see, best first', async () => {
    const pdf = makePdf([{ text: 'Quarterly forecast summary' }, { text: 'Appendix tables' }]);
    const up = await upload(ben.client, { projectId }, pdf, 'report.pdf');
    await indexPdfText(srv.ctx);
    const page = (await ben.client.get('/search?q=forecast')).body.items;
    expect(page[0]).toMatchObject({ kind: 'page', proofId: up.proofId, page: 0, versionNumber: 1 });
    expect(page[0].snippet.slice(page[0].marks[0][0], page[0].marks[0][1]).toLowerCase()).toBe(
      'forecast',
    );
    // Prefix search on the last word (search as you type).
    expect((await ben.client.get('/search?q=appen')).body.items[0]?.page).toBe(1);
    // Comments, incl. internal ones for internal people.
    const v = (await ben.client.get(`/proofs/${up.proofId}`)).body.currentVersion.id;
    await ben.client.post(`/versions/${v}/threads`, {
      page: 0,
      at: { x: 0.5, y: 0.5 },
      body: 'The kerning on the masthead is off',
      visibility: 'internal',
    });
    const hit = (await ana.client.get('/search?q=kerning masthead')).body.items[0];
    expect(hit).toMatchObject({ kind: 'comment', proofId: up.proofId, threadNumber: 1 });
    // Proof names.
    await ben.client.patch(`/proofs/${up.proofId}`, { name: 'Annual report' });
    expect((await ana.client.get('/search?q=annual')).body.items[0]).toMatchObject({
      kind: 'proof',
      proofName: 'Annual report',
    });
    // Nothing leaks: outsiders see nothing, guests can't search, odd input is safe.
    expect((await otto.client.get('/search?q=forecast')).body.items).toEqual([]);
    expect((await new Client(srv).get('/search?q=forecast')).status).toBe(401);
    expect((await ben.client.get('/search?q=%22%20OR%20*')).body.items).toEqual([]);
    expect(
      (await ben.client.get(`/search?q=forecast&projectId=${projectId}`)).body.items.length,
    ).toBeGreaterThan(0);
    // Deleted comments leave the index.
    const th = (await ben.client.get(`/versions/${v}/threads`)).body.items[0];
    await ben.client.del(`/comments/${th.comments[0].id}`);
    expect((await ana.client.get('/search?q=kerning')).body.items).toEqual([]);
  });
});

describe('retention', () => {
  it('archives quiet projects, removes previews, deletes (not under legal hold) and truncates IPs', async () => {
    const p = (await owner.post('/projects', { name: 'Old campaign' })).body.id;
    const up = await upload(owner, { projectId: p }, await makeImage(200, 150), 'old.png');
    await owner.post(`/proofs/${up.proofId}/review`, { reviewers: [{ userId: rita.me.id }] });
    await rita.client.post(`/proofs/${up.proofId}/decisions`, {
      versionId: up.versionId,
      decision: 'approved',
    });
    await srv.ctx.db
      .updateTable('projects')
      .set({ last_activity_at: iso(-40 * 24 * H) })
      .where('id', '=', p)
      .execute();
    await owner.patch('/admin/settings', { archiveAfterDays: 30 });
    let rep = await runRetention(srv.ctx);
    expect(rep.archived).toBe(1);
    expect((await owner.get(`/projects/${p}`)).body.project.status).toBe('archived');

    await owner.patch('/admin/settings', { purgeRenditionsAfterDays: 7 });
    await srv.ctx.db
      .updateTable('projects')
      .set({ archived_at: iso(-10 * 24 * H) })
      .where('id', '=', p)
      .execute();
    rep = await runRetention(srv.ctx);
    expect(rep.purgedVersions).toBe(1);
    const v = (await owner.get(`/proofs/${up.proofId}`)).body.currentVersion;
    expect(v.renderStatus).toBe('purged');
    // Unarchiving prepares them again.
    await owner.patch(`/projects/${p}`, { archived: false });
    await renders(srv);
    expect((await owner.get(`/proofs/${up.proofId}`)).body.currentVersion.renderStatus).toBe(
      'ready',
    );

    // Legal hold blocks deletion; releasing it lets retention delete.
    await owner.patch(`/projects/${p}`, { archived: true, legalHold: true });
    expect((await ana.client.patch(`/projects/${projectId}`, { legalHold: true })).status).toBe(
      403,
    );
    await srv.ctx.db
      .updateTable('projects')
      .set({ archived_at: iso(-400 * 24 * H) })
      .where('id', '=', p)
      .execute();
    await owner.patch('/admin/settings', { deleteArchivedAfterDays: 365 });
    rep = await runRetention(srv.ctx);
    expect(rep.deleted).toBe(0);
    await owner.patch(`/projects/${p}`, { legalHold: false });
    rep = await runRetention(srv.ctx);
    expect(rep.deleted).toBe(1);
    expect((await owner.get(`/projects/${p}`)).status).toBe(404);
    await owner.patch('/admin/settings', {
      archiveAfterDays: 0,
      purgeRenditionsAfterDays: 0,
      deleteArchivedAfterDays: 0,
    });

    // IP addresses on old decisions keep only their network.
    const d = await srv.ctx.db
      .selectFrom('decisions')
      .select(['id', 'ip'])
      .orderBy('id')
      .executeTakeFirstOrThrow();
    await srv.ctx.db
      .updateTable('decisions')
      .set({ created_at: iso(-400 * 24 * H), ip: '203.0.113.77' })
      .where('id', '=', d.id)
      .execute();
    rep = await runRetention(srv.ctx);
    expect(rep.ipsTruncated).toBeGreaterThanOrEqual(1);
    const after = await srv.ctx.db
      .selectFrom('decisions')
      .select('ip')
      .where('id', '=', d.id)
      .executeTakeFirstOrThrow();
    expect(after.ip).toBe('203.0.113.0');
    const audits = (await owner.get('/admin/audit?limit=200')).body.items.map((a: any) => a.action);
    for (const a of ['project.auto_archive', 'project.purge_previews', 'project.retention_delete'])
      expect(audits).toContain(a);
  });

  it('truncates IPv4, IPv6 and mapped addresses', () => {
    expect(truncateIp('198.51.100.23')).toBe('198.51.100.0');
    expect(truncateIp('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3::');
    expect(truncateIp('::ffff:192.0.2.128')).toBe('::ffff:192.0.2.0');
    expect(truncateIp('198.51.100.0')).toBe('198.51.100.0');
  });
});

describe('metrics', () => {
  it('serves Prometheus metrics when the operator turns them on, behind the token', async () => {
    const m = await startTestServer({ METRICS: 'true', METRICS_TOKEN: 'scrape-me' });
    try {
      const o = await setupOrg(m);
      const p = (await o.post('/projects', { name: 'M' })).body.id;
      const r = await tusUpload(o, { filename: 'a.png', projectId: p }, await makeImage(64, 64));
      expect(r.status?.status).toBe('done');
      await renders(m);
      expect((await m.app.inject({ url: '/metrics' })).statusCode).toBe(401);
      const res = await m.app.inject({
        url: '/metrics',
        headers: { authorization: 'Bearer scrape-me' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toMatch(/_render_queue_jobs\{status="queued"\} 0/);
      expect(res.body).toMatch(/_render_jobs_total\{format="png",status="done"\} 1/);
      expect(res.body).toMatch(/_objects\{kind="proofs"\} 1/);
    } finally {
      await m.close();
    }
    // Off by default.
    expect((await srv.app.inject({ url: '/metrics' })).statusCode).toBe(404);
  });
});
