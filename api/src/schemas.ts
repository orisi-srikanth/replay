import type { FastifyReply } from "fastify";
import { z } from "zod";
import { MAX_PAGE_LIMIT } from "./filter-builder.js";

export const roleSchema = z.enum(["owner", "admin", "member", "viewer"]);
export const maskingModeSchema = z.enum(["strict", "inputs", "off"]);

export const projectIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const sessionIdParamSchema = z.object({
  session_id: z.string().regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "Invalid session_id UUID",
  ),
});

const optionalDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .optional();

export const signupBodySchema = z.object({
  full_name: z.string().trim().min(2, "Full name must be at least 2 characters.").max(120),
  email: z.string().trim().toLowerCase().email("Please enter a valid email address."),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
  org_name: z.string().trim().min(1).max(120).optional(),
});

export const loginBodySchema = z.object({
  email: z.string().trim().toLowerCase().email("Please enter a valid email address."),
  password: z.string().min(1, "Password is required.").max(128),
  remember: z.boolean().optional(),
});

export const createProjectBodySchema = z.object({
  name: z.string().trim().min(1, "Project name is required.").max(120),
  industry: z.string().trim().min(1).max(80).optional(),
  allowed_origins: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
});

export const updateProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    industry: z.string().trim().min(1).max(80).nullable().optional(),
    allowed_origins: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
    sample_rate: z.number().int().min(0).max(100).optional(),
    masking_mode: maskingModeSchema.optional(),
    mask_selectors: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
    block_selectors: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
    phi: z.boolean().optional(),
    require_consent: z.boolean().optional(),
    retention_days: z.number().int().min(1).max(365).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, "At least one field is required.");

export const addMemberBodySchema = z.object({
  email: z.string().trim().toLowerCase().email("Please enter a valid email address."),
  role: roleSchema,
  sso_subject: z.string().trim().min(1).max(255).optional(),
});

export const updateMemberRoleBodySchema = z.object({
  role: roleSchema,
});

export const createSegmentBodySchema = z.object({
  name: z.string().trim().min(1, "Segment name is required.").max(120),
  filter: z.record(z.string(), z.unknown()),
});

export const sessionsQuerySchema = z.object({
  from: optionalDateSchema,
  to: optionalDateSchema,
  device: z.enum(["desktop", "mobile", "tablet"]).optional(),
  browser: z.string().trim().max(64).optional(),
  country: z.string().trim().length(2).optional(),
  user_id_hash: z.string().trim().max(128).optional(),
  has_error: z.enum(["true", "false"]).optional(),
  min_frustration: z.coerce.number().finite().min(0).optional(),
  filters: z.string().max(4000).optional(),
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(50),
});

export const dashboardQuerySchema = z.object({
  from: optionalDateSchema,
  to: optionalDateSchema,
});

export const heatmapsQuerySchema = z.object({
  url: z.string().max(512).default("/"),
  device: z.enum(["desktop", "mobile", "tablet"]).default("desktop"),
  type: z.enum(["click", "scroll"]).default("click"),
  from: optionalDateSchema,
  to: optionalDateSchema,
});

export const errorsQuerySchema = z.object({
  from: optionalDateSchema,
  to: optionalDateSchema,
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(50),
});

export const auditLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const sessionEventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
  offset: z.coerce.number().int().min(0).default(0),
});

export function parseOrReply<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
  reply: FastifyReply,
): z.output<T> | null {
  const result = schema.safeParse(input);
  if (!result.success) {
    const first = result.error.issues[0];
    void reply.code(400).send({
      error: first?.message ?? "validation_error",
      issues: result.error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    });
    return null;
  }
  return result.data;
}
