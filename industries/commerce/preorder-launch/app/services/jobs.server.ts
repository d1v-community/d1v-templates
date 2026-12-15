/**
 * d1v Jobs client (server only).
 *
 * d1v Jobs calls your project back over HTTPS: once at a given time (delayed jobs) or on a
 * schedule (crons from d1v.json). Every delivery is signed with D1V_CRON_SECRET.
 * `d1v project ensure jobs` injects D1V_JOBS_API_URL, D1V_JOBS_TOKEN and D1V_CRON_SECRET.
 * Guide: docs/JOBS.md
 *
 *   import { scheduleJob, cancelJob, verifyD1vRequest } from "~/services/jobs.server";
 *   await scheduleJob({ path: "/api/jobs/remind", runAt, body: { bookingId }, idempotencyKey: `booking-${id}-remind` });
 *   await cancelJob({ key: `booking-${id}-remind` });
 *
 *   // In the route that receives the callback:
 *   const verified = await verifyD1vRequest(request);
 *   if (!verified.ok) return new Response(verified.reason, { status: verified.status });
 */

export type JobStatus = "scheduled" | "running" | "retrying" | "succeeded" | "failed" | "canceled";
export type JobMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type JobMode = "test" | "live";

export type Job = {
  id: string;
  key: string | null;
  mode: JobMode;
  source: "api" | "cron" | "replay";
  cronId: string | null;
  replayOf: string | null;
  url: string;
  method: JobMethod;
  runAt: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Only on getJob(): the stored body (as a string) and headers. */
  body?: string | null;
  headers?: Record<string, string>;
  /** true when scheduleJob() found an existing job with the same idempotencyKey. */
  existing?: boolean;
  [key: string]: unknown;
};

/** A job id ("job_…"), or an explicit `{ id }` / `{ key }` (the idempotency key). */
export type JobRef = string | { id: string } | { key: string };

export class JobsError extends Error {
  status: number;
  code?: string;
  details?: unknown;
  retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    extra?: { code?: string; details?: unknown; retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = "JobsError";
    this.status = status;
    this.code = extra?.code;
    this.details = extra?.details;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
  }
}

const DEFAULT_API_URL = "https://jobs.d1v.ai/v1";
const SETUP_HINT =
  "Run `d1v project ensure jobs --project-id <id>`, then `d1v init . --project-id <id>` to refresh .env. See docs/JOBS.md.";
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const MAX_ATTEMPTS = 4;
/** Longer Retry-After values (e.g. the daily test cap) are thrown instead of waited out. */
const MAX_RETRY_WAIT_SECONDS = 10;
const SIGNATURE_TOLERANCE_SECONDS = 300;

export function hasJobsConfig(): boolean {
  return Boolean(process.env.D1V_JOBS_TOKEN);
}

function jobsConfig() {
  const baseUrl = (process.env.D1V_JOBS_API_URL || DEFAULT_API_URL).replace(/\/+$/, "");
  const token = process.env.D1V_JOBS_TOKEN;
  if (!token) {
    throw new JobsError(`d1v Jobs is not configured: D1V_JOBS_TOKEN is missing. ${SETUP_HINT}`, 500, {
      code: "JOBS_NOT_CONFIGURED",
    });
  }
  return { baseUrl, token };
}

function cronSecret(): string {
  const secret = process.env.D1V_CRON_SECRET;
  if (!secret) {
    throw new JobsError(`d1v Jobs is not configured: D1V_CRON_SECRET is missing. ${SETUP_HINT}`, 500, {
      code: "JOBS_NOT_CONFIGURED",
    });
  }
  return secret;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : undefined;
}

/**
 * Calls the Jobs API (path relative to D1V_JOBS_API_URL, e.g. "/jobs") and returns `data`.
 * Retries 429 and 502/503/504 using Retry-After (up to 10 s per wait). A POST without an
 * idempotency key is only retried on 429, so a timed-out create never runs twice.
 */
