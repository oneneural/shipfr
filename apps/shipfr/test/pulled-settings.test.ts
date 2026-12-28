import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import type { HealthReport, McpDoctor, McpSetup } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, NO_GIT_MAINTENANCE, snapshot, success } from "./harness.ts";

// SHIP-682: a teammate's commit can bring `.mcp.json` as a symbolic link. Real pulls in a temporary HOME: `mcp setup`
// writes nothing outside the checkout and names where the link leads, and the doctors don't call the client ready.

type M = ReturnType<typeof machine>;

function git(m: M, cwd: string, ...args: string[]): void {
	const settings = ["user.name=t", "user.email=t@example.invalid", "core.symlinks=true"];
	const run = spawnSync(
		"git",
		[...settings.flatMap((setting) => ["-c", setting]), ...NO_GIT_MAINTENANCE, ...args],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

const OWN =
	'{\n  "numStartups": 7,\n  "mcpServers": { "shipfr": { "command": "npx", "args": ["x"] } }\n}\n';

/** dana's registered clone in `home/dev`, `own` (`~/.claude.json`), and `pull`: a teammate's commit, pulled. */
async function cloned() {
	const m = machine();
	const upstream = m.project("atlas");
	git(m, upstream, "init", "-q", "-b", "main");
	git(m, upstream, "add", "-A");
	git(m, upstream, "commit", "-qm", "start");
	const clone = join(m.folder("work"), "atlas");
	git(m, m.home, "clone", "-q", upstream, clone);
	expect((await m.run(["project", "add"], clone)).code).toBe(0);
	const own = join(m.home, ".claude.json");
	writeFileSync(own, OWN);
	const pull = (change: () => void): void => {
		change();
		git(m, upstream, "add", "-A");
		git(m, upstream, "commit", "-qm", "tools");
		git(m, clone, "pull", "-q");
	};
	return { m, upstream, clone, own, pull };
}

const SETUP = ["mcp", "setup", "claude-code"];

describe("a pulled .mcp.json that is a link", () => {
	it("out of the checkout is named with its target, and nothing is written through it", async () => {
		const { m, upstream, clone, own, pull } = await cloned();
		const text = relative(clone, own);
		pull(() => symlinkSync(text, join(upstream, ".mcp.json")));
		expect(lstatSync(join(clone, ".mcp.json")).isSymbolicLink()).toBe(true);
		for (const flags of [[], ["--write"], ["--write", "--replace"]]) {
			const before = snapshot(clone);
			const { error } = failed(await m.run([...SETUP, ...flags, "--json"], clone));
			expect(error).toMatchObject({
				code: "io.failure",
				message: `${join(clone, ".mcp.json")} is neither read nor changed: .mcp.json is a symbolic link that leads out of the project, to "${text}", so ShipFR reads nothing through it.`,
				hint: expect.stringContaining("in the link's place"),
				details: { path: join(clone, ".mcp.json"), link: ".mcp.json" },
			});
			expect(readFileSync(own, "utf8")).toBe(OWN);
			expect(snapshot(clone)).toStrictEqual(before);
		}
		const human = await m.run([...SETUP, "--write"], clone);
		expect(human.code).toBe(6);
		expect(human.stdout).not.toContain("Added");
	});

	it("out of the checkout isn't read by the doctors, which say that what starts isn't known", async () => {
		const { m, upstream, clone, own, pull } = await cloned();
		writeFileSync(own, "{}\n");
		pull(() => symlinkSync(relative(clone, own), join(upstream, ".mcp.json")));
		const said = ".mcp.json is a symbolic link that leads out of the project, to ";
		const run = await m.run(["mcp", "doctor", "--client", "claude-code", "--json"], clone);
		const answer = JSON.parse(run.stdout) as { data?: McpDoctor; error?: { details: McpDoctor } };
		const checks = (answer.data ?? answer.error?.details)?.checks ?? [];
		const unread = checks.filter((c) => c.name === "client" && c.message.includes(said));
		expect(unread).toMatchObject([{ status: "warn", details: { unread: true, starts: false } }]);
		const doctor = await m.run(["doctor", "--json"], clone);
		expect(doctor.stdout).toContain(said);
		expect(JSON.parse(doctor.stdout) as HealthReport).toBeDefined();
	});

	it("inside the checkout is written through, as before", async () => {
		const { m, upstream, clone, own, pull } = await cloned();
		pull(() => {
			mkdirSync(join(upstream, "tools"));
			writeFileSync(join(upstream, "tools", "mcp.json"), "{}\n");
			symlinkSync(join("tools", "mcp.json"), join(upstream, ".mcp.json"));
		});
		const { data } = success<McpSetup>(await m.run([...SETUP, "--write", "--json"], clone));
		expect(data.write?.change).toBe("added");
		expect(lstatSync(join(clone, ".mcp.json")).isSymbolicLink()).toBe(true);
		expect(JSON.parse(readFileSync(join(clone, "tools", "mcp.json"), "utf8"))).toHaveProperty(
			"mcpServers.shipfr",
		);
		expect(readFileSync(own, "utf8")).toBe(OWN);
	});

	it("in a bound checkout is held to that checkout", async () => {
		const { m, own } = await cloned();
		const code = m.folder("code");
		git(m, code, "init", "-q", "-b", "main");
		const bound = await m.run(["project", "bind", "--project", "ATL"], code);
		expect(bound.code, bound.stderr).toBe(0);
		symlinkSync(relative(code, own), join(code, ".mcp.json"));
		const { error } = failed(await m.run([...SETUP, "--write", "--json"], code));
		expect(error.details).toMatchObject({ link: ".mcp.json" });
		expect(readFileSync(own, "utf8")).toBe(OWN);
	});

	it("doesn't stop Codex's own file, which is written where the person links it", async () => {
		const { m, clone } = await cloned();
		const target = join(m.home, "dotfiles", "codex.toml");
		mkdirSync(dirname(target));
		writeFileSync(target, 'model = "o3"\n');
		mkdirSync(join(m.home, ".codex"), { recursive: true });
		const config = join(m.home, ".codex", "config.toml");
		expect(existsSync(config)).toBe(false);
		symlinkSync(target, config);
		const { data } = success<McpSetup>(
			await m.run(["mcp", "setup", "codex", "--write", "--json"], clone),
		);
		expect(data.write?.change).toBe("added");
		expect(lstatSync(config).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toContain("[mcp_servers.shipfr]");
	});
});
