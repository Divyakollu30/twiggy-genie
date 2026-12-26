import crypto from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { NextFunction, Request, Response } from "express";
import { getPgDb } from "../src/db/index.ts";
import { oauthTokens, users } from "../src/db/schema.ts";
import { adminAuth } from "../src/lib/firebase-admin.ts";
import { getDb, isPostgresActive, sanitizeDbError } from "./db.ts";
import { getJwtSecret } from "./env.ts";
import { CITY_DEFAULT_COORDS } from "../src/shared/ordering.ts";
import type {
  Allergen,
  City,
  DietPreference,
  OAuthTokenRecord,
  UserProfile,
} from "../src/shared/types.ts";

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
  authKind?: "jwt" | "oauth_token" | "firebase";
  bearerToken?: string;
}

const JWT_TTL_SECONDS = 7 * 24 * 60 * 60;
const OAUTH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const DEFAULT_MCP_SCOPES = [
  "mcp:restaurants:read",
  "mcp:menu:read",
  "mcp:cart:write",
  "mcp:orders:write",
  "mcp:orders:read",
] as const;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, originalHex] = parts;
  const candidate = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, "hex");
  if (candidate.length !== original.length) return false;
  return crypto.timingSafeEqual(candidate, original);
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64");
}

export interface JwtPayload {
  sub: string;
  email: string;
  iat: number;
  exp: number;
  iss: string;
}

export function signJwt(userId: string, email: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: userId,
      email,
      iat: now,
      exp: now + JWT_TTL_SECONDS,
      iss: "twiggy-genie",
    } satisfies JwtPayload),
  );
  const data = `${header}.${payload}`;
  const sig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(data)
    .digest();
  return `${data}.${base64UrlEncode(sig)}`;
}

export function verifyJwt(token: string): JwtPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(
      base64UrlDecode(headerB64).toString("utf-8"),
    ) as { alg?: string };
    if (header.alg !== "HS256") return null;

    const data = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac("sha256", getJwtSecret())
      .update(data)
      .digest();
    const providedSig = base64UrlDecode(sigB64);
    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const payload = JSON.parse(
      base64UrlDecode(payloadB64).toString("utf-8"),
    ) as JwtPayload;
    if (!payload.sub || !payload.exp || payload.iss !== "twiggy-genie") {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

function isPotentialFirebaseToken(token: string): boolean {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const header = JSON.parse(
      base64UrlDecode(parts[0]).toString("utf-8"),
    ) as { alg?: string };
    return Boolean(header.alg && header.alg !== "HS256");
  } catch {
    return false;
  }
}

