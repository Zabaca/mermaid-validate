import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { type DiagnosticError, diagnoseError } from "./diagnostics";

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

export type { DiagnosticError } from "./diagnostics";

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
		return { valid: false, error: diagnoseError(raw, fileStartLine) };
	}
}

const FENCE_LINE = /^(`{3,})(.*)$/;

/**
 * Extract mermaid blocks from markdown content.
 *
 * A block opens when a fence's language token (the first word after the
 * backticks) matches one of `fences`, so `\`\`\`mermaid title` still matches
 * while `\`\`\`mermaidjs` does not. All backtick fences are tracked
 * CommonMark-style — a fence only closes on a run of at least as many
 * backticks as opened it — so a mermaid example nested inside a longer
 * outer fence (e.g. \`\`\`\`markdown) is documentation, not a block.
 */
export function extractMermaidBlocks(
	content: string,
	fences: readonly string[] = DEFAULT_FENCES,
): MermaidBlock[] {
	const blocks: MermaidBlock[] = [];
	const lines = content.split("\n");

	let open: { size: number; fence?: string; startLine: number } | null = null;
	let blockLines: string[] = [];

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const match = line.trim().match(FENCE_LINE);

		if (open === null) {
			const info = match?.[2]?.trim();
			// Backtick-fence info strings cannot themselves contain backticks
			if (match !== null && info !== undefined && !info.includes("`")) {
				const token = info.split(/\s+/)[0];
				const isMermaidFence = token !== undefined && fences.includes(token);
				open = {
					size: match[1]?.length ?? 3,
					fence: isMermaidFence ? token : undefined,
					startLine: i + 2, // 1-indexed first content line
				};
				blockLines = [];
			}
		} else if (
			match !== null &&
			(match[1]?.length ?? 0) >= open.size &&
			match[2]?.trim() === ""
		) {
			if (open.fence !== undefined) {
				blocks.push({
					code: blockLines.join("\n").trim(),
					startLine: open.startLine,
					fence: open.fence,
				});
			}
			open = null;
		} else if (open.fence !== undefined) {
			blockLines.push(line);
		}
	}

	return blocks;
}

/**
 * Validate all mermaid blocks in a markdown file
 */
export async function validateFile(
	filePath: string,
	fences: readonly string[] = DEFAULT_FENCES,
): Promise<FileValidationResult> {
	const content = await readFile(filePath, "utf8");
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
	const content = await readFile(filePath, "utf8");
	const result = await validateDiagram(content, 1);

	return {
		valid: result.valid,
		blockIndex: 1,
		error: result.error,
		lineNumber: 1,
	};
}
