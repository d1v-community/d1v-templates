# Jobs and cron (jobs.d1v.ai)

d1v Jobs calls your app back over HTTPS:

- **Delayed jobs:** one request to a route at a given time (reminders, trial-ending emails, follow-ups), retried until it succeeds.
- **Crons:** a request to a route on a schedule, declared in `d1v.json`.

Every delivery is signed with your project's `D1V_CRON_SECRET`. Enable Jobs for the project, then refresh `.env`:

```bash
d1v project ensure jobs --project-id <id>
d1v init . --project-id <id>
```

d1v injects:

```env
D1V_JOBS_API_URL=https://jobs.d1v.ai/v1
D1V_JOBS_TOKEN=jobs_live_xxx     # server only; live: counts toward the quota, path -> production URL
D1V_JOBS_TEST_TOKEN=jobs_test_xxx # server only; development / preview only, path -> development URL
D1V_CRON_SECRET=whsec_xxx        # server only; verifies deliveries
```

`app/services/jobs.server.ts` wraps the API. It retries `429` and `502`/`503`/`504` using `Retry-After` and throws `JobsError` with `status`, `code` and `details`.

## Delayed job: a reminder

```ts
import { cancelJob, scheduleJob } from "~/services/jobs.server";

// Include the time in the key: a key is unique forever, even after the job is canceled.
const reminderKey = (booking: { id: string; startsAt: Date }) =>
  `booking-${booking.id}-reminder-${booking.startsAt.getTime()}`;

export async function scheduleReminder(booking: { id: string; startsAt: Date }) {
  await scheduleJob({
    path: "/api/jobs/booking-reminder",               // a route in this app
    runAt: new Date(booking.startsAt.getTime() - 24 * 3600 * 1000),
    body: { bookingId: booking.id },
    idempotencyKey: reminderKey(booking),            // safe to call twice
  });
}

// When the booking moves: cancel the old reminder, schedule a new one.
export async function moveBooking(old: { id: string; startsAt: Date }, next: { id: string; startsAt: Date }) {
  await cancelJob({ key: reminderKey(old) });         // already canceled = success
  await scheduleReminder(next);
}
```

- `scheduleJob({ path | url, runAt | delaySeconds, body, headers, method, idempotencyKey, maxAttempts, timeoutSeconds })`. Omit `runAt` and `delaySeconds` to run now. `path` resolves against the development URL for test tokens and the production URL for live tokens.
- Scheduling an `idempotencyKey` that exists returns that job with `existing: true`, whatever its state.
- `getJob(ref)`, `rescheduleJob(ref, { runAt | delaySeconds, body?, headers? })`, `cancelJob(ref)` and `listJobs({ status, limit, cursor })`. `ref` is a job id (`"job_…"`), `{ id }` or `{ key }`.
- `rescheduleJob` only works while the job is `scheduled` or `retrying`, otherwise `JobsError` 409 `CONFLICT`. `cancelJob` on a finished job is also 409; on an unknown key it is 404.

## Cron: d1v.json

Declare crons in `d1v.json` at the project root and sync them:

```jsonc
{
  "crons": [
    { "name": "cleanup", "path": "/api/cron/cleanup", "schedule": "*/5 * * * *" },
    { "name": "digest", "path": "/api/cron/digest", "schedule": "0 9 * * 1", "timezone": "Asia/Shanghai" }
  ]
}
```

```bash
d1v cron sync
```

- `schedule`: 5-field cron (`*`, `a-b`, `*/n`, lists), `@hourly`, `@daily`, `@weekly`, `@monthly`, or `every 5m` / `every 2h`.
- Optional per cron: `timezone` (default `UTC`), `target` (`production` or `development`), `method` (`POST` or `GET`), `body`, `retry` (default `false` = one attempt; `true` = up to 3).
- Sync replaces the crons that came from `d1v.json` (matched by `name`) and leaves crons created in the dashboard alone.
- A tick is skipped while the previous run of that cron is still running.

## Receiving a delivery

`app/routes/api.cron.example.ts` is a working receiver at `POST /api/cron/example`. Copy it for each job or cron route:

```ts
import { verifyD1vRequest } from "~/services/jobs.server";

export async function action({ request }: { request: Request }) {
  const verified = await verifyD1vRequest(request);
  if (!verified.ok) return Response.json({ error: verified.reason }, { status: verified.status });

  const { bookingId } = verified.json<{ bookingId: string }>();
  const booking = await findBooking(bookingId);
  if (!booking || booking.canceled) return new Response("gone", { status: 410 }); // stop, don't retry

  await sendReminderOnce(booking, verified.jobId); // dedupe on jobId
  return Response.json({ ok: true });
}
```

