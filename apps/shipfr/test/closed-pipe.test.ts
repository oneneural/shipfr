import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { main } from "../src/compose.ts";
import { machine } from "./harness.ts";
import { tilded } from "./tilde.ts";

// A reader that stops early (`shipfr issue list | head -1`) closes the pipe: Node then reports EPIPE on the
// stream. shipfr drops the rest of the output and finishes with its own exit code, without a stack trace.

const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

function pipeError(code: string): Error {
	return Object.assign(new Error(`write ${code}`), { code });
}

/**
 * A stream like `process.stdout`: it records writes, and once its reader is gone it reports each write as an
 * error event on the next tick, as Node does for a closed pipe.
 */
class FakeStream extends EventEmitter {
	readonly written: string[] = [];
	readonly isTTY = false;
	readonly gone: string | undefined;
	attempts = 0;
	constructor(gone?: string) {
		super();
		this.gone = gone;
	}
	write(text: string): boolean {
		this.attempts += 1;
		if (this.gone === undefined) {
			this.written.push(text);
			return true;
		}
		const code = this.gone;
		process.nextTick(() => this.emit("error", pipeError(code)));
		return false;
	}
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function appIo(argv: readonly string[], home: string, stdout: FakeStream, stderr: FakeStream) {
	return {
		argv,
		cwd: home,
		env: { HOME: home, SHIPFR_HOME: join(home, "data"), NO_COLOR: "1" },
		platform: process.platform,
		home,
		stdout,
		stderr,
	};
}

describe("a closed output stream, in process", () => {
	it.each(["EPIPE", "ERR_STREAM_DESTROYED"])(
		"takes %s from a reader that has gone and returns the command's own code",
		async (code) => {
			const m = machine();
			const stdout = new FakeStream(code);
			const stderr = new FakeStream();
			expect(await main(appIo(["--version"], m.home, stdout, stderr))).toBe(0);
			await tick();
			expect(stdout.attempts).toBe(1);
			expect(stderr.written).toStrictEqual([]);
		},
	);

	it("drops output once the stream reported its reader gone", async () => {
		const m = machine();
		const stdout = new FakeStream();
		const running = main(appIo(["workspace"], m.home, stdout, new FakeStream()));
		stdout.emit("error", pipeError("EPIPE"));
		expect(await running).toBe(0);
		expect(stdout.written).toStrictEqual([]);
	});

	it("still writes errors to stderr when only stdout is closed", async () => {
		const m = machine();
		const stderr = new FakeStream();
		const running = main(appIo(["project", "show"], m.home, new FakeStream("EPIPE"), stderr));
		expect(await running).toBe(3);
		expect(stderr.written.join("")).toContain("(scope.no_project)");
	});

	it("drops stderr too once its reader has gone", async () => {
		const m = machine();
		const stderr = new FakeStream("EPIPE");
		expect(await main(appIo(["project", "show"], m.home, new FakeStream(), stderr))).toBe(3);
		await tick();
		expect(stderr.attempts).toBe(1);
	});

	it("lets any other stream error surface", async () => {
		const m = machine();
		const stdout = new FakeStream();
		const running = main(appIo(["--version"], m.home, stdout, new FakeStream()));
		expect(() => stdout.emit("error", pipeError("EIO"))).toThrow("write EIO");
		await running;
	});
});

interface Closed {
	readonly code: number | null;
	readonly stderr: string;
}

/** Runs the built binary with its stdout (and optionally stderr) closed before it can write anything. */
function runClosed(
	args: readonly string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
	closeStderr = false,
): Promise<Closed> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, ...args], { cwd, env });
		child.stdout.destroy();
		let stderr = "";
		if (closeStderr) child.stderr.destroy();
		else child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stderr }));
	});
}

describe("the shipfr binary with a closed stdout", () => {
	// Each test registers Atlas in-process (the same files `project add` writes from the binary), so its own time goes
	// to the runs it compares.
	async function setUp() {
		const m = machine();
		const atlas = m.project("atlas");
		const env = childEnv({
			PATH: process.env.PATH,
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NO_COLOR: "1",
		});
		const open = (args: readonly string[]) =>
			spawnSync(process.execPath, [bin, ...args], { cwd: atlas, env, encoding: "utf8" });
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		return { m, atlas, env, open };
	}

	const COMMANDS: readonly (readonly string[])[] = [
		["--help"],
		["--version"],
		["workspace"],
		["project", "list"],
		["project", "show"],
		["project", "add"],
		["project", "relocate"],
		["issue", "list"],
		["issue", "show", "ATL-42"],
		["issue", "show", "ATL-404"],
		["issue", "edit", "ATL-42", "--status", "todo"],
		["issue", "edit", "ATL-42", "--estimate", "0 points"],
		["nonsense"],
	];

	// One test per command (with and without --json), so each stays far inside its time on a busy machine: the 13
	// commands ran as one test of about 46 processes, 11 s alone and past 60 s under load (SHIP-325).
	it.each(COMMANDS.map((command) => [command.join(" "), command] as const))(
		"exits as it would with the pipe open, with the same stderr and no stack trace: %s",
		async (_name, command) => {
			const { atlas, env, open } = await setUp();
			for (const args of command[0]?.startsWith("--")
				? [command]
				: [command, [...command, "--json"]]) {
				const expected = open(args);
				const got = await runClosed(args, atlas, env);
				expect({ args, code: got.code, stderr: got.stderr }).toStrictEqual({
					args,
					code: expected.status,
					stderr: expected.stderr,
				});
				expect(got.stderr).not.toMatch(/EPIPE|node:events|Unhandled/);
			}
		},
	);

	it("exits with the usual code when stderr is closed too", async () => {
		const { atlas, env, open } = await setUp();
		for (const args of [["issue", "list"], ["issue", "show", "ATL-404"], ["nonsense"]]) {
			const expected = open(args);
			expect((await runClosed(args, atlas, env, true)).code).toBe(expected.status);
		}
	});

	it("still makes the edit it was asked for", async () => {
		const { atlas, env } = await setUp();
		const file = join(atlas, ".shipfr", "issues", "ATL-42-add-email-sign-in.md");
		const before = readFileSync(file, "utf8");
		const got = await runClosed(["issue", "edit", "ATL-42", "--status", "review"], atlas, env);
		expect(got).toStrictEqual({ code: 0, stderr: "" });
		expect(readFileSync(file, "utf8")).toBe(before.replace("status: todo", "status: review"));
	});

	it("prints the first line through head -1 and exits 0, with nothing on stderr", async () => {
		const { m, atlas, env } = await setUp();
		const codeFile = join(m.root, "code.txt");
		const script = `{ "$0" "$1" issue list; echo $? > "$2"; } | head -1`;
		const result = spawnSync("sh", ["-c", script, process.execPath, bin, codeFile], {
			cwd: atlas,
			env,
			encoding: "utf8",
		});
		expect(result.stdout).toBe(`ATL  Atlas  ${tilded("dev", "atlas")}\n`);
		expect(result.stderr).toBe("");
		expect(readFileSync(codeFile, "utf8")).toBe("0\n");
	});
});
