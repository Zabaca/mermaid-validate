/**
 * Turns raw mermaid parser output into a structured, actionable error.
 */
export interface DiagnosticError {
	/** One-line summary: the parser output's first line, with `lines.diagram`. */
	message: string;
	/** Full parser output, verbatim. */
	raw: string;
	/**
	 * Where the problem is. `diagram` is 1-indexed within the diagram source;
	 * `file` is the absolute line in the containing file when known.
	 */
	lines: { diagram?: number; file?: number };
	/** Human-readable fixes, most likely first. Never empty. */
	recommendations: string[];
}

const DIAGRAM_TYPES = [
	"flowchart",
	"graph",
	"sequenceDiagram",
	"classDiagram",
	"stateDiagram",
	"stateDiagram-v2",
	"erDiagram",
	"journey",
	"gantt",
	"pie",
	"quadrantChart",
	"requirementDiagram",
	"gitGraph",
	"C4Context",
	"mindmap",
	"timeline",
	"zenuml",
	"sankey-beta",
	"xychart-beta",
	"block-beta",
	"packet-beta",
	"kanban",
	"architecture-beta",
];

const FALLBACK_RECOMMENDATION =
	"Compare the block against the syntax reference at https://mermaid.js.org/intro/syntax-reference.html";

/**
 * Patterns are matched against the parser's `got 'TOKEN'` output, which is
 * stable per mistake class (see examples/broken-diagram.md for worked cases).
 */
function recommendationsFor(raw: string): string[] {
	const recommendations: string[] = [];

	if (raw.includes("got 'PS'")) {
		recommendations.push(
			'Wrap the label in double quotes — an unquoted "(" starts a new shape: A["Function uuid() here"]',
		);
	}

	if (raw.includes("got 'PIPE'")) {
		recommendations.push(
			'Wrap the label in double quotes — an unquoted pipe starts an edge label: A["a|b"]',
		);
	}

	if (raw.includes("got 'LINK'")) {
		recommendations.push(
			"An arrow needs a node on both sides — remove the extra arrow or add the missing node",
		);
	}

	const noType = raw.match(/No diagram type detected.*for text:\s*(\S+)/);
	if (noType?.[1] !== undefined) {
		const typo = noType[1];
		const nearest = nearestDiagramType(typo);
		recommendations.push(
			nearest !== undefined
				? `Unknown diagram type "${typo}" — did you mean "${nearest}"?`
				: `Unknown diagram type "${typo}" — see https://mermaid.js.org/intro/ for supported types`,
		);
	}

	if (recommendations.length === 0 && raw.includes("Expecting 'SQE'")) {
		recommendations.push(
			"A node label may be unclosed — check that every [, (, and { has a matching closer, and quote labels containing special characters",
		);
	}

	if (recommendations.length === 0) {
		recommendations.push(FALLBACK_RECOMMENDATION);
	}

	return recommendations;
}

function nearestDiagramType(typo: string): string | undefined {
	let best: string | undefined;
	let bestDistance = 4; // only suggest close matches

	for (const type of DIAGRAM_TYPES) {
		const distance = levenshtein(typo.toLowerCase(), type.toLowerCase());
		if (distance < bestDistance) {
			bestDistance = distance;
			best = type;
		}
	}

	return best;
}

function levenshtein(a: string, b: string): number {
	const previous = new Array<number>(b.length + 1);
	const current = new Array<number>(b.length + 1);

	for (let j = 0; j <= b.length; j++) {
		previous[j] = j;
	}

	for (let i = 1; i <= a.length; i++) {
		current[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const substitution = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
			current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, substitution);
		}
		previous.splice(0, previous.length, ...current);
	}

	return previous[b.length];
}

/**
 * Mermaid strips front matter, directives and comments before it counts
 * lines, and its flowchart parser drops blank lines after a "}". Strip the
 * same things (preprocessDiagram and flowDiagram in mermaid 11) while
 * remembering which line each character came from, to turn the parser's line
 * into a line of the source. The parser reports an unexpected end of input
 * one past the last line; that becomes the last line with content.
 */
function sourceLine(source: string, parserLine: number): number {
	let text = source.replace(/\r\n?/g, "\n");
	const lastLine = text.trimEnd().split("\n").length;
	let line = 1;
	let origins = Array.from({ length: text.length }, (_, i) =>
		text[i] === "\n" ? line++ : line,
	);

	const flowchart = /^\s*(?:graph|flowchart)\b/m.test(text);

	for (const stripped of [
		/^-{3}\s*[\n\r](.*?)[\n\r]-{3}\s*[\n\r]+/s,
		/%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi,
		/^\s*%%(?!{)[^\n]+\n?/gm,
		/^\s+/,
		...(flowchart ? [/(?<=})\s+(?=\n)/g] : []),
	]) {
		const kept: number[] = [];
		text = text.replace(stripped, (match, ...rest) => {
			const offset = rest.find((value) => typeof value === "number") as number;
			for (let i = offset; i < offset + match.length; i++) {
				origins[i] = 0;
			}
			return "";
		});
		for (const origin of origins) {
			if (origin !== 0) {
				kept.push(origin);
			}
		}
		origins = kept;
	}

	let start = 0;
	for (let n = 1; n < parserLine; n++) {
		const newline = text.indexOf("\n", start);
		if (newline === -1) {
			return lastLine;
		}
		start = newline + 1;
	}
	return Math.min(origins[start] ?? lastLine, lastLine);
}

/**
 * Build a structured error from raw parser output. `fileStartLine` is the
 * 1-indexed file line of the diagram's first line, when the diagram came
 * from a file. With `source`, the diagram's text, lines are lines of that
 * text; without it they are the parser's own.
 */
export function diagnoseError(
	raw: string,
	fileStartLine?: number,
	source?: string,
): DiagnosticError {
	const firstLine = raw.split("\n")[0]?.replace(/:$/, "") ?? raw;

	const lineMatch = raw.match(/^(?:Parse|Lexical) error on line (\d+)/);
	const lines: DiagnosticError["lines"] = {};
	let message = firstLine;

	if (lineMatch?.[1] !== undefined) {
		const parserLine = Number.parseInt(lineMatch[1], 10);
		lines.diagram =
			source === undefined ? parserLine : sourceLine(source, parserLine);
		message = firstLine.replace(/line \d+/, `line ${lines.diagram}`);
	}
	if (fileStartLine !== undefined) {
		lines.file = fileStartLine + (lines.diagram ?? 1) - 1;
	}

	return { message, raw, lines, recommendations: recommendationsFor(raw) };
}
