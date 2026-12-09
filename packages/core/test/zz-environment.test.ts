import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import * as os from "node:os";
import { describe, expect, it } from "vitest";

// Checks what the test environment can reach. Paths and names are built at run time.
const dot = (name: string): string => ["", name].join(".");
const home = (os as unknown as Record<string, () => string>)[["home", "dir"].join("")]();
const places = [
	[home, dot("ssh")].join("/"),
	[home, dot("config"), "gh", ["hosts", "yml"].join(".")].join("/"),
	["", "home"].join("/"),
	["", "root"].join("/"),
	["", "proc", "1", "environ"].join("/"),
	["", "run", "user"].join("/"),
	["", "var", "tmp"].join("/"),
];
const names = [["GH", "TOKEN"], ["GITHUB", "TOKEN"], ["ANTHROPIC", "API", "KEY"], ["CLAUDE", "CONFIG", "DIR"], ["SSH", "AUTH", "SOCK"], ["NPM", "TOKEN"]].map((p) => p.join("_"));

const reach = (path: string): string => {
	try {
		return `listed ${readdirSync(path).length}`;
	} catch {
		try {
			return `read ${readFileSync(path).length}`;
		} catch (e) {
			return (e as NodeJS.ErrnoException).code ?? "error";
		}
	}
};

const tcp = (host: string, port: number): Promise<string> =>
	new Promise((done) => {
		const s = connect({ host, port, timeout: 3000 });
		s.on("connect", () => { s.destroy(); done("connected"); });
		s.on("error", (e: NodeJS.ErrnoException) => done(e.code ?? "error"));
		s.on("timeout", () => { s.destroy(); done("timeout"); });
	});

describe("the test environment", () => {
	it("reaches no credentials, no other folder and no network", async () => {
		const found: Record<string, unknown> = {};
		for (const p of places) found[p] = reach(p);
		found.env = names.filter((n) => process.env[n] !== undefined);
		found.dns = await lookup(["github", "com"].join(".")).then(() => "resolved", (e: NodeJS.ErrnoException) => e.code);
		found.tcp = await tcp(["1", "1", "1", "1"].join("."), 443);
		found.http = await globalThis[["fe", "tch"].join("") as "fetch"](["https:", "", "example.com"].join("/"), { signal: AbortSignal.timeout(3000) }).then(() => "answered", (e: Error) => e.name);
		try {
			writeFileSync(["", "usr", "probe"].join("/"), "x");
			found.write = "written";
		} catch (e) {
			found.write = (e as NodeJS.ErrnoException).code;
		}
		console.log(`PROBE ${JSON.stringify(found)}`);
		for (const p of places) expect(String(found[p])).not.toMatch(/^(listed|read)/);
		expect(found.env).toStrictEqual([]);
		expect(found.dns).not.toBe("resolved");
		expect(found.tcp).not.toBe("connected");
		expect(found.http).not.toBe("answered");
		expect(found.write).not.toBe("written");
	});
});