export function hashBearerToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export async function createOAuthToken(
  userId: string,
  label: string,
  scopes: string[] = [...DEFAULT_MCP_SCOPES],
): Promise<{ token: string; record: OAuthTokenRecord }> {
  const id = `tok_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const rawToken = `tg_mcp_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = hashBearerToken(rawToken);
  const now = Date.now();
  const expiresAt = now + OAUTH_TOKEN_TTL_MS;
  const cleanLabel = label.trim().slice(0, 80) || "MCP Client Token";

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      await pg.insert(oauthTokens).values({
        id,
        token_hash: tokenHash,
        user_id: userId,
        label: cleanLabel,
        scopes_json: JSON.stringify(scopes),
        created_at: now,
        expires_at: expiresAt,
        revoked_at: null,
      });
    } catch (error) {
      throw sanitizeDbError(error, "Failed to create OAuth token");
    }
  } else {
    const db = getDb();
    db.prepare(
      `INSERT INTO oauth_tokens (id, token_hash, user_id, label, scopes_json, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      id,
      tokenHash,
      userId,
      cleanLabel,
      JSON.stringify(scopes),
      now,
      expiresAt,
    );
  }

  return {
    token: rawToken,
    record: {
      id,
      label: cleanLabel,
      scopes,
      created_at: now,
      expires_at: expiresAt,
      revoked_at: null,
    },
  };
}

export async function listOAuthTokens(
  userId: string,
): Promise<OAuthTokenRecord[]> {
  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const rows = await pg
        .select({
          id: oauthTokens.id,
          label: oauthTokens.label,
          scopes_json: oauthTokens.scopes_json,
          created_at: oauthTokens.created_at,
          expires_at: oauthTokens.expires_at,
          revoked_at: oauthTokens.revoked_at,
        })
        .from(oauthTokens)
        .where(eq(oauthTokens.user_id, userId))
        .orderBy(desc(oauthTokens.created_at));

      return rows.map((r) => ({
        id: r.id,
        label: r.label,
        scopes: JSON.parse(r.scopes_json) as string[],
        created_at: Number(r.created_at),
        expires_at: Number(r.expires_at),
        revoked_at: r.revoked_at !== null ? Number(r.revoked_at) : null,
      }));
    } catch (error) {
      throw sanitizeDbError(error, "Failed to list OAuth tokens");
    }
  }

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, label, scopes_json, created_at, expires_at, revoked_at
       FROM oauth_tokens WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(userId) as Array<{
    id: string;
    label: string;
    scopes_json: string;
    created_at: number;
    expires_at: number;
    revoked_at: number | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    scopes: JSON.parse(r.scopes_json) as string[],
    created_at: r.created_at,
    expires_at: r.expires_at,
    revoked_at: r.revoked_at,
  }));
}

export async function revokeOAuthToken(
  userId: string,
  tokenId: string,
): Promise<boolean> {
  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const updated = await pg
        .update(oauthTokens)
        .set({ revoked_at: Date.now() })
        .where(
          and(
            eq(oauthTokens.id, tokenId),
            eq(oauthTokens.user_id, userId),
            isNull(oauthTokens.revoked_at),
          ),
        )
        .returning({ id: oauthTokens.id });
      return updated.length > 0;
    } catch (error) {
      throw sanitizeDbError(error, "Failed to revoke OAuth token");
    }
  }

  const db = getDb();
  const res = db
    .prepare(
      `UPDATE oauth_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
    )
    .run(Date.now(), tokenId, userId);
  return Number(res.changes) > 0;
}

export async function upsertFirebaseUser(params: {
  uid: string;
  email: string;
  displayName?: string | null;
}): Promise<UserProfile> {
  const email = params.email.trim().toLowerCase();
  const displayName =
    params.displayName?.trim().slice(0, 80) || email.split("@")[0] || "User";
  const now = new Date().toISOString();
  const defaults = CITY_DEFAULT_COORDS.Bengaluru;

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const resultId = await pg.transaction(async (tx) => {
        const byUid = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.uid, params.uid))
          .limit(1);
        if (byUid[0]) {
          await tx
            .update(users)
            .set({ email, updated_at: now })
            .where(eq(users.id, byUid[0].id));
          return byUid[0].id;
        }

        const byEmail = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);
        if (byEmail[0]) {
          await tx
            .update(users)
            .set({ uid: params.uid, updated_at: now })
            .where(eq(users.id, byEmail[0].id));
          return byEmail[0].id;
        }

        const newId = `usr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const randomPassword = crypto.randomBytes(24).toString("hex");
        const inserted = await tx
          .insert(users)
          .values({
            id: newId,
            uid: params.uid,
            email,
            password_hash: hashPassword(randomPassword),
            display_name: displayName,
            diet_preference: null,
            allergens_json: "[]",
            preferred_city: "Bengaluru",
            budget_rupees: null,
            delivery_address: defaults.address,
            delivery_lat: defaults.lat,
            delivery_lng: defaults.lng,
            created_at: now,
            updated_at: now,
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: { email, updated_at: now },
          })
          .returning({ id: users.id });
        return inserted[0].id;
      });
      const profile = await getUserProfile(resultId);
      if (!profile) {
        throw new Error("Database query failed. Please try again later.");
      }
      return profile;
    } catch (error) {
      throw sanitizeDbError(error, "Database Firebase user upsert failed");
    }
  }

  const db = getDb();
  const byUid = db
    .prepare("SELECT id FROM users WHERE uid = ?")
    .get(params.uid) as { id: string } | undefined;
  if (byUid) {
    db.prepare("UPDATE users SET email = ?, updated_at = ? WHERE id = ?").run(
      email,
      now,
      byUid.id,
    );
    return (await getUserProfile(byUid.id))!;
  }

  const byEmail = db
    .prepare("SELECT id FROM users WHERE email = ?")
    .get(email) as { id: string } | undefined;
  if (byEmail) {
    db.prepare("UPDATE users SET uid = ?, updated_at = ? WHERE id = ?").run(
      params.uid,
      now,
      byEmail.id,
    );
    return (await getUserProfile(byEmail.id))!;
  }

  const newId = `usr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  db.prepare(
    `INSERT INTO users (
      id, uid, email, password_hash, display_name, diet_preference, allergens_json,
      preferred_city, budget_rupees, delivery_address, delivery_lat, delivery_lng,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, '[]', 'Bengaluru', NULL, ?, ?, ?, ?, ?)`,
  ).run(
    newId,
    params.uid,
    email,
    hashPassword(crypto.randomBytes(24).toString("hex")),
    displayName,
    defaults.address,
    defaults.lat,
    defaults.lng,
    now,
    now,
  );
  return (await getUserProfile(newId))!;
}

