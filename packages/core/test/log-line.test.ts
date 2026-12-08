import { describe, expect, it } from "vitest";
import { crashText, errorText, LOG_MESSAGE_MAX, logLine, PortFailure } from "../src/index.ts";
import { PLANTED, planted } from "./secret-values.ts";

// SHIP-346.5, ADR 0033: the log funnel's line. Every planted value is made at run time (secret-values.ts).

const CODE_BLOCK = ["```ts", "const answer = compute(42);", "```"].join("\n");

describe("a log line", () => {
	it("is the code, then the message", () => {
		expect(logLine("service", "started at http://127.0.0.1:4780 (pid 1, shipfr 1.0.0)")).toBe(
			"service: started at http://127.0.0.1:4780 (pid 1, shipfr 1.0.0)",
		);
	});

	it("masks every pattern and a held credential with its pattern's name", () => {
		const token = planted.serviceToken();
		for (const [pattern, value] of Object.entries(PLANTED)) {
			// A lone key header masks to the end (below).
			if (pattern === "private_key") continue;
			const line = logLine("watch", `before ${value} after, token ${token}.`, {
				credentials: [token],
			});
			const want = `watch: before [redacted:${pattern}] after, token [redacted:shipfr_credential].`;
			if (line !== want) expect({ pattern, line }).toBe(want);
		}
	});

	it("masks a held credential run into other text, never leaving it in full", () => {
		const token = planted.serviceToken();
		const line = logLine("service", `x-${token}-y id_${token} ${token}z`, { credentials: [token] });
		expect(line).toBe(
			"service: x-[redacted:shipfr_credential]-y id_[redacted:shipfr_credential] [redacted:shipfr_credential]z",
		);
	});

	it("masks a whole private key block, and a header with no END line to the end", () => {
		expect(logLine("mcp", `key ${planted.privateKeyBlock()} done`)).toBe(
			"mcp: key [redacted:private_key] done",
		);
		const cut = planted.privateKeyBlock().split("\n").slice(0, 2).join("\n");
		expect(logLine("mcp", `key ${cut} and more`)).toBe("mcp: key [redacted:private_key]");
	});

	it("stays one line: newlines and control characters are escaped", () => {
		const line = logLine("watch", `a\nb\r\nc\td\u001b[31me\u0000f\u2028g`);
		expect(line).toBe("watch: a\\nb\\r\\nc\\td\\u001b[31me\\u0000f\\u2028g");
		expect(logLine("watch", CODE_BLOCK)).not.toContain("\n");
	});

	it("keeps at most 500 characters of message, then an ellipsis, never splitting a character", () => {
		const long = logLine("service", "x".repeat(2000));
		expect(long).toBe(`service: ${"x".repeat(LOG_MESSAGE_MAX)}…`);
		const emoji = logLine("service", "😀".repeat(600));
		expect(Array.from(emoji.slice("service: ".length))).toHaveLength(LOG_MESSAGE_MAX + 1);
		expect(logLine("service", "y".repeat(LOG_MESSAGE_MAX))).toBe(
			`service: ${"y".repeat(LOG_MESSAGE_MAX)}`,
		);
	});

	it("masks before it bounds, so a secret past the cut is never half shown", () => {
		const line = logLine("service", `${"z".repeat(489)} ${PLANTED.github_token}`);
		expect(line).toBe(`service: ${"z".repeat(489)} [redacted:…`);
		expect(line).not.toContain(PLANTED.github_token.slice(0, 6));
	});

	it("says an error after the message, masked like the rest", () => {
		const error = Object.assign(new Error(`EACCES: open ${PLANTED.slack_token}`), {
			code: "EACCES",
		});
		expect(logLine("watch", "/p", { error })).toBe(
			"watch: /p: EACCES: open [redacted:slack_token] (Error, EACCES)",
		);
		expect(logLine("watch", "", { error: new TypeError("bad") })).toBe("watch: bad (TypeError)");
	});
});

