import { runMigrations, closeDb } from "../src/db.ts";

// Apply all pending migrations. Idempotent and safe to run repeatedly.
const ran = runMigrations();
if (ran.length === 0) {
  console.log("No pending migrations. Database is up to date.");
} else {
  console.log(`Applied ${ran.length} migration(s): ${ran.join(", ")}`);
}
closeDb();