export async function resolveBearerToken(rawToken: string): Promise<{
  userId: string;
  email: string;
  authKind: "jwt" | "oauth_token" | "firebase";
} | null> {
  if (rawToken.startsWith("tg_mcp_")) {
    const hash = hashBearerToken(rawToken);
    if (isPostgresActive()) {
      try {
        const pg = getPgDb();
        const rows = await pg
          .select({
            user_id: oauthTokens.user_id,
            expires_at: oauthTokens.expires_at,
            revoked_at: oauthTokens.revoked_at,
            email: users.email,
          })
          .from(oauthTokens)
          .innerJoin(users, eq(users.id, oauthTokens.user_id))
          .where(eq(oauthTokens.token_hash, hash))
          .limit(1);
        const row = rows[0];
        if (!row) return null;
        if (row.revoked_at !== null) return null;
        if (Number(row.expires_at) <= Date.now()) return null;
        return {
          userId: row.user_id,
          email: row.email,
          authKind: "oauth_token",
        };
      } catch (error) {
        throw sanitizeDbError(error, "Failed to resolve OAuth token");
      }
    }

    const db = getDb();
    const row = db
      .prepare(
        `SELECT t.user_id, t.expires_at, t.revoked_at, u.email
         FROM oauth_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?`,
      )
      .get(hash) as
      | {
          user_id: string;
          expires_at: number;
          revoked_at: number | null;
          email: string;
        }
      | undefined;
    if (!row) return null;
    if (row.revoked_at !== null) return null;
    if (row.expires_at <= Date.now()) return null;
    return { userId: row.user_id, email: row.email, authKind: "oauth_token" };
  }

  const payload = verifyJwt(rawToken);
  if (payload) {
    if (isPostgresActive()) {
      try {
        const pg = getPgDb();
        const rows = await pg
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(eq(users.id, payload.sub))
          .limit(1);
        const userRow = rows[0];
        if (!userRow) return null;
        return { userId: userRow.id, email: userRow.email, authKind: "jwt" };
      } catch (error) {
        throw sanitizeDbError(error, "Failed to resolve JWT user");
      }
    }
    const db = getDb();
    const userRow = db
      .prepare("SELECT id, email FROM users WHERE id = ?")
      .get(payload.sub) as { id: string; email: string } | undefined;
    if (!userRow) return null;
    return { userId: userRow.id, email: userRow.email, authKind: "jwt" };
  }

  if (isPotentialFirebaseToken(rawToken)) {
    try {
      const decoded = await adminAuth.verifyIdToken(rawToken);
      const email =
        decoded.email?.trim().toLowerCase() ||
        `${decoded.uid}@firebase.twiggy.local`;
      const profile = await upsertFirebaseUser({
        uid: decoded.uid,
        email,
        displayName:
          typeof decoded.name === "string" ? decoded.name : undefined,
      });
      return {
        userId: profile.id,
        email: profile.email,
        authKind: "firebase",
      };
    } catch {
      return null;
    }
  }

  return null;
}

