#!/usr/bin/env node
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { text as readStreamText } from "node:stream/consumers";
import { glob } from "glob";
import {
	DEFAULT_FENCES,
	type DiagnosticError,
	validateDiagram,
	validateFile,
	validateMmdFile,
} from "./validator.js";

const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

const MAX_ERROR_LINES = 5;

function printUsage() {
	console.log(`
Usage: mermaid-validate [options] <file|directory|->...

Validate Mermaid diagram syntax using the official mermaid parser.

Arguments:
  <file>        Validate a .md or .mmd file (repeatable)
  <directory>   Recursively validate all .md/.mmd files
  -             Read from stdin

Options:
  -h, --help      Show this help message
  -v, --version   Show version
  -q, --quiet     Only output errors
  --json          Output results as JSON
  --fence <name>  Additional fence language to treat as mermaid
                  (repeatable; "mermaid" and "kroki-mermaid" are always on)

Examples:
  mermaid-validate README.md
  mermaid-validate docs/
  mermaid-validate diagram.mmd
  mermaid-validate --fence backstage-mermaid docs/
  echo "graph TD; A-->B" | mermaid-validate -
`);
}

interface CliOptions {
	quiet: boolean;
	jsonOutput: boolean;
	fences: string[];
	paths: string[];
}

function parseArgs(args: string[]): CliOptions {
	const fences = [...DEFAULT_FENCES];
	const paths: string[] = [];
	let quiet = false;
	let jsonOutput = false;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];

		if (arg === "-q" || arg === "--quiet") {
			quiet = true;
		} else if (arg === "--json") {
			jsonOutput = true;
		} else if (arg === "--fence") {
			const value = args[i + 1];
			if (value === undefined || (value.startsWith("-") && value !== "-")) {
				throw new Error("--fence requires a value, e.g. --fence kroki-mermaid");
			}
			if (!fences.includes(value)) {
				fences.push(value);
			}
			i++;
		} else if (arg === "-" || !arg.startsWith("-")) {
			paths.push(arg);
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}

	return { quiet, jsonOutput, fences, paths };
}

function printErrorLines(error: DiagnosticError | undefined) {
	if (error === undefined) {
		return;
	}
	const [, ...rest] = error.raw.split("\n");
	console.log(`  ${error.message}${rest.length > 0 ? ":" : ""}`);
	for (const line of rest.slice(0, MAX_ERROR_LINES - 1)) {
		console.log(`  ${line}`);
	}
	for (const recommendation of error.recommendations) {
		console.log(`  ${YELLOW}hint:${RESET} ${recommendation}`);
	}
}

/** Returns the exit code. */
async function main(): Promise<number> {
	const args = process.argv.slice(2);

	if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
		printUsage();
		return 0;
	}

	if (args.includes("-v") || args.includes("--version")) {
		const pkgText = await readFile(
			new URL("../package.json", import.meta.url),
			"utf8",
		);
		const pkg = JSON.parse(pkgText) as { version: string };
		console.log(pkg.version);
		return 0;
	}

	const { quiet, jsonOutput, fences, paths } = parseArgs(args);

	if (paths.length === 0) {
		console.error(`${RED}Error: No file or directory specified${RESET}`);
		return 1;
	}

	// Handle stdin
	if (paths.includes("-")) {
		if (paths.length > 1) {
			throw new Error('"-" (stdin) cannot be combined with other paths');
		}
		const stdin = await readStreamText(process.stdin);
		const result = await validateDiagram(stdin);

		if (jsonOutput) {
			console.log(
				JSON.stringify({ valid: result.valid, error: result.error }, null, 2),
			);
		} else if (result.valid) {
			console.log(`${GREEN}Valid${RESET}`);
		} else {
			console.log(`${RED}Invalid${RESET}`);
			printErrorLines(result.error);
		}

		return result.valid ? 0 : 1;
	}

	const collected: string[] = [];

	for (const input of paths) {
		const inputStat = await stat(input).catch(() => null);

		if (inputStat === null) {
			// Try as glob pattern
			const matched = await glob(input, { nodir: true });
			if (matched.length === 0) {
				console.error(
					`${RED}Error: File or directory not found: ${input}${RESET}`,
				);
				return 1;
			}
			collected.push(...matched);
		} else if (inputStat.isDirectory()) {
			collected.push(
				...(await glob("**/*.{md,mmd,mermaid,markdown,mdx}", {
					cwd: await realpath(input),
					nodir: true,
				}).then((found) => found.map((file) => join(input, file)))),
			);
		} else {
			collected.push(input);
		}
	}

	const files = [...new Set(collected)];

	if (files.length === 0 && !jsonOutput) {
		console.log(`${YELLOW}No markdown files found${RESET}`);
		return 0;
	}

	let totalValid = 0;
	let totalInvalid = 0;
	const allResults: Array<{
		file: string;
		valid: boolean;
		error?: DiagnosticError;
		fence?: string;
	}> = [];

	for (const filePath of files) {
		const isMmd = filePath.endsWith(".mmd") || filePath.endsWith(".mermaid");

		if (isMmd) {
			const result = await validateMmdFile(filePath);

			if (result.valid) {
				totalValid++;
				if (!quiet && !jsonOutput) {
					console.log(`${GREEN}✓${RESET} ${filePath}`);
				}
			} else {
				totalInvalid++;
				if (!jsonOutput) {
					console.log(`${RED}✗${RESET} ${filePath}`);
					printErrorLines(result.error);
				}
			}

			allResults.push({
				file: filePath,
				valid: result.valid,
				error: result.error,
			});
		} else {
			const result = await validateFile(filePath, fences);

			if (result.totalBlocks === 0) {
				continue; // Skip files with no mermaid blocks
			}

			for (const block of result.blocks) {
				if (block.valid) {
					totalValid++;
					if (!quiet && !jsonOutput) {
						console.log(
							`${GREEN}✓${RESET} ${filePath}:block${block.blockIndex}`,
						);
					}
				} else {
					totalInvalid++;
					if (!jsonOutput) {
						console.log(
							`${RED}✗${RESET} ${filePath}:block${block.blockIndex} (line ${block.lineNumber})`,
						);
						printErrorLines(block.error);
					}
				}

				allResults.push({
					file: `${filePath}:block${block.blockIndex}`,
					valid: block.valid,
					error: block.error,
					fence: block.fence,
				});
			}
		}
	}

	if (jsonOutput) {
		console.log(
			JSON.stringify(
				{
					totalValid,
					totalInvalid,
					results: allResults,
				},
				null,
				2,
			),
		);
	} else {
		console.log("");
		console.log(
			`Summary: ${GREEN}${totalValid} valid${RESET}, ${totalInvalid > 0 ? RED : ""}${totalInvalid} invalid${RESET}`,
		);
	}

	return totalInvalid > 0 ? 1 : 0;
}

// Nothing reads the rest once a pipe closes (`| head`).
process.stdout.on("error", () => process.exit(1));

const exitCode = await main().catch((e: unknown) => {
	const message = e instanceof Error ? e.message : String(e);
	console.error(`${RED}Error: ${message}${RESET}`);
	return 1;
});

// Exit only once piped output is written: Node.js drops what is still queued.
process.stdout.write("", () => {
	process.stderr.write("", () => process.exit(exitCode));
});
