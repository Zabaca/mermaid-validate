import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import MarkdownIt from "markdown-it";
import { type DiagnosticError, diagnoseError } from "./diagnostics.js";

// Setup DOM environment before importing mermaid
const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
	pretendToBeVisual: true,
});

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	DOMParser: dom.window.DOMParser,
});

// Dynamic import after DOM setup
const mermaid = (await import("mermaid")).default;
mermaid.initialize({ startOnLoad: false });

export type { DiagnosticError } from "./diagnostics.js";

export interface ValidationResult {
	valid: boolean;
	blockIndex: number;
	error?: DiagnosticError;
	lineNumber?: number;
	fence?: string;
}

export interface MermaidBlock {
	code: string;
	startLine: number;
	fence: string;
}

/**
 * Fence languages treated as mermaid by default. `kroki-mermaid` matches the
 * Backstage/Kroki convention of prefixing the renderer name.
 */
export const DEFAULT_FENCES: readonly string[] = ["mermaid", "kroki-mermaid"];

export interface FileValidationResult {
	filePath: string;
	blocks: ValidationResult[];
	totalBlocks: number;
	validBlocks: number;
	invalidBlocks: number;
}

/**
 * Validate a single mermaid diagram. Pass `fileStartLine` (the 1-indexed
 * file line of the diagram's first line) to get absolute file positions in
 * the diagnostic.
 */
export async function validateDiagram(
	code: string,
	fileStartLine?: number,
): Promise<{ valid: boolean; error?: DiagnosticError }> {
	try {
		await mermaid.parse(code);
		return { valid: true };
	} catch (e) {
		const raw = e instanceof Error ? e.message : String(e);
		return { valid: false, error: diagnoseError(raw, fileStartLine, code) };
	}
}

// Raw HTML is read as text, so a fence inside a <details> or an MDX component
// is still found when no blank line separates them.
const markdown = new MarkdownIt("commonmark", { html: false });
markdown.core.ruler.enableOnly(["normalize", "block"]);

/**
 * Extract mermaid blocks from markdown content.
 *
 * Fences are read by a CommonMark parser, so backtick and tilde fences,
 * fences in lists and quotes, and a fence left open at the end of the file
 * are all found, and a mermaid example nested inside a longer outer fence is
 * documentation, not a block. What the parser leaves is searched for fences
 * indented too far for CommonMark, which MkDocs admonitions and tabs and MDX
 * components render.
 *
 * The fence's language is its first word, or that word up to a comma or
 * brace: `mermaid title` and `mermaid{theme=dark}` match "mermaid",
 * `mermaidjs` does not.
 */
export function extractMermaidBlocks(
	content: string,
	fences: readonly string[] = DEFAULT_FENCES,
): MermaidBlock[] {
	const source = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	const found: RawFence[] = [];
	const lines: Array<string | undefined> = source.split("\n");

	for (const token of markdown.parse(source, {})) {
		if (token.type === "fence" && token.map !== null) {
			found.push({
				info: token.info,
				content: token.content,
				line: token.map[0],
			});
			lines.fill(undefined, token.map[0], token.map[1]);
		}
	}
	found.push(...indentedFences(lines));
	found.sort((a, b) => a.line - b.line);

	return found.flatMap(({ info, content: code, line }) => {
		const word = info.trim().split(/\s/)[0] ?? "";
		const fence = [word, word.split(/[,{]/)[0]].find(
			(name) => name !== undefined && name !== "" && fences.includes(name),
		);
		if (fence === undefined) {
			return [];
		}
		const leadingBlankLines =
			(code.match(/^(?:[^\S\n]*\n)*/)?.[0].split("\n").length ?? 1) - 1;
		// `line` is 0-indexed and the fence's own; the diagram starts below it
		return [
			{ code: code.trim(), startLine: line + 2 + leadingBlankLines, fence },
		];
	});
}

interface RawFence {
	info: string;
	content: string;
	/** 0-indexed line of the opening fence. */
	line: number;
}

/**
 * Fences in the lines the parser left (undefined marks a line it used). One
 * ends at its closing fence or at the first line indented less than it, so a
 * lone indented marker hides nothing after it.
 */
function indentedFences(lines: Array<string | undefined>): RawFence[] {
	const found: RawFence[] = [];

	for (let i = 0; i < lines.length; i++) {
		const [, indent, marker, info] =
			lines[i]?.match(/^([ \t]*)(`{3,}|~{3,})(.*)$/) ?? [];
		if (indent === undefined || marker === undefined || info === undefined) {
			continue;
		}
		if (marker[0] === "`" && info.includes("`")) {
			continue;
		}

		const body: string[] = [];
		let next = i + 1;
		for (; next < lines.length; next++) {
			const line = lines[next];
			if (line === undefined) {
				break;
			}
			if (line.trim() !== "" && !line.startsWith(indent)) {
				break;
			}
			const text = line.slice(indent.length);
			const closing = text.trim();
			if (
				closing.length >= marker.length &&
				closing === marker[0]?.repeat(closing.length)
			) {
				next++;
				break;
			}
			body.push(text);
		}
		found.push({ info, content: body.join("\n"), line: i });
		i = next - 1;
	}

	return found;
}

/** Read text as UTF-8, or as UTF-16 when a byte-order mark says so. */
async function readText(filePath: string): Promise<string> {
	const bytes = await readFile(filePath);
	const encoding =
		bytes[0] === 0xff && bytes[1] === 0xfe
			? "utf-16le"
			: bytes[0] === 0xfe && bytes[1] === 0xff
				? "utf-16be"
				: "utf-8";
	return new TextDecoder(encoding).decode(bytes);
}

/**
 * Validate all mermaid blocks in a markdown file
 */
export async function validateFile(
	filePath: string,
	fences: readonly string[] = DEFAULT_FENCES,
): Promise<FileValidationResult> {
	const content = await readText(filePath);
	const blocks = extractMermaidBlocks(content, fences);

	const results: ValidationResult[] = [];

	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i];
		const result = await validateDiagram(block.code, block.startLine);

		results.push({
			valid: result.valid,
			blockIndex: i + 1,
			error: result.error,
			lineNumber: block.startLine,
			fence: block.fence,
		});
	}

	return {
		filePath,
		blocks: results,
		totalBlocks: blocks.length,
		validBlocks: results.filter((r) => r.valid).length,
		invalidBlocks: results.filter((r) => !r.valid).length,
	};
}

/**
 * Validate a standalone .mmd file
 */
export async function validateMmdFile(
	filePath: string,
): Promise<ValidationResult> {
	const content = await readText(filePath);
	const result = await validateDiagram(content, 1);

	return {
		valid: result.valid,
		blockIndex: 1,
		error: result.error,
		lineNumber: 1,
	};
}
