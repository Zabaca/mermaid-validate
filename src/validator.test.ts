import { describe, expect, test } from "bun:test";
import {
	extractMermaidBlocks,
	validateDiagram,
	validateFile,
	validateMmdFile,
} from "./validator.js";

const examplePath = (name: string) =>
	new URL(`../examples/${name}`, import.meta.url).pathname;

describe("validateDiagram", () => {
	test("should validate correct flowchart syntax", async () => {
		const result = await validateDiagram(`graph TD
    A[Start] --> B[End]`);
		expect(result.valid).toBe(true);
	});

	test("should validate quoted multiline labels", async () => {
		const result = await validateDiagram(`graph TB
    A["Line 1
    Line 2
    Line 3"]`);
		expect(result.valid).toBe(true);
	});

	test("should reject unquoted parentheses in labels", async () => {
		const result = await validateDiagram(`graph TB
    A[Function uuid() here]`);
		expect(result.valid).toBe(false);
		expect(result.error?.raw).toContain("Parse error");
	});

	test("should validate sequence diagram", async () => {
		const result = await validateDiagram(`sequenceDiagram
    Alice->>Bob: Hello
    Bob-->>Alice: Hi`);
		expect(result.valid).toBe(true);
	});

	test("should validate subgraphs", async () => {
		const result = await validateDiagram(`graph TB
    subgraph Group1[My Group]
        A --> B
    end`);
		expect(result.valid).toBe(true);
	});

	test("should reject invalid syntax", async () => {
		const result = await validateDiagram(`graph TD
    A --> --> B`);
		expect(result.valid).toBe(false);
	});

	test("should reject an unknown diagram type with an error message", async () => {
		const result = await validateDiagram(`sequenceDiagam
    Alice->>Bob: Hello`);
		expect(result.valid).toBe(false);
		expect(result.error?.message).toContain("No diagram type detected");
	});
});

describe("error diagnostics", () => {
	test("structures parse errors as message, raw, lines, recommendations", async () => {
		const result = await validateDiagram(`graph TD
    A[Function uuid() here] --> B[End]`);
		expect(result.valid).toBe(false);
		expect(result.error?.message).toBe("Parse error on line 2");
		expect(result.error?.raw).toContain("got 'PS'");
		expect(result.error?.lines.diagram).toBe(2);
		expect(result.error?.recommendations.length).toBeGreaterThan(0);
	});

	test("recommends quoting labels that contain parentheses", async () => {
		const result = await validateDiagram(`graph TD
    A[Function uuid() here] --> B`);
		expect(result.error?.recommendations[0]).toContain("double quotes");
	});

	test("recommends quoting labels that contain pipes", async () => {
		const result = await validateDiagram(`graph TD
    A[a|b] --> B`);
		expect(result.error?.recommendations[0]).toContain("pipe");
	});

	test("explains dangling arrows", async () => {
		const result = await validateDiagram(`graph TD
    A --> --> B`);
		expect(result.error?.recommendations[0]).toContain("both sides");
	});

	test("suggests the nearest diagram type for a typo", async () => {
		const result = await validateDiagram(`sequenceDiagam
    Alice->>Bob: Hello`);
		expect(result.error?.recommendations[0]).toContain(
			'did you mean "sequenceDiagram"',
		);
	});

	test("always offers at least one recommendation", async () => {
		const result = await validateDiagram(`graph TD
    A[Unclosed --> B`);
		expect(result.error?.recommendations.length).toBeGreaterThan(0);
	});
});