- `verifyD1vRequest(request)` reads the body and checks `X-D1V-Signature: t=<unix>,v1=<hex>`: HMAC-SHA256 of `` `${t}.${rawBody}` `` with `D1V_CRON_SECRET`, within 300 seconds. Without a signature header it accepts `Authorization: Bearer <D1V_CRON_SECRET>`.
- It returns `{ ok: true, rawBody, json(), jobId, deliveryId, attempt, cronId, scheduledAt, mode }` or `{ ok: false, status: 401, reason }`. The body is already read: use `rawBody` / `json()`, not `request.json()`.
- Do the work, then answer within 30 seconds. Offload long work and return.
- Test your route locally: `curl -X POST http://localhost:5173/api/cron/example -H "Authorization: Bearer $D1V_CRON_SECRET" -d '{}'`.

### Retries and idempotency

- Delivery is **at least once**. The same job can arrive twice; dedupe on `X-D1V-Job-Id` (`verified.jobId`), e.g. a unique column `processed_job_id` or a `sent_at` check.
- `2xx` = success. Redirects (3xx) are failures and are not followed.
- `410 Gone` = stop: the job becomes `failed` with `lastError: "gone"` and is not retried.
- Anything else (non-2xx, timeout, network error) is retried: 30s, 2m, 10m, 30m, 1h, 3h, 6h, 12h, then daily, until `maxAttempts`. A `Retry-After` header in your response overrides the wait.

## Test and live tokens

| Token | Where | Behavior |
|---|---|---|
| `jobs_live_…` in `D1V_JOBS_TOKEN` | every environment | Counts toward the plan quota. `path` targets the production URL, even when called from development. |
| `jobs_test_…` in `D1V_JOBS_TEST_TOKEN` | development / preview | Free, 1,000 deliveries per project per UTC day, delays up to 7 days. `path` targets the development URL. |

`app/services/jobs.server.ts` reads `D1V_JOBS_TOKEN`. To have callbacks reach your development app while you build, set `D1V_JOBS_TOKEN` to the value of `D1V_JOBS_TEST_TOKEN` in your local `.env`. Projects created before December 2026 may still have a `jobs_test_…` value in `D1V_JOBS_TOKEN`; releasing to production swaps it for the live token.

`D1V_CRON_SECRET` is the same in both. Deliveries carry `X-D1V-Mode: test|live` (`verified.mode`).

## Plan limits

| | free | build | launch |
|---|---|---|---|
| Included live deliveries / month | 30,000 | 1,000,000 | 10,000,000 |
| Crons per project | 3 | 50 | 500 |
| Cron min interval | 5 min | 60 s | 60 s |
| Max delay | 7 days | 365 days | 365 days |
| Max attempts per job | 3 | 10 | 20 |
| Max body | 64 KB | 1 MB | 1 MB |
| Log retention | 3 days | 14 days | 30 days |

Every attempt counts as a delivery. Overage is $1.00 per 100,000 deliveries, charged to the project's billing wallet. Going over a limit returns `JobsError` 403 `PLAN_LIMIT` with `details: { limit, value, plan }`.

## Errors

| `code` | Status | Meaning |
|---|---|---|
| `UNAUTHORIZED` | 401 | `D1V_JOBS_TOKEN` missing or invalid |
| `VALIDATION_FAILED` | 400 | Bad request body |
| `HOST_NOT_ALLOWED` | 400 | `url` host is not one of the project's hosts (`details.allowedHosts`); use `path` |
| `NOT_FOUND` | 404 | No such job or cron |
| `CONFLICT` | 409 | The job's state doesn't allow the change |
| `QUOTA_EXCEEDED` | 402 | Over the included quota and billing is blocked |
| `PLAN_LIMIT` | 403 | Over a plan limit |
| `TEST_QUOTA_EXCEEDED` | 429 | Daily test cap reached (`retryAfterSeconds`) |
| `RATE_LIMITED` | 429 | Too many API calls |

## Docs

- Dashboard (jobs, delivery log, resend, crons, usage): https://jobs.d1v.ai
- Agent quickstart: https://jobs.d1v.ai/llms.txt
- API spec: https://jobs.d1v.ai/openapi.json
