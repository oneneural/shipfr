// Tests only, never shipped: loaded with `--import` (through NODE_OPTIONS) by private-logs.test.ts, into a background
// service (once the test writes `throw-now` in the data folder) or into `shipfr mcp start` (at once). As
// SHIPFR_TEST_THROW says, it throws (`exception`), rejects (`rejection`), or writes as a library would, through the
// console and a Node warning (`console`), each time with text of several lines that holds planted secrets and, in the
// service, the live service token, so the test can read how bin.ts's funnel logs it. Every other process it loads into
// is left alone.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { GITHUB_TOKEN, PRIVATE_KEY_BLOCK } from "./secret-values.ts";

const kind = process.env.SHIPFR_TEST_THROW ?? "";
const data = process.env.SHIPFR_HOME ?? "";
const args = process.argv.slice(2);
const service = args.includes("--foreground");
const mcp = args[0] === "mcp" && args[1] === "start";

function act(token: string): void {
	const message = ["a crash", GITHUB_TOKEN, PRIVATE_KEY_BLOCK, `token ${token}`].join("\n");
	if (kind === "exception") throw new TypeError(message);
	if (kind === "rejection") {
		void Promise.reject(new RangeError(message));
		return;
	}
	// As a library's default logging would: a failed response's error, a value, and a warning.
	const library = globalThis.console;
	const [error, log] = ["error", "log"] as const;
	library[error]("library:", new Error(message));
	library[log]({ key: GITHUB_TOKEN, token });
	const warn = "emitWarning";
	process[warn](message, "PlantedWarning");
}

if (kind !== "" && mcp) {
	setTimeout(() => act("none"), 200);
} else if (kind !== "" && data !== "" && service) {
	// Only the service that service.json names acts: a child that lost its port to a held one, whose start the harness
	// retries on the next port, never held the token (review r2). Unref'd, so that child still exits as it would.
	const timer = setInterval(() => {
		if (!existsSync(join(data, "throw-now"))) return;
		const record = ownRecord();
		if (record === undefined) return;
		clearInterval(timer);
		act(record.token);
	}, 20);
	timer.unref();
}

/** service.json when it names this process; undefined before it is written whole, or when it names another. */
function ownRecord(): { token: string } | undefined {
	try {
		const record = JSON.parse(readFileSync(join(data, "service", "service.json"), "utf8")) as {
			pid?: unknown;
			token?: unknown;
		};
		return record.pid === process.pid && typeof record.token === "string"
			? { token: record.token }
			: undefined;
	} catch {
		return undefined;
	}
}
