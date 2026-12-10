// Tests only, never shipped: loaded with `--import` into every `shipfr` run of the harness (service-harness.ts), so a
// run still going at the harness's timeout says where it was. The third Windows run had `shipfr project add` print
// its result and still run at 30 s, with nothing to say why. This writes to fd 3, a pipe only the harness reads, never
// to stdout or stderr, and only while SHIPFR_TEST_TRACE names when to start looking (in ms):
//
// - `<ms> drained`: the event loop had nothing left to run (Node's beforeExit);
// - `<ms> exit <code>`: the exit event, after which only Node's own teardown runs (such as writing its compile cache);
// - `<ms> open <resources>`: still running then, and what kept the event loop open, every 5 s from SHIPFR_TEST_TRACE ms
//   (Node's own names: the process's stdio pipes are PipeWrap too, a child is ProcessWrap, a file call FSReqCallback).
//
// No line after the output and none of these: the main thread was blocked in a synchronous call.
import { writeSync } from "node:fs";
import process from "node:process";

/** The descriptor the harness reads the trace from (spawnSync's fourth pipe). */
const TRACE_FD = 3;
/** How often a run still going is looked at again, once it has run SHIPFR_TEST_TRACE ms. */
const AGAIN_MS = 5_000;

const after = Number(process.env.SHIPFR_TEST_TRACE ?? "");
if (Number.isInteger(after) && after > 0) {
	const began = performance.now();
	const line = (text: string): void => {
		try {
			writeSync(TRACE_FD, `${Math.round(performance.now() - began)} ${text}\n`);
		} catch {
			// No trace pipe (a run outside the harness): nothing to tell.
		}
	};
	let drained = false;
	process.on("beforeExit", () => {
		if (drained) return;
		drained = true;
		line("drained");
	});
	process.on("exit", (code) => line(`exit ${code}`));
	// Unref'd, so the look never keeps a run going, and what it lists (only what keeps the loop open) leaves it out.
	const look = (): void => {
		line(`open ${process.getActiveResourcesInfo().join(", ") || "nothing"}`);
		setTimeout(look, AGAIN_MS).unref();
	};
	setTimeout(look, after).unref();
}
