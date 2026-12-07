// SPDX-License-Identifier: AGPL-3.0-only
// `oproof seed-demo`: fills an EMPTY instance with a fictional agency ("Harrow & Pine Studio")
// and two fictional clients, so people can explore the product and docs screenshots look real.
// Everything goes through the public API (in-process), exactly as the web app would do it.
// Every person, company, address and comment here is invented.
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped API responses, read only by this seed */
import { product } from '@opensuite/brand';
import type { BuiltApp } from '../app.js';
import { cataloguePdf, logoSvg, menuPdf, poster, socialSquare, story } from './artwork.js';

export const DEMO_EMAIL = 'demo@harrowpine.example';
const DOMAIN = 'harrowpine.example';

class Session {
  cookie = '';
  constructor(
    private built: BuiltApp,
    readonly ip: string,
  ) {}

  async req<T = any>(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await this.built.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      remoteAddress: this.ip,
      payload: body === undefined ? undefined : Buffer.isBuffer(body) ? body : (body as object),
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(method !== 'GET' ? { [product.csrfHeader.toLowerCase()]: '1' } : {}),
        ...headers,
      },
    });
    const set = res.headers['set-cookie'];
    for (const c of Array.isArray(set) ? set : set ? [set] : []) {
      const [pair] = c.split(';');
      if (pair?.startsWith(`${product.sessionCookie}=`)) this.cookie = pair;
    }
    if (res.statusCode >= 400)
      throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body.slice(0, 300)}`);
    return { body: (res.body ? JSON.parse(res.body) : null) as T, headers: res.headers };
  }

  post = <T = any>(url: string, body: unknown = {}) =>
    this.req<T>('POST', url, body).then((r) => r.body);
  patch = <T = any>(url: string, body: unknown = {}) =>
    this.req<T>('PATCH', url, body).then((r) => r.body);
  get = <T = any>(url: string) => this.req<T>('GET', url).then((r) => r.body);
  put = <T = any>(url: string, body: unknown = {}) =>
    this.req<T>('PUT', url, body).then((r) => r.body);

  /** Upload through the tus endpoint, like the browser does. */
  async upload(meta: Record<string, string | undefined>, bytes: Buffer) {
    const enc = Object.entries(meta)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k} ${Buffer.from(v!).toString('base64')}`)
      .join(',');
    const created = await this.req('POST', '/uploads', undefined, {
      'tus-resumable': '1.0.0',
      'upload-length': String(bytes.length),
      'upload-metadata': enc,
    });
    const url = String(created.headers.location).replace('/api/v1', '');
    await this.req('PATCH', url, bytes, {
      'tus-resumable': '1.0.0',
      'upload-offset': '0',
      'content-type': 'application/offset+octet-stream',
    });
    return this.get<{ proofId: string; versionId: string }>(url);
  }
}

interface Person {
  key: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
}

const PEOPLE: Person[] = [
  { key: 'demo', name: 'Maya Okafor', role: 'owner' },
  { key: 'theo', name: 'Theo Lindqvist', role: 'member' },
  { key: 'ines', name: 'Ines Moreau', role: 'member' },
  { key: 'sam', name: 'Sam Delgado', role: 'member' },
  { key: 'lena', name: 'Lena Fischer', role: 'admin' },
];

type Pt = { x: number; y: number };
const rect = (a: Pt, b: Pt) => ({ type: 'rect', a, b });
const ellipse = (a: Pt, b: Pt) => ({ type: 'ellipse', a, b });
const arrow = (from: Pt, to: Pt) => ({ type: 'arrow', from, to });

