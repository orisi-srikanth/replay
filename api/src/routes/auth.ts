import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { config } from "../config.js";
import type { Role } from "../auth.js";
import { loginBodySchema, parseOrReply, signupBodySchema } from "../schemas.js";

const DEFAULT_TOKEN_TTL_SECONDS = 24 * 3600;     // 24 hours
const REMEMBER_TOKEN_TTL_SECONDS = 7 * 24 * 3600; // 7 days

function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt.toString("hex")}$${key.toString("hex")}`);
    });
  });
}

function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return Promise.resolve(false);
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  return new Promise((resolve) => {
    crypto.scrypt(password, salt, expected.length, { N: 16384, r: 8, p: 1 }, (err, derived) => {
      if (err || derived.length !== expected.length) return resolve(false);
      resolve(crypto.timingSafeEqual(derived, expected));
    });
  });
}

function signAccessToken(userId: string, ttlSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    }),
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", config.jwtSecret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export function registerAuthRoutes(app: FastifyInstance, pg: Pool) {
  // POST /api/v1/auth/signup — creates org + owner user + audit_log in one transaction
  app.post("/api/v1/auth/signup", async (req, reply) => {
    const body = parseOrReply(signupBodySchema, req.body, reply);
    if (!body) return;
    const fullName = body.full_name;
    const email = body.email;
    const password = body.password;
    const orgName = body.org_name || `${fullName}'s Workspace`;

    const passwordHash = await hashPassword(password);
    const client = await pg.connect();
    try {
      await client.query("BEGIN");
      const orgRes = await client.query<{ id: string; name: string }>(
        "INSERT INTO orgs (name) VALUES ($1) RETURNING id::text, name",
        [orgName.slice(0, 120)],
      );
      const userRes = await client.query<{
        id: string;
        org_id: string;
        full_name: string;
        email: string;
        role: Role;
      }>(
        `INSERT INTO users (org_id, full_name, email, role, password_hash)
         VALUES ($1, $2, $3, 'owner', $4)
         RETURNING id::text, org_id::text, full_name, email::text, role`,
        [orgRes.rows[0].id, fullName, email, passwordHash],
      );
      const u = userRes.rows[0];
      await client.query(
        `INSERT INTO audit_log (org_id, actor_id, action, target, meta)
         VALUES ($1, $2, 'user.signup', $3, $4)`,
        [u.org_id, u.id, `user:${u.id}`, JSON.stringify({ email: u.email })],
      );
      await client.query("COMMIT");

      return reply.code(201).send({
        token: signAccessToken(u.id, DEFAULT_TOKEN_TTL_SECONDS),
        expires_in: DEFAULT_TOKEN_TTL_SECONDS,
        user: {
          id: u.id,
          org_id: u.org_id,
          org_name: orgRes.rows[0].name,
          full_name: u.full_name,
          email: u.email,
          role: u.role,
        },
      });
    } catch (err: unknown) {
      await client.query("ROLLBACK");
      if ((err as { code?: string })?.code === "23505") {
        return reply.code(409).send({ error: "An account with this email already exists." });
      }
      throw err;
    } finally {
      client.release();
    }
  });

  // POST /api/v1/auth/login — verifies scrypt password hash against Postgres users table
  app.post("/api/v1/auth/login", async (req, reply) => {
    const body = parseOrReply(loginBodySchema, req.body, reply);
    if (!body) return;
    const { email, password, remember } = body;

    const res = await pg.query<{
      id: string;
      org_id: string;
      org_name: string;
      full_name: string | null;
      email: string;
      role: Role;
      password_hash: string | null;
    }>(
      `SELECT u.id::text, u.org_id::text, o.name AS org_name, u.full_name,
              u.email::text, u.role, u.password_hash
       FROM users u
       JOIN orgs o ON o.id = u.org_id
       WHERE u.email = $1
       LIMIT 1`,
      [email],
    );
    const user = res.rows[0];
    if (!user?.password_hash) {
      return reply.code(401).send({ error: "Invalid email or password." });
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      return reply.code(401).send({ error: "Invalid email or password." });
    }

    const ttl = remember ? REMEMBER_TOKEN_TTL_SECONDS : DEFAULT_TOKEN_TTL_SECONDS;
    return {
      token: signAccessToken(user.id, ttl),
      expires_in: ttl,
      user: {
        id: user.id,
        org_id: user.org_id,
        org_name: user.org_name,
        full_name: user.full_name ?? user.email,
        email: user.email,
        role: user.role,
      },
    };
  });
}
