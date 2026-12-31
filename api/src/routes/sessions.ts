import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { ClickHouseClient } from "@clickhouse/client";
import { S3Client, GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assertProjectAccess, requireAuth } from "../auth.js";
import { config } from "../config.js";
import {
  buildFilterSQL,
  CLICKHOUSE_QUERY_SETTINGS,
  enforceDateRange,
  type FilterClause,
} from "../filter-builder.js";
import {
  parseOrReply,
  projectIdParamSchema,
  sessionEventsQuerySchema,
  sessionIdParamSchema,
  sessionsQuerySchema,
} from "../schemas.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(startedAt: string, sessionId: string): string {
  return Buffer.from(`${startedAt}|${sessionId}`, "utf8").toString("base64url");
}

function decodeCursor(raw?: string): { startedAt: string; sessionId: string } | null {
  if (!raw) return null;
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const [startedAt, sessionId] = decoded.split("|");
    if (!startedAt || !sessionId || !UUID_RE.test(sessionId)) return null;
    return { startedAt, sessionId };
  } catch {
    return null;
  }
}

async function resolveOwnedSession(
  pg: Pool,
  ch: ClickHouseClient,
  orgId: string,
  sessionId: string,
): Promise<Record<string, unknown> | null> {
  const rs = await ch.query({
    query: `SELECT * FROM sessions FINAL WHERE session_id = {sid:UUID} LIMIT 1`,
    query_params: { sid: sessionId },
    clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
    format: "JSONEachRow",
  });
  const rows = (await rs.json()) as Array<Record<string, unknown>>;
  if (rows.length === 0) return null;
  const projectId = Number(rows[0].project_id);
  if (!(await assertProjectAccess(pg, orgId, projectId))) return null;
  return rows[0];
}

