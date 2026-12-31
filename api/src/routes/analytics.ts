import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { ClickHouseClient } from "@clickhouse/client";
import type { Redis } from "ioredis";
import type { Producer } from "kafkajs";
import { assertProjectAccess, requireAuth } from "../auth.js";
import { config } from "../config.js";
import {
  CLICKHOUSE_QUERY_SETTINGS,
  enforceDateRange,
} from "../filter-builder.js";
import {
  createSegmentBodySchema,
  dashboardQuerySchema,
  errorsQuerySchema,
  heatmapsQuerySchema,
  parseOrReply,
  projectIdParamSchema,
} from "../schemas.js";

export function registerAnalyticsRoutes(
  app: FastifyInstance,
  pg: Pool,
  ch: ClickHouseClient,
  redis: Redis,
  producer: Producer,
) {
  // #5 GET /api/v1/projects/:id/dashboard?from&to (daily_page_stats_mv + 60s Redis cache)
  app.get("/api/v1/projects/:id/dashboard", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const q = parseOrReply(dashboardQuerySchema, req.query, reply);
    if (!q) return;

    const range = enforceDateRange(q.from, q.to);
    if (!range.ok) {
      return reply.code(400).send({ error: range.error ?? "invalid_date_range" });
    }

    const cacheKey = `dash:v1:${p.id}:${range.from}:${range.to}`;
    const ttl = config.dashboardCacheTtlSeconds;

    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        reply.header("X-Cache", "HIT");
        reply.header("Cache-Control", `private, max-age=${ttl}`);
        return JSON.parse(cached) as Record<string, unknown>;
      }
    } catch (err) {
      app.log.warn({ err, cacheKey }, "dashboard cache read failed (fail-open)");
    }

    const params = { projectId: p.id, from: range.from, to: range.to };

    const [kpiRs, trendRs, topPagesRs] = await Promise.all([
      ch.query({
        query: `
          SELECT
            countIfMerge(views) AS total_page_views,
            uniqMerge(sessions) AS total_sessions,
            countIfMerge(rage) AS total_rage_clicks,
            countIfMerge(dead) AS total_dead_clicks,
            round(avgIfMerge(avg_scroll), 1) AS avg_scroll_depth
          FROM daily_page_stats_mv
          WHERE project_id = {projectId:UInt32}
            AND date >= toDate({from:String}) AND date <= toDate({to:String})
        `,
        query_params: params,
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      }),
      ch.query({
        query: `
          SELECT date, uniqMerge(sessions) AS sessions, countIfMerge(views) AS views
          FROM daily_page_stats_mv
          WHERE project_id = {projectId:UInt32}
            AND date >= toDate({from:String}) AND date <= toDate({to:String})
          GROUP BY date ORDER BY date ASC
        `,
        query_params: params,
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      }),
      ch.query({
        query: `
          SELECT url_path, countIfMerge(views) AS views, uniqMerge(sessions) AS sessions,
                 countIfMerge(rage) AS rage_clicks, countIfMerge(dead) AS dead_clicks
          FROM daily_page_stats_mv
          WHERE project_id = {projectId:UInt32}
            AND date >= toDate({from:String}) AND date <= toDate({to:String})
          GROUP BY url_path ORDER BY views DESC LIMIT 20
        `,
        query_params: params,
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      }),
    ]);

    const kpis = (await kpiRs.json()) as Array<Record<string, unknown>>;
    const payload = {
      kpis: kpis[0] ?? {},
      trends: await trendRs.json(),
      top_pages: await topPagesRs.json(),
      range: { from: range.from, to: range.to },
    };

    try {
      await redis.set(cacheKey, JSON.stringify(payload), "EX", ttl);
    } catch (err) {
      app.log.warn({ err, cacheKey }, "dashboard cache write failed (fail-open)");
    }

    reply.header("X-Cache", "MISS");
    reply.header("Cache-Control", `private, max-age=${ttl}`);
    return payload;
  });

  // #6 GET /api/v1/projects/:id/heatmaps?url&device&type=click|scroll
  app.get("/api/v1/projects/:id/heatmaps", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const q = parseOrReply(heatmapsQuerySchema, req.query, reply);
    if (!q) return;

    const range = enforceDateRange(q.from, q.to);
    if (!range.ok) {
      return reply.code(400).send({ error: range.error ?? "invalid_date_range" });
    }

    const params = { projectId: p.id, urlPath: q.url, device: q.device, from: range.from, to: range.to };

    if (q.type === "scroll") {
      const rs = await ch.query({
        query: `
          SELECT intDiv(toUInt16(value), 10) * 10 AS depth_bucket, uniq(session_id) AS sessions
          FROM events FINAL
          WHERE project_id = {projectId:UInt32} AND event_type = 'scroll_depth'
            AND url_path = {urlPath:String} AND device_type = {device:String}
            AND date >= toDate({from:String}) AND date <= toDate({to:String})
          GROUP BY depth_bucket ORDER BY depth_bucket ASC
        `,
        query_params: params,
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      });
      return { type: "scroll", url: q.url, device: q.device, buckets: await rs.json() };
    }

    const [bucketsRs, snapRs] = await Promise.all([
      ch.query({
        query: `
          SELECT
            selector,
            intDiv(toUInt32(if(x > 0, x, 0)), 20) * 20 AS bx,
            intDiv(toUInt32(if(y > 0, y, 0)), 20) * 20 AS by,
            count() AS clicks,
            0 AS rel_x,
            0 AS rel_y
          FROM events FINAL
          WHERE project_id = {projectId:UInt32}
            AND event_type IN ('click', 'rage_click', 'dead_click', 'error_click')
            AND url_path = {urlPath:String}
            AND device_type = {device:String}
            AND date >= toDate({from:String}) AND date <= toDate({to:String})
          GROUP BY selector, bx, by
          ORDER BY clicks DESC
          LIMIT 5000
        `,
        query_params: params,
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      }),
      ch.query({
        query: `
          SELECT session_id, date FROM sessions FINAL
          WHERE project_id = {projectId:UInt32} AND device_type = {device:String}
          ORDER BY if(entry_url = {urlPath:String}, 0, 1) ASC, started_at DESC LIMIT 1
        `,
        query_params: params,
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      }),
    ]);

    const snap = (await snapRs.json()) as Array<{ session_id: string; date: string }>;
    return {
      type: "click",
      url: q.url,
      device: q.device,
      buckets: await bucketsRs.json(),
      snapshot_ref: snap[0] ?? null,
    };
  });

  // #7 GET /api/v1/projects/:id/errors
  app.get("/api/v1/projects/:id/errors", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const q = parseOrReply(errorsQuerySchema, req.query, reply);
    if (!q) return;

    const range = enforceDateRange(q.from, q.to);
    if (!range.ok) {
      return reply.code(400).send({ error: range.error ?? "invalid_date_range" });
    }

    const rs = await ch.query({
      query: `
        SELECT
          props['message'] AS message,
          count() AS occurrences,
          uniq(session_id) AS affected_sessions,
          min(ts) AS first_seen,
          max(ts) AS last_seen,
          any(url_path) AS sample_url
        FROM events FINAL
        WHERE project_id = {projectId:UInt32}
          AND event_type IN ('error', 'error_click')
          AND date >= toDate({from:String}) AND date <= toDate({to:String})
        GROUP BY message
        ORDER BY affected_sessions DESC, occurrences DESC
        LIMIT {limit:UInt32}
      `,
      query_params: {
        projectId: p.id,
        from: range.from,
        to: range.to,
        limit: q.limit,
      },
      clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
      format: "JSONEachRow",
    });
    return { errors: await rs.json(), range: { from: range.from, to: range.to } };
  });

  // #8 GET / POST /api/v1/projects/:id/segments
  app.get("/api/v1/projects/:id/segments", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const res = await pg.query(
      "SELECT id, project_id, name, filter, created_by FROM saved_segments WHERE project_id = $1 ORDER BY id DESC",
      [p.id],
    );
    return { segments: res.rows };
  });

  app.post("/api/v1/projects/:id/segments", { preHandler: requireAuth(pg, "member") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }
    const body = parseOrReply(createSegmentBodySchema, req.body, reply);
    if (!body) return;
    const res = await pg.query(
      "INSERT INTO saved_segments (project_id, name, filter, created_by) VALUES ($1, $2, $3, $4) RETURNING *",
      [p.id, body.name, JSON.stringify(body.filter), req.authUser!.userId],
    );
    return reply.code(201).send({ segment: res.rows[0] });
  });

  // Org-wide Overview KPIs (Postgres projects + ClickHouse daily_page_stats_mv + 60s Redis cache)
  app.get("/api/v1/org/overview", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const orgId = req.authUser!.orgId;
    const cacheKey = `org-overview:v1:${orgId}`;
    const ttl = config.dashboardCacheTtlSeconds;

    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        reply.header("X-Cache", "HIT");
        return JSON.parse(cached) as Record<string, unknown>;
      }
    } catch (err) {
      app.log.warn({ err, cacheKey }, "org overview cache read failed (fail-open)");
    }

    const projRes = await pg.query<{ id: number }>(
      "SELECT id FROM projects WHERE org_id = $1 ORDER BY id",
      [orgId],
    );
    const projectIds = projRes.rows.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);
    let totalSessions = 0;
    let totalPageViews = 0;

    if (projectIds.length > 0) {
      const range = enforceDateRange();
      const rs = await ch.query({
        query: `
          SELECT
            uniqMerge(sessions) AS total_sessions,
            countIfMerge(views) AS total_page_views
          FROM daily_page_stats_mv
          WHERE project_id IN ({projectIds:Array(UInt32)})
            AND date >= toDate({from:String}) AND date <= toDate({to:String})
        `,
        query_params: {
          projectIds,
          from: range.from,
          to: range.to,
        },
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      });
      const rows = (await rs.json()) as Array<{ total_sessions: number | string; total_page_views: number | string }>;
      if (rows[0]) {
        totalSessions = Number(rows[0].total_sessions ?? 0);
        totalPageViews = Number(rows[0].total_page_views ?? 0);
      }
    }

    const payload = {
      total_projects: projectIds.length,
      total_sessions: totalSessions,
      total_page_views: totalPageViews,
    };

    try {
      await redis.set(cacheKey, JSON.stringify(payload), "EX", ttl);
    } catch (err) {
      app.log.warn({ err, cacheKey }, "org overview cache write failed (fail-open)");
    }

    reply.header("X-Cache", "MISS");
    return payload;
  });

  // #9 DELETE /api/v1/projects/:id/users/:user_id (GDPR deletion -> Postgres + replay.deletes.v1)
  app.delete<{ Params: { id: string; user_id: string } }>(
    "/api/v1/projects/:id/users/:user_id",
    { preHandler: requireAuth(pg, "admin") },
    async (req, reply) => {
      const p = parseOrReply(projectIdParamSchema, req.params, reply);
      if (!p) return;
      if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
        return reply.code(404).send({ error: "project_not_found" });
      }
      const subjectId = req.params.user_id.trim();
      if (!subjectId) {
        return reply.code(400).send({ error: "invalid_user_id" });
      }
      const inserted = await pg.query(
        `INSERT INTO deletion_requests (project_id, subject_type, subject_id, status)
         VALUES ($1, 'user', $2, 'pending') RETURNING id`,
        [p.id, subjectId],
      );
      const requestId = Number(inserted.rows[0].id);
      await producer.send({
        topic: "replay.deletes.v1",
        messages: [{
          key: String(p.id),
          value: JSON.stringify({ request_id: requestId, project_id: p.id, subject_type: "user", subject_id: subjectId }),
        }],
      });
      await pg.query(
        `INSERT INTO audit_log (org_id, actor_id, action, target, meta) VALUES ($1, $2, 'gdpr.delete_user', $3, $4)`,
        [req.authUser!.orgId, req.authUser!.userId, `project:${p.id}`, JSON.stringify({ user_id: subjectId })],
      );
      return reply.code(202).send({ request_id: requestId, status: "pending" });
    },
  );
}
