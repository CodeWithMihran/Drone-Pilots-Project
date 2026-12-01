import mongoose from "mongoose";

let cached = (global as any).mongoose;

if (!cached) {
  cached = (global as any).mongoose = { conn: null, promise: null, memoryServer: null, seeded: false };
}

async function autoSeedInMemory() {
  if (cached.seeded) return;
  // Mark seeded ONLY after successful completion (moved to end of function)
  try {
    const bcrypt = await import("bcryptjs");
    const { User } = await import("@/models/User");

    const existingAdmin = await User.findOne({ role: "ADMIN" });
    if (existingAdmin) {
      cached.seeded = true;
      return;
    }

    const adminHash = await bcrypt.default.hash("admin123", 10);

    // Ensure platform admin account exists for authentication
    await User.create({
      name: "Aviation Administrator",
      email: "admin@example.com",
      passwordHash: adminHash,
      role: "ADMIN",
      phone: "+1 (555) 000-0001",
      location: { city: "Washington", state: "DC", country: "United States" },
      status: "ACTIVE",
    });

    cached.seeded = true; // Mark as seeded only after full success
  } catch (err: any) {
    console.error("Auto-seed error:", err.message);
    cached.seeded = false; // Allow retry on next request
  }
}

export async function connectToDatabase() {
  if (cached.conn && mongoose.connection.readyState === 1) {
    return cached.conn;
  }

  if (cached.conn && mongoose.connection.readyState !== 1) {
    cached.conn = null;
    cached.promise = null;
  }

  if (!cached.promise) {
    const opts = {
      bufferCommands: false,
    };

    const uri = process.env.MONGODB_URI;

    cached.promise = (async () => {
      // ── Atlas / real MongoDB ──────────────────────────────────────────────
      if (uri) {
        const conn = await mongoose.connect(uri, {
          ...opts,
          serverSelectionTimeoutMS: 15000,
          connectTimeoutMS: 15000,
          socketTimeoutMS: 45000,
          maxPoolSize: 10,
          minPoolSize: 1,
          heartbeatFrequencyMS: 10000,
        });
        console.log("✅ Connected successfully to MongoDB Atlas database!");
        // Only auto-seed if the DB is empty (first-time setup without running npm run seed)
        await autoSeedInMemory();
        return conn;
        // ^ If connect() throws, the error propagates up — NO silent fallback.
        // This ensures registration data always goes to Atlas and never to an
        // ephemeral in-memory database.
      }

      // ── No URI configured: local in-memory DB for zero-config development ──
      console.warn(
        "⚠️  MONGODB_URI is not set. Starting in-memory MongoDB. " +
        "Data will be LOST on server restart. Set MONGODB_URI in .env.local for persistence."
      );
      const { MongoMemoryServer } = await import("mongodb-memory-server");
      if (!cached.memoryServer) {
        cached.memoryServer = await MongoMemoryServer.create({
          instance: { dbName: "drone_marketplace" },
        });
      }
      const memoryUri = cached.memoryServer.getUri();
      console.log("In-memory MongoDB started at:", memoryUri);
      const conn = await mongoose.connect(memoryUri, opts);
      await autoSeedInMemory();
      return conn;
    })();
  }

  try {
    cached.conn = await cached.promise;
  } catch (e) {
    // Reset so the next request can retry the connection
    cached.promise = null;
    throw e;
  }

  return cached.conn;
}

export default connectToDatabase;
