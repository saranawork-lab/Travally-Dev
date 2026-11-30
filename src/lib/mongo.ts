import { MongoClient, Db } from "mongodb";

declare global {
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

function getMongoClientPromise(): Promise<MongoClient> {
  const uri = process.env.DATABASE_URL || process.env.MONGODB_URI || "";
  if (!uri) {
    if (process.env.NODE_ENV === "production") {
      console.warn("MongoDB URI not provided in environment variables");
    }
    // Return a dummy promise during static build time rather than crashing module import
    return Promise.reject(new Error("Please add your MongoDB URI to .env"));
  }

  if (!global._mongoClientPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
    });
    global._mongoClientPromise = client.connect();
  }

  return global._mongoClientPromise;
}

export async function getDb(): Promise<Db> {
  const clientPromise = getMongoClientPromise();
  const client = await clientPromise;
  return client.db("travally");
}

export default getMongoClientPromise;
