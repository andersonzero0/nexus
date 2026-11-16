import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/infra/db/schema/index.ts",
  out: "./drizzle",
  schemaFilter: ["nexus"],
  migrations: { schema: "nexus", table: "__drizzle_migrations" },
  dbCredentials: { url: process.env["DATABASE_URL"] ?? "postgres://nexus@127.0.0.1:5432/nexus" },
});
