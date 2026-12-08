import { useEffect, useState } from "react";

// "Sign in with d1v" button. It is just a link to the server route, no client SDK needed.
// Render it only when the loader reports d1v login is enabled (isD1vLoginEnabled()).
export function SignInWithD1v({
  returnTo = "/",
  className,
  label = "Continue with d1v",
}: {
  returnTo?: string;
  className?: string;
  label?: string;
}) {
  // Inside an embedded preview iframe the d1v login page cannot be shown, so open a new tab.
  const [inIframe, setInIframe] = useState(false);
  useEffect(() => {
    try {
      setInIframe(window.self !== window.top);
    } catch {
      setInIframe(true);
    }
  }, []);

  const href = `/api/auth/d1v/start?returnTo=${encodeURIComponent(returnTo)}`;
  return (
    <a
      href={href}
      target={inIframe ? "_blank" : undefined}
      rel={inIframe ? "noopener" : undefined}
      className={
        className ??
        "flex w-full items-center justify-center gap-2 rounded-md border-2 border-black bg-white px-4 py-3 text-sm font-black uppercase text-black hover:bg-[#f7efe5]"
      }
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4">
        {/* Outline + text in currentColor so the mark stays visible on light and dark buttons */}
        <rect x="1" y="1" width="22" height="22" rx="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <text x="12" y="16" textAnchor="middle" fontSize="10" fontWeight="700" fill="currentColor" fontFamily="system-ui, sans-serif">
          d1v
        </text>
      </svg>
      {label}
    </a>
  );
}

export const D1V_LOGIN_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "d1v sign-in was cancelled.",
  email_conflict:
    "An account with this email already exists. Sign in with an email code first, or verify your email on d1v.",
  invalid_state: "The sign-in link expired. Please try again.",
};

export function d1vLoginErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  return D1V_LOGIN_ERROR_MESSAGES[code] ?? "Could not sign in with d1v. Please try again.";
}
