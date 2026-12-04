import { MongoClient, Db, MongoClientOptions } from "mongodb";
import { env } from "./env";

declare global {
  var _mongoClientPromise: Promise<MongoClient> | undefined;
  var _mongoClient: MongoClient | undefined;
  var _mongoDbName: string | undefined;
  var _mongoConnected: boolean | undefined;
}

function resolveDatabaseName(uri: string): string {
  try {
    const match = uri.match(/\/([^/?]+)(\?|$)/);
    if (match && match[1] && !match[1].includes("@")) {
      return match[1];
    }
  } catch {
    // fallback
  }
  return "travally";
}

function getMongoClientPromise(): Promise<MongoClient> {
  const uri = env.databaseUrl;
  if (!uri) {
    if (env.isProd) {
      console.warn("MongoDB URI not provided in environment variables");
    }
    return Promise.reject(new Error("Please add your MongoDB URI to .env"));
  }

  if (!global._mongoClientPromise) {
    const options: MongoClientOptions = {
      maxPoolSize: env.mongoMaxPoolSize,
      minPoolSize: env.mongoMinPoolSize,
      maxIdleTimeMS: 60_000,
      serverSelectionTimeoutMS: 5_000,
      connectTimeoutMS: 5_000,
      socketTimeoutMS: 15_000,
      retryWrites: true,
      retryReads: true,
      compressors: ["zlib"],
    };

    const client = new MongoClient(uri, options);
    global._mongoClient = client;
    global._mongoDbName = resolveDatabaseName(uri);
    global._mongoClientPromise = client
      .connect()
      .then((connected) => {
        global._mongoConnected = true;
        return connected;
      })
      .catch((err) => {
        global._mongoClientPromise = undefined;
        global._mongoClient = undefined;
        global._mongoConnected = false;
        throw err;
      });
  }

  return global._mongoClientPromise;
}

export async function getDb(): Promise<Db> {
  const client = await getMongoClientPromise();
  const dbName = global._mongoDbName || "travally";
  return client.db(dbName);
}

export async function getMongoClient(): Promise<MongoClient> {
  return getMongoClientPromise();
}

export async function pingMongo(): Promise<{
  ok: boolean;
  connectionReused: boolean;
  coldConnectMs: number;
  latencyMs: number;
  error?: string;
}> {
  const wasConnected = Boolean(global._mongoConnected);
  const connectStart = Date.now();
  try {
    const db = await getDb();
    const coldConnectMs = wasConnected ? 0 : Date.now() - connectStart;

    const opStart = Date.now();
    await db.command({ ping: 1 });
    const latencyMs = Date.now() - opStart;

    return {
      ok: true,
      connectionReused: wasConnected,
      coldConnectMs,
      latencyMs,
    };
  } catch (err: any) {
    return {
      ok: false,
      connectionReused: wasConnected,
      coldConnectMs: wasConnected ? 0 : Date.now() - connectStart,
      latencyMs: 0,
      error: err?.message || "MongoDB ping failed",
    };
  }
}

export default getMongoClientPromise;
