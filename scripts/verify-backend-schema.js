// Read-only comparison with the schema recovered from the October 17 production
// archive plus the later report-map migration. Use explicit PG* environment
// variables; this script never loads the API's .env (which may point to Neon).
import fs from "node:fs";
import pg from "pg";

const manifest = JSON.parse(fs.readFileSync(new URL("../db/contracts/prod-20261017-plus-map.json", import.meta.url), "utf8"));
const { PGHOST, PGPORT, PGUSER, PGDATABASE, PGPASSWORD } = process.env;

if (!PGHOST || !PGUSER || !PGDATABASE || !PGPASSWORD) {
  console.error("Set PGHOST, PGPORT, PGUSER, PGDATABASE and PGPASSWORD for the database to verify.");
  process.exit(2);
}
if (!["127.0.0.1", "localhost", "::1"].includes(PGHOST)) {
  console.error("This verifier accepts only a local PostgreSQL host.");
  process.exit(2);
}

const pool = new pg.Pool({
  host: PGHOST,
  port: Number(PGPORT || 5432),
  user: PGUSER,
  database: PGDATABASE,
  password: PGPASSWORD,
  connectionTimeoutMillis: 10000,
  max: 1,
  application_name: "seefix-schema-verifier",
  ssl: false,
});

const missing = [];
const different = [];
const extras = [];

function compareSet(label, expected, actual) {
  const want = new Set(expected);
  const have = new Set(actual);
  for (const item of want) if (!have.has(item)) missing.push(`${label} ${item}`);
  for (const item of have) if (!want.has(item)) extras.push(`${label} ${item}`);
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const relations = await client.query(`SELECT c.relname AS name, c.relkind AS kind
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='dbo' AND c.relkind IN ('r','p','v','m')`);
    const columns = await client.query(`SELECT c.relname AS relation, a.attname AS column,
          format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required
        FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='dbo' AND c.relkind IN ('r','p','v','m')
          AND a.attnum>0 AND NOT a.attisdropped`);
    const functions = await client.query(`SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='dbo'`);
    const indexes = await client.query(`SELECT c.relname AS name FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='dbo' AND c.relkind='i'`);
    const triggers = await client.query(`SELECT c.relname AS relation, t.tgname AS name FROM pg_trigger t
        JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='dbo' AND NOT t.tgisinternal`);
    const constraints = await client.query(`SELECT c.relname AS relation, con.conname AS name, con.contype AS kind
        FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='dbo' AND con.contype <> 'n'`);
    const extensions = await client.query("SELECT extname AS name FROM pg_extension");

    const actualRelations = new Map(relations.rows.map((row) => [row.name, row.kind === "r" || row.kind === "p" ? "table" : "view"]));
    compareSet("relation", Object.keys(manifest.relations), actualRelations.keys());
    for (const [name, expected] of Object.entries(manifest.relations)) {
      if (actualRelations.has(name) && actualRelations.get(name) !== expected.kind) {
        different.push(`relation ${name}: expected ${expected.kind}, found ${actualRelations.get(name)}`);
      }
    }

    const actualColumns = new Map();
    for (const row of columns.rows) {
      actualColumns.set(`${row.relation}.${row.column}`, { type: row.type, required: row.required });
    }
    const expectedColumns = [];
    for (const [relation, { columns: expected }] of Object.entries(manifest.relations)) {
      for (const [column, definition] of Object.entries(expected)) {
        const key = `${relation}.${column}`;
        expectedColumns.push(key);
        const actual = actualColumns.get(key);
        if (!actual) missing.push(`column ${key}`);
        else if (actual.type !== definition.type || actual.required !== definition.required) {
          different.push(`column ${key}: expected ${definition.type}, required=${definition.required}; found ${actual.type}, required=${actual.required}`);
        }
      }
    }
    for (const key of actualColumns.keys()) {
      if (!expectedColumns.includes(key)) extras.push(`column ${key}`);
    }

    compareSet("function", manifest.functions, functions.rows.map((row) => `${row.name}(${row.args})`));
    compareSet("index", manifest.indexes, indexes.rows.map((row) => row.name));
    compareSet("trigger", manifest.triggers, triggers.rows.map((row) => `${row.relation}.${row.name}`));
    compareSet("constraint", manifest.constraints, constraints.rows.map((row) => `${row.relation}.${row.name}|${row.kind}`));
    compareSet("extension", manifest.extensions, extensions.rows.map((row) => row.name));

    const outcome = {
      target: `${PGHOST}:${PGPORT || 5432}/${PGDATABASE}`,
      reference: `${manifest.sourceArchive} + ${manifest.finalMigration}`,
      checked: {
        tables: Object.values(manifest.relations).filter((x) => x.kind === "table").length,
        views: Object.values(manifest.relations).filter((x) => x.kind === "view").length,
        columns: expectedColumns.length,
        functions: manifest.functions.length,
        indexes: manifest.indexes.length,
        triggers: manifest.triggers.length,
        constraints: manifest.constraints.length,
      },
      missing,
      different,
      extras,
    };
    if (process.argv.includes("--json")) console.log(JSON.stringify(outcome, null, 2));
    else {
      console.log(`Target: ${outcome.target}`);
      console.log(`Reference: ${outcome.reference}`);
      console.log(`Checked: ${Object.entries(outcome.checked).map(([key, value]) => `${value} ${key}`).join(", ")}`);
      for (const [label, items] of [["MISSING", missing], ["DIFFERENT", different], ["EXTRA", extras]]) {
        for (const item of items.slice(0, 50)) console.log(`${label}: ${item}`);
        if (items.length > 50) console.log(`${label}: ... ${items.length - 50} more (use --json for the full list)`);
      }
      console.log(missing.length || different.length ? "FAIL: backend schema contract differs." : "PASS: all expected backend schema objects and columns are present.");
    }
    if (missing.length || different.length) process.exitCode = 1;
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
}

try {
  await main();
} catch (error) {
  console.error(`Schema verification failed: ${error.message}`);
  process.exitCode = 2;
} finally {
  await pool.end();
}
