import type { LoaderFunctionArgs } from "@remix-run/node";
import { D1vAuthError, startD1vLogin } from "~/services/d1v-oauth.server";

// GET /api/auth/d1v/start?returnTo=/launch — redirects to d1v to sign in.
export async function loader({ request }: LoaderFunctionArgs) {
  try {
    return await startD1vLogin(request);
  } catch (error) {
    if (error instanceof D1vAuthError && error.code === "not_configured") {
      return Response.json(
        { success: false, error: "d1v login is not enabled for this app" },
        { status: 404 },
      );
    }
    console.error("d1v login start failed:", error);
    return new Response(null, { status: 302, headers: { Location: "/login?d1v_error=unavailable" } });
  }
}
