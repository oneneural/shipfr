import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { SiteExport, SiteManifest } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { ctrlC } from "../../../test/ctrl-c.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { bin } from "./service-harness.ts";
import { brokenLinks, filesUnder, HOSTILE, PNG, siteProject } from "./site-fixture.ts";
import { tilded } from "./tilde.ts";

// SHIP-357.8, ADR 0034: `shipfr export site` writes the selected issues, documents and decisions as static pages whose
// links stay inside the folder (AC-1); the same selection gives the same bytes, and an existing target, a planted
// secret and an empty selection each refuse and leave nothing (AC-3). The pages in Chrome: web-site.test.ts (AC-2).

const SELECT = ["--status", "done", "--docs", "docs/guide.md", "--decisions", "--comments"];

describe("shipfr export site", () => {
	it("writes the selection, and every link in it resolves inside the folder or is http(s) (AC-1)", async () => {
		const m = machine();
		const root = await siteProject(m);
		const before = snapshot(root);
		const target = join(m.root, "site");
		const run = await m.run([
			"export",
			"site",
			"--project",
			"ATL",
			...SELECT,
			"--output",
			target,
			"--json",
		]);
		expect(run.code, run.stderr).toBe(0);
		expect(snapshot(root)).toStrictEqual(before);
		const result = success<SiteExport>(run).data;
		expect(result).toMatchObject({
			output: target,
			title: "Atlas",
			issues: 1,
			documents: 2,
			images: 1,
		});

		const decision =
			filesUnder(root).find((path) => /decision-1/.test(path) || /use-links/.test(path)) ?? "";
		const decisionPage = `docs/${decision.replace(/\.md$/, ".html")}`;
		expect(filesUnder(target)).toEqual(
			[
				"assets/docs/flow.png",
				decisionPage,
				"docs/docs/guide.html",
				"index.html",
				"issues/ATL-1.html",
				"shipfr-site.json",
			].sort(),
		);
		expect(readFileSync(join(target, "assets", "docs", "flow.png"))).toEqual(PNG);
		expect(brokenLinks(target)).toEqual([]);

		const manifest = JSON.parse(
			readFileSync(join(target, "shipfr-site.json"), "utf8"),
		) as SiteManifest;
		expect(manifest.left_out).toEqual([
			{ target: "docs/hidden.md", kind: "document", from: ["docs/docs/guide.html"] },
			{ target: "https://example.com/remote.png", kind: "image", from: ["docs/docs/guide.html"] },
			{ target: "ATL-2", kind: "issue", from: ["issues/ATL-1.html"] },
		]);
		const listed = Object.fromEntries(manifest.files.map((file) => [file.path, file.size]));
		for (const path of filesUnder(target).filter((each) => each !== "shipfr-site.json")) {
			expect(listed[path], path).toBe(statSync(join(target, path)).size);
		}

		const issue = readFileSync(join(target, "issues", "ATL-1.html"), "utf8");
		expect(issue).toContain('href="../docs/docs/guide.html#md-install-it"');
		expect(issue).toContain(
			'<span data-left-out="issue" title="Not in this snapshot">ATL-2</span>',
		);
		expect(issue).toContain("Shipped, see");
		const guide = readFileSync(join(target, "docs", "docs", "guide.html"), "utf8");
		expect(guide).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(guide).toContain("graph TD; A--&gt;B");
		expect(guide).toContain('href="https://example.com/page"');
		for (const page of filesUnder(target).filter((path) => path.endsWith(".html"))) {
			const html = readFileSync(join(target, page), "utf8");
			expect(html, page).not.toContain("style=");
			expect(html, page).not.toContain("<button");
			expect(html, page).not.toContain(root);
			expect(html.match(/<script/g)?.length ?? 0, page).toBe(page === "index.html" ? 2 : 0);
		}
	});

	it.each([
		["quotes", `${">".repeat(8000)} [plan](guide.md)`],
		["lists", `${"- ".repeat(4000)}[plan](guide.md)`],
		["emphasis", `${"*a ".repeat(4000)}${"b* ".repeat(4000)}`],
	])(
		"writes a document of very many nested %s as its text, and names it (SHIP-711)",
		async (_, body) => {
			const m = machine();
			const root = await siteProject(m);
			writeFileSync(join(root, "docs", "deep.md"), `# Deep\n\n${body}\n\nThe <b>end</b>.\n`);
			const target = join(m.root, "site");
			const run = await m.run(
				["export", "site", "--docs", "docs/deep.md", "docs/guide.md", "--output", target, "--json"],
				root,
			);
			expect(run.code, run.stderr).toBe(0);
			expect(success<SiteExport>(run).meta.warnings.map((each) => each.message)).toEqual([
				expect.stringMatching(/^docs\/deep\.md can't be drawn/),
			]);
			const page = readFileSync(join(target, "docs", "docs", "deep.html"), "utf8");
			expect(page).toContain("The &lt;b&gt;end&lt;/b&gt;.</div>");
			expect(page).toContain('<div class="undrawn">');
			expect(readFileSync(join(target, "docs", "docs", "guide.html"), "utf8")).not.toContain(
				'<div class="undrawn">',
			);
		},
	);

	it("gives the same bytes for the same selection, each file the newest record's time (AC-3)", async () => {
		const m = machine();
		await siteProject(m);
		const one = join(m.root, "one");
		const two = join(m.root, "two");
		for (const output of [one, two]) {
			const run = await m.run([
				"export",
				"site",
				"--project",
				"ATL",
				...SELECT,
				"--output",
				output,
			]);
			expect(run.code, run.stderr).toBe(0);
		}
		const bytes = (folder: string) =>
			Object.fromEntries(
				filesUnder(folder).map((path) => [path, readFileSync(join(folder, path))]),
			);
		expect(bytes(two)).toEqual(bytes(one));
		const times = new Set(
			filesUnder(one).map((path) => statSync(join(one, path)).mtime.toISOString()),
		);
		expect(times.size).toBe(1);
	});

	it("keeps a record whose text could close a script as text, and finds it in the index's data", async () => {
		const m = machine();
		await siteProject(m);
		const target = join(m.root, "site");
		const run = await m.run([
			"export",
			"site",
			"--project",
			"ATL",
			"--all-issues",
			"--output",
			target,
		]);
		expect(run.code, run.stderr).toBe(0);
		const index = readFileSync(join(target, "index.html"), "utf8");
		expect(index.match(/<script type="application\/json"/g)).toHaveLength(1);
		expect(index).not.toContain("<img");
		const data = /<script type="application\/json" id="search-index">(.*?)<\/script>/s.exec(
			index,
		)?.[1];
		const entries = JSON.parse(data ?? "[]") as { id: string; title: string; text: string }[];
		expect(entries.find((entry) => entry.id === "ATL-2")?.title).toBe(`Hostile ${HOSTILE}`);
		expect(readFileSync(join(target, "issues", "ATL-2.html"), "utf8")).not.toContain("<img");
	});

	it("refuses an empty selection, an existing target and a planted secret, leaving nothing (AC-3)", async () => {
		const m = machine();
		const root = await siteProject(m);
		const target = join(m.root, "site");
		const p = ["--project", "ATL", "--output", target, "--json"];

		const none = await m.run(["export", "site", ...p]);
		expect(none.code).toBe(2);
		expect(failed(none).error.code).toBe("invalid_input");

		const token = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
		writeFileSync(join(root, "docs", "keys.md"), `# Keys\n\nUse ${token} for now.\n`);
		const secret = await m.run(["export", "site", ...p, "--docs", "docs"]);
		expect(secret.code).toBe(5);
		expect(failed(secret).error).toMatchObject({
			code: "content.secret",
			details: { path: "docs/keys.md", pattern: "github_token", line: 3 },
		});
		expect(secret.stdout).not.toContain(token);
		expect(readdirSync(m.root).filter((name) => name.includes("site"))).toEqual([]);

		const allowed = await m.run(["export", "site", ...p, "--docs", "docs", "--allow-secret"]);
		expect(allowed.code, allowed.stderr).toBe(0);
		expect(success<SiteExport>(allowed).data.allowed_secrets).toMatchObject([
			{ path: "docs/docs/keys.html", pattern: "github_token" },
			{ path: "index.html", pattern: "github_token" },
		]);
		const before = snapshot(target);
		const exists = await m.run(["export", "site", ...p, "--all-issues"]);
		expect(exists.code).toBe(4);
		expect(failed(exists).error.code).toBe("export.exists");
		expect(snapshot(target)).toStrictEqual(before);
		expect(readdirSync(m.root).filter((name) => name.includes("site"))).toEqual(["site"]);
	});

	it("says what it wrote, for a person", async () => {
		const m = machine();
		await siteProject(m);
		const run = await m.run(
			["export", "site", "--project", "ATL", "--issues", "ATL-1", "--output", "out-site"],
			m.home,
		);
		expect(run.code, run.stderr).toBe(0);
		expect(run.stdout).toContain(
			`Exported Atlas to ${tilded("out-site")}: 1 issue, 0 documents, 1 image.`,
		);
		expect(run.stdout).toContain("index.html in a browser");
		expect(run.stdout).toContain("ATL-2");
	});

	it("leaves out a document it can't read, naming it, and links and searches pages named with # and ? (review r1)", async () => {
		const m = machine();
		const root = await siteProject(m);
		writeFileSync(join(root, "docs", "100% done.md"), "# Done\n\nAll of it.\n");
		// A Windows file name can hold no `?`, so there the page's name has only the `#`.
		const [odd, encoded] = process.platform === "win32" ? ["q#a", "q%23a"] : ["q#a?", "q%23a%3F"];
		writeFileSync(
			join(root, "docs", `${odd}.md`),
			"# Odd name\n\nBefore <!-- never closed\n\nAfter it.\n",
		);
		const target = join(m.root, "site");
		const run = await m.run([
			"export",
			"site",
			"--project",
			"ATL",
			"--docs",
			"docs",
			"--output",
			target,
			"--json",
		]);
		expect(run.code, run.stderr).toBe(0);
		const warnings = success<SiteExport>(run).meta?.warnings ?? [];
		expect(
			warnings.map((warning) => [warning.code, warning.message.split(" was")[0]]),
		).toContainEqual(["file.unreadable", "docs/100% done.md"]);
		expect(filesUnder(target)).toContain(`docs/docs/${odd}.html`);
		expect(brokenLinks(target)).toEqual([]);
		const index = readFileSync(join(target, "index.html"), "utf8");
		expect(index).toContain(`href="docs/docs/${encoded}.html"`);
		expect(index).toContain(
			`"page":"docs/docs/${encoded}.html","text":"Odd name\\nBefore \\u003c!-- never closed\\nAfter it."`,
		);
	});

	it("leaves nothing at the target when Ctrl-C or SIGTERM stops it, and the next export clears a killed one's folder (review r1)", async () => {
		const m = machine();
		await siteProject(m);
		const windows = process.platform === "win32";
		/** Starts an export, signals it once its hidden folder appears, and answers how it ended. */
		const stopped = async (target: string, signal: NodeJS.Signals) => {
			// On Windows a kill runs no handler, whatever its signal, so there Ctrl-C is a real one.
			const keys = windows && signal === "SIGINT" ? await ctrlC() : null;
			const child = spawn(
				process.execPath,
				[
					bin,
					"export",
					"site",
					"--project",
					"ATL",
					"--all-issues",
					"--docs",
					"docs",
					"--output",
					target,
				],
				{
					cwd: m.home,
					env: childEnv({
						PATH: process.env.PATH,
						HOME: m.home,
						SHIPFR_HOME: m.data,
						NO_COLOR: "1",
					}),
					stdio: ["ignore", "ignore", "pipe"],
					windowsHide: true,
				},
			);
			let stderr = "";
			child.stderr.on("data", (chunk: Buffer) => {
				stderr += chunk.toString("utf8");
			});
			const ended = new Promise<{ code: number | null; by: string | null; stderr: string }>(
				(done) => child.on("close", (code, by) => done({ code, by, stderr })),
			);
			await keys?.join(child.pid ?? 0);
			const mark = `.site-${signal}.${child.pid}.`;
			let seen = false;
			const deadline = Date.now() + 30_000;
			while (!seen && Date.now() < deadline && child.exitCode === null) {
				seen = readdirSync(m.root).some((name) => name.startsWith(mark));
				if (seen && keys !== null) await keys.press();
				else if (seen) child.kill(signal);
				else await new Promise((next) => setImmediate(next));
			}
			const end = await ended;
			expect(seen, `${signal}: the export finished before its hidden folder was seen`).toBe(true);
			return end;
		};
		// Windows has no SIGTERM to send: a program there ends another only by terminating it, as SIGKILL does below.
		for (const signal of windows ? (["SIGINT"] as const) : (["SIGINT", "SIGTERM"] as const)) {
			// The export's handler clears up, then ends its own process by the signal: on Windows that is exit code 1.
			expect(await stopped(join(m.root, `site-${signal}`), signal)).toEqual(
				windows ? { code: 1, by: null, stderr: "" } : { code: null, by: signal, stderr: "" },
			);
			expect(readdirSync(m.root).filter((name) => name.includes(`site-${signal}`))).toEqual([]);
		}
		const target = join(m.root, "site-SIGKILL");
		expect((await stopped(target, "SIGKILL")).by).toBe("SIGKILL");
		expect(readdirSync(m.root).filter((name) => name.startsWith(".site-SIGKILL."))).toHaveLength(1);
		const again = await m.run([
			"export",
			"site",
			"--project",
			"ATL",
			"--all-issues",
			"--output",
			target,
		]);
		expect(again.code, again.stderr).toBe(0);
		expect(readdirSync(m.root).filter((name) => name.includes("site-SIGKILL"))).toEqual([
			"site-SIGKILL",
		]);
	});
});
