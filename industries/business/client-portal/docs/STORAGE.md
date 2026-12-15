# File storage (storage.d1v.ai)

Every d1v project can store files in d1v storage. When storage is enabled for the project, d1v injects:

```env
STORAGE_BASE_URL=https://storage.d1v.ai
STORAGE_API_KEY=d1vsk_xxx                       # server only, never expose to the browser
STORAGE_PUBLIC_BASE_URL=https://storage.d1v.ai/public/files
STORAGE_PROJECT_ID=...
STORAGE_PROJECT_EMAIL=...
```

## Upload a file

`app/services/storage.server.ts` wraps the whole flow (init → PUT → complete), retries `429`/`503` using `Retry-After`, and throws `StorageError` with `status`, `code` and `details`.

```ts
import { uploadFile, createDownloadUrl, publicFileUrl } from "~/services/storage.server";

export async function action({ request }: { request: Request }) {
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "file is required" }, { status: 400 });

  const stored = await uploadFile(file);                                   // private by default
  // const stored = await uploadFile(file, { visibility: "public" });      // stable public link
  // const stored = await uploadFile(buffer, { filename: "report.pdf" });  // Buffer / Uint8Array / Blob

  return Response.json({ fileId: stored.id });
}

// Later:
const { downloadUrl } = await createDownloadUrl(fileId); // private files, valid 5 minutes
const url = publicFileUrl(fileId);                       // public files only
```

Store `fileId` in your database, not the signed download URL.

## Rules worth knowing

- Only `filename` and `size` are required by the API. The MIME type is inferred from the extension and visibility defaults to `private`.
- Allowed types and the size limit: `GET https://storage.d1v.ai/api/files/upload/policy`. A rejected type returns `400` with `code: "MIME_TYPE_NOT_ALLOWED"` and `details.allowedMimeTypes`. `application/octet-stream` always works for arbitrary binary files.
- The presigned PUT URL signs only the `Host` header. Send the raw bytes, `Content-Type` is recommended, never send `Authorization` to it, and use it unchanged within 5 minutes.
- Files above ~32 MB should use multipart upload (see the guide).
- Calling the API from Python `urllib` with its default User-Agent is blocked at the edge (`403`, body `error code: 1010`). Set any custom `User-Agent`.

## Docs

- Upload guide with curl, Python and Node: https://storage.d1v.ai/docs/upload.md
- API reference: https://storage.d1v.ai/docs
- OpenAPI JSON: https://storage.d1v.ai/api/openapi.json
