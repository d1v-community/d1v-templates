// Map a verified d1v identity onto this app's own users table.
//
// Order (docs/architecture/sign-in-with-d1v.md §6.2 in the d1v repo):
// 1. Known d1v_sub                                   -> sign in
// 2. email_verified and a local user has that email  -> link (store d1v_sub) and sign in
// 3. email_verified, no local user                   -> create user with email
// 4. email NOT verified:
//    - a local user already owns that email          -> refuse (never link or duplicate)
//    - otherwise                                     -> create user without email
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "~/db/db.server";
import { type User, users } from "~/db/schema";
import type { D1vIdTokenClaims } from "~/services/d1v-oauth.server";

export class D1vAccountConflictError extends Error {
  constructor() {
    super("An account with this email already exists. Sign in with an email code first.");
  }
}

function profileUpdates(user: User, claims: D1vIdTokenClaims): Partial<User> {
  const updates: Partial<User> = {};
  const name = claims.name || claims.preferred_username;
  if (!user.displayName && name) updates.displayName = name;
  if (!user.avatarUrl && claims.picture) updates.avatarUrl = claims.picture;
  return updates;
}

export async function findOrCreateUserFromD1v(claims: D1vIdTokenClaims): Promise<User> {
  const bySub = await db.select().from(users).where(eq(users.d1vSub, claims.sub)).limit(1);
  if (bySub[0]) {
    const updates = profileUpdates(bySub[0], claims);
    if (Object.keys(updates).length > 0) {
      await db.update(users).set({ ...updates, updatedAt: new Date() }).where(eq(users.id, bySub[0].id));
      return { ...bySub[0], ...updates };
    }
    return bySub[0];
  }

  const email = claims.email?.trim().toLowerCase() || null;
  const emailVerified = claims.email_verified === true;
  const byEmail = email ? await db.select().from(users).where(eq(users.email, email)).limit(1) : [];
  const existing = byEmail[0];

  if (existing) {
    if (!emailVerified || existing.d1vSub) throw new D1vAccountConflictError();
    const updates = { ...profileUpdates(existing, claims), d1vSub: claims.sub, updatedAt: new Date() };
    // Only link when nobody linked it in the meantime.
    await db
      .update(users)
      .set(updates)
      .where(and(eq(users.id, existing.id), isNull(users.d1vSub)));
    return { ...existing, ...updates };
  }

  const fallbackName = (email ?? "").split("@")[0] || `user-${claims.sub.slice(0, 8)}`;
  const newUser = {
    id: randomUUID(),
    username: claims.preferred_username || fallbackName,
    displayName: claims.name || claims.preferred_username || fallbackName,
    email: emailVerified ? email : null,
    avatarUrl: claims.picture ?? null,
    d1vSub: claims.sub,
  };
  await db.insert(users).values(newUser);
  const created = await db.select().from(users).where(eq(users.id, newUser.id)).limit(1);
  return created[0];
}
