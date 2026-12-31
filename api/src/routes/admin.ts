import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { assertProjectAccess, requireAuth } from "../auth.js";
import {
  addMemberBodySchema,
  auditLogQuerySchema,
  createProjectBodySchema,
  parseOrReply,
  projectIdParamSchema,
  updateMemberRoleBodySchema,
  updateProjectBodySchema,
} from "../schemas.js";

const PROJECT_COLUMNS = `
  id, org_id, name, project_key, industry, allowed_origins, sample_rate, masking_mode,
  mask_selectors, block_selectors, phi, require_consent, retention_days, enabled, updated_at
`;

const UPPER_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const UPPER_ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const DIGITS = "0123456789";

function pickChar(alphabet: string): string {
  return alphabet[crypto.randomInt(0, alphabet.length)];
}

// Matches SDK PROJECT_KEY_PATTERN: /^bc_(?:live|test)_[A-Z][A-Z0-9]{22}[0-9]$/
function newProjectKey(): string {
  let body = pickChar(UPPER_LETTERS);
  for (let i = 0; i < 22; i++) body += pickChar(UPPER_ALNUM);
  body += pickChar(DIGITS);
  return `bc_live_${body}`;
}

export function registerAdminRoutes(app: FastifyInstance, pg: Pool) {
  // CURRENT USER + ORG (users JOIN orgs)
  app.get("/api/v1/me", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const res = await pg.query(
      `SELECT u.id::text, u.org_id::text, o.name AS org_name, o.created_at AS org_created_at,
              u.full_name, u.email::text, u.role, u.sso_subject
       FROM users u
       JOIN orgs o ON o.id = u.org_id
       WHERE u.id = $1`,
      [req.authUser!.userId],
    );
    if (res.rowCount === 0) return reply.code(404).send({ error: "user_not_found" });
    return { me: res.rows[0] };
  });

  // PROJECTS CRUD (explicit columns — never exposes identify_secret)
  app.get("/api/v1/projects", { preHandler: requireAuth(pg, "viewer") }, async (req) => {
    const res = await pg.query(
      `SELECT ${PROJECT_COLUMNS} FROM projects WHERE org_id = $1 ORDER BY id`,
      [req.authUser!.orgId],
    );
    return { projects: res.rows };
  });

  app.get("/api/v1/projects/:id", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    const res = await pg.query(
      `SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = $1 AND org_id = $2`,
      [p.id, req.authUser!.orgId],
    );
    if (res.rowCount === 0) return reply.code(404).send({ error: "project_not_found" });
    return { project: res.rows[0] };
  });

  app.post("/api/v1/projects", { preHandler: requireAuth(pg, "admin") }, async (req, reply) => {
    const body = parseOrReply(createProjectBodySchema, req.body, reply);
    if (!body) return;
    const key = newProjectKey();
    const res = await pg.query(
      `INSERT INTO projects (org_id, name, project_key, industry, allowed_origins)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${PROJECT_COLUMNS}`,
      [req.authUser!.orgId, body.name, key, body.industry ?? null, body.allowed_origins ?? []],
    );
    await pg.query(
      `INSERT INTO audit_log (org_id, actor_id, action, target, meta) VALUES ($1, $2, 'project.create', $3, $4)`,
      [req.authUser!.orgId, req.authUser!.userId, `project:${res.rows[0].id}`, JSON.stringify({ name: body.name, industry: body.industry ?? null })],
    );
    return reply.code(201).send({ project: res.rows[0] });
  });

  app.patch("/api/v1/projects/:id", { preHandler: requireAuth(pg, "admin") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const body = parseOrReply(updateProjectBodySchema, req.body, reply);
    if (!body) return;

    const entries = Object.entries(body).filter(([, v]) => v !== undefined);
    const sets = entries.map(([k], i) => `${k} = $${i + 1}`);
    const vals: unknown[] = entries.map(([, v]) => v);
    vals.push(p.id);

    const res = await pg.query(
      `UPDATE projects SET ${sets.join(", ")}, updated_at = now()
       WHERE id = $${vals.length}
       RETURNING ${PROJECT_COLUMNS}`,
      vals,
    );
    await pg.query(
      `INSERT INTO audit_log (org_id, actor_id, action, target, meta) VALUES ($1, $2, 'project.update', $3, $4)`,
      [req.authUser!.orgId, req.authUser!.userId, `project:${p.id}`, JSON.stringify(body)],
    );
    return { project: res.rows[0] };
  });

  app.delete("/api/v1/projects/:id", { preHandler: requireAuth(pg, "owner") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const client = await pg.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM saved_segments WHERE project_id = $1", [p.id]);
      await client.query("DELETE FROM deletion_requests WHERE project_id = $1", [p.id]);
      await client.query("DELETE FROM projects WHERE id = $1 AND org_id = $2", [p.id, req.authUser!.orgId]);
      await client.query(
        `INSERT INTO audit_log (org_id, actor_id, action, target) VALUES ($1, $2, 'project.delete', $3)`,
        [req.authUser!.orgId, req.authUser!.userId, `project:${p.id}`],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return reply.code(204).send();
  });

  // KEYS ROTATE
  app.post("/api/v1/projects/:id/keys/rotate", { preHandler: requireAuth(pg, "admin") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const nextKey = newProjectKey();
    const res = await pg.query(
      "UPDATE projects SET project_key = $1, updated_at = now() WHERE id = $2 RETURNING id, project_key, updated_at",
      [nextKey, p.id],
    );
    await pg.query(
      `INSERT INTO audit_log (org_id, actor_id, action, target) VALUES ($1, $2, 'project.key_rotate', $3)`,
      [req.authUser!.orgId, req.authUser!.userId, `project:${p.id}`],
    );
    return { key: res.rows[0] };
  });

  // DELETION REQUESTS HISTORY
  app.get("/api/v1/projects/:id/deletions", { preHandler: requireAuth(pg, "admin") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const res = await pg.query(
      `SELECT id::text, project_id, subject_type, subject_id, status, requested_at, completed_at
       FROM deletion_requests
       WHERE project_id = $1
       ORDER BY requested_at DESC
       LIMIT 100`,
      [p.id],
    );
    return { deletions: res.rows };
  });

  // AUDIT LOG
  app.get("/api/v1/audit-log", { preHandler: requireAuth(pg, "admin") }, async (req, reply) => {
    const q = parseOrReply(auditLogQuerySchema, req.query, reply);
    if (!q) return;
    const res = await pg.query(
      `SELECT a.id::text, a.org_id::text, a.actor_id::text, u.email::text AS actor_email,
              a.action, a.target, a.meta, a.at
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.org_id = $1
       ORDER BY a.at DESC
       LIMIT $2`,
      [req.authUser!.orgId, q.limit],
    );
    return { entries: res.rows };
  });

  // MEMBERS CRUD
  app.get("/api/v1/members", { preHandler: requireAuth(pg, "admin") }, async (req) => {
    const res = await pg.query(
      "SELECT id::text, email::text, role, sso_subject FROM users WHERE org_id = $1 ORDER BY id",
      [req.authUser!.orgId],
    );
    return { members: res.rows };
  });

  app.post("/api/v1/members", { preHandler: requireAuth(pg, "admin") }, async (req, reply) => {
    const body = parseOrReply(addMemberBodySchema, req.body, reply);
    if (!body) return;
    try {
      const res = await pg.query(
        "INSERT INTO users (org_id, email, role, sso_subject) VALUES ($1, $2, $3, $4) RETURNING id::text, email::text, role, sso_subject",
        [req.authUser!.orgId, body.email, body.role, body.sso_subject ?? null],
      );
      await pg.query(
        `INSERT INTO audit_log (org_id, actor_id, action, target, meta) VALUES ($1, $2, 'member.add', $3, $4)`,
        [req.authUser!.orgId, req.authUser!.userId, `user:${res.rows[0].id}`, JSON.stringify({ email: body.email, role: body.role })],
      );
      return reply.code(201).send({ member: res.rows[0] });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === "23505") {
        return reply.code(409).send({ error: "email_already_exists" });
      }
      throw err;
    }
  });

  app.patch<{ Params: { userId: string } }>(
    "/api/v1/members/:userId",
    { preHandler: requireAuth(pg, "owner") },
    async (req, reply) => {
      const body = parseOrReply(updateMemberRoleBodySchema, req.body, reply);
      if (!body) return;
      const res = await pg.query(
        "UPDATE users SET role = $1 WHERE id = $2 AND org_id = $3 RETURNING id::text, email::text, role, sso_subject",
        [body.role, req.params.userId, req.authUser!.orgId],
      );
      if (res.rowCount === 0) return reply.code(404).send({ error: "member_not_found" });
      await pg.query(
        `INSERT INTO audit_log (org_id, actor_id, action, target, meta) VALUES ($1, $2, 'member.role_update', $3, $4)`,
        [req.authUser!.orgId, req.authUser!.userId, `user:${req.params.userId}`, JSON.stringify({ role: body.role })],
      );
      return { member: res.rows[0] };
    },
  );

  app.delete<{ Params: { userId: string } }>(
    "/api/v1/members/:userId",
    { preHandler: requireAuth(pg, "owner") },
    async (req, reply) => {
      const res = await pg.query(
        "DELETE FROM users WHERE id = $1 AND org_id = $2",
        [req.params.userId, req.authUser!.orgId],
      );
      if (res.rowCount === 0) return reply.code(404).send({ error: "member_not_found" });
      await pg.query(
        `INSERT INTO audit_log (org_id, actor_id, action, target) VALUES ($1, $2, 'member.remove', $3)`,
        [req.authUser!.orgId, req.authUser!.userId, `user:${req.params.userId}`],
      );
      return reply.code(204).send();
    },
  );
}
