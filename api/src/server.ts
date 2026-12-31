import Fastify from "fastify";
import cors from "@fastify/cors";
import { Pool } from "pg";
import { createClient } from "@clickhouse/client";
import { Redis } from "ioredis";
import { S3Client } from "@aws-sdk/client-s3";
import { Kafka } from "kafkajs";
import { config } from "./config.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerSessionRoutes } from "./routes/sessions.js";
import { registerAnalyticsRoutes } from "./routes/analytics.js";
import { registerAdminRoutes } from "./routes/admin.js";

const app = Fastify({ logger: true });

const pg = new Pool({ connectionString: config.postgresUrl, max: 20 });
const ch = createClient({
  url: config.clickhouseUrl,
  database: config.clickhouseDb,
  username: config.clickhouseUser,
  password: config.clickhousePassword,
});

const redisOptions = {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 2000,
};

let redis: Redis;
if (config.redisUrl) {
  redis = new Redis(config.redisUrl, redisOptions);
} else {
  const sep = config.redisAddr.lastIndexOf(":");
  const redisHost = sep > 0 ? config.redisAddr.slice(0, sep) : "";
  const redisPort = sep > 0 ? Number(config.redisAddr.slice(sep + 1)) : NaN;
  if (!redisHost || !Number.isInteger(redisPort) || redisPort < 1 || redisPort > 65535) {
    throw new Error(`Invalid REDIS_ADDR: ${config.redisAddr} (expected host:port)`);
  }
  redis = new Redis({
    host: redisHost,
    port: redisPort,
    password: config.redisPassword,
    ...redisOptions,
  });
}

redis.on("error", (err) => {
  app.log.warn({ err }, "redis connection error (dashboard cache fail-open)");
});

const s3 = new S3Client({
  endpoint: config.s3Endpoint,
  region: config.s3Region,
  forcePathStyle: config.s3ForcePathStyle,
  credentials: { accessKeyId: config.s3AccessKey, secretAccessKey: config.s3SecretKey },
});
const kafka = new Kafka({ clientId: "replay-query-api", brokers: [...config.kafkaBrokers] });
const producer = kafka.producer();

await app.register(cors, { origin: [...config.corsOrigins], credentials: true });
await producer.connect();
await redis.connect().catch((err) => {
  app.log.warn({ err }, "redis initial connect failed (continuing fail-open)");
});

app.get("/healthz", async () => ({ status: "ok" }));
app.get("/readyz", async (_req, reply) => {
  try {
    await pg.query("SELECT 1");
    await ch.ping();
    const redisOk = await redis.ping().then((r) => r === "PONG").catch(() => false);
    return { status: "ready", cache: redisOk ? "ok" : "degraded" };
  } catch {
    return reply.code(503).send({ status: "unavailable" });
  }
});

registerAuthRoutes(app, pg);
registerSessionRoutes(app, pg, ch, s3);
registerAnalyticsRoutes(app, pg, ch, redis, producer);
registerAdminRoutes(app, pg);

const shutdown = async () => {
  await app.close();
  await producer.disconnect();
  await redis.quit().catch(() => redis.disconnect());
  await pg.end();
  await ch.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ port: config.port, host: config.host });