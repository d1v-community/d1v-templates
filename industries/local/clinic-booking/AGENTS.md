# Agent Guide (AGENTS.md)

Use this file as the execution contract for work in this template.

## Planning First

- Every non-trivial task must start by pruning stale or already-compressed completed items from `PLAN.md`, then writing the current goal, background, selected validators, and todo list before editing.
- `PLAN.md` is the source of truth for scope, order, verification, evidence, and residual risk.
- Keep at most one todo `in_progress` per execution thread unless work was intentionally delegated in parallel.

## Checkoff Rule

- Do not check off a todo until its assigned validators have passed and the evidence is written into `PLAN.md`.
- If verification fails, keep the todo open, record the failure, and add the corrective next step.
- Never mark work done based on implementation alone.

## Minimum Verification Before Checkoff

- `@api-backend-qa`: before checking off an API or backend todo, run at least one local smoke request that proves the happy path works, auth/error handling is correct, and returned data matches the expected shape.
- `@frontend-ui-qa`: before checking off a UI or interaction todo, relevant loading, empty, and error states must exist, the layout and motion must fit the target user, and `pnpm run lint` must pass.
- `@cro-copy-qa`: before checking off a copy todo, rewrite against the CRO-copy standard: ICP + pain + desire, feature-to-benefit framing, and Promise / Proof / Push with short, scannable CTAs.

## Default Commands

- `pnpm run db:migrate`
- `pnpm run db:seed`
- `pnpm run typecheck`
- `pnpm run lint`

Treat failing `typecheck` or `lint` as blockers and record any environment blocker in `PLAN.md`.

## d1v Platform

This project runs on d1v. Use the `d1v` CLI (install: `curl -fsSL https://d1v.ai/install/d1v-cli.sh | bash`, agent guide: `d1v skill install`):

- `.env` is provisioned by d1v; each variable has a `#` comment. Full reference: https://www.d1v.ai/docs/environment
- Missing a service? `d1v project ensure database pay pai storage email d1v-login --project-id <id>`, then `d1v init . --project-id <id>` to refresh `.env`.
- AI: `app/services/ai.server.ts` calls PAI at `D1V_PAI_BASE_URL` (already ends in `/v1`). List models with `GET $D1V_PAI_BASE_URL/models`; set `D1V_PAI_MODEL` to change the default.
- Payments: `app/services/payment.server.ts`, docs in `docs/PAYMENTS.md`, API spec https://pay.d1v.ai/api/openapi.json.
- Files: `uploadFile()` in `app/services/storage.server.ts`, docs in `docs/STORAGE.md`.
- Jobs and cron: `scheduleJob()` / `cancelJob()` / `verifyD1vRequest()` in `app/services/jobs.server.ts`, crons in `d1v.json` + `d1v cron sync`, docs in `docs/JOBS.md` (enable with `d1v project ensure jobs`).
- Ship: `d1v deploy preview --format json` and check the returned URL. Production (`d1v deploy prod`) only after the user confirms.
- With `--format json`, CLI errors are JSON objects with `kind`, `code` and `hint`.

## Validator Registry

- `@api-backend-qa`: routes, server logic, DTOs, auth gating, error handling, response shape
- `@frontend-ui-qa`: page structure, forms, interaction quality, loading/empty/error states
- `@cro-copy-qa`: hero copy, proof blocks, CTA hierarchy, onboarding copy, risk-reversal copy
- `@auth-state-qa`: signed-out, signed-in, session expiry, protected routes, account-state edges
- `@data-schema-qa`: schema, migrations, seeds, env assumptions, data integrity
- `@checkout-monetization-qa`: pricing, checkout, entitlements, success/cancel, paywall messaging
- `@responsive-accessibility-qa`: desktop/mobile layout, keyboard reachability, contrast, hierarchy clarity
- `@performance-seo-qa`: metadata, above-the-fold clarity, asset discipline, landing-page scanability

## Working Rules

- Keep diffs focused. Avoid unrelated refactors.
- Prefer existing scripts and patterns over new tooling.
- Do not hardcode secrets or commit `.env`, build output, caches, or deployment metadata.
- Prefer `rg` for search and read files in small chunks.
- If a route needs a special auth or header exception, record it in `PLAN.md` before relying on it.

## Handoff Format

- Each validator handoff must include `Result`, `Checked`, `Passed`, `Failed`, `Not checked`, `Risk`, and `Plan update`.

## Sign in with d1v

Optional login with a d1v account, added on top of the email-code login. It is off until the
project's "d1v login" integration is enabled (CLI / d1v project settings / `integrations/ensure`
with `d1v_login: true`), which injects `D1V_OAUTH_ISSUER`, `D1V_OAUTH_CLIENT_ID`,
`D1V_OAUTH_CLIENT_SECRET` and `D1V_OAUTH_APP_ORIGINS`.

- Server: `app/services/d1v-oauth.server.ts` (PKCE, state cookie, ES256 id_token check),
  `app/services/d1v-user.server.ts` (maps the d1v identity onto `users`).
- Routes: `GET /api/auth/d1v/start?returnTo=/path` and `GET /api/auth/d1v/callback`.
  The callback sets the same `auth-token` cookie as `api.auth.verify-login.ts`; nothing else changes.
- UI: `<SignInWithD1v returnTo="/appointments" />`; show it only when the loader returns
  `isD1vLoginEnabled()`. Errors come back as `/login?d1v_error=<code>`.
- Data: `users.d1v_sub` (unique). An existing email user is linked only when d1v says the email is
  verified; an unverified email that matches an existing user is refused (`email_conflict`).
- To add this to another app built from an older template, copy these five files, the
  `d1v_sub` column (schema + the `alter table` lines at the end of `drizzle/0000_init.sql`), the env
  entries in `app/utils/env.server.ts`, and the button on the login page.