describe("extractMermaidBlocks", () => {
	test("should extract single mermaid block", () => {
		const content = `# Header

\`\`\`mermaid
graph TD
    A --> B
\`\`\`

Some text`;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
		expect(blocks[0].code).toBe("graph TD\n    A --> B");
		expect(blocks[0].startLine).toBe(4);
		expect(blocks[0].fence).toBe("mermaid");
	});

	test("should extract multiple mermaid blocks", () => {
		const content = `# Doc

\`\`\`mermaid
graph TD
    A --> B
\`\`\`

\`\`\`mermaid
sequenceDiagram
    A->>B: Hi
\`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(2);
	});

	test("should ignore non-mermaid code blocks", () => {
		const content = `# Doc

\`\`\`typescript
const x = 1;
\`\`\`

\`\`\`mermaid
graph TD
    A --> B
\`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
	});

	test("should handle empty content", () => {
		const blocks = extractMermaidBlocks("");
		expect(blocks.length).toBe(0);
	});

	test("should extract kroki-mermaid blocks by default", () => {
		const content = `\`\`\`kroki-mermaid
graph LR
    A --> B
\`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
		expect(blocks[0].fence).toBe("kroki-mermaid");
		expect(blocks[0].code).toBe("graph LR\n    A --> B");
	});

	test("should match fences with trailing attributes", () => {
		const content = `\`\`\`mermaid title="flow"
graph TD
    A --> B
\`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
	});

	test("should not match fences whose token merely starts with mermaid", () => {
		const content = `\`\`\`mermaidjs
graph TD
    A --> B
\`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(0);
	});

	test("should support custom fence lists", () => {
		const content = `\`\`\`backstage-mermaid
graph TD
    A --> B
\`\`\`

\`\`\`mermaid
graph TD
    C --> D
\`\`\``;

		const blocks = extractMermaidBlocks(content, ["backstage-mermaid"]);
		expect(blocks.length).toBe(1);
		expect(blocks[0].fence).toBe("backstage-mermaid");
	});

	test("should read an unterminated block to the end of the file", () => {
		const content = `\`\`\`mermaid
graph TD
    A --> B`;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
	});

	test("should ignore mermaid fences nested inside a longer outer fence", () => {
		const content = `Docs showing a broken example:

\`\`\`\`markdown
\`\`\`mermaid
graph TD
    A[Broken uuid() example] --> B
\`\`\`
\`\`\`\`

\`\`\`mermaid
graph TD
    A --> B
\`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
		expect(blocks[0].code).toBe("graph TD\n    A --> B");
	});

	test("should extract mermaid blocks opened with four backticks", () => {
		const content = `\`\`\`\`mermaid
graph TD
    A --> B
\`\`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
		expect(blocks[0].code).toBe("graph TD\n    A --> B");
	});

	test("should handle indented fences", () => {
		const content = `- list item

  \`\`\`mermaid
  graph TD
      A --> B
  \`\`\``;

		const blocks = extractMermaidBlocks(content);
		expect(blocks.length).toBe(1);
	});
});

describe("validateFile", () => {
	test("should validate every block in a valid example file", async () => {
		const result = await validateFile(examplePath("test-diagram.md"));
		expect(result.totalBlocks).toBe(2);
		expect(result.validBlocks).toBe(2);
		expect(result.invalidBlocks).toBe(0);
	});

	test("should validate kroki-mermaid fences without extra configuration", async () => {
		const result = await validateFile(examplePath("kroki-diagram.md"));
		expect(result.totalBlocks).toBe(2);
		expect(result.validBlocks).toBe(2);
		expect(result.blocks[0].fence).toBe("kroki-mermaid");
	});

	test("should report each broken block with an error and line number", async () => {
		const result = await validateFile(examplePath("broken-diagram.md"));
		expect(result.totalBlocks).toBe(3);
		expect(result.invalidBlocks).toBe(3);
		for (const block of result.blocks) {
			expect(block.valid).toBe(false);
			expect(block.error?.raw).toBeString();
			expect(block.error?.recommendations.length).toBeGreaterThan(0);
			expect(block.lineNumber).toBeGreaterThan(1);
		}
	});

	test("maps parser line numbers to absolute file lines", async () => {
		const result = await validateFile(examplePath("broken-diagram.md"));
		const first = result.blocks[0];
		// Block starts at file line 14; the parse error is on diagram line 2.
		expect(first.lineNumber).toBe(14);
		expect(first.error?.lines.diagram).toBe(2);
		expect(first.error?.lines.file).toBe(15);
	});

	test("should respect a custom fence list", async () => {
		const result = await validateFile(examplePath("kroki-diagram.md"), [
			"mermaid",
		]);
		expect(result.totalBlocks).toBe(1);
		expect(result.blocks[0].fence).toBe("mermaid");
	});
});

describe("validateMmdFile", () => {
	test("should validate a standalone .mmd file", async () => {
		const result = await validateMmdFile(examplePath("flowchart.mmd"));
		expect(result.valid).toBe(true);
		expect(result.blockIndex).toBe(1);
	});
});

test("finds and validates blocks in a file with Windows line endings", async () => {
	const blocks = extractMermaidBlocks(
		"```mermaid\r\ngraph TD\r\n  A --> B\r\n```\r\n",
	);
	expect(blocks.length).toBe(1);
	expect((await validateDiagram(blocks[0].code)).valid).toBe(true);
});

describe("fences a line-by-line scan gets wrong", () => {
	const live = "```mermaid\ngraph TD\n  A --> -->\n```\n";
	const indented = live.replace(/^(?=.)/gm, "    ");
	const cases: Record<string, string> = {
		"after a tilde block holding a lone backtick fence": `~~~\n\`\`\`\n~~~\n\n${live}`,
		"after an indented code line that looks like a fence": `text\n\n    \`\`\`js\n\n${live}`,
		"after a list item with an unclosed fence": `- item\n\n  \`\`\`js\n  x\n\nend\n\n${live}`,
		"in a tilde fence": live.replaceAll("```", "~~~"),
		"in a quote": live.replace(/^(?=.)/gm, "> "),
		"on a list marker's line": `- ${live.replace(/\n(?=.)/g, "\n  ")}`,
		"left open at the end of the file": live.replace(/```\n$/, ""),
		"directly inside an HTML tag": `<details>\n${live}</details>\n`,
		"in an MkDocs admonition": `!!! note\n\n${indented}`,
		"in an MkDocs admonition, no blank line": `!!! note\n${indented}`,
		"in an admonition, with a blank line in the diagram": `!!! note\n${indented.replace("graph TD\n", "graph TD\n\n")}`,
		"in an MkDocs tab": `=== "Tab"\n\n${indented}`,
		"in nested MDX components": `<Tabs>\n  <TabItem value="a">\n\n${indented}\n  </TabItem>\n</Tabs>\n`,
		"after a byte-order mark": `\uFEFF${live}`,
		"after an indented fence closed further left": `<A>\n\n      \`\`\`js\n      x\n    \`\`\`\n\n${indented}\n</A>\n`,
		"twelve list levels down": `${Array.from({ length: 12 }, (_, i) => `${"  ".repeat(i)}- x\n`).join("")}\n${live.replace(/^(?=.)/gm, " ".repeat(24))}`,
		"with attributes": live.replace("mermaid", "mermaid{theme=dark}"),
	};
	for (const [name, content] of Object.entries(cases)) {
		test(name, async () => {
			const blocks = extractMermaidBlocks(content);
			expect(blocks.length).toBe(1);
			expect((await validateDiagram(blocks[0].code)).valid).toBe(false);
		});
	}
});

describe("error lines count what mermaid strips", () => {
	const cases: Record<string, string> = {
		"nothing stripped": "graph TD\n  A --> BAD --> -->",
		"front matter": "---\ntitle: x\n---\ngraph TD\n  A --> BAD --> -->",
		comments: "%% one\ngraph TD\n%% two\n  A --> BAD --> -->",
		"an indented comment after a blank line":
			"graph TD\n  X --> Y\n\n  %% c\n  A --> BAD --> -->",
		directive: '%%{init: {"theme":"dark"}}%%\ngraph TD\n  A --> BAD --> -->',
		"a blank line after a decision node":
			"flowchart TD\n  A --> B{ok?}\n\n  B --> C{x}\n\n  A --> BAD --> -->",
		"leading blank lines": "\n\ngraph TD\n  A --> BAD --> -->",
		"Windows line endings": "%% one\r\ngraph TD\r\n  A --> BAD --> -->",
	};
	for (const [name, body] of Object.entries(cases)) {
		for (const tail of ["", "\n  C --> D\n"]) {
			test(`${name}${tail && ", more lines after"}`, async () => {
				const source = body + tail;
				const bad = source.split("\n").findIndex((l) => l.includes("BAD")) + 1;
				const { error } = await validateDiagram(source, 10);
				expect(error?.lines).toEqual({ diagram: bad, file: bad + 9 });
				expect(error?.message).toContain(`line ${bad}`);
			});
		}
	}
});

test("a mermaid example in an indented longer fence is documentation", () => {
	expect(
		extractMermaidBlocks(
			"!!! note\n\n    ````markdown\n    ```mermaid\n    x\n    ```\n    ````\n",
		),
	).toEqual([]);
});

test("a fence name in braces matches when asked for", () => {
	const content = "```{mermaid}\ngraph TD\n```\n";
	expect(extractMermaidBlocks(content, ["{mermaid}"]).length).toBe(1);
	expect(extractMermaidBlocks(content).length).toBe(0);
});

test("blocks report the line of their first content line, in file order", () => {
	const content =
		"!!! note\n    ```mermaid\n    graph TD\n    ```\n\n```mermaid\n\ngraph LR\n```\n";
	expect(extractMermaidBlocks(content)).toEqual([
		{ code: "graph TD", startLine: 3, fence: "mermaid" },
		{ code: "graph LR", startLine: 8, fence: "mermaid" },
	]);
});
