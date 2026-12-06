/** Offline draft policy evaluation. No network or database access.
 * node scripts/automation-policy-replay.js <facts.json>
 * Input: array of {name, phase, facts}; not a production authorization source.
 */
import { readFile } from "node:fs/promises";
import { evaluatePolicy } from "../src/services/automation-policy.js";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/automation-policy-replay.js <facts.json>");
  process.exitCode = 2;
} else {
  try {
    const rows = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(rows)) throw new TypeError("Expected an array of evaluation cases");
    const results = rows.map(({ name, phase, facts }) => ({ name, ...evaluatePolicy(phase, facts) }));
    console.log(JSON.stringify({ mode: "SHADOW", count: results.length, results }, null, 2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
