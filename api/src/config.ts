function mustEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function mustInt(name: string, min = 1, max = 65535): number {
  const raw = mustEnv(name);
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`Invalid integer env var ${name}: ${raw}`);
  }
  return num;
}

function mustBool(name: string): boolean {
  const raw = mustEnv(name).toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`Invalid boolean env var ${name}: ${raw} (expected "true" or "false")`);
}

function mustList(name: string): string[] {
  const items = mustEnv(name)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) throw new Error(`Env var ${name} must contain at least one value`);
  return items;
}

const redisUrl = process.env.REDIS_URL?.trim() || "";

export const config = {
  port: mustInt("QUERY_API_PORT", 1, 65535),
  host: mustEnv("QUERY_API_HOST"),
  jwtSecret: mustEnv("JWT_SECRET"),
  corsOrigins: mustList("CORS_ORIGINS"),

  postgresUrl: mustEnv("POSTGRES_URL"),

  clickhouseUrl: mustEnv("CLICKHOUSE_URL"),
  clickhouseDb: mustEnv("CLICKHOUSE_DB"),
  clickhouseUser: mustEnv("CLICKHOUSE_USER"),
  clickhousePassword: mustEnv("CLICKHOUSE_PASSWORD"),

  redisUrl,
  redisAddr: redisUrl ? "" : mustEnv("REDIS_ADDR"),
  redisPassword: redisUrl ? "" : mustEnv("REDIS_PASSWORD"),
  dashboardCacheTtlSeconds: mustInt("DASHBOARD_CACHE_TTL_SECONDS", 1, 3600),

  s3Endpoint: mustEnv("S3_ENDPOINT"),
  s3Region: mustEnv("S3_REGION"),
  s3Bucket: mustEnv("S3_BUCKET"),
  s3AccessKey: mustEnv("S3_ACCESS_KEY"),
  s3SecretKey: mustEnv("S3_SECRET_KEY"),
  s3ForcePathStyle: mustBool("S3_FORCE_PATH_STYLE"),

  kafkaBrokers: mustList("KAFKA_BROKERS"),
  presignExpirySeconds: mustInt("PRESIGN_EXPIRY_SECONDS", 60, 3600),
}; 