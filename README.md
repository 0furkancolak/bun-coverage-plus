# bun-coverage-plus

Complete coverage reports for `bun test`.

`bun test --coverage` leaves three gaps:

- Files that no test loads are missing from the report, so the percentage is too high ([bun#5928](https://github.com/oven-sh/bun/issues/5928)).
- Ignore comments such as `/* v8 ignore next */` do nothing ([bun#7662](https://github.com/oven-sh/bun/issues/7662)).
- The only reporters are `text` and `lcov` ([bun#4099](https://github.com/oven-sh/bun/issues/4099)).

This tool runs your tests with Bun's own coverage, then adds the missing files at 0%, applies ignore comments, and writes HTML, lcov, JSON and text reports. It has no runtime dependencies.

```
-------------|---------|---------|-------------------
File         | % Funcs | % Lines | Uncovered Line #s
-------------|---------|---------|-------------------
All files    |   33.33 |   33.33 |
 src/mail.ts |    0.00 |    0.00 | never loaded
 src/pay.ts  |   50.00 |   42.85 | 5,14-16
-------------|---------|---------|-------------------

Lines      33.33% (3/9)
Functions  33.33% (1/3)
Files      2, of which 1 never loaded by a test
Bun alone  44.44% of lines, 50.00% of functions, 1 file
Ignored    2 lines and 0 files, by comments
```

## Use

It needs Bun 1.5.0 or newer.

```sh
bun add --dev bun-coverage-plus

bunx bun-coverage-plus                                  # run bun test, then report
bunx bun-coverage-plus --lines 80 test --timeout 1000   # arguments after "test" go to bun test
bunx bun-coverage-plus report coverage/lcov.info        # report on lcov files you already have
```

Reports go to `coverage/`: `html/index.html`, `lcov.info`, and `coverage-summary.json` with `--reporter json`.

| Option                           | Meaning                                                                       |
| -------------------------------- | ----------------------------------------------------------------------------- |
| `--include <glob>`               | Only report matching files. Repeatable                                        |
| `--exclude <glob>`               | Leave out matching files. Repeatable                                          |
| `--no-default-exclude`           | Also add tests, `dist`, `coverage` and `*.config.*` files that no test loaded |
| `--no-all`                       | Do not add files that no test loaded                                          |
| `--no-gitignore`                 | Also add files that git ignores                                               |
| `--no-ignore-hints`              | Disregard ignore comments                                                     |
| `--reporter <list>`              | `text`, `html`, `lcov`, `json`. Default: `text,html,lcov`                     |
| `--out-dir <dir>`                | Default: `coverage`                                                           |
| `--title <text>`                 | Heading of the HTML report. Default: the package name                         |
| `--show-full`                    | Also list fully covered files in the text report                              |
| `--lines <n>`, `--functions <n>` | Fail below this percentage, 0 to 100                                          |
| `--per-file`                     | Apply the thresholds to every file                                            |

The exit code is that of `bun test` if the tests fail, 1 if a threshold is not met, and 2 for wrong usage.

A glob without wildcards, such as `--include src`, matches that file or directory. Your own `--include` and `--exclude` apply to every file. The default excludes apply only to files that no test loaded, so nothing that Bun reported disappears silently. `coveragePathIgnorePatterns` from `bunfig.toml` is honoured.

## Files no test loaded

By default these are all `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs` and `.cjs` files, except declaration files, hidden directories, `node_modules`, `dist`, `coverage`, tests, `test`, `tests`, `__tests__`, `__mocks__`, `__fixtures__`, `*.config.*`, and files that git ignores.

Files that contain only types are not counted. Files that Bun cannot transpile are not counted either, and you get a warning. Adding files does not execute them, and macros are off.

### How executable lines are found

Bun derives executable lines from the source map of its transpiler. This tool transpiles the file with the same transpiler (`bun build --no-bundle`), reads the source map, and leaves out the braces of blocks, functions and classes, as Bun does.

We compared the result with Bun's own `DA` lines, for files that Bun did load, with Bun 1.5.0 on Linux:

| Code                                             | Files | Lines both report | Only here | Only in Bun |
| ------------------------------------------------ | ----: | ----------------: | --------: | ----------: |
| A 55-package monorepo, used to work out the rule |   311 |            37,592 |         0 |           0 |
| `effect` 4.2.1 and `zod` 4.6.7, checked after    |   860 |           183,728 |         0 |           8 |

Known cause of the difference: `bun build` drops statements without an effect, such as `void 0`, and empty `else` blocks. `bun test` keeps them. All 8 lines are of this kind. A future Bun version may change its source maps. To check your own project:

```sh
bun scripts/agreement.ts coverage/lcov.info --verbose   # from a clone of this repository
```

## Ignore comments

| Comment                                       | Effect                                        |
| --------------------------------------------- | --------------------------------------------- |
| `v8 ignore next`, `istanbul ignore next`      | The next statement, member or argument        |
| `c8 ignore next`, `node:coverage ignore next` | The next line, or its own line if it has code |
| `ignore next 3`                               | The next 3 lines                              |
| `ignore start` … `ignore stop`                | Everything in between                         |
| `node:coverage disable` … `enable`            | Everything in between                         |
| `ignore file`                                 | The whole file                                |

`start`, `stop`, `file` and `next N` work with all four prefixes. Both `/* */` and `//` comments work, and text after the hint is allowed. Look-alikes in strings, templates, regular expressions and JSX text are not comments. Bun's parser decides that, not a pattern.

- `ignore if` and `ignore else` are not supported. You get a warning.
- Coverage is per line. If an ignored expression shares its first or last line with other code, that line still counts.
- If a type declaration follows `ignore next`, the hint covers one line only.

**Function counts.** Bun's lcov has two totals per file and no function positions. Ignoring part of a loaded file therefore changes its line coverage but **not its function counts**. An ignored function that no test calls still lowers function coverage. `ignore file` removes both. In files no test loaded, this tool counts the functions itself, so there ignored functions are left out.

## Limitations

- **No branch or statement coverage.** Bun does not measure it, so the reports do not have it.
- **Bun undercounts functions.** It learns of a nested function only when the function around it runs. For files no test loaded, this tool counts all functions, nested ones included. One such file can thus weigh more than it would if a test loaded it without calling anything. In files where every known function was called, both counts were equal (151 of 151 files in the monorepo above, 160 of 160 in the second comparison).
- **The totals differ from Bun's table.** Bun averages the percentages of the files. This tool divides all covered lines by all lines.
- **Code that runs only in a child process counts as never loaded**, for example a CLI entry point that a test spawns. Bun does not collect coverage there.
- **Merging several lcov files** adds up line counts. For functions it takes the higher count per file, because the true union is unknown.
- **Files outside the project root** keep the numbers Bun reported, but their source is never read or shown.
- With `--bail`, Bun writes no coverage when a test fails, so there is no report.
- Of a bunfig's `coverageThreshold`, nothing is enforced here. Use `--lines` and `--functions`.
- Developed and tested on Linux. Windows paths in lcov files are covered by tests, but the tool has not been run on Windows or macOS.

### bunfig.toml

In Bun 1.5.0, `coverage = false`, `coverageReporter` and `coverageDir` in `bunfig.toml` win over the command line, which would leave this tool without its lcov. If yours sets one of them, the tests run with a temporary copy of the file without these three keys. Your file is not changed.

## API

```ts
import { checkThresholds, createReport, runTests, toText, writeReports } from "bun-coverage-plus"

const run = await runTests(["--timeout", "1000"])
const report = await createReport({ lcov: run.lcov ?? "", exclude: ["scripts"] })
console.log(toText(report))
await writeReports(report, "coverage", ["html", "lcov", "json"])
const problems = checkThresholds(report, { lines: 80, perFile: true })
```

`parseLcov`, `formatLcov`, `analyzeFiles`, `discoverFiles`, `toHtml`, `toJson` and `toLcov` are exported too. The API runs in Bun, not in Node.js.

## Development

```sh
bun install
bun test
bun lint
bun check
bun run coverage   # this tool, on itself
```

## License

MIT
