/**
 * d1v storage client (server only).
 *
 * d1v injects STORAGE_BASE_URL and STORAGE_API_KEY into every project that has
 * storage enabled. Upload guide: https://storage.d1v.ai/docs/upload.md
 * Full API: https://storage.d1v.ai/docs
 *
 *   import { uploadFile, createDownloadUrl } from "~/services/storage.server";
 *   const file = await uploadFile(formFile);                     // File from request.formData()
 *   const file = await uploadFile(buffer, { filename: "a.pdf" }); // Buffer / Uint8Array / Blob
 *   const { downloadUrl } = await createDownloadUrl(file.id);    // short-lived link
 */

export type StorageVisibility = "private" | "public";

export type StorageFile = {
  id: string;
  name?: string;
  originalName?: string;
  mimeType?: string;
  size?: number;
  sizeBytes?: number;
  visibility: StorageVisibility;
  status?: string;
  [key: string]: unknown;
};

export class StorageError extends Error {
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
    this.name = "StorageError";
    this.status = status;
    this.code = extra?.code;
    this.details = extra?.details;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
  }
}

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const MAX_ATTEMPTS = 4;

export function hasStorageConfig(): boolean {
  return Boolean(process.env.STORAGE_BASE_URL && process.env.STORAGE_API_KEY);
}

function storageConfig() {
  const baseUrl = (process.env.STORAGE_BASE_URL || "https://storage.d1v.ai").replace(/\/+$/, "");
  const apiKey = process.env.STORAGE_API_KEY;
  if (!apiKey) {
    throw new StorageError(
      "Storage is not configured: STORAGE_API_KEY is missing. Enable storage for this project in d1v. Docs: https://storage.d1v.ai/docs/upload.md",
      500,
    );
  }
  return { baseUrl, apiKey };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Calls a storage JSON endpoint and returns `data`. Retries 429/5xx using Retry-After. */
export async function storageRequest<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const { baseUrl, apiKey } = storageConfig();
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        // A custom User-Agent avoids edge bot checks that block some default client UAs.
        "User-Agent": "d1v-template-storage/1.0",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

    if (RETRYABLE_STATUSES.has(response.status) && attempt < MAX_ATTEMPTS) {
      const retryAfter = Number(response.headers.get("Retry-After"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt);
      continue;
    }

    const json = (await response.json().catch(() => null)) as
      | { success?: boolean; data?: T; error?: string; code?: string; details?: unknown }
      | null;
    if (!response.ok || !json || json.success === false) {
      throw new StorageError(json?.error || `Storage request failed: HTTP ${response.status}`, response.status, {
        code: json?.code,
        details: json?.details,
        retryAfterSeconds: Number(response.headers.get("Retry-After")) || undefined,
      });
    }
    return json.data as T;
  }
}

type UploadBody = Blob | ArrayBuffer | Uint8Array;

/**
 * Uploads a file: init → PUT bytes to the presigned URL → complete.
 * Only `filename` is needed (taken from File.name when available); the server infers
 * the MIME type from the extension and defaults visibility to "private".
 * Files above ~32 MB should use the multipart endpoints (see the upload guide).
 */
export async function uploadFile(
  body: UploadBody,
  options: {
    filename?: string;
    mimeType?: string;
    visibility?: StorageVisibility;
    folderId?: string | null;
  } = {},
): Promise<StorageFile> {
  const blob = body instanceof Blob ? body : new Blob([body as BlobPart]);
  const filename = options.filename ?? (typeof File !== "undefined" && body instanceof File ? body.name : undefined);
  if (!filename) {
    throw new StorageError("uploadFile: options.filename is required when the body is not a File.", 400);
  }
  const mimeType = options.mimeType || (blob.type ? blob.type.split(";")[0] : undefined);

  const init = await storageRequest<{
    sessionId: string;
    fileId: string;
    uploadUrl: string;
    uploadHeaders?: Record<string, string>;
  }>("/api/files/upload/init", {
    body: {
      filename,
      size: blob.size,
      ...(mimeType ? { mimeType } : {}),
      visibility: options.visibility ?? "private",
      folderId: options.folderId ?? null,
    },
  });

  // Only the Host header is signed: send the bytes as-is, never an Authorization header.
  const put = await fetch(init.uploadUrl, {
    method: "PUT",
    headers: init.uploadHeaders ?? (mimeType ? { "Content-Type": mimeType } : {}),
    body: blob,
  });
  if (!put.ok) {
    await storageRequest("/api/files/upload/abort", { body: { sessionId: init.sessionId } }).catch(() => undefined);
    throw new StorageError(`Direct upload failed: HTTP ${put.status}`, put.status);
  }

  const completed = await storageRequest<{ file: StorageFile }>("/api/files/upload/complete", {
    body: { sessionId: init.sessionId },
  });
  return completed.file;
}

/** Short-lived (5 min) signed download link for a private or public file. */
export async function createDownloadUrl(fileId: string) {
  return storageRequest<{ downloadUrl: string; expiresAt: string }>(
    `/api/files/${encodeURIComponent(fileId)}/download`,
    { method: "POST" },
  );
}

/** Stable public link for a file uploaded with visibility "public". */
export function publicFileUrl(fileId: string): string {
  const base = (process.env.STORAGE_PUBLIC_BASE_URL || `${(process.env.STORAGE_BASE_URL || "https://storage.d1v.ai").replace(/\/+$/, "")}/public/files`).replace(/\/+$/, "");
  return `${base}/${fileId}`;
}

/** Moves a file to trash (restorable). */
export async function deleteFile(fileId: string) {
  return storageRequest<{ deleted: boolean }>(`/api/files/${encodeURIComponent(fileId)}`, { method: "DELETE" });
}

/** Returns the folder with this name under parentId (or the root), creating it if needed. */
export async function ensureFolder(name: string, parentId?: string | null) {
  type Folder = { id: string; name: string; parentId: string | null; depth: number };
  const { folders } = await storageRequest<{ folders: Folder[] }>("/api/folders");
  const existing = folders.find((folder) =>
    folder.name === name && (parentId ? folder.parentId === parentId : folder.depth === 1),
  );
  if (existing) return existing;
  const { folder } = await storageRequest<{ folder: Folder }>("/api/folders", {
    body: { name, parentId: parentId ?? null },
  });
  return folder;
}
