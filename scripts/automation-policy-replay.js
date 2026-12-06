/** Offline draft policy comparison: no network, database, or business mutation.
 * Existing unlabeled cases remain supported. Expected actions must be supplied
 * independently by the reviewer; a synthetic pass is not institutional approval.
 */
import { readFile } from "node:fs/promises";
import { evaluatePolicy } from "../src/services/automation-policy.js";

export function replayCases(rows) {
  if (!Array.isArray(rows)) throw new TypeError("Expected an array of evaluation cases");
  const names = new Set();
  const results = rows.map(({name, phase, facts, expectedAction}) => {
    if (typeof name !== "string" || !name.trim() || names.has(name)) throw new TypeError("Unique nonempty case names required");
    names.add(name);
    if (expectedAction !== undefined && (typeof expectedAction !== "string" || !/^[A-Z_]+$/.test(expectedAction))) throw new TypeError("Invalid expectedAction");
    const result = evaluatePolicy(phase, facts);
    return {name,...result,...(expectedAction===undefined?{}:{expectedAction,agrees:result.action===expectedAction})};
  });
  const labeled=results.filter(r=>r.agrees!==undefined);
  const agreements=labeled.filter(r=>r.agrees).length;
  const byPhase=Object.fromEntries(["ROUTING","DISPATCH","COMPLETION","WORKFLOW"].map(phase=>{
    const cases=labeled.filter(r=>r.phase===phase);
    return [phase,{labeled:cases.length,agreed:cases.filter(r=>r.agrees).length}];
  }));
  return {mode:"SHADOW",count:results.length,labeled:labeled.length,unlabeled:results.length-labeled.length,agreements,disagreements:labeled.length-agreements,agreementRate:labeled.length?agreements/labeled.length:null,byPhase,results};
}
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const [file,flag,...extra]=process.argv.slice(2);
  if(!file||extra.length||(flag!==undefined&&flag!=="--require-agreement"))throw Error("Usage: node scripts/automation-policy-replay.js <facts.json> [--require-agreement]");
  const report=replayCases(JSON.parse(await readFile(file,"utf8")));
  console.log(JSON.stringify(report,null,2));
  if(flag&&(report.count===0||report.unlabeled||report.disagreements))process.exitCode=1;
 }catch(e){console.error(e.message);process.exitCode=1;}
}