export async function jobsRequest<T>(
  path: string,
  init: { method?: string; body?: unknown; retryUnsafe?: boolean } = {},
): Promise<T> {
  const { baseUrl, token } = jobsConfig();
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const safeToRetry = method !== "POST" || init.retryUnsafe === true;

  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        // A custom User-Agent avoids edge bot checks that block some default client UAs.
        "User-Agent": "d1v-template-jobs/1.0",
        Accept: "application/json",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

    const retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
    const retryable =
      RETRYABLE_STATUSES.has(response.status) &&
      (response.status === 429 || safeToRetry) &&
      attempt < MAX_ATTEMPTS &&
      (retryAfter === undefined || retryAfter <= MAX_RETRY_WAIT_SECONDS);
    if (retryable) {
      await response.body?.cancel().catch(() => undefined);
      await sleep(retryAfter !== undefined ? retryAfter * 1000 : 500 * 2 ** attempt);
      continue;
    }

    const json = (await response.json().catch(() => null)) as
      | { success?: boolean; data?: T; error?: string; code?: string; details?: unknown }
      | null;
    if (!response.ok || !json || json.success === false) {
      throw new JobsError(json?.error || `d1v Jobs request failed: HTTP ${response.status}`, response.status, {
        code: json?.code,
        details: json?.details,
        retryAfterSeconds: retryAfter,
      });
    }
    return json.data as T;
  }
}

function jobPath(ref: JobRef): string {
  if (typeof ref === "string") {
    if (!ref) throw new JobsError("Job id or key is required.", 400, { code: "VALIDATION_FAILED" });
    // Plain strings that look like a job id go to /jobs/{id}; anything else is treated as a key.
    return ref.startsWith("job_") ? `/jobs/${encodeURIComponent(ref)}` : `/jobs/by-key/${encodeURIComponent(ref)}`;
  }
  if ("id" in ref) return `/jobs/${encodeURIComponent(ref.id)}`;
  return `/jobs/by-key/${encodeURIComponent(ref.key)}`;
}

function toRunAt(runAt: Date | string | number): string | number {
  if (runAt instanceof Date) {
    if (Number.isNaN(runAt.getTime())) throw new JobsError("runAt is an invalid Date.", 400, { code: "VALIDATION_FAILED" });
    return runAt.toISOString();
  }
  return runAt; // ISO-8601 string or unix seconds
}

function timing(options: { runAt?: Date | string | number; delaySeconds?: number }) {
  if (options.runAt !== undefined && options.delaySeconds !== undefined) {
    throw new JobsError("Pass either runAt or delaySeconds, not both.", 400, { code: "VALIDATION_FAILED" });
  }
  if (options.runAt !== undefined) return { run_at: toRunAt(options.runAt) };
  if (options.delaySeconds !== undefined) return { delay_seconds: options.delaySeconds };
  return {};
}

export type ScheduleJobOptions = {
  /** Path on this project, e.g. "/api/jobs/remind". Resolves to the dev URL for test tokens, prod URL for live tokens. */
  path?: string;
  /** Full https URL on one of the project's allowed hosts. Use path unless you need another host. */
  url?: string;
  /** When to run (Date, ISO-8601 string or unix seconds). Omit runAt and delaySeconds to run now. */
  runAt?: Date | string | number;
  delaySeconds?: number;
  /** Objects/arrays are sent as JSON; strings are sent as-is. */
  body?: unknown;
  /** String values only; host, content-length and x-d1v-* are not allowed. */
  headers?: Record<string, string>;
  method?: JobMethod;
  /** Unique per project (1-200 chars). Scheduling the same key again returns the existing job. */
  idempotencyKey?: string;
  maxAttempts?: number;
  timeoutSeconds?: number;
};

