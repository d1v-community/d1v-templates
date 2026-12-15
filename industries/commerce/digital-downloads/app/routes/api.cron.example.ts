import { verifyD1vRequest } from "~/services/jobs.server";

/**
 * Example target for d1v Jobs and crons: POST /api/cron/example.
 * Point a job (`scheduleJob({ path: "/api/cron/example" })`) or a d1v.json cron at it.
 * Copy this file for real work and see docs/JOBS.md.
 */
export async function action({ request }: { request: Request }) {
  const verified = await verifyD1vRequest(request);
  if (!verified.ok) {
    return Response.json({ success: false, error: verified.reason }, { status: verified.status });
  }

  // Deliveries are at least once: dedupe side effects on verified.jobId.
  // Return 2xx when done, 410 to stop retries, any other status to retry later.
  return Response.json({
    success: true,
    jobId: verified.jobId,
    cronId: verified.cronId,
    attempt: verified.attempt,
  });
}
