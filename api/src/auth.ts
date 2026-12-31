import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { config } from "./config.js";

export type Role = "viewer" | "member" | "admin" | "owner";

const ROLE_RANK: Record<Role, number> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
};

export interface AuthUser {
  userId: string;
  orgId: string;
  email: string;
  role: Role;
}

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

function verifyHS256(token: string, secret: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as { alg?: unknown };
    if (header.alg !== "HS256") return null;
  } catch {
    return null;
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return null;
    if (Date.now() / 1000 >= payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function requireAuth(pg: Pool, minRole: Role = "viewer") {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      return reply.code(401).send({ error: "missing_bearer_token" });
    }
    const claims = verifyHS256(header.slice(7).trim(), config.jwtSecret);
    if (!claims?.sub) {
      return reply.code(401).send({ error: "invalid_token" });
    }

    const ssoSubject = typeof claims.sso_subject === "string" ? claims.sso_subject.trim() : "";
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";

    let res;
    if (ssoSubject) {
      res = await pg.query(
        "SELECT id::text, org_id::text, email::text, role FROM users WHERE sso_subject = $1 LIMIT 1",
        [ssoSubject],
      );
      // First-time SSO login: bind pre-invited member by email (only if unbound)
      if (res.rowCount === 0 && email) {
        res = await pg.query(
          `UPDATE users SET sso_subject = $1
           WHERE email = $2 AND (sso_subject IS NULL OR sso_subject = '')
           RETURNING id::text, org_id::text, email::text, role`,
          [ssoSubject, email],
        );
      }
      // Optional self-serve SSO signup: creates new org + owner in existing tables
      if (res.rowCount === 0 && email && process.env.ALLOW_SSO_AUTO_SIGNUP === "true") {
        const domain = email.split("@")[1] ?? "Workspace";
        const orgName = domain.split(".")[0]?.replace(/^./, (c) => c.toUpperCase()) || "Workspace";
        const client = await pg.connect();
        try {
          await client.query("BEGIN");
          const orgRes = await client.query<{ id: string }>(
            "INSERT INTO orgs (name) VALUES ($1) RETURNING id::text",
            [`${orgName} Workspace`],
          );
          res = await client.query(
            `INSERT INTO users (org_id, email, role, sso_subject)
             VALUES ($1, $2, 'owner', $3)
             RETURNING id::text, org_id::text, email::text, role`,
            [orgRes.rows[0].id, email, ssoSubject],
          );
          await client.query(
            `INSERT INTO audit_log (org_id, actor_id, action, target, meta)
             VALUES ($1, $2, 'org.sso_signup', $3, $4)`,
            [orgRes.rows[0].id, res.rows[0].id, `user:${res.rows[0].id}`, JSON.stringify({ email })],
          );
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }
      }
    } else {
      const sub = String(claims.sub).trim();
      if (!/^\d+$/.test(sub)) {
        return reply.code(401).send({ error: "invalid_token_subject" });
      }
      res = await pg.query(
        "SELECT id::text, org_id::text, email::text, role FROM users WHERE id = $1",
        [sub],
      );
    }

    if (res.rowCount === 0) {
      return reply.code(401).send({ error: "user_not_found" });
    }
    const row = res.rows[0] as { id: string; org_id: string; email: string; role: Role };
    if ((ROLE_RANK[row.role] ?? 0) < ROLE_RANK[minRole]) {
      return reply.code(403).send({ error: "insufficient_role" });
    }
    req.authUser = { userId: row.id, orgId: row.org_id, email: row.email, role: row.role };
  };
}

export async function assertProjectAccess(pg: Pool, orgId: string, projectId: number): Promise<boolean> {
  const res = await pg.query(
    "SELECT 1 FROM projects WHERE id = $1 AND org_id = $2",
    [projectId, orgId],
  );
  return (res.rowCount ?? 0) > 0;
}