import { type SourceAnalysis, withoutMacros } from "./analyze"

export interface IgnoreResult {
  /** The whole file is ignored. */
  file: boolean
  /** Ignored lines, 1-based. May include lines that are not executable. */
  lines: Set<number>
  /** Hints that were found but could not be honoured. */
  warnings: string[]
}

interface Directive {
  tool: string
  action: string
  count: number | undefined
  /** Line the comment starts on, and the position right after it. */
  line: number
  endLine: number
  endColumn: number
  endOffset: number
  /** Nothing but whitespace or closing punctuation shares the comment's lines. */
  alone: boolean
}

const CANDIDATE =
  /(\/\*+|\/\/+)\s*(v8|c8|istanbul|node:coverage)\s+(?:ignore\s+(next|file|start|stop|if|else)|(disable|enable))(?![\w-])(?:[ \t]+(\d+)(?![\w.]))?/g

// Not valid anywhere in code, but harmless inside strings, templates, regular expressions and text.
const POISON = "@@#@@"

/** A quick check that avoids transpiling files without any hint. */
export function mayHaveIgnoreHints(source: string): boolean {
  return /(?:v8|c8|istanbul|node:coverage)\s+(?:ignore|disable)/.test(source)
}

export type Loader = "js" | "jsx" | "ts" | "tsx"

export function loaderFor(file: string): Loader {
  const extension = /\.([cm]?[jt]sx?)$/i.exec(file)?.[1]?.toLowerCase() ?? "js"
  if (extension === "tsx") return "tsx"
  return extension.includes("ts") ? "ts" : "jsx"
}

/**
 * Tells real comments from look-alikes in strings, templates, regular expressions and JSX text by
 * asking Bun's parser: if the comment opener is replaced by a syntax error and the file still
 * parses, it was not a comment.
 */
function findDirectives(source: string, loader: Loader): Directive[] | undefined {
  // `macro: false` turns macros off, so nothing runs here. The type does not know about it.
  const options = { loader, macro: false } as unknown as Bun.TranspilerOptions
  const transpiler = new Bun.Transpiler(options)
  const parses = (code: string): boolean => {
    try {
      transpiler.transformSync(code)
      return true
    } catch {
      return false
    }
  }
  const code = withoutMacros(source)
  const directives: Directive[] = []
  let baseline: boolean | undefined
  let end = 0
  for (const match of code.matchAll(CANDIDATE)) {
    if (match.index < end) continue
    baseline ??= parses(code)
    if (!baseline) return undefined
    const [, opener = "", tool = "", action, toggle, count] = match
    if (parses(code.slice(0, match.index) + POISON + code.slice(match.index + opener.length))) {
      continue
    }
    const block = opener.startsWith("/*")
    const close = code.indexOf(block ? "*/" : "\n", match.index + 2)
    end = close === -1 ? code.length : block ? close + 2 : close

    const before = code.slice(0, end)
    const lineStart = code.lastIndexOf("\n", match.index - 1) + 1
    const lineEnd = code.indexOf("\n", end)
    const around =
      code.slice(lineStart, match.index) + code.slice(end, lineEnd === -1 ? undefined : lineEnd)
    directives.push({
      tool,
      action: action ?? (toggle === "disable" ? "start" : "stop"),
      count: count === undefined ? undefined : Number(count),
      line: code.slice(0, match.index).split("\n").length,
      endLine: before.split("\n").length,
      endColumn: end - (before.lastIndexOf("\n") + 1),
      endOffset: end,
      alone: !/\w/.test(around),
    })
  }
  return directives
}

/** One piece of code that may stand between a hint and the first source map position after it. */
const LEAD_IN =
  /\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*|[({[;,|&?:=!]|=>|\.\.\.|(?:export|default|async|public|private|protected|static|abstract|readonly|override|accessor|const|let|var|function|class|return|get|set|else)\b|@[\w$.]+(?:\([^()]*\))?/y

/** False when there is other code in between, such as a type declaration. */
function leadsTo(source: string, from: number, to: number): boolean {
  let at = from
  while (at < to) {
    LEAD_IN.lastIndex = at
    if (!LEAD_IN.test(source)) return false
    at = LEAD_IN.lastIndex
  }
  return true
}

/**
 * Finds the lines that coverage hints exclude. `analysis` is needed for the `next` hints of v8 and
 * istanbul, which cover a whole statement; without it they cover one line.
 */
export function findIgnored(
  source: string,
  loader: Loader,
  analysis?: SourceAnalysis,
): IgnoreResult {
  const result: IgnoreResult = { file: false, lines: new Set(), warnings: [] }
  if (!mayHaveIgnoreHints(source)) return result
  const directives = findDirectives(source, loader)
  if (!directives) {
    result.warnings.push("ignore hints not applied: Bun cannot parse the file")
    return result
  }
  const sourceLines = source.split("\n")
  const add = (from: number, to: number): void => {
    for (let line = from; line <= to; line++) result.lines.add(line)
  }

  let open: Directive | undefined
  for (const d of directives) {
    switch (d.action) {
      case "file":
        result.file = true
        break
      case "start":
        open ??= d
        break
      case "stop":
        if (open) add(open.line, d.endLine)
        else result.warnings.push(`line ${d.line}: "ignore stop" without "ignore start"`)
        open = undefined
        break
      case "next": {
        if (d.count !== undefined) {
          add(d.endLine + 1, Math.min(d.endLine + d.count, sourceLines.length))
          break
        }
        if (d.tool === "c8" || d.tool === "node:coverage") {
          const line = d.alone ? d.endLine + 1 : d.endLine
          add(line, line)
          break
        }
        const node = analysis?.nodeAt(d.endLine, d.endColumn)
        const offset = node && offsetOf(sourceLines, node.line, node.column)
        if (node && offset !== undefined && leadsTo(source, d.endOffset, offset)) {
          for (const line of node.lines) result.lines.add(line)
        } else if (d.alone) {
          add(d.endLine + 1, d.endLine + 1)
        }
        break
      }
      default:
        result.warnings.push(`line ${d.line}: "${d.tool} ignore ${d.action}" is not supported`)
    }
  }
  if (open) {
    result.warnings.push(`line ${open.line}: "ignore start" is never stopped`)
    add(open.line, sourceLines.length)
  }
  return result
}

function offsetOf(lines: string[], line: number, column: number): number {
  let offset = column
  for (let i = 0; i < line - 1; i++) offset += (lines[i]?.length ?? 0) + 1
  return offset
}
