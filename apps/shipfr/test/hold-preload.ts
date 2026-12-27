// Tests only: holds the process's main thread while it decodes a text that says HOLD-HERE, until the file that
// SHIPFR_TEST_HOLD names is there. A file that keeps the service busy, for as long as the test wants and no longer.
// Loaded with `--import`, through NODE_OPTIONS.
import { existsSync } from "node:fs";
import process from "node:process";
import { isMainThread } from "node:worker_threads";

const until = process.env.SHIPFR_TEST_HOLD;
if (isMainThread && until !== undefined) {
	const cell = new Int32Array(new SharedArrayBuffer(4));
	const { decode } = TextDecoder.prototype;
	TextDecoder.prototype.decode = function (...given): string {
		const text = decode.apply(this, given);
		if (text.includes("HOLD-HERE")) {
			while (!existsSync(until)) Atomics.wait(cell, 0, 0, 20);
		}
		return text;
	};
}
