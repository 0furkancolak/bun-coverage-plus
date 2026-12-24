/**
 * A small tokenizer for the JavaScript that Bun's printer emits. It only has to understand that
 * output: types and JSX are gone and the layout is regular, which removes most of what makes
 * tokenizing JavaScript hard. It is not used on source files.
 */
export type BraceKind = "block" | "function" | "class" | "object" | "template" | "paren" | "control"

export interface Token {
  type: "word" | "number" | "string" | "template" | "regex" | "punct"
  text: string
  start: number
  end: number
  /** For brackets: what the pair is. */
  kind?: BraceKind
  /** For brackets: index of the matching token. */
  match?: number
  /** Index of the innermost open bracket around this token. */
  parent?: number
}

const CONTROL = new Set(["if", "for", "while", "switch", "with", "catch", "await"])
const BLOCK_WORDS = new Set(["else", "try", "finally", "do", "static", "catch"])
const REGEX_WORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "do",
  "else",
  "void",
  "delete",
  "throw",
  "new",
  "instanceof",
  "yield",
  "await",
])
const PUNCTUATION =
  /=>|\.\.\.|\+\+|--|\?\.(?!\d)|\*\*=?|\?\?=?|&&=?|\|\|=?|>>>?=?|<<=?|[=!]==?|[-+*/%&|^<>]=?|[{}()[\];,:?.~!=@#]/y
const WORD = /[#\p{ID_Start}$_\\](?:[\p{ID_Continue}$\\{}]|\u200c|\u200d)*/uy
const PLAIN_WORD = /[#\p{ID_Start}$_](?:[\p{ID_Continue}$]|\u200c|\u200d)*/uy
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?)/y
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y

export function tokenize(code: string): Token[] {
  const tokens: Token[] = []
  const stack: number[] = []
  let pendingClass = -1
  let i = 0

  const top = (): Token | undefined => tokens[stack.at(-1) ?? -1]
  const push = (type: Token["type"], end: number, kind?: BraceKind): Token => {
    const token: Token = { type, text: code.slice(i, end), start: i, end }
    const parent = stack.at(-1)
    if (parent !== undefined) token.parent = parent
    if (kind) token.kind = kind
    tokens.push(token)
    i = end
    return token
  }
  const sticky = (regex: RegExp): number => {
    regex.lastIndex = i
    return regex.test(code) ? regex.lastIndex : -1
  }
  /** Scans template text from `i` to the closing backtick or the next `${`. */
  const template = (from: number): void => {
    let end = from
    while (end < code.length && code[end] !== "`" && !code.startsWith("${", end)) {
      end += code[end] === "\\" ? 2 : 1
    }
    if (code[end] === "`" || end >= code.length) {
      push("template", Math.min(end + 1, code.length))
      return
    }
    push("template", end)
    push("punct", end + 2, "template")
    stack.push(tokens.length - 1)
  }
  const regexAllowed = (): boolean => {
    const prev = tokens.at(-1)
    if (!prev) return true
    if (prev.type === "word") {
      return REGEX_WORDS.has(prev.text) && tokens.at(-2)?.text !== "."
    }
    if (prev.type !== "punct") return false
    if (prev.text === ")") return prev.kind === "control"
    if (prev.text === "}") return prev.kind !== "object"
    return prev.text !== "]" && prev.text !== "++" && prev.text !== "--"
  }
  const braceKind = (): BraceKind => {
    const prev = tokens.at(-1)
    if (pendingClass === stack.length && prev?.text !== "extends") {
      pendingClass = -1
      return "class"
    }
    if (!prev || prev.text === "=>") return prev ? "function" : "block"
    if (prev.text === ")") {
      if (prev.kind === "control") return "block"
      return "function"
    }
    if (prev.type === "word") return BLOCK_WORDS.has(prev.text) ? "block" : "object"
    const inBlock = ["block", "function", undefined].includes(top()?.kind)
    if (prev.text === ";" || prev.text === "{" || prev.text === "}") {
      return inBlock ? "block" : "object"
    }
    if (prev.text === ":" && inBlock) {
      const lineStart = code.lastIndexOf("\n", i) + 1
      const head = code.slice(lineStart, i)
      if (/^\s*(?:case\b.*|default|[\w$]+): $/.test(head)) return "block"
    }
    return "object"
  }

  while (i < code.length) {
    const char = code[i] as string
    if (/\s/.test(char)) {
      i++
      continue
    }
    if (code.startsWith("//", i) || (i === 0 && code.startsWith("#!"))) {
      const end = code.indexOf("\n", i)
      i = end === -1 ? code.length : end
      continue
    }
    if (code.startsWith("/*", i)) {
      const end = code.indexOf("*/", i + 2)
      i = end === -1 ? code.length : end + 2
      continue
    }
    if (char === '"' || char === "'") {
      let end = i + 1
      while (end < code.length && code[end] !== char) end += code[end] === "\\" ? 2 : 1
      push("string", Math.min(end + 1, code.length))
      continue
    }
    if (char === "`") {
      template(i + 1)
      continue
    }
    if (char === "/" && regexAllowed()) {
      const end = sticky(REGEX)
      if (end !== -1) {
        push("regex", end)
        continue
      }
    }
    if (/[\d]/.test(char) || (char === "." && /\d/.test(code[i + 1] ?? ""))) {
      push("number", Math.max(sticky(NUMBER), i + 1))
      continue
    }
    const word = Math.max(sticky(PLAIN_WORD), char === "\\" ? sticky(WORD) : -1)
    if (word !== -1) {
      const prev = tokens.at(-1)?.text
      push("word", word)
      if (code.slice(tokens.at(-1)?.start, word) === "class" && prev !== "." && prev !== "?.") {
        if (/^\s+(?:[\p{ID_Start}$_\\]|\{)/u.test(code.slice(word, word + 20))) {
          pendingClass = stack.length
        }
      }
      continue
    }
    if (char === "(" || char === "[" || char === "{") {
      let kind: BraceKind = "paren"
      if (char === "{") {
        kind = braceKind()
      } else if (char === "(") {
        // The printer writes `if (x)` but `obj.catch(x)` and `catch(x) {}` for a method.
        const prev = tokens.at(-1)
        const control = prev?.type === "word" && CONTROL.has(prev.text) && code[i - 1] === " "
        const awaited = prev?.text === "await" && tokens.at(-2)?.text !== "for"
        if (control && !awaited) kind = "control"
      }
      push("punct", i + 1, kind)
      stack.push(tokens.length - 1)
      continue
    }
    if (char === ")" || char === "]" || char === "}") {
      const openIndex = stack.pop()
      const open = tokens[openIndex ?? -1]
      const token = push("punct", i + 1, open?.kind)
      if (open && openIndex !== undefined) {
        open.match = tokens.length - 1
        token.match = openIndex
        if (open.kind === "template") template(i)
      }
      continue
    }
    push("punct", Math.max(sticky(PUNCTUATION), i + 1))
  }
  return tokens
}
