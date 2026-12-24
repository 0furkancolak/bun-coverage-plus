import { realpathSync } from "node:fs"
import path from "node:path"

/** Turns backslashes into forward slashes, but only for paths that are clearly Windows paths. */
export function toPosix(p: string, platform: NodeJS.Platform = process.platform): string {
  const windowsLike = platform === "win32" || /^[A-Za-z]:[\\/]/.test(p) || !p.includes("/")
  return windowsLike ? p.replaceAll("\\", "/") : p
}

/**
 * Normalises an lcov `SF` path to a POSIX path relative to `root`. Paths outside the root keep
 * their leading `../`, or stay absolute when they are on another Windows drive.
 */
export function normalizeSourcePath(raw: string, root: string): string {
  const p = toPosix(raw.replace(/^file:\/\/(?=\/)/, ""))
  const posixRoot = toPosix(root)
  if (/^[A-Za-z]:\//.test(p)) {
    const prefix = `${posixRoot.replace(/\/$/, "")}/`
    const normal = path.posix.normalize(p)
    return normal.toLowerCase().startsWith(prefix.toLowerCase())
      ? normal.slice(prefix.length)
      : normal
  }
  const absolute = path.posix.isAbsolute(p)
    ? path.posix.normalize(p)
    : path.posix.join(posixRoot, p)
  return path.posix.relative(posixRoot, absolute)
}

/** True when a normalised path points outside the root it was normalised against. */
export function isOutside(relative: string): boolean {
  return (
    relative === "" ||
    relative === ".." ||
    relative.startsWith("../") ||
    relative.startsWith("/") ||
    /^[A-Za-z]:\//.test(relative)
  )
}

/**
 * Resolves a normalised path to a file that is really inside `root`, following symlinks.
 * lcov files can come from elsewhere, so an `SF:../../secret` entry must not end up in a report.
 */
export function resolveInside(relative: string, root: string): string | undefined {
  if (isOutside(relative) || relative.includes("\0")) return undefined
  try {
    const real = realpathSync(path.join(root, relative))
    const rel = path.relative(realpathSync(root), real)
    if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return undefined
    }
    return real
  } catch {
    return undefined
  }
}