export async function seedDemo(built: BuiltApp, opts: { password: string }) {
  const ctx = built.ctx;
  let ipSeq = 0;
  const session = () => new Session(built, `10.77.0.${++ipSeq}`);
  const info = await session().get<{ setupRequired: boolean }>('/info');
  if (!info.setupRequired)
    throw new Error(
      'This instance already has an organization. seed-demo only fills an empty instance.',
    );

  // People
  const s: Record<string, Session> = {};
  const ids: Record<string, string> = {};
  s.demo = session();
  const setup = await s.demo.post('/setup', {
    orgName: 'Harrow & Pine Studio',
    email: DEMO_EMAIL,
    displayName: 'Maya Okafor',
    password: opts.password,
    reviewFocus: 'images',
    sampleProject: false,
  });
  ids.demo = setup.me.id;
  for (const p of PEOPLE.slice(1)) {
    const inv = await s.demo.post('/invites', { role: p.role === 'admin' ? 'admin' : 'member' });
    s[p.key] = session();
    const r = await s[p.key]!.post('/auth/register', {
      inviteCode: inv.code,
      email: `${p.key}@${DOMAIN}`,
      displayName: p.name,
      password: opts.password,
    });
    ids[p.key] = r.me.id;
  }
  const S = (k: string) => s[k]!;

  // Projects
  const tidewell = await S('demo').post('/projects', {
    name: 'Tidewell Coffee · Spring launch',
    description: 'Posters, menu and social for the April launch of the new pour-over range.',
  });
  for (const [k, role] of [
    ['theo', 'contributor'],
    ['ines', 'contributor'],
    ['sam', 'manager'],
  ] as const)
    await S('demo').post(`/projects/${tidewell.id}/members`, { userId: ids[k], role });
  const print = await S('demo').post(`/projects/${tidewell.id}/folders`, { name: 'Print' });
  const social = await S('demo').post(`/projects/${tidewell.id}/folders`, { name: 'Social' });

  const northvane = await S('sam').post('/projects', {
    name: 'Northvane Bicycles · 2027 catalogue',
    description: 'Twelve-page product catalogue for dealers.',
  });
  for (const [k, role] of [
    ['theo', 'contributor'],
    ['ines', 'contributor'],
  ] as const)
    await S('sam').post(`/projects/${northvane.id}/members`, { userId: ids[k], role });

  const archived = await S('demo').post('/projects', {
    name: 'Harrow & Pine · Studio website',
    description: 'Our own site refresh. Shipped in January.',
  });
  await S('demo').patch(`/projects/${archived.id}`, { archived: true });

  // Files
  const posterV1 = await S('theo').upload(
    { filename: 'Spring launch poster.jpg', projectId: tidewell.id, folderId: print.id },
    await poster(1),
  );
  const menu = await S('theo').upload(
    { filename: 'Spring menu.pdf', projectId: tidewell.id, folderId: print.id },
    await menuPdf(),
  );
  const square = await S('ines').upload(
    { filename: 'Cold brew square.png', projectId: tidewell.id, folderId: social.id },
    await socialSquare(),
  );
  await S('ines').upload(
    { filename: 'Slow mornings story.png', projectId: tidewell.id, folderId: social.id },
    await story(),
  );
  await S('theo').upload({ filename: 'Tidewell logo.svg', projectId: tidewell.id }, logoSvg());
  const catalogue = await S('theo').upload(
    { filename: 'Northvane catalogue.pdf', projectId: northvane.id },
    await cataloguePdf(1),
  );
  await ctx.renders.idle(10 * 60_000, { includeDelayed: true });

  // Feedback on the poster (v1)
  const thread = (who: string, versionId: string, body: Record<string, unknown>) =>
    S(who).post(`/versions/${versionId}/threads`, body);
  const reply = (who: string, threadId: string, body: string) =>
    S(who).post(`/threads/${threadId}/comments`, { body });

  const headline = await thread('demo', posterV1.versionId, {
    shape: rect({ x: 0.07, y: 0.735 }, { x: 0.93, y: 0.81 }),
    color: 1,
    body: 'The headline feels too quiet next to the waves. Can we push the weight?',
  });
  await reply('theo', headline.id, 'Yes, trying the heavy cut in v2.');
  const date = await thread('ines', posterV1.versionId, {
    shape: ellipse({ x: 0.07, y: 0.82 }, { x: 0.62, y: 0.86 }),
    color: 2,
    body: 'Launch date is April 12, not 14.',
  });
  await reply('sam', date.id, 'Confirmed with Tidewell this morning: the 12th.');
  await thread('lena', posterV1.versionId, {
    shape: arrow({ x: 0.3, y: 0.17 }, { x: 0.07, y: 0.08 }),
    color: 6,
    body: 'Logo sits too close to the edge. It needs room for the print trim.',
  });
  const cupThread = await thread('sam', posterV1.versionId, {
    at: { x: 0.5, y: 0.47 },
    color: 4,
    body: 'The client loves the cup. Keep it exactly as it is.',
  });
  await S('demo').patch(`/threads/${cupThread.id}`, { status: 'resolved' });
  await thread('demo', posterV1.versionId, {
    at: { x: 0.12, y: 0.962 },
    color: 7,
    visibility: 'internal',
    body: 'Internal: their Quay Street lease isn’t signed yet. Check the address before we print.',
  });
  await thread('sam', posterV1.versionId, {
    body: 'Can we add a call to action? They want people to come in for a free tasting.',
  });

  // Other files
  await thread('ines', square.versionId, {
    shape: rect({ x: 0.06, y: 0.07 }, { x: 0.66, y: 0.26 }),
    color: 3,
    body: 'The second line runs into the circle. Move the circle right or shrink it a little.',
  });
  await thread('ines', menu.versionId, {
    page: 1,
    shape: rect({ x: 0.08, y: 0.36 }, { x: 0.92, y: 0.42 }),
    color: 1,
    body: 'Kenya Nyeri is 6.20 now.',
  });
  await thread('demo', menu.versionId, {
    page: 0,
    at: { x: 0.5, y: 0.25 },
    color: 4,
    body: 'Cover is lovely.',
  });
  const price = await thread('sam', catalogue.versionId, {
    page: 3,
    shape: rect({ x: 0.52, y: 0.53 }, { x: 0.86, y: 0.62 }),
    color: 1,
    body: 'Lumen E price changed to 2,390. See the dealer email in the brief.',
  });
  await reply('theo', price.id, 'Updating it now.');

  // Version 2 of the poster: open comments carry forward
  const posterV2 = await S('theo').upload(
    {
      filename: 'Spring launch poster v2.jpg',
      proofId: posterV1.proofId,
      note: 'Heavier headline, logo moved in, date fixed, call to action added.',
    },
    await poster(2),
  );
  await ctx.renders.idle(10 * 60_000, { includeDelayed: true });
  const onV2 = await S('theo').get<{ items: Array<{ id: string; rootId: string }> }>(
    `/versions/${posterV2.versionId}/threads`,
  );
  const placed = (rootId: string) => onV2.items.find((t) => t.rootId === rootId)!;
  await reply('theo', placed(headline.id).id, 'Done in v2: heavy weight.');
  await reply('demo', placed(headline.id).id, 'Much better.');
  await S('ines').patch(`/threads/${placed(date.id).id}`, { status: 'resolved' });

  // Labels, and the studio's usual two-step approval saved as a template.
  const printLabel = await S('demo').post<{ id: string }>('/labels', { name: 'Print', color: 2 });
  const socialLabel = await S('demo').post<{ id: string }>('/labels', { name: 'Social', color: 6 });
  await S('demo').post('/labels', { name: 'Needs legal', color: 1 });
  for (const id of [posterV1.proofId, menu.proofId])
    await S('demo').put(`/proofs/${id}/labels`, { labelIds: [printLabel.id] });
  await S('demo').put(`/proofs/${square.proofId}/labels`, { labelIds: [socialLabel.id] });
  const stages = [
    { name: 'Studio', rule: 'any', reviewers: [{ userId: ids.ines }] },
    {
      name: 'Tidewell',
      rule: 'decision_maker',
      deadlineHours: 72,
      lockOnApprove: true,
      reviewers: [{ email: 'rosa@tidewell.example', name: 'Rosa Alvarez', role: 'decision_maker' }],
    },
  ];
  await S('demo').post('/workflow-templates', {
    name: 'Studio, then client',
    description: 'A designer signs off first; then the client’s decision maker.',
    projectId: null,
    stages,
  });

  // The poster is out for review in two stages: Ines (studio) approved with changes, so it
  // moved on to the client's marketing lead (a guest who decides), who hasn't decided yet.
  await S('demo').post(`/proofs/${posterV1.proofId}/review`, {
    stages,
    dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    message: 'v2: heavier headline and a warmer cup. Please decide by Friday.',
  });
  const review = await S('ines').get<{ openThreadCount: number }>(
    `/proofs/${posterV1.proofId}/review`,
  );
  await S('ines').post(`/proofs/${posterV1.proofId}/decisions`, {
    versionId: posterV2.versionId,
    decision: 'approved_with_changes',
    note: 'Fine once the cup color is settled.',
    confirmOpenComments: review.openThreadCount,
  });

  return {
    email: DEMO_EMAIL,
    password: opts.password,
    people: PEOPLE.length,
    projects: 3,
    proofs: 6,
  };
}