/** Schedules a one-off HTTP callback. Returns the job; `existing: true` if the idempotency key was already used. */
export async function scheduleJob(options: ScheduleJobOptions): Promise<Job> {
  if (Boolean(options.path) === Boolean(options.url)) {
    throw new JobsError("scheduleJob: pass exactly one of path or url.", 400, { code: "VALIDATION_FAILED" });
  }
  return jobsRequest<Job>("/jobs", {
    method: "POST",
    retryUnsafe: Boolean(options.idempotencyKey),
    body: {
      ...(options.path ? { path: options.path } : { url: options.url }),
      ...timing(options),
      ...(options.method ? { method: options.method } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.idempotencyKey ? { idempotency_key: options.idempotencyKey } : {}),
      ...(options.maxAttempts !== undefined ? { max_attempts: options.maxAttempts } : {}),
      ...(options.timeoutSeconds !== undefined ? { timeout_seconds: options.timeoutSeconds } : {}),
    },
  });
}

/** Fetches a job by id ("job_…"), `{ id }` or `{ key }`. */
export async function getJob(ref: JobRef): Promise<Job> {
  return jobsRequest<Job>(jobPath(ref));
}

/** Moves a job that is still scheduled or retrying. Throws JobsError 409 (CONFLICT) otherwise. */
export async function rescheduleJob(
  ref: JobRef,
  options: {
    runAt?: Date | string | number;
    delaySeconds?: number;
    body?: unknown;
    headers?: Record<string, string>;
  },
): Promise<Job> {
  if (options.runAt === undefined && options.delaySeconds === undefined) {
    throw new JobsError("rescheduleJob: pass runAt or delaySeconds.", 400, { code: "VALIDATION_FAILED" });
  }
  return jobsRequest<Job>(jobPath(ref), {
    method: "PATCH",
    body: {
      ...timing(options),
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
    },
  });
}

/** Cancels a job. Already-canceled jobs count as success; a finished job throws JobsError 409. */
export async function cancelJob(ref: JobRef): Promise<Job> {
  try {
    return await jobsRequest<Job>(jobPath(ref), { method: "DELETE" });
  } catch (error) {
    if (error instanceof JobsError && error.status === 409) {
      const job = await getJob(ref).catch(() => null);
      if (job?.status === "canceled") return job;
    }
    throw error;
  }
}

/** Lists jobs, newest first. Pass the returned nextCursor to get the next page. */
export async function listJobs(
  options: { status?: JobStatus; limit?: number; cursor?: string } = {},
): Promise<{ items: Job[]; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const query = params.toString();
  return jobsRequest(`/jobs${query ? `?${query}` : ""}`);
}

// ---------------------------------------------------------------------------
// Verifying deliveries
// ---------------------------------------------------------------------------

export type D1vRequestVerified = {
  ok: true;
  /** The exact body that was signed. The request body has been read; use this instead. */
  rawBody: string;
  /** Parses rawBody as JSON (null for an empty body). */
  json<T = unknown>(): T;
  jobId: string | null;
  deliveryId: string | null;
  attempt: number | null;
  /** Set for cron runs only. */
  cronId: string | null;
  scheduledAt: string | null;
  mode: JobMode | null;
  /** "signature" (X-D1V-Signature) or "bearer" (Authorization: Bearer D1V_CRON_SECRET). */
  verifiedBy: "signature" | "bearer";
};

export type D1vRequestRejected = { ok: false; status: 401; reason: string };

type WebCrypto = { subtle: SubtleCrypto };

async function webCrypto(): Promise<WebCrypto> {
  const globalCrypto = (globalThis as { crypto?: WebCrypto }).crypto;
  if (globalCrypto?.subtle) return globalCrypto;
  // Node 18 without the global: fall back to node:crypto's Web Crypto implementation.
  const nodeCrypto = await import("node:crypto");
  return nodeCrypto.webcrypto as unknown as WebCrypto;
}

const encoder = new TextEncoder();

