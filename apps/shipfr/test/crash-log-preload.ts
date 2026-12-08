// Tests only, never shipped: loaded with `--import` (through NODE_OPTIONS) into a background service by
// private-logs.test.ts. When SHIPFR_TEST_THROW is set and the test writes `throw-now` in the data folder, it throws
// (`exception`) or rejects (`rejection`) once, with a message of several lines that holds planted secrets and the live
// service token, so the test can read how bin.ts's handlers log it. Every other process it loads into is left alone.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { GITHUB_TOKEN, PRIVATE_KEY_BLOCK } from "./secret-values.ts";

const kind = process.env.SHIPFR_TEST_THROW ?? "";
const data = process.env.SHIPFR_HOME ?? "";
if (kind !== "" && data !== "" && process.argv.includes("--foreground")) {
	const timer = setInterval(() => {
		if (!existsSync(join(data, "throw-now"))) return;
		clearInterval(timer);
		const { token } = JSON.parse(readFileSync(join(data, "service", "service.json"), "utf8")) as {
			token: string;
		};
		const message = ["a crash", GITHUB_TOKEN, PRIVATE_KEY_BLOCK, `token ${token}`].join("\n");
		if (kind === "exception") throw new TypeError(message);
		void Promise.reject(new RangeError(message));
	}, 20);
}
