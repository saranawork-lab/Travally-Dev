import { PrismaClient } from "@prisma/client";
import { env } from "./env";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

function createPrismaClient(): PrismaClient {
  const client = new PrismaClient({
    log: env.nodeEnv === "development" ? ["warn", "error"] : ["error"],
  });

  if (env.perfLogging) {
    // Lightweight query timing instrumentation when PERF_LOGGING=true
    (client as any).$on?.("query", (e: any) => {
      if (e.duration > 50) {
        console.warn(`[Prisma Slow Query] ${e.duration}ms: ${e.query}`);
      }
    });
  }

  return client;
}

const db = globalForPrisma.prisma ?? createPrismaClient();

if (!env.isProd) {
  globalForPrisma.prisma = db;
} else {
  // Also preserve singleton on globalThis in serverless/edge-like Node reuse
  globalForPrisma.prisma = db;
}

export default db;
