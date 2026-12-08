import type { LoaderFunctionArgs } from "@remix-run/node";
import { clearD1vStateCookie, completeD1vLogin, D1vAuthError } from "~/services/d1v-oauth.server";
import { D1vAccountConflictError, findOrCreateUserFromD1v } from "~/services/d1v-user.server";
import { generateToken } from "~/services/jwt.server";
import { createAuthHeaders } from "~/utils/auth.server";

function redirectWith(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

// GET /api/auth/d1v/callback — d1v redirects here after the user signs in.
// On success it issues the app's existing auth-token cookie, exactly like the email-code login.
export async function loader({ request }: LoaderFunctionArgs) {
  const clearState = clearD1vStateCookie(request);
  try {
    const { claims, returnTo } = await completeD1vLogin(request);
    const user = await findOrCreateUserFromD1v(claims);
    const token = generateToken({ userId: user.id, email: user.email ?? "" });
    const authCookie = new Headers(createAuthHeaders(token)).get("Set-Cookie") ?? "";
    return redirectWith(returnTo, [clearState, authCookie]);
  } catch (error) {
    let code = "failed";
    if (error instanceof D1vAccountConflictError) code = "email_conflict";
    else if (error instanceof D1vAuthError) code = error.code;
    if (code !== "access_denied") console.error("d1v login callback failed:", error);
    return redirectWith(`/login?d1v_error=${encodeURIComponent(code)}`, [clearState]);
  }
}
