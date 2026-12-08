# Webhooks

Webhooks tell another system when something happens in OpenProof. Admins set them up in **Administration → Integrations → Webhooks**, for the whole organization or one project, and choose the events.

## Request

Each event is a `POST` with a JSON body in the Open Suite envelope:

```json
{
  "id": "01JF…",
  "type": "decision.created",
  "createdAt": "2026-12-08T10:15:00.000Z",
  "product": "oproof",
  "data": { "proof": { "id": "…", "name": "Spring banner", "projectId": "…", "status": "in_review", "url": "https://proof.example.com/proofs/…" }, "decision": { … } }
}
```

Headers:

| Header              | Value                                                         |
| ------------------- | ------------------------------------------------------------- |
| `X-Suite-Signature` | `v1=<hex HMAC-SHA256(secret, timestamp + "." + body)>`        |
| `X-Suite-Timestamp` | Unix seconds when it was signed                               |
| `X-Suite-Event`     | The event type                                                |
| `X-Suite-Delivery`  | The delivery id; the same on retries (use it to de-duplicate) |

### Check the signature

Compute the HMAC over the timestamp, a dot and the raw body, compare in constant time, and reject timestamps more than 5 minutes from your clock:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(secret, rawBody, headers) {
  const ts = headers['x-suite-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = 'v1=' + createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const got = headers['x-suite-signature'] ?? '';
  return got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}
```

The secret is shown once, when the webhook is created or given a new secret.

## Events

| Event              | `data`                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `proof.created`    | `proof`, `version` (the first version)                                                                                                    |
| `version.created`  | `proof`, `version` (`id`, `number`, `sha256`, `fileName`, `size`, `mime`, `renderStatus`)                                                 |
| `render.ready`     | `proof`, `version`                                                                                                                        |
| `render.failed`    | `proof`, `version` with `renderError`                                                                                                     |
| `comment.created`  | `proof`, `versionId`, `thread` (`id`, `number`, `visibility`, `page`, `frames`, `ms`), `comment` (`id`, `body`, `createdAt`, `author`)    |
| `thread.resolved`  | `proof`, `thread`, `by`                                                                                                                   |
| `decision.created` | `proof`, `decision` (`decision`, `note`, `versionNumber`, `versionSha256`, `stage`, `by`, `recordedByUserId`, `openThreads`, `createdAt`) |
| `stage.completed`  | `proof`, `stage` (`id`, `name`, `position`, `outcome`)                                                                                    |
| `proof.approved`   | `proof`                                                                                                                                   |
| `ping`             | Sent by **Send a test** only                                                                                                              |

People appear as `{ type, id, name }`, never with an email address. Internal comments are included with `thread.visibility: "internal"`; filter them out before showing anything to clients.

## Delivery and retries

Any 2xx answer within 10 seconds counts as delivered. Otherwise the delivery is retried after 1, 5, 30, 120, 360 and 1,440 minutes. After 20 failed deliveries in a row the webhook is turned off and admins see why; turn it on again once the receiver is fixed. **Deliveries** lists the last 30 days, and a failed one can be sent again.

Webhook addresses on private networks (10.x, 192.168.x, localhost…) are refused unless the server's admin allowed that host with `OPROOF_OUTBOUND_PRIVATE_HOSTS`.