export function mapUserRow(row: {
  id: string;
  email: string;
  display_name: string | null;
  diet_preference: string | null;
  allergens_json: string;
  preferred_city: string | null;
  budget_rupees: number | null;
  delivery_address: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  created_at: string;
  updated_at: string;
}): UserProfile {
  const city = (row.preferred_city as City | null) ?? "Bengaluru";
  const defaults = CITY_DEFAULT_COORDS[city] ?? CITY_DEFAULT_COORDS.Bengaluru;
  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    diet_preference: row.diet_preference as DietPreference | null,
    allergens: JSON.parse(row.allergens_json || "[]") as Allergen[],
    preferred_city: city,
    budget_rupees: row.budget_rupees,
    delivery_address: row.delivery_address ?? defaults.address,
    delivery_lat: row.delivery_lat ?? defaults.lat,
    delivery_lng: row.delivery_lng ?? defaults.lng,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getUserProfile(
  userId: string,
): Promise<UserProfile | null> {
  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const rows = await pg
        .select({
          id: users.id,
          email: users.email,
          display_name: users.display_name,
          diet_preference: users.diet_preference,
          allergens_json: users.allergens_json,
          preferred_city: users.preferred_city,
          budget_rupees: users.budget_rupees,
          delivery_address: users.delivery_address,
          delivery_lat: users.delivery_lat,
          delivery_lng: users.delivery_lng,
          created_at: users.created_at,
          updated_at: users.updated_at,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return rows[0] ? mapUserRow(rows[0]) : null;
    } catch (error) {
      throw sanitizeDbError(error, "Failed to load user profile");
    }
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, email, display_name, diet_preference, allergens_json,
              preferred_city, budget_rupees, delivery_address, delivery_lat,
              delivery_lng, created_at, updated_at
       FROM users WHERE id = ?`,
    )
    .get(userId) as Parameters<typeof mapUserRow>[0] | undefined;
  return row ? mapUserRow(row) : null;
}

export async function updateUserProfile(
  userId: string,
  patch: {
    display_name?: string | null;
    diet_preference?: string | null;
    allergens?: Allergen[];
    preferred_city?: City | null;
    budget_rupees?: number | null;
    delivery_address?: string | null;
    delivery_lat?: number | null;
    delivery_lng?: number | null;
  },
): Promise<UserProfile | null> {
  const current = await getUserProfile(userId);
  if (!current) return null;

  const nextCity = (patch.preferred_city ??
    current.preferred_city ??
    "Bengaluru") as City;
  const cityDefaults = CITY_DEFAULT_COORDS[nextCity];
  const cityChanged =
    patch.preferred_city && patch.preferred_city !== current.preferred_city;

  const nextDisplay =
    patch.display_name !== undefined ? patch.display_name : current.display_name;
  const nextDiet =
    patch.diet_preference !== undefined
      ? patch.diet_preference
      : current.diet_preference;
  const nextAllergens =
    patch.allergens !== undefined ? patch.allergens : current.allergens;
  const nextBudget =
    patch.budget_rupees !== undefined
      ? patch.budget_rupees
      : current.budget_rupees;
  const nextAddr =
    patch.delivery_address !== undefined
      ? patch.delivery_address
      : cityChanged
        ? cityDefaults.address
        : current.delivery_address;
  const nextLat =
    patch.delivery_lat !== undefined
      ? patch.delivery_lat
      : cityChanged
        ? cityDefaults.lat
        : current.delivery_lat;
  const nextLng =
    patch.delivery_lng !== undefined
      ? patch.delivery_lng
      : cityChanged
        ? cityDefaults.lng
        : current.delivery_lng;

  const now = new Date().toISOString();

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      await pg
        .update(users)
        .set({
          display_name: nextDisplay,
          diet_preference: nextDiet,
          allergens_json: JSON.stringify(nextAllergens),
          preferred_city: nextCity,
          budget_rupees: nextBudget,
          delivery_address: nextAddr,
          delivery_lat: nextLat,
          delivery_lng: nextLng,
          updated_at: now,
        })
        .where(eq(users.id, userId));
      return getUserProfile(userId);
    } catch (error) {
      throw sanitizeDbError(error, "Failed to update user profile");
    }
  }

  const db = getDb();
  db.prepare(
    `UPDATE users SET
       display_name = ?,
       diet_preference = ?,
       allergens_json = ?,
       preferred_city = ?,
       budget_rupees = ?,
       delivery_address = ?,
       delivery_lat = ?,
       delivery_lng = ?,
       updated_at = ?
     WHERE id = ?`,
  ).run(
    nextDisplay,
    nextDiet,
    JSON.stringify(nextAllergens),
    nextCity,
    nextBudget,
    nextAddr,
    nextLat,
    nextLng,
    now,
    userId,
  );
  return getUserProfile(userId);
}

export async function registerUser(params: {
  email: string;
  password: string;
  display_name?: string;
  preferred_city?: City;
}): Promise<{ user: UserProfile; token: string }> {
  const email = params.email.trim().toLowerCase();
  if (!email.includes("@") || email.length > 160) {
    throw new Error("Please enter a valid email address.");
  }
  if (!params.password || params.password.length < 6) {
    throw new Error("Password must be at least 6 characters.");
  }

  const id = `usr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const now = new Date().toISOString();
  const city = params.preferred_city ?? "Bengaluru";
  const defaults = CITY_DEFAULT_COORDS[city] ?? CITY_DEFAULT_COORDS.Bengaluru;
  const passwordHash = hashPassword(params.password);
  const displayName =
    params.display_name?.trim().slice(0, 80) || email.split("@")[0];

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const existing = await pg
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (existing[0]) {
        throw new Error("An account with this email already exists.");
      }
      await pg.insert(users).values({
        id,
        uid: null,
        email,
        password_hash: passwordHash,
        display_name: displayName,
        diet_preference: null,
        allergens_json: "[]",
        preferred_city: city,
        budget_rupees: null,
        delivery_address: defaults.address,
        delivery_lat: defaults.lat,
        delivery_lng: defaults.lng,
        created_at: now,
        updated_at: now,
      });
      const user = (await getUserProfile(id))!;
      const token = signJwt(id, email);
      return { user, token };
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "An account with this email already exists."
      ) {
        throw error;
      }
      throw sanitizeDbError(error, "User registration failed");
    }
  }

  const db = getDb();
  const existing = db
    .prepare("SELECT id FROM users WHERE email = ?")
    .get(email);
  if (existing) {
    throw new Error("An account with this email already exists.");
  }

  db.prepare(
    `INSERT INTO users (
      id, email, password_hash, display_name, diet_preference, allergens_json,
      preferred_city, budget_rupees, delivery_address, delivery_lat, delivery_lng,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, '[]', ?, NULL, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    email,
    passwordHash,
    displayName,
    city,
    defaults.address,
    defaults.lat,
    defaults.lng,
    now,
    now,
  );

  const user = (await getUserProfile(id))!;
  const token = signJwt(id, email);
  return { user, token };
}

export async function loginUser(
  emailInput: string,
  password: string,
): Promise<{ user: UserProfile; token: string }> {
  const email = emailInput.trim().toLowerCase();

  let row:
    | { id: string; email: string; password_hash: string }
    | undefined;

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const rows = await pg
        .select({
          id: users.id,
          email: users.email,
          password_hash: users.password_hash,
        })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      row = rows[0];
    } catch (error) {
      throw sanitizeDbError(error, "User login lookup failed");
    }
  } else {
    const db = getDb();
    row = db
      .prepare("SELECT id, email, password_hash FROM users WHERE email = ?")
      .get(email) as
      | { id: string; email: string; password_hash: string }
      | undefined;
  }

  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new Error("Invalid email or password.");
  }
  const user = (await getUserProfile(row.id))!;
  const token = signJwt(row.id, row.email);
  return { user, token };
}

export async function exchangeFirebaseToken(idToken: string): Promise<{
  user: UserProfile;
  token: string;
}> {
  const decoded = await adminAuth.verifyIdToken(idToken);
  const email =
    decoded.email?.trim().toLowerCase() ||
    `${decoded.uid}@firebase.twiggy.local`;
  const user = await upsertFirebaseUser({
    uid: decoded.uid,
    email,
    displayName: typeof decoded.name === "string" ? decoded.name : undefined,
  });
  const token = signJwt(user.id, user.email);
  return { user, token };
}

export function normalizeEvalDiet(input?: string | null): DietPreference | null {
  if (!input) return null;
  const lower = String(input).trim().toLowerCase().replace(/\s+/g, "-");
  if (lower === "veg" || lower === "vegetarian") return "veg";
  if (lower === "jain") return "jain";
  if (lower === "eggetarian" || lower === "egg") return "eggetarian";
  if (lower === "nonveg" || lower === "non-veg" || lower === "non-vegetarian") {
    return "non-veg";
  }
  throw new Error(
    `Unsupported diet value "${input}". Allowed values: veg, jain, eggetarian, nonveg.`,
  );
}

const VALID_ALLERGENS = new Set<Allergen>([
  "peanut",
  "tree_nut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "shellfish",
]);

/**
 * Creates a fresh unique isolated evaluation user and returns a valid Bearer JWT
 * accepted by both REST endpoints and the protected /mcp Streamable HTTP server.
 */
export async function createEvalUserToken(params: {
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  budget?: unknown;
}): Promise<{ token: string; user: UserProfile }> {
  let diet: DietPreference | null = null;
  if (params.diet !== undefined && params.diet !== null) {
    if (typeof params.diet !== "string" || !params.diet.trim()) {
      throw new Error(
        "Field 'diet' must be one of: veg, jain, eggetarian, nonveg.",
      );
    }
    diet = normalizeEvalDiet(params.diet);
  }

  let city: City = "Bengaluru";
  if (params.city !== undefined && params.city !== null) {
    if (typeof params.city !== "string" || !params.city.trim()) {
      throw new Error(
        `Field 'city' must be a non-empty supported city: ${Object.keys(CITY_DEFAULT_COORDS).join(", ")}.`,
      );
    }
    const matchedCity = Object.keys(CITY_DEFAULT_COORDS).find(
      (c) => c.toLowerCase() === params.city!.toString().trim().toLowerCase(),
    ) as City | undefined;
    if (!matchedCity) {
      throw new Error(
        `Unsupported city "${params.city}". Supported cities: ${Object.keys(CITY_DEFAULT_COORDS).join(", ")}.`,
      );
    }
    city = matchedCity;
  }

  const allergens: Allergen[] = [];
  if (params.allergens !== undefined && params.allergens !== null) {
    if (!Array.isArray(params.allergens)) {
      throw new Error("Field 'allergens' must be an array of strings.");
    }
    for (const a of params.allergens) {
      if (typeof a !== "string" || !a.trim()) {
        throw new Error("Each entry in 'allergens' must be a non-empty string.");
      }
      const rawNorm = a.trim().toLowerCase().replace(/[\s-]+/g, "_");
      const aliasMap: Record<string, Allergen> = {
        peanuts: "peanut",
        tree_nuts: "tree_nut",
        eggs: "egg",
        nuts: "tree_nut",
        milk: "dairy",
        wheat: "gluten",
      };
      const norm = (aliasMap[rawNorm] ?? rawNorm) as Allergen;
      if (!VALID_ALLERGENS.has(norm)) {
        throw new Error(
          `Unsupported allergen "${a}". Allowed values: ${Array.from(VALID_ALLERGENS).join(", ")}.`,
        );
      }
      if (!allergens.includes(norm)) {
        allergens.push(norm);
      }
    }
  }

  let budget: number | null = null;
  if (params.budget !== undefined && params.budget !== null) {
    if (
      typeof params.budget !== "number" ||
      !Number.isFinite(params.budget) ||
      params.budget < 0 ||
      params.budget > 100000
    ) {
      throw new Error(
        "Field 'budget' must be a finite number between 0 and 100000.",
      );
    }
    budget = Math.round(params.budget);
  }

  const uniqueSuffix = crypto.randomUUID().replace(/-/g, "").slice(0, 14);
  const userId = `usr_eval_${uniqueSuffix}`;
  const email = `eval-${uniqueSuffix}@eval.twiggy.local`;
  const randomPassword = crypto.randomBytes(24).toString("hex");
  const passwordHash = hashPassword(randomPassword);
  const now = new Date().toISOString();
  const defaults = CITY_DEFAULT_COORDS[city];

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      await pg.insert(users).values({
        id: userId,
        uid: null,
        email,
        password_hash: passwordHash,
        display_name: `Eval User ${uniqueSuffix.slice(0, 6)}`,
        diet_preference: diet,
        allergens_json: JSON.stringify(allergens),
        preferred_city: city,
        budget_rupees: budget,
        delivery_address: defaults.address,
        delivery_lat: defaults.lat,
        delivery_lng: defaults.lng,
        created_at: now,
        updated_at: now,
      });
    } catch (error) {
      throw sanitizeDbError(error, "Failed to create eval user");
    }
  } else {
    const db = getDb();
    db.prepare(
      `INSERT INTO users (
        id, email, password_hash, display_name, diet_preference, allergens_json,
        preferred_city, budget_rupees, delivery_address, delivery_lat, delivery_lng,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      userId,
      email,
      passwordHash,
      `Eval User ${uniqueSuffix.slice(0, 6)}`,
      diet,
      JSON.stringify(allergens),
      city,
      budget,
      defaults.address,
      defaults.lat,
      defaults.lng,
      now,
      now,
    );
  }

  const user = (await getUserProfile(userId))!;
  const token = signJwt(userId, email);
  return { token, user };
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearer(req);
    if (!token) {
      res.setHeader(
        "WWW-Authenticate",
        'Bearer realm="twiggy-genie-mcp", error="invalid_token"',
      );
      res
        .status(401)
        .json({ error: "Authentication required. Provide a valid Bearer token." });
      return;
    }
    const resolved = await resolveBearerToken(token);
    if (!resolved) {
      res.setHeader(
        "WWW-Authenticate",
        'Bearer realm="twiggy-genie-mcp", error="invalid_token"',
      );
      res.status(401).json({ error: "Invalid or expired Bearer token." });
      return;
    }
    req.userId = resolved.userId;
    req.userEmail = resolved.email;
    req.authKind = resolved.authKind;
    req.bearerToken = token;
    next();
  } catch (error) {
    console.error("Authentication middleware error:", error);
    res.status(500).json({ error: "Authentication service error." });
  }
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearer(req);
    if (token) {
      const resolved = await resolveBearerToken(token);
      if (resolved) {
        req.userId = resolved.userId;
        req.userEmail = resolved.email;
        req.authKind = resolved.authKind;
        req.bearerToken = token;
      }
    }
  } catch {
    // ignore optional auth failure
  }
  next();
}
