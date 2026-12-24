import {
  counted,
  type CoverageReport,
  type FileCoverage,
  formatPct,
  lineRanges,
  type Metric,
  type Summary,
  summarize,
} from "./report"

export interface HtmlOptions {
  /** Name shown in the heading. */
  title?: string
}

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}

/** Escapes text for HTML content and quoted attributes. */
export function escapeHtml(text: string): string {
  return text
    .replace(/[&<>"']/g, (char) => ENTITIES[char] as string)
    .replace(/[^\P{Cc}\t\n]/gu, "\uFFFD")
}

/**
 * Name of a file's page. Built from safe characters only and made unique by a hash, so a source
 * path can never choose where the report is written.
 */
export function pageName(file: string): string {
  const safe = file.replace(/[^A-Za-z0-9.-]+/g, "_").replace(/^[._]+/, "")
  const hash = new Bun.CryptoHasher("sha256").update(file).digest("hex").slice(0, 10)
  return `${safe.slice(-80)}.${hash}.html`
}

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1c1f23;--soft:#5b636d;--line:#dfe3e8;--panel:#f5f6f8;
--good:#1a7f45;--mid:#946200;--bad:#c4302b;--miss:#fdeceb;--missmark:#c4302b;--skip:#eef0f3;--link:#0b5cad;--track:#e3e6ea}
@media(prefers-color-scheme:dark){:root{--bg:#15171a;--fg:#e4e7eb;--soft:#9aa3ae;--line:#2c3138;--panel:#1d2025;
--good:#4cc27c;--mid:#dba53a;--bad:#ff7b72;--miss:#3b2022;--missmark:#ff7b72;--skip:#22262c;--link:#79b8ff;--track:#30363e}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1200px;margin:0 auto;padding:28px 24px 64px}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--link);outline-offset:2px}
h1{font-size:20px;line-height:1.3;margin:0 0 16px;overflow-wrap:anywhere}
code,pre,.path{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.totals{display:flex;flex-wrap:wrap;gap:8px 40px;margin:0 0 12px;padding:0}
.totals div{display:flex;flex-direction:column}
.totals dt{color:var(--soft)}.totals dd{margin:0;font-size:26px;line-height:1.25;font-variant-numeric:tabular-nums}
.totals small{font-size:14px;color:var(--soft);margin-left:6px}
.note{color:var(--soft);margin:0 0 6px;max-width:80ch}
.good{color:var(--good)}.mid{color:var(--mid)}.bad{color:var(--bad)}
.tools{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;margin:24px 0 8px}
.tools input[type=search]{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:6px 10px;width:min(320px,100%)}
.tools label{display:flex;gap:6px;align-items:center}
.scroll{overflow-x:auto}
table.files{border-collapse:collapse;width:100%}
.files th{text-align:left;font-weight:600;padding:8px 12px 8px 0;border-bottom:1px solid var(--line);white-space:nowrap}
.files th button{all:unset;cursor:pointer}.files th button:focus-visible{outline:2px solid var(--link)}
.files th[aria-sort=ascending] button::after{content:" \\2191"}.files th[aria-sort=descending] button::after{content:" \\2193"}
.files td{padding:5px 12px 5px 0;border-bottom:1px solid var(--line)}
.files td.path{overflow-wrap:anywhere;min-width:220px;font-size:13px}
.files .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.files th.num{text-align:right}
.count{color:var(--soft)}
.bar{display:block;width:90px;height:6px;border-radius:3px;background:var(--track);overflow:hidden}
.bar i{display:block;height:100%;background:currentColor}
.tag{display:inline-block;margin-left:8px;padding:0 6px;border:1px solid var(--line);border-radius:4px;color:var(--soft);font:12px/1.5 system-ui,sans-serif;white-space:nowrap}
.ranges{margin:12px 0;color:var(--soft)}.ranges a{margin-right:10px;font-variant-numeric:tabular-nums;white-space:nowrap}
.key{display:flex;flex-wrap:wrap;gap:4px 18px;color:var(--soft);margin:16px 0 8px}
.key b{display:inline-block;width:18px;text-align:center;border-radius:3px;margin-right:6px;font-weight:600}
.code{border:1px solid var(--line);border-radius:6px;overflow-x:auto}
.code table{border-collapse:collapse;min-width:100%;font:12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:4}
.code td{padding:0 12px 0 0;white-space:pre;vertical-align:top}
.code .n,.code .h{text-align:right;color:var(--soft);user-select:none;padding:0 10px;background:var(--panel)}
.code .n a{color:inherit}.code .h{border-right:1px solid var(--line);padding-left:4px}
.code .s{padding-left:12px;width:100%}
.code .m .s,.key .m{background:var(--miss)}.code .m .h{color:var(--missmark);font-weight:600}.key .m{color:var(--missmark)}
.code .i .s,.key .i{background:var(--skip)}.code .i .s{color:var(--soft)}
.code tr:target .n{background:var(--link);color:var(--bg)}
tr[id]{scroll-margin-top:40vh}
@media(max-width:600px){main{padding:20px 14px 48px}.files .barcell{display:none}}
`

const SCRIPT = `
(()=>{const t=document.querySelector("table.files");if(!t)return;const b=t.tBodies[0],rows=[...b.rows],
q=document.querySelector("#q"),f=document.querySelector("#full"),l=document.querySelector("#never"),n=document.querySelector("#shown");
document.querySelector(".tools").hidden=false;
const show=()=>{const s=q.value.toLowerCase();let c=0;for(const r of rows){const v=r.dataset.path.toLowerCase().includes(s)&&!(f.checked&&r.dataset.full)&&!(l.checked&&!r.dataset.never);r.hidden=!v;c+=v}n.textContent=c+" of "+rows.length+" files"};
q.oninput=f.onchange=l.onchange=show;
t.querySelectorAll("th button").forEach(h=>h.onclick=()=>{const th=h.parentElement,k=h.dataset.key,
d=th.getAttribute("aria-sort")==="ascending"?-1:1;t.querySelectorAll("th").forEach(x=>x.removeAttribute("aria-sort"));
th.setAttribute("aria-sort",d>0?"ascending":"descending");
rows.sort((x,y)=>d*(k==="path"?(x.dataset.path<y.dataset.path?-1:1):x.dataset[k]-y.dataset[k]));b.append(...rows)});show()})()
`

function page(title: string, body: string, script = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'${script ? ";script-src 'unsafe-inline'" : ""}">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
${script ? `<script>${script}</script>\n` : ""}</body>
</html>
`
}

const grade = ({ pct, total }: Metric): string =>
  total === 0 ? "count" : pct >= 90 ? "good" : pct >= 50 ? "mid" : "bad"
const percentage = ({ pct, total }: Metric): string => (total === 0 ? "–" : `${formatPct(pct)}%`)

function totals(summary: Summary): string {
  const figure = (name: string, value: Metric): string =>
    `<div><dt>${name}</dt><dd><span class="${grade(value)}">${percentage(value)}</span><small>${value.covered} of ${value.total}</small></dd></div>`
  return `<dl class="totals">${figure("Lines", summary.lines)}${figure("Functions", summary.functions)}</dl>`
}

function indexPage(report: CoverageReport, title: string): string {
  const rows = report.files.map((file) => {
    const { lines, functions } = summarize([file])
    const full = lines.pct === 100 && functions.pct === 100
    const cells = (value: Metric): string =>
      `<td class="num ${grade(value)}">${percentage(value)}</td><td class="num count">${value.covered}/${value.total}</td>`
    const path = escapeHtml(file.path)
    return `<tr data-path="${path}" data-lines="${lines.pct}" data-functions="${functions.pct}" data-missed="${lines.total - lines.covered}"${full ? ' data-full="1"' : ""}${file.loaded ? "" : ' data-never="1"'}><td class="path"><a href="files/${pageName(file.path)}">${path}</a>${file.loaded ? "" : '<span class="tag">never loaded</span>'}</td><td class="barcell ${grade(lines)}"><span class="bar"><i style="width:${lines.pct.toFixed(1)}%"></i></span></td>${cells(lines)}<td class="num">${lines.total - lines.covered}</td>${cells(functions)}</tr>`
  })
  const never = report.files.filter((file) => !file.loaded).length
  const ignored = report.files.reduce((sum, file) => sum + file.ignoredLines.length, 0)
  const notes = [
    never > 0
      ? `${never} of ${report.files.length} files never loaded by a test, counted as uncovered. Bun alone reports ${formatPct(report.bun.lines.pct)}% of lines and ${formatPct(report.bun.functions.pct)}% of functions, over ${counted(report.bun.files, "file")}.`
      : `The tests loaded every file.`,
    ignored > 0 || report.ignoredFiles.length > 0
      ? `Comments exclude ${counted(ignored, "line")} and ${counted(report.ignoredFiles.length, "file")}. Function counts of loaded files still include excluded functions.`
      : "",
    report.failures.size > 0
      ? `${counted(report.failures.size, "file")} not counted, because Bun could not transpile the source.`
      : "",
  ]
  const header = (key: string, label: string, attributes = ""): string =>
    `<th scope="col"${attributes}><button type="button" data-key="${key}">${label}</button></th>`
  return page(
    `${title} coverage`,
    `<h1>${escapeHtml(title)} coverage</h1>
${totals(report.total)}
${notes
  .filter(Boolean)
  .map((note) => `<p class="note">${escapeHtml(note)}</p>`)
  .join("\n")}
<div class="tools" hidden><input type="search" id="q" placeholder="Filter by path" aria-label="Filter by path"><label><input type="checkbox" id="full">Hide fully covered</label><label><input type="checkbox" id="never">Only never loaded</label><span class="count" id="shown" role="status"></span></div>
<div class="scroll"><table class="files">
<thead><tr>${header("path", "File", ' aria-sort="ascending"')}<th class="barcell"></th>${header("lines", "Lines", ' class="num" colspan="2"')}${header("missed", "Missed", ' class="num"')}${header("functions", "Functions", ' class="num" colspan="2"')}</tr></thead>
<tbody>
${rows.join("\n")}
</tbody></table></div>`,
    SCRIPT,
  )
}

function filePage(file: FileCoverage, title: string): string {
  const ranges = lineRanges(file)
  const ignored = new Set(file.ignoredLines)
  const rows = file.source?.split(/\r?\n/).map((text, index) => {
    const line = index + 1
    const hits = file.lines.get(line)
    const state = ignored.has(line) ? "i" : hits === 0 ? "m" : ""
    const mark = ignored.has(line) ? "–" : hits === undefined ? "" : `${hits}`
    return `<tr id="L${line}"${state ? ` class="${state}"` : ""}><td class="n"><a href="#L${line}">${line}</a></td><td class="h">${mark}</td><td class="s">${escapeHtml(text)}</td></tr>`
  })
  if (rows && file.source?.endsWith("\n")) rows.pop()
  const links = ranges.map(([a, b]) => `<a href="#L${a}">${a === b ? a : `${a}–${b}`}</a>`)
  const source = rows
    ? `<div class="key"><span><b class="m">0</b>not covered</span><span><b class="i">–</b>ignored by a comment</span><span>A number is how often Bun counted the line</span></div>
<div class="code"><table><tbody>
${rows.join("\n")}
</tbody></table></div>`
    : `<p class="note">The source is not available: the file was deleted after the test run, or it is outside the project root.</p>`
  return page(
    `${file.path} – ${title} coverage`,
    `<p class="note"><a href="../index.html">All files</a></p>
<h1 class="path">${escapeHtml(file.path)}</h1>
${totals(summarize([file]))}
${file.loaded ? "" : '<p class="note">No test loaded this file. Its executable lines come from Bun’s source map, and its functions are counted in the transpiled code.</p>'}
${file.loaded && links.length > 0 ? `<nav class="ranges" aria-label="Uncovered lines">Not covered: ${links.join(" ")}</nav>` : ""}
${source}`,
  )
}

/** Renders the HTML report. Returns relative file names and their contents. */
export function toHtml(report: CoverageReport, options: HtmlOptions = {}): Map<string, string> {
  const title = options.title ?? "Project"
  const pages = new Map([["index.html", indexPage(report, title)]])
  for (const file of report.files) pages.set(`files/${pageName(file.path)}`, filePage(file, title))
  return pages
}
