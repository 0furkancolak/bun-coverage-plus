/**
 * Compares this tool's executable lines and function counts with the ones Bun reports, for files
 * that Bun did load. Run it in a project, with the lcov of that project:
 *
 *   bun <this repo>/scripts/agreement.ts coverage/lcov.info
 */
import { existsSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import { analyzeFiles } from "../src/analyze"
import { parseLcov } from "../src/lcov"
import { normalizeSourcePath } from "../src/paths"

const [input = "coverage/lcov.info", ...flags] = process.argv.slice(2)
const verbose = flags.includes("--verbose")
const root = realpathSync(".")
const records = parseLcov(readFileSync(input, "utf8"))
  .records.map((r) => ({ ...r, file: path.join(root, normalizeSourcePath(r.path, root)) }))
  .filter((r) => existsSync(r.file))
const { analyses, failures } = await analyzeFiles(records.map((r) => r.file))

let both = 0
let onlyHere = 0
let onlyBun = 0
let sameLines = 0
let sameFunctions = 0
let allCalled = 0
let allCalledSame = 0
let functionsHere = 0
let functionsBun = 0
for (const record of records) {
  const analysis = analyses.get(record.file)
  if (!analysis) continue
  const here = new Set(analysis.lines)
  const extra = analysis.lines.filter((line) => !record.lines.has(line))
  const missing = [...record.lines.keys()].filter((line) => !here.has(line))
  both += here.size - extra.length
  onlyHere += extra.length
  onlyBun += missing.length
  if (extra.length + missing.length === 0) sameLines++
  functionsHere += analysis.functions.length
  functionsBun += record.functions.found
  if (analysis.functions.length === record.functions.found) sameFunctions++
  if (record.functions.found === record.functions.hit) {
    allCalled++
    if (analysis.functions.length === record.functions.found) allCalledSame++
  }
  if (verbose && extra.length + missing.length > 0) {
    console.log(record.path, "only here:", extra.join(" "), "only Bun:", missing.join(" "))
  }
  if (verbose && analysis.functions.length !== record.functions.found) {
    console.log(
      `${record.path} functions here: ${analysis.functions.length} Bun: ${record.functions.found}`,
    )
  }
}
console.log(`files compared            ${analyses.size}, failed ${failures.size}`)
console.log(`lines both agree on       ${both}`)
console.log(`lines only here           ${onlyHere}`)
console.log(`lines only in Bun         ${onlyBun}`)
console.log(`files with the same lines ${sameLines}`)
console.log(`functions here / in Bun   ${functionsHere} / ${functionsBun}`)
console.log(`files with the same count ${sameFunctions}`)
// Bun only learns of a nested function when the function around it runs, so its count is complete
// only for files in which every known function was called.
console.log(`  where all were called   ${allCalledSame} of ${allCalled}`)
