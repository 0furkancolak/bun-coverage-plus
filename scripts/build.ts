/** Builds `dist`: the CLI, the library and its declarations. */
import { rm } from "node:fs/promises"
import path from "node:path"

const root = path.join(import.meta.dir, "..")
const dist = path.join(root, "dist")
await rm(dist, { recursive: true, force: true })

const result = await Bun.build({
  entrypoints: [path.join(root, "src/index.ts"), path.join(root, "src/cli.ts")],
  outdir: dist,
  target: "bun",
  splitting: true,
})
if (!result.success) throw new AggregateError(result.logs, "build failed")

const declarations = path.join(dist, "types")
const child = Bun.spawnSync(
  [process.execPath, "build", "src/index.ts", "--dts", "--target=bun", `--outdir=${declarations}`],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
)
if (child.exitCode !== 0) process.exit(child.exitCode)