async function hmacKey(secret: string) {
  const { subtle } = await webCrypto();
  return subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function hexToBytes(hex: string): ArrayBuffer | null {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes.buffer as ArrayBuffer;
}

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string comparison (length is not secret). */
function safeEqual(a: string, b: string): boolean {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * Builds an X-D1V-Signature header value for `rawBody`, e.g. to call your own cron route in tests:
 *   fetch(url, { method: "POST", body, headers: { "X-D1V-Signature": await signD1vBody(body) } })
 */
export async function signD1vBody(
  rawBody: string,
  options: { secret?: string; timestamp?: number } = {},
): Promise<string> {
  const t = options.timestamp ?? Math.floor(Date.now() / 1000);
  const { subtle } = await webCrypto();
  const key = await hmacKey(options.secret ?? cronSecret());
  const signature = await subtle.sign("HMAC", key, encoder.encode(`${t}.${rawBody}`));
  return `t=${t},v1=${bytesToHex(signature)}`;
}

/**
 * Checks that a request came from d1v Jobs and returns its raw body and delivery headers.
 *
 * - With X-D1V-Signature: some v1 must equal HMAC-SHA256(D1V_CRON_SECRET, `${t}.${rawBody}`)
 *   and |now - t| must be at most 300 s. A bad signature is rejected even if a bearer is present.
 * - Without it: `Authorization: Bearer <D1V_CRON_SECRET>` is accepted.
 *
 * Reads the request body. Throws JobsError if D1V_CRON_SECRET is not set.
 */
export async function verifyD1vRequest(
  request: Request,
  options: { secret?: string; toleranceSeconds?: number; now?: number } = {},
): Promise<D1vRequestVerified | D1vRequestRejected> {
  const secret = options.secret ?? cronSecret();
  const rawBody = await request.text();
  const headers = request.headers;
  const reject = (reason: string): D1vRequestRejected => ({ ok: false, status: 401, reason });

  let verifiedBy: D1vRequestVerified["verifiedBy"];
  const signatureHeader = headers.get("x-d1v-signature");
  if (signatureHeader) {
    let t: number | null = null;
    const signatures: ArrayBuffer[] = [];
    for (const part of signatureHeader.split(",")) {
      const index = part.indexOf("=");
      if (index < 0) continue;
      const name = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (name === "t" && /^\d+$/.test(value)) t = Number(value);
      if (name === "v1") {
        const bytes = hexToBytes(value);
        if (bytes) signatures.push(bytes);
      }
    }
    if (t === null || signatures.length === 0) return reject("malformed_signature");

    const now = options.now ?? Math.floor(Date.now() / 1000);
    if (Math.abs(now - t) > (options.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS)) {
      return reject("timestamp_out_of_tolerance");
    }

    const { subtle } = await webCrypto();
    const key = await hmacKey(secret);
    const signed = encoder.encode(`${t}.${rawBody}`);
    let matched = false;
    // subtle.verify compares in constant time. Check every v1 (several during secret rotation).
    for (const signature of signatures) {
      if (await subtle.verify("HMAC", key, signature, signed)) matched = true;
    }
    if (!matched) return reject("invalid_signature");
    verifiedBy = "signature";
  } else {
    const authorization = headers.get("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (!match) return reject("missing_signature");
    if (!safeEqual(match[1], secret)) return reject("invalid_bearer");
    verifiedBy = "bearer";
  }

  const attempt = Number(headers.get("x-d1v-attempt"));
  const mode = headers.get("x-d1v-mode");
  return {
    ok: true,
    rawBody,
    json<T = unknown>() {
      return (rawBody ? JSON.parse(rawBody) : null) as T;
    },
    jobId: headers.get("x-d1v-job-id"),
    deliveryId: headers.get("x-d1v-delivery-id"),
    attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : null,
    cronId: headers.get("x-d1v-cron-id"),
    scheduledAt: headers.get("x-d1v-scheduled-at"),
    mode: mode === "test" || mode === "live" ? mode : null,
    verifiedBy,
  };
}
