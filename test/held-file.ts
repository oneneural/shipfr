import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach } from "vitest";

// Another program holding a file open, as an editor, a sync tool or a virus scanner does on Windows (ADR 0036, call 8).
// A Windows PowerShell child opens the file for reading with the sharing it is given and keeps it open until released.
// With `Read` it lets others read but not delete or replace it, so a rename over it fails (EPERM, EACCES or EBUSY);
// with `None` nobody else can even open it (EBUSY). Windows only: elsewhere an open file blocks nothing.

/** Why a test that needs a held file is skipped here, or undefined on Windows. */
export const NO_HELD_FILES =
	process.platform === "win32"
		? undefined
		: "only Windows refuses to replace or open a file another program holds open";

/** A file another process holds open, until `release`. */
export interface HeldFile {
	/** Closes the file and waits for the holder to exit. */
	release(): Promise<void>;
}

const SCRIPT = [
	"$ErrorActionPreference = 'Stop'",
	"$share = [System.IO.FileShare]$env:SHIPFR_HELD_SHARE",
	"$file = [System.IO.File]::Open($env:SHIPFR_HELD_PATH, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)",
	"[Console]::Out.WriteLine('held')",
	"[Console]::Out.Flush()",
	"[void][Console]::In.ReadLine()",
	"$file.Close()",
].join("; ");

/** An editor's save: the file open for writing, others let read it only, and its text replaced when it is told to. */
const SAVE_SCRIPT = [
	"$ErrorActionPreference = 'Stop'",
	"$file = [System.IO.File]::Open($env:SHIPFR_HELD_PATH, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::Read)",
	"[Console]::Out.WriteLine('held')",
	"[Console]::Out.Flush()",
	"[void][Console]::In.ReadLine()",
	"$bytes = [System.Text.Encoding]::UTF8.GetBytes($env:SHIPFR_HELD_TEXT)",
	"$file.SetLength(0)",
	"$file.Write($bytes, 0, $bytes.Length)",
	"$file.Flush($true)",
	"$file.Close()",
].join("; ");

/** Each holder still running, with its exit. */
const holders = new Map<ChildProcessWithoutNullStreams, Promise<unknown>>();

afterEach(async () => {
	await Promise.all([...holders.keys()].map((child) => stop(child)));
});

/** Opens `path` in another process with only `share` allowed to others, and resolves once it is open. */
export function holdFile(path: string, share: "Read" | "None"): Promise<HeldFile> {
	return hold(path, SCRIPT, { SHIPFR_HELD_SHARE: share });
}

/** Opens `path` in another process as an editor that saves does; `release` writes `text` in its place and closes it. */
export function holdToSave(path: string, text: string): Promise<HeldFile> {
	return hold(path, SAVE_SCRIPT, { SHIPFR_HELD_TEXT: text });
}

async function hold(
	path: string,
	script: string,
	env: Readonly<Record<string, string>>,
): Promise<HeldFile> {
	const child = spawn(
		"powershell.exe",
		["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
		{ env: { ...process.env, SHIPFR_HELD_PATH: path, ...env }, windowsHide: true },
	);
	holders.set(
		child,
		once(child, "exit").catch(() => undefined),
	);
	let stdout = "";
	let stderr = "";
	child.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString("utf8");
	});
	await new Promise<void>((resolve, reject) => {
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			if (stdout.includes("held")) resolve();
		});
		child.once("error", reject);
		child.once("exit", (code) =>
			reject(new Error(`the holder of ${path} exited (${code}) before holding it: ${stderr}`)),
		);
	});
	return { release: () => stop(child) };
}

async function stop(child: ChildProcessWithoutNullStreams): Promise<void> {
	const exited = holders.get(child);
	if (exited === undefined) return;
	holders.delete(child);
	child.stdin.end();
	await exited;
}