export function registerSessionRoutes(
  app: FastifyInstance,
  pg: Pool,
  ch: ClickHouseClient,
  s3: S3Client,
) {
  // #1 GET /api/v1/projects/:id/sessions?from&to&filters&cursor&limit
  app.get("/api/v1/projects/:id/sessions", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(projectIdParamSchema, req.params, reply);
    if (!p) return;
    if (!(await assertProjectAccess(pg, req.authUser!.orgId, p.id))) {
      return reply.code(404).send({ error: "project_not_found" });
    }

    const q = parseOrReply(sessionsQuerySchema, req.query, reply);
    if (!q) return;

    const range = enforceDateRange(q.from, q.to);
    if (!range.ok) {
      return reply.code(400).send({ error: range.error ?? "invalid_date_range" });
    }

    const where: string[] = [
      "project_id = {projectId:UInt32}",
      "date >= toDate({from:String})",
      "date <= toDate({to:String})",
    ];
    const params: Record<string, unknown> = { projectId: p.id, from: range.from, to: range.to };

    if (q.device) { where.push("device_type = {device:String}"); params.device = q.device; }
    if (q.browser) { where.push("browser = {browser:String}"); params.browser = q.browser; }
    if (q.country) { where.push("country = {country:String}"); params.country = q.country.toUpperCase(); }
    if (q.user_id_hash) { where.push("user_id_hash = {userHash:String}"); params.userHash = q.user_id_hash; }
    if (q.has_error === "true") { where.push("error_count > 0"); }
    if (q.min_frustration !== undefined) {
      where.push("frustration >= {minF:Float32}");
      params.minF = q.min_frustration;
    }

    if (q.filters) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(q.filters);
      } catch {
        return reply.code(400).send({ error: "invalid_filters_json" });
      }
      if (!Array.isArray(parsed)) {
        return reply.code(400).send({ error: "filters_must_be_array" });
      }
      const built = buildFilterSQL(parsed as FilterClause[], params);
      if (built.error) {
        return reply.code(400).send({ error: built.error });
      }
      where.push(...built.conditions);
    }

    const cursor = decodeCursor(q.cursor);
    if (q.cursor && !cursor) {
      return reply.code(400).send({ error: "invalid_cursor" });
    }
    if (cursor) {
      where.push("(started_at, session_id) < (parseDateTime64BestEffort({cTs:String}, 3), toUUID({cSid:String}))");
      params.cTs = cursor.startedAt;
      params.cSid = cursor.sessionId;
    }

    params.limit = q.limit + 1;

    const rs = await ch.query({
      query: `
        SELECT session_id, date, started_at, ended_at, duration_ms, page_count, click_count,
               entry_url, exit_url, device_type, browser, os, country,
               rage_clicks, dead_clicks, error_clicks, error_count, quick_backs, excessive_scrolls,
               frustration, is_closed
        FROM sessions FINAL
        WHERE ${where.join(" AND ")}
        ORDER BY started_at DESC, session_id DESC
        LIMIT {limit:UInt32}
      `,
      query_params: params,
      clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
      format: "JSONEachRow",
    });

    const rows = (await rs.json()) as Array<{ started_at: string; session_id: string }>;
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const nextCursor = hasMore
      ? encodeCursor(page[page.length - 1].started_at, page[page.length - 1].session_id)
      : null;

    return {
      sessions: page,
      next_cursor: nextCursor,
      has_more: hasMore,
      range: { from: range.from, to: range.to },
    };
  });

  // #2 GET /api/v1/sessions/:session_id
  app.get("/api/v1/sessions/:session_id", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(sessionIdParamSchema, req.params, reply);
    if (!p) return;

    const session = await resolveOwnedSession(pg, ch, req.authUser!.orgId, p.session_id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });

    const projectId = Number(session.project_id);
    const [pagesRs, insightsRs] = await Promise.all([
      ch.query({
        query: `
          SELECT page_seq, any(url_path) AS url_path, min(ts) AS entered_at
          FROM events FINAL
          WHERE project_id = {projectId:UInt32} AND session_id = {sid:UUID} AND event_type = 'page_view'
          GROUP BY page_seq ORDER BY page_seq ASC
        `,
        query_params: { projectId, sid: p.session_id },
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      }),
      ch.query({
        query: `
          SELECT ts, page_seq, event_type, url_path, selector, props, event_id
          FROM events FINAL
          WHERE project_id = {projectId:UInt32} AND session_id = {sid:UUID}
            AND event_type IN ('rage_click', 'dead_click', 'error_click', 'quick_back', 'excessive_scroll', 'error')
          ORDER BY ts ASC
          LIMIT 500
        `,
        query_params: { projectId, sid: p.session_id },
        clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
        format: "JSONEachRow",
      }),
    ]);

    return {
      session,
      pages: await pagesRs.json(),
      insights: await insightsRs.json(),
    };
  });

  // #3 GET /api/v1/sessions/:session_id/recording
  app.get("/api/v1/sessions/:session_id/recording", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(sessionIdParamSchema, req.params, reply);
    if (!p) return;

    const session = await resolveOwnedSession(pg, ch, req.authUser!.orgId, p.session_id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });

    const projectId = Number(session.project_id);
    const [y, m, d] = String(session.date).split("-");
    const sid = p.session_id;

    const mergedPrefix = `sessions/${projectId}/${y}/${m}/${d}/${sid}.chunk.gz`;
    const mergedList = await s3.send(new ListObjectsV2Command({ Bucket: config.s3Bucket, Prefix: mergedPrefix }));
    let objects = mergedList.Contents ?? [];
    let mode: "compacted" | "raw" = "compacted";

    if (objects.length === 0) {
      mode = "raw";
      const rawList = await s3.send(new ListObjectsV2Command({
        Bucket: config.s3Bucket,
        Prefix: `raw/${projectId}/${y}/${m}/${d}/${sid}/`,
      }));
      objects = (rawList.Contents ?? []).sort((a, b) => (a.Key ?? "").localeCompare(b.Key ?? ""));
    }

    const chunks = await Promise.all(
      objects.map(async (obj, index) => ({
        index,
        key: obj.Key,
        size: obj.Size ?? 0,
        url: await getSignedUrl(
          s3,
          new GetObjectCommand({ Bucket: config.s3Bucket, Key: obj.Key! }),
          { expiresIn: config.presignExpirySeconds },
        ),
      })),
    );

    return {
      session_id: sid,
      mode,
      expires_in_seconds: config.presignExpirySeconds,
      chunks,
    };
  });

  // #4 GET /api/v1/sessions/:session_id/events
  app.get("/api/v1/sessions/:session_id/events", { preHandler: requireAuth(pg, "viewer") }, async (req, reply) => {
    const p = parseOrReply(sessionIdParamSchema, req.params, reply);
    if (!p) return;
    const q = parseOrReply(sessionEventsQuerySchema, req.query, reply);
    if (!q) return;

    const session = await resolveOwnedSession(pg, ch, req.authUser!.orgId, p.session_id);
    if (!session) return reply.code(404).send({ error: "session_not_found" });

    const rs = await ch.query({
      query: `
        SELECT ts, page_seq, event_type, url_path, selector, element_text, x, y, value, props, batch_seq, event_id
        FROM events FINAL
        WHERE project_id = {projectId:UInt32} AND session_id = {sid:UUID}
        ORDER BY ts ASC, batch_seq ASC
        LIMIT {limit:UInt32} OFFSET {offset:UInt32}
      `,
      query_params: {
        projectId: Number(session.project_id),
        sid: p.session_id,
        limit: q.limit,
        offset: q.offset,
      },
      clickhouse_settings: CLICKHOUSE_QUERY_SETTINGS,
      format: "JSONEachRow",
    });

    return { events: await rs.json(), limit: q.limit, offset: q.offset };
  });
}
