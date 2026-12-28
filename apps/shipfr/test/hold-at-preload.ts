// Tests only: holds one `shipfr` process at one moment, for as long as the test wants and no longer. It writes its pid to
// `<TEST_HOLD>.at` there and goes on once `<TEST_HOLD>.go` is there, so no test guesses at a time.
// TEST_HOLD_AT is `<word>@<moment>`: the process is the first whose command line has the word, and the moment is
// `start` (none of ShipFR's code has run) or `<call>:<file>:<nth>`, right before that call: `read` or `create` of a file
// of that name, or `rename` to it. Loaded with `--import`, through NODE_OPTIONS. A replacement hands its service no variable
// of the starter's that begins with SHIPFR_, so these don't.
import { existsSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import process from "node:process";
import { isMainThread } from "node:worker_threads";

const hold = process.env.TEST_HOLD;
const [word = "", moment = ""] = (process.env.TEST_HOLD_AT ?? "").split("@");

function wait(): void {
	try {
		// The first to come: another process of the same test goes on.
		writeFileSync(`${hold}.at`, String(process.pid), { flag: "wx" });
	} catch {
		return;
	}
	const cell = new Int32Array(new SharedArrayBuffer(4));
	while (!existsSync(`${hold}.go`)) Atomics.wait(cell, 0, 0, 20);
}

if (isMainThread && hold !== undefined && process.argv.includes(word)) {
	if (moment === "start") wait();
	const seen = new Map<string, number>();
	const meet = (call: string, path: unknown): void => {
		const at = `${call}:${basename(String(path))}`;
		const nth = (seen.get(at) ?? 0) + 1;
		seen.set(at, nth);
		if (`${at}:${nth}` === moment) wait();
	};
	const { open, readFile, rename } = fs;
	fs.readFile = ((path: string, ...rest: []) => {
		meet("read", path);
		return readFile(path, ...rest);
	}) as typeof fs.readFile;
	fs.open = ((path: string, flags: string, ...rest: []) => {
		if (flags === "wx") meet("create", path);
		return open(path, flags, ...rest);
	}) as typeof fs.open;
	fs.rename = (from, to) => {
		meet("rename", to);
		return rename(from, to);
	};
	syncBuiltinESMExports();
}
