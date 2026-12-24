/** One source map segment. Lines are 1-based and columns 0-based, as in stack traces. */
export interface Segment {
  generatedLine: number
  generatedColumn: number
  line: number
  column: number
}

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const VALUES = new Map([...DIGITS].map((char, value) => [char, value]))

/** Decodes the `mappings` of a source map that has a single source. */
export function decodeMappings(mappings: string): Segment[] {
  const segments: Segment[] = []
  let line = 0
  let column = 0
  for (const [index, row] of mappings.split(";").entries()) {
    let generatedColumn = 0
    for (const raw of row.split(",")) {
      if (raw === "") continue
      const fields: number[] = []
      let value = 0
      let shift = 0
      for (const char of raw) {
        const digit = VALUES.get(char)
        if (digit === undefined) throw new Error("invalid source map")
        value += (digit & 31) << shift
        if (digit & 32) {
          shift += 5
        } else {
          fields.push(value & 1 ? -(value >> 1) : value >> 1)
          value = 0
          shift = 0
        }
      }
      generatedColumn += fields[0] ?? 0
      if (fields.length < 4) continue
      line += fields[2] ?? 0
      column += fields[3] ?? 0
      segments.push({ generatedLine: index + 1, generatedColumn, line: line + 1, column })
    }
  }
  return segments
}
