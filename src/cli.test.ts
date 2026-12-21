import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * CLI acceptance tests. These spawn the real CLI against the files in
 * examples/, so the examples double as executable acceptance criteria:
 * change the CLI's observable behaviour and these tests fail.
 */

const REPO_ROOT = new URL("..", import.meta.url).pathname;
const CLI_TIMEOUT = 30_000;

interface CliRun {
	exitCode: number;
	stdout: string;
	stderr: string;
}

async function runCli(args: string[], stdinText?: string): Promise<CliRun> {
	const proc = Bun.spawn(["bun", "run", "src/main.ts", ...args], {
		cwd: REPO_ROOT,
		stdin: stdinText === undefined ? "ignore" : Buffer.from(stdinText),
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);

	return { exitCode, stdout: stripAnsi(stdout), stderr: stripAnsi(stderr) };
}

function stripAnsi(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI escapes is the point
	return text.replace(/\x1b\[[0-9;]*m/g, "");
}

describe("CLI: help and version", () => {
	test(
		"prints usage and exits 0 when run with --help",
		async () => {
			const run = await runCli(["--help"]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout).toContain("Usage: mermaid-validate");
			expect(run.stdout).toContain("--fence");
		},
		CLI_TIMEOUT,
	);

	test(
		"prints the package version with --version",
		async () => {
			const pkg = (await Bun.file(`${REPO_ROOT}/package.json`).json()) as {
				version: string;
			};
			const run = await runCli(["--version"]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout.trim()).toBe(pkg.version);
		},
		CLI_TIMEOUT,
	);
});

describe("CLI: validating files", () => {
	test(
		"exits 0 and lists each valid block in a markdown file",
		async () => {
			const run = await runCli(["examples/test-diagram.md"]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout).toContain("✓ examples/test-diagram.md:block1");
			expect(run.stdout).toContain("✓ examples/test-diagram.md:block2");
			expect(run.stdout).toContain("Summary: 2 valid, 0 invalid");
		},
		CLI_TIMEOUT,
	);

	test(
		"exits 1 and reports errors with line numbers for broken diagrams",
		async () => {
			const run = await runCli(["examples/broken-diagram.md"]);
			expect(run.exitCode).toBe(1);
			expect(run.stdout).toContain("✗ examples/broken-diagram.md:block1");
			expect(run.stdout).toMatch(/\(line \d+\)/);
			expect(run.stdout).toContain("Summary: 0 valid, 3 invalid");
		},
		CLI_TIMEOUT,
	);

	test(
		"validates kroki-mermaid fences by default",
		async () => {
			const run = await runCli(["examples/kroki-diagram.md"]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout).toContain("Summary: 2 valid, 0 invalid");
		},
		CLI_TIMEOUT,
	);

	test(
		"validates a standalone .mmd file",
		async () => {
			const run = await runCli(["examples/flowchart.mmd"]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout).toContain("✓ examples/flowchart.mmd");
		},
		CLI_TIMEOUT,
	);

	test(
		"validates every path when given multiple files",
		async () => {
			const run = await runCli([
				"examples/test-diagram.md",
				"examples/kroki-diagram.md",
				"examples/flowchart.mmd",
			]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout).toContain("✓ examples/test-diagram.md:block1");
			expect(run.stdout).toContain("✓ examples/kroki-diagram.md:block1");
			expect(run.stdout).toContain("✓ examples/flowchart.mmd");
			expect(run.stdout).toContain("Summary: 5 valid, 0 invalid");
		},
		CLI_TIMEOUT,
	);

	test(
		"exits 1 with a clear error for a missing path",
		async () => {
			const run = await runCli(["no-such-file.md"]);
			expect(run.exitCode).toBe(1);
			expect(run.stderr).toContain("File or directory not found");
		},
		CLI_TIMEOUT,
	);
});

describe("CLI: stdin", () => {
	test(
		"validates a diagram piped via stdin",
		async () => {
			const run = await runCli(["-"], "graph TD; A-->B");
			expect(run.exitCode).toBe(0);
			expect(run.stdout).toContain("Valid");
		},
		CLI_TIMEOUT,
	);

	test(
		"rejects an invalid diagram piped via stdin",
		async () => {
			const run = await runCli(["-"], "graph TD; A --> -->");
			expect(run.exitCode).toBe(1);
			expect(run.stdout).toContain("Invalid");
		},
		CLI_TIMEOUT,
	);
});

describe("CLI: output modes", () => {
	test(
		"--json emits machine-readable results including fence names",
		async () => {
			const run = await runCli(["--json", "examples/kroki-diagram.md"]);
			expect(run.exitCode).toBe(0);

			const parsed = JSON.parse(run.stdout) as {
				totalValid: number;
				totalInvalid: number;
				results: Array<{ file: string; valid: boolean; fence?: string }>;
			};
			expect(parsed.totalValid).toBe(2);
			expect(parsed.totalInvalid).toBe(0);
			expect(parsed.results[0].fence).toBe("kroki-mermaid");
		},
		CLI_TIMEOUT,
	);

	test(
		"--json structures each error as message, raw, lines, recommendations",
		async () => {
			const run = await runCli(["--json", "examples/broken-diagram.md"]);
			expect(run.exitCode).toBe(1);

			const parsed = JSON.parse(run.stdout) as {
				totalValid: number;
				totalInvalid: number;
				results: Array<{
					file: string;
					valid: boolean;
					fence?: string;
					error?: {
						message: string;
						raw: string;
						lines: { diagram?: number; file?: number };
						recommendations: string[];
					};
				}>;
			};
			expect(parsed.totalInvalid).toBe(3);

			const first = parsed.results[0];
			expect(first.error?.message).toBe("Parse error on line 2");
			expect(first.error?.lines.file).toBe(15);
			expect(first.error?.recommendations.length).toBeGreaterThan(0);
		},
		CLI_TIMEOUT,
	);

	test(
		"prints recommendations as hints in human-readable output",
		async () => {
			const run = await runCli(["examples/broken-diagram.md"]);
			expect(run.exitCode).toBe(1);
			expect(run.stdout).toContain("hint:");
		},
		CLI_TIMEOUT,
	);

	test(
		"--quiet suppresses per-block success lines but keeps the summary",
		async () => {
			const run = await runCli(["--quiet", "examples/test-diagram.md"]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout).not.toContain("✓");
			expect(run.stdout).toContain("Summary: 2 valid, 0 invalid");
		},
		CLI_TIMEOUT,
	);
});

describe("CLI: --fence", () => {
	test(
		"accepts additional fence languages",
		async () => {
			const run = await runCli([
				"--fence",
				"backstage-mermaid",
				"examples/kroki-diagram.md",
			]);
			expect(run.exitCode).toBe(0);
			expect(run.stdout).toContain("Summary: 2 valid, 0 invalid");
		},
		CLI_TIMEOUT,
	);

	test(
		"errors when --fence is missing its value",
		async () => {
			const run = await runCli(["--fence"]);
			expect(run.exitCode).toBe(1);
			expect(run.stderr).toContain("--fence requires a value");
		},
		CLI_TIMEOUT,
	);

	test(
		"rejects unknown options instead of ignoring them",
		async () => {
			const run = await runCli(["--nope", "examples/test-diagram.md"]);
			expect(run.exitCode).toBe(1);
			expect(run.stderr).toContain("Unknown option: --nope");
		},
		CLI_TIMEOUT,
	);
});

describe("CLI: stdin with other paths", () => {
	test(
		"refuses to combine - with files instead of ignoring the files",
		async () => {
			const run = await runCli(
				["-", "examples/broken-diagram.md"],
				"graph TD; A-->B",
			);
			expect(run.exitCode).toBe(1);
			expect(run.stderr).toContain("cannot be combined with other paths");
		},
		CLI_TIMEOUT,
	);
});

describe("CLI: files that used to be skipped or misread", () => {
	const broken = "```mermaid\ngraph TD\n  A --> -->\n```\n";
	let dir: string;

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "mermaid-validate-"));
		await mkdir(join(dir, "[slug]"));
		await writeFile(join(dir, "[slug]", "a.md"), broken);
		await writeFile(
			join(dir, "utf16.md"),
			Buffer.from(`\uFEFF${broken}`, "utf16le"),
		);
	});
	afterAll(() => rm(dir, { recursive: true, force: true }));

	test(
		"scans a directory whose name holds glob characters",
		async () => {
			const run = await runCli([join(dir, "[slug]")]);
			expect(run.exitCode).toBe(1);
			expect(run.stdout).toContain("1 invalid");
		},
		CLI_TIMEOUT,
	);

	test(
		"scans a directory given by a symbolic link",
		async () => {
			await symlink(join(dir, "[slug]"), join(dir, "link"));
			const run = await runCli([join(dir, "link")]);
			expect(run.exitCode).toBe(1);
			expect(run.stdout).toContain("1 invalid");
		},
		CLI_TIMEOUT,
	);

	test(
		"reads UTF-16 files",
		async () => {
			const run = await runCli([join(dir, "utf16.md")]);
			expect(run.exitCode).toBe(1);
			expect(run.stdout).toContain("1 invalid");
		},
		CLI_TIMEOUT,
	);
});
