export type FilterOp = "eq" | "neq" | "contains" | "regex" | "gte" | "lte" | "gt" | "lt";

export interface FilterClause {
  field: string;
  op: FilterOp;
  value: string | number | boolean;
  tagKey?: string;
}

export const CLICKHOUSE_QUERY_SETTINGS = {
  max_execution_time: 15,
  max_memory_usage: "4294967296", // 4 GB
} as const;

export const MAX_DATE_RANGE_DAYS = 90;
export const MAX_PAGE_LIMIT = 100;
export const MAX_FILTER_CLAUSES = 20;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SESSION_FIELD_TYPES = new Map<string, "String" | "UInt32" | "Float32">([
  ["entry_url", "String"],
  ["exit_url", "String"],
  ["user_id_hash", "String"],
  ["visitor_id", "String"],
  ["country", "String"],
  ["device_type", "String"],
  ["browser", "String"],
  ["os", "String"],
  ["referrer_domain", "String"],
  ["utm_source", "String"],
  ["duration_ms", "UInt32"],
  ["page_count", "UInt32"],
  ["rage_clicks", "UInt32"],
  ["dead_clicks", "UInt32"],
  ["error_clicks", "UInt32"],
  ["error_count", "UInt32"],
  ["quick_backs", "UInt32"],
  ["excessive_scrolls", "UInt32"],
  ["frustration", "Float32"],
]);

const BOOLEAN_COUNT_FIELDS = new Map<string, string>([
  ["has_rage_click", "rage_clicks"],
  ["has_dead_click", "dead_clicks"],
  ["has_error", "error_count"],
]);

const EVENT_SUBQUERY_FIELDS = new Set(["url_visited", "error_message", "custom_event"]);

export function enforceDateRange(
  from?: string,
  to?: string,
): { from: string; to: string; ok: boolean; error?: string } {
  if (from && !DATE_RE.test(from)) {
    return { from: "", to: "", ok: false, error: "invalid_from_date" };
  }
  if (to && !DATE_RE.test(to)) {
    return { from: "", to: "", ok: false, error: "invalid_to_date" };
  }

  const end = to ? new Date(`${to}T00:00:00Z`) : new Date();
  const start = from ? new Date(`${from}T00:00:00Z`) : new Date(end.getTime() - 7 * 86400_000);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { from: "", to: "", ok: false, error: "invalid_date_range" };
  }
  if (start > end) {
    return { from: "", to: "", ok: false, error: "from_after_to" };
  }

  const diffDays = (end.getTime() - start.getTime()) / 86400_000;
  if (diffDays > MAX_DATE_RANGE_DAYS) {
    return { from: "", to: "", ok: false, error: `date_range_exceeds_${MAX_DATE_RANGE_DAYS}_days` };
  }

  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
    ok: true,
  };
}

export function buildFilterSQL(
  clauses: FilterClause[],
  params: Record<string, unknown>,
): { conditions: string[]; error?: string } {
  if (clauses.length > MAX_FILTER_CLAUSES) {
    return { conditions: [], error: `too_many_filters_max_${MAX_FILTER_CLAUSES}` };
  }

  const conditions: string[] = [];

  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i];
    if (!c || typeof c !== "object" || typeof c.field !== "string") {
      return { conditions: [], error: `invalid_filter_at_${i}` };
    }
    const pName = `f_${i}`;

    // Boolean helpers: has_rage_click, has_dead_click, has_error
    const boolCol = BOOLEAN_COUNT_FIELDS.get(c.field);
    if (boolCol) {
      if (typeof c.value !== "boolean") {
        return { conditions: [], error: `${c.field}_requires_boolean` };
      }
      conditions.push(c.value ? `${boolCol} > 0` : `${boolCol} = 0`);
      continue;
    }

    // Session tags: Map(LowCardinality(String), String)
    if (c.field === "tag") {
      if (!c.tagKey?.trim()) return { conditions: [], error: "tag filter requires tagKey" };
      const kName = `tk_${i}`;
      params[kName] = c.tagKey.trim();
      params[pName] = String(c.value);
      conditions.push(`tags[{${kName}:String}] = {${pName}:String}`);
      continue;
    }

    // Event-level subqueries (scoped to same project + date range!)
    if (EVENT_SUBQUERY_FIELDS.has(c.field)) {
      params[pName] = String(c.value);
      if (c.field === "url_visited") {
        const expr = buildStringExpr("url_path", c.op, pName);
        if (!expr) return { conditions: [], error: `unsupported op ${c.op} for url_visited` };
        conditions.push(
          `session_id IN (SELECT session_id FROM events WHERE project_id = {projectId:UInt32} AND date >= toDate({from:String}) AND date <= toDate({to:String}) AND event_type = 'page_view' AND ${expr})`,
        );
      } else if (c.field === "error_message") {
        const expr = buildStringExpr("props['message']", c.op, pName);
        if (!expr) return { conditions: [], error: `unsupported op ${c.op} for error_message` };
        conditions.push(
          `session_id IN (SELECT session_id FROM events WHERE project_id = {projectId:UInt32} AND date >= toDate({from:String}) AND date <= toDate({to:String}) AND event_type IN ('error','error_click') AND ${expr})`,
        );
      } else if (c.field === "custom_event") {
        conditions.push(
          `session_id IN (SELECT session_id FROM events WHERE project_id = {projectId:UInt32} AND date >= toDate({from:String}) AND date <= toDate({to:String}) AND event_type = 'custom' AND props['name'] = {${pName}:String})`,
        );
      }
      continue;
    }

    // Allow-listed session column
    const chType = SESSION_FIELD_TYPES.get(c.field);
    if (!chType) return { conditions: [], error: `disallowed filter field: ${c.field}` };

    if (chType === "String") {
      params[pName] = String(c.value);
      const expr = buildStringExpr(c.field, c.op, pName);
      if (!expr) return { conditions: [], error: `unsupported op ${c.op} for ${c.field}` };
      conditions.push(expr);
    } else {
      const num = Number(c.value);
      if (!Number.isFinite(num)) return { conditions: [], error: `invalid numeric value for ${c.field}` };
      params[pName] = num;
      const opSql = numericOp(c.op);
      if (!opSql) return { conditions: [], error: `unsupported op ${c.op} for ${c.field}` };
      conditions.push(`${c.field} ${opSql} {${pName}:${chType}}`);
    }
  }

  return { conditions };
}

function buildStringExpr(col: string, op: FilterOp, pName: string): string | null {
  switch (op) {
    case "eq":
      return `${col} = {${pName}:String}`;
    case "neq":
      return `${col} != {${pName}:String}`;
    case "contains":
      return `positionCaseInsensitive(${col}, {${pName}:String}) > 0`;
    case "regex":
      // ClickHouse match() uses RE2 (guaranteed linear-time, ReDoS-safe)
      return `match(${col}, {${pName}:String})`;
    default:
      return null;
  }
}

function numericOp(op: FilterOp): string | null {
  switch (op) {
    case "eq": return "=";
    case "neq": return "!=";
    case "gte": return ">=";
    case "lte": return "<=";
    case "gt": return ">";
    case "lt": return "<";
    default: return null;
  }
}