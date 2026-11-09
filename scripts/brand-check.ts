// npm run brand:check — shows what Claude will be told about your brand and what's still unfilled.
import { BRAND, BREAKDOWN, unfilled } from "../src/settings";

const todo = unfilled();
console.log(`Brand:      ${BRAND.name}`);
console.log(`Time zone:  ${BRAND.timeZone}`);
console.log(`Language:   ${BRAND.language}`);
console.log(`Em dashes:  ${BRAND.stripEmDashes ? "removed from our copy" : "left as written"}`);
console.log(`Model:      ${BREAKDOWN.model} (${BREAKDOWN.effort} effort, ${BREAKDOWN.batch ? "Batch API" : "direct"})`);
console.log(`Context:    ${BRAND.context.length} characters`);
if (todo.length) {
  console.log(`\n${todo.length} line(s) in brand/brand.md still say [FILL IN]:`);
  for (const l of todo) console.log(`  ${l}`);
  console.log("\nFill them in (see brand/brand.example.md), then deploy.");
  process.exit(1);
}
console.log("\nbrand/brand.md is filled in.");