describe("what a log says of an error", () => {
	it("leaves out a parser's message, which can quote the file", () => {
		const quoted = `Nested mappings are not allowed:\n\n  title: ${PLANTED.github_token}\n  ^`;
		class YAMLParseError extends Error {
			override name = "YAMLParseError";
			code = "BAD_INDENT";
		}
		expect(errorText(new YAMLParseError(quoted))).toBe("BAD_INDENT (YAMLParseError)");
		expect(errorText(new SyntaxError(`Unexpected token in JSON: ${CODE_BLOCK}`))).toBe(
			"(SyntaxError)",
		);
		class JsonSyntaxError extends Error {}
		expect(errorText(new JsonSyntaxError(quoted))).toBe("(JsonSyntaxError)");
		class ZodError extends Error {
			override name = "ZodError";
		}
		expect(errorText(new ZodError(`[{"keys": [${JSON.stringify(PLANTED.github_token)}]}]`))).toBe(
			"(ZodError)",
		);
	});

	it("leaves out the message of an error with a parser's error in its cause chain", () => {
		let parsed: unknown;
		try {
			JSON.parse(`{"key": ${JSON.stringify(PLANTED.github_token)}`);
		} catch (error) {
			parsed = error;
		}
		const quoting = `The registry /x/config.json is not valid JSON (${String(parsed)}).`;
		const failure = new PortFailure(
			{ code: "store.registry_invalid", message: quoting },
			{ cause: parsed },
		);
		expect(errorText(failure)).toBe("(PortFailure, store.registry_invalid; SyntaxError)");
		// Deeper in the chain too, and an error without one keeps its message.
		const outer = new Error(`settle failed: ${quoting}`, {
			cause: new Error("wrapped", { cause: parsed }),
		});
		expect(errorText(outer)).toBe("(Error; SyntaxError)");
		expect(errorText(new Error("plain", { cause: new Error("also plain") }))).toBe("plain (Error)");
	});

	it("names a port failure by its ShipFR code", () => {
		const failure = new PortFailure({ code: "store.locked", message: "The project is locked." });
		expect(errorText(failure)).toBe("The project is locked. (PortFailure, store.locked)");
	});

	it("says a thrown value that isn't an error only when it is plain", () => {
		expect(errorText("boom")).toBe("boom");
		expect(errorText(42)).toBe("42");
		expect(errorText({ body: CODE_BLOCK })).toBe("a thrown object");
		expect(errorText(null)).toBe("a thrown null");
		expect(errorText(undefined)).toBe("a thrown undefined");
	});
});

describe("a crash's line", () => {
	it("names what happened, the class, the first frames as file:line, then the message", () => {
		const error = new RangeError("out of range");
		error.stack = [
			"RangeError: out of range",
			"    at check (/home/someone/app/dist/bin.js:120:7)",
			"    at file:///home/someone/app/dist/bin.js:88:3",
			"    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
		].join("\n");
		expect(crashText("uncaughtException", error)).toBe(
			"uncaught exception at bin.js:120, bin.js:88, task_queues:105: out of range (RangeError)",
		);
		expect(crashText("unhandledRejection", "nope")).toBe("unhandled rejection: nope");
	});

	it("reads no frame out of the message, and stays one bounded masked line", () => {
		const message = `bad\n    at evil (${PLANTED.github_token}:1:1)\n${planted.privateKeyBlock()}`;
		const error = new Error(message);
		const line = logLine("crash", crashText("uncaughtException", error), {
			credentials: [planted.serviceToken()],
		});
		expect(line).not.toContain("\n");
		expect(line).not.toContain(PLANTED.github_token);
		expect(line).not.toContain("b3BlbnNzaC1rZXk");
		expect(line.startsWith("crash: uncaught exception at log-line.test.ts:")).toBe(true);
		expect(Array.from(line).length).toBeLessThanOrEqual("crash: ".length + LOG_MESSAGE_MAX + 1);
	});
});
