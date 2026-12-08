import { describe, expect, it } from "vitest";
import {
	createLogFunnel,
	funnelledOutput,
	type LogFunnel,
	logModeOf,
	routeConsole,
} from "../src/log-funnel.ts";
import { GITHUB_TOKEN, PRIVATE_KEY_BLOCK } from "./secret-values.ts";

// SHIP-346.5, ADR 0033: the app's log funnel, after review r1 of PR 245: each process's form, a crash line that is
// written at once and never throws, a library's console output and the CLI's output in a service routed through it.

const NOW = new Date("2026-12-08T10:00:00.000Z");
const TOKEN = ["q7Rk2", "Vx_9LmWp3", "Tz8sYb-1NcDf6Hg4", "JaQeUo0iXwZ5"].join("");

function funnel(mode: LogFunnel["mode"]): {
	logs: LogFunnel;
	written: string[];
	synced: string[];
} {
	const written: string[] = [];
	const synced: string[] = [];
	const logs = createLogFunnel((text) => written.push(text), {
		mode,
		now: () => NOW,
		writeSync: (text) => synced.push(text),
	});
	logs.hold(TOKEN);
	return { logs, written, synced };
}

describe("a process's log mode", () => {
	it("is the service's for a foreground service, MCP's for mcp start, and the CLI's otherwise", () => {
		expect(logModeOf(["service", "start", "--foreground", "--port", "4780"])).toBe("service");
		expect(logModeOf(["service", "start", "--port", "4780", "--foreground"])).toBe("service");
		expect(logModeOf(["mcp", "start", "--actor", "dana"])).toBe("mcp");
		expect(logModeOf(["service", "start"])).toBe("cli");
		expect(logModeOf(["mcp", "setup"])).toBe("cli");
		expect(logModeOf(["issue", "list", "--json"])).toBe("cli");
	});
});

describe("a crash line", () => {
	it("takes MCP's form under mcp start, and is written synchronously, not through the stream", () => {
		const { logs, written, synced } = funnel("mcp");
		logs.crash("uncaughtException", new TypeError(`boom ${GITHUB_TOKEN} ${TOKEN}`));
		expect(written).toStrictEqual([]);
		expect(synced).toHaveLength(1);
		expect(synced[0]).toMatch(
			/^shipfr crash: uncaught exception at log-funnel\.test\.ts:\d+.*: boom \[redacted:github_token\] \[redacted:shipfr_credential\] \(TypeError\)\n$/,
		);
	});

	it("takes the service's form in the service and the CLI", () => {
		for (const mode of ["service", "cli"] as const) {
			const { logs, synced } = funnel(mode);
			logs.crash("unhandledRejection", "nope");
			expect(synced).toStrictEqual(["2026-12-08T10:00:00.000Z crash: unhandled rejection: nope\n"]);
		}
	});

	it("never throws: an error that can't be described leaves only what happened", () => {
		const { logs, synced } = funnel("service");
		const error = new Error(`hidden ${GITHUB_TOKEN}`);
		Object.defineProperty(error, "stack", {
			get() {
				throw new Error(`the getter quotes ${GITHUB_TOKEN}`);
			},
		});
		expect(() => logs.crash("uncaughtException", error)).not.toThrow();
		expect(synced).toStrictEqual([
			"2026-12-08T10:00:00.000Z crash: uncaught exception (the error could not be described)\n",
		]);
	});
});

describe("a library's console output", () => {
	it("is one funnelled line per call: masked, one line, the error said as the funnel says errors", () => {
		const { logs, written } = funnel("service");
		const target = {
			error: (..._args: unknown[]) => undefined,
			warn: (..._args: unknown[]) => undefined,
			info: (..._args: unknown[]) => undefined,
			log: (..._args: unknown[]) => undefined,
			debug: (..._args: unknown[]) => undefined,
			trace: (..._args: unknown[]) => undefined,
		};
		routeConsole(target, logs.line);
		const failed = new Error(`write after end ${TOKEN}`);
		target.error(failed);
		target.warn("deprecated:", { key: GITHUB_TOKEN });
		target.log(`key\n${PRIVATE_KEY_BLOCK}`);
		target.error("parse:", new SyntaxError(`Unexpected token in ${GITHUB_TOKEN}`));
		expect(written).toStrictEqual([
			"2026-12-08T10:00:00.000Z console: write after end [redacted:shipfr_credential] (Error)\n",
			"2026-12-08T10:00:00.000Z console: deprecated: { key: '[redacted:github_token]' }\n",
			"2026-12-08T10:00:00.000Z console: key\\n[redacted:private_key]\n",
			"2026-12-08T10:00:00.000Z console: parse: (SyntaxError)\n",
		]);
	});

	it("takes MCP's form under mcp start", () => {
		const { logs, written } = funnel("mcp");
		logs.line(
			"warning",
			"",
			Object.assign(new Error("SQLite is experimental"), { name: "ExperimentalWarning" }),
		);
		expect(written).toStrictEqual([
			"shipfr warning: SQLite is experimental (ExperimentalWarning)\n",
		]);
	});
});

describe("the CLI's output in the service", () => {
	it("goes through the funnel line by line", () => {
		const { logs, written } = funnel("service");
		funnelledOutput(logs.service).write(
			`error: The service could not use /data/${GITHUB_TOKEN}/service. (service.start_failed)\nhint: Fix it.\n`,
		);
		expect(written).toStrictEqual([
			"2026-12-08T10:00:00.000Z service: error: The service could not use /data/[redacted:github_token]/service. (service.start_failed)\n",
			"2026-12-08T10:00:00.000Z service: hint: Fix it.\n",
		]);
	});
});
