# @zabaca/mermaid-validate

Lightweight Mermaid diagram syntax validator using the official mermaid parser.

## Why?

Existing mermaid validators either:
- Require a full browser/puppeteer setup (heavy)
- Have version compatibility issues
- Are overly strict about valid syntax

This package uses the official `mermaid` parser with `jsdom` for minimal DOM simulation, giving you accurate validation without the heavyweight dependencies.

## Installation

```bash
# npm
npm install -g @zabaca/mermaid-validate

# bun
bun add -g @zabaca/mermaid-validate
```

Runs on Node.js 20 or 22 and later, or on Bun; no Bun installation required to use the published package.

## Usage

### CLI

```bash
# Validate a markdown file
mermaid-validate README.md

# Validate a standalone .mmd file
mermaid-validate diagram.mmd

# Validate all files in a directory
mermaid-validate docs/

# Validate several paths at once
mermaid-validate README.md docs/ diagram.mmd

# Validate from stdin
echo "graph TD; A-->B" | mermaid-validate -

# JSON output
mermaid-validate --json README.md

# Quiet mode (only errors)
mermaid-validate -q docs/

# Add a custom fence language (see "Supported fences" below)
mermaid-validate --fence backstage-mermaid docs/
```

### Supported fences

Blocks are matched by the fence's language token, so attributes after the
token (like ` ```mermaid title="flow" `) are fine. Out of the box two tokens
are recognised:

- ` ```mermaid ` — the standard fence
- ` ```kroki-mermaid ` — the Kroki convention used by Backstage TechDocs and
  other Kroki-based renderers

If your platform uses another prefix, add it with `--fence <name>`
(repeatable). The defaults stay active alongside anything you add.

### What errors look like

Given a diagram with unquoted parentheses in a label — one of the most common
mistakes:

````markdown
```mermaid
graph TD
    A[Function uuid() here] --> B[End]
```
````

the validator points at the exact block, line, and parser complaint:

```text
✗ docs/architecture.md:block1 (line 12)
  Parse error on line 2:
  ...A[Function uuid() here] --> B[End]
  -----------------------^
  Expecting 'SQE', 'DOUBLECIRCLEEND', 'PE', ...

Summary: 0 valid, 1 invalid
```

The fix is to quote the label: `A["Function uuid() here"]`.

Below the parser output, the CLI adds a hint when it recognises the mistake:

```text
  hint: Wrap the label in double quotes — an unquoted "(" starts a new shape: A["Function uuid() here"]
```

More worked failure examples — dangling arrows, misspelled diagram types, and
what the CLI reports for each — live in
[examples/broken-diagram.md](examples/broken-diagram.md). Everything in that
file is invalid on purpose; it doubles as a fixture for the acceptance tests.

### `--json` output

`--json` emits one result per block with a structured error: a one-line
`message`, the verbatim parser output in `raw`, `lines` locating the problem,
and `recommendations` with likely fixes. In a large document this is what you
want: `lines.file` is the **absolute line in the markdown file**, counting
front matter, directives and comments that mermaid skips in `raw`, so you (or
an agent, or your editor tooling) can jump straight to the failing line
instead of hunting through hundreds of lines for the right block.

```bash
mermaid-validate --json examples/broken-diagram.md
```

```json
{
  "totalValid": 0,
  "totalInvalid": 3,
  "results": [
    {
      "file": "examples/broken-diagram.md:block1",
      "valid": false,
      "error": {
        "message": "Parse error on line 2",
        "raw": "Parse error on line 2:\n...    A[Function uuid() here] --> B[End]\n----------------------^\nExpecting 'SQE', ..., got 'PS'",
        "lines": {
          "diagram": 2,
          "file": 15
        },
        "recommendations": [
          "Wrap the label in double quotes — an unquoted \"(\" starts a new shape: A[\"Function uuid() here\"]"
        ]
      },
      "fence": "mermaid"
    },
    {
      "file": "examples/broken-diagram.md:block3",
      "valid": false,
      "error": {
        "message": "No diagram type detected matching given configuration for text: sequenceDiagam",
        "raw": "No diagram type detected matching given configuration for text: sequenceDiagam\n    Alice->>Bob: Hello",
        "lines": {
          "file": 47
        },
        "recommendations": [
          "Unknown diagram type \"sequenceDiagam\" — did you mean \"sequenceDiagram\"?"
        ]
      },
      "fence": "kroki-mermaid"
    }
  ]
}
```

(Output above is real but trimmed to two of the three failing blocks.)
`lines.diagram` is the 1-indexed line within the diagram itself; it is absent
when the parser doesn't report one (as with unknown diagram types, where
`lines.file` falls back to the block's first line). Recommendations cover the
common mistake classes — unquoted parentheses or pipes in labels, dangling
arrows, misspelled diagram types (with a did-you-mean suggestion) — and fall
back to a pointer at the mermaid syntax reference. Piping from stdin returns
the same error object: `{ "valid": false, "error": { ... } }`.

### Programmatic API

The package is ESM only: use `import`, not `require()`.

```typescript
import { validateDiagram, validateFile, extractMermaidBlocks, DEFAULT_FENCES } from "@zabaca/mermaid-validate";

// Validate a single diagram
const result = await validateDiagram(`graph TD
    A[Start] --> B[End]`);
console.log(result); // { valid: true }

// Invalid diagrams come back with a structured error
const broken = await validateDiagram(`graph TD
    A --> --> B`);
console.log(broken.error?.message); // "Parse error on line 2"
console.log(broken.error?.lines); // { diagram: 2 }
console.log(broken.error?.recommendations);
// ["An arrow needs a node on both sides — ..."]

// Validate a markdown file
const fileResult = await validateFile("docs/architecture.md");
console.log(fileResult);
// {
//   filePath: "docs/architecture.md",
//   blocks: [...],
//   totalBlocks: 2,
//   validBlocks: 2,
//   invalidBlocks: 0
// }

// Extract mermaid blocks from markdown (includes kroki-mermaid fences)
const blocks = extractMermaidBlocks(markdownContent);
// [{ code: "graph TD...", startLine: 4, fence: "mermaid" }, ...]

// Restrict or extend which fence languages are matched
const custom = extractMermaidBlocks(markdownContent, [
  ...DEFAULT_FENCES,
  "backstage-mermaid",
]);
```

## Exit Codes

- `0` - All diagrams valid, or no diagrams found
- `1` - One or more diagrams invalid, or a usage error

A directory is scanned for `.md`, `.mdx`, `.markdown`, `.mmd` and `.mermaid`
files, except in folders whose name starts with a dot; name those directly.

## Supported Diagram Types

All diagram types supported by mermaid:
- Flowchart / Graph
- Sequence Diagram
- Class Diagram
- State Diagram
- Entity Relationship Diagram
- Gantt Chart
- Pie Chart
- And more...

## Development

Behaviour is pinned by two test layers, so changes can be made TDD-style:

- `src/validator.test.ts` — unit tests for block extraction and validation
- `src/cli.test.ts` — acceptance tests that spawn the real CLI against the
  files in [examples/](examples/) and assert on output and exit codes. The
  examples are the executable acceptance criteria: to describe a new
  behaviour, add or change an example file and write the failing CLI test
  first.

```bash
bun install
bun test          # run the full suite
bun run check     # tsc --noEmit + biome
```

### Releasing

Bump `version` in `package.json` on `main`, then push a matching `v<version>`
tag. `.github/workflows/publish-npm.yml` checks, tests and publishes it.

## Changes in 2.0.0

- **Breaking:** in `--json` output and the programmatic API, `error` is an
  object (`message`, `raw`, `lines`, `recommendations`), no longer a string.
- **Breaking:** unknown options are errors, and `-` (stdin) cannot be combined
  with other paths.
- Every path given is validated, not only the first.
- **Breaking:** the fence's language must be exactly `mermaid` (attributes may
  follow), so `mermaidjs` fences are no longer validated.
- Directories work as arguments again on current Bun.
- Tilde fences, fences in quotes and fences left open are validated.
- Error lines are lines of the file, also after front matter and comments.
- UTF-16 files with a byte-order mark are read correctly.
- A mermaid example nested inside a longer fence is no longer validated.
- `kroki-mermaid` fences are validated, and `--fence <name>` adds others.
- Runs on Node.js without Bun, and the programmatic API ships with its types.

Thanks to [Lewis Cowles](https://github.com/lewiscowles-netizen), who wrote
these changes.

## License

MIT
