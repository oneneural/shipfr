import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	DocList,
	DocMountResult,
	DocShow,
	Envelope,
	FailureEnvelope,
	Outcome,
	ShipfrError,
	WebOpen,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { serviceFiles, shipfr, startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-13.2, ADR 0010: a project's documentation is mounted where it is (one descriptor write) and read from the CLI,
// MCP and HTTP with the same rules, the same refusals and no write.

type M = ReturnType<typeof machine>;

const DESCRIPTOR_TAIL = `extensions:
  acme:
    team: "platform"
---`;

/** Atlas with documentation beside its code: a docs folder, a README, a draft, and things that are never documents. */
function atlasWithDocs(m: M): string {
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs", "api"), { recursive: true });
	mkdirSync(join(atlas, "docs", "drafts"));
	writeFileSync(join(atlas, "README.md"), "# Atlas\n\nA trip planner.\n");
	writeFileSync(
		join(atlas, "docs", "guide.md"),
		"---\ntitle: The guide\n---\nHow to plan a trip.\n",
	);
	writeFileSync(join(atlas, "docs", "api", "http.md"), "# HTTP API\n\nPOST /trips\n");
	writeFileSync(join(atlas, "docs", "drafts", "wip.md"), "# Not yet\n");
	writeFileSync(join(atlas, "docs", "notes.txt"), "plain text\n");
	writeFileSync(join(atlas, "docs", "big.md"), "#".repeat(1024 * 1024 + 1));
	writeFileSync(join(m.home, "secret.md"), "# Secret\n");
	symlinkSync(join(m.home, "secret.md"), join(atlas, "docs", "leak.md"));
	return atlas;
}

function descriptor(atlas: string): string {
	return readFileSync(join(atlas, ".shipfr", "project.md"), "utf8");
}

describe("mounting documentation", () => {
	it("adds and removes one item of `documentation`, and no other byte of the descriptor", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const original = descriptor(atlas);
		const others = snapshot(join(atlas, "docs"));

		const docs = success<DocMountResult>(
			await m.run(["doc", "mount", "docs", "--exclude", "drafts", "--json"], atlas),
		);
		expect(docs.data.mount).toStrictEqual({
			key: "docs",
			path: "docs",
			exclude: ["drafts"],
			landing: null,
		});
		const readme = await m.run(["doc", "mount", "README.md"], atlas);
		expect(readme).toMatchObject({ code: 0, stderr: "" });
		expect(readme.stdout).toContain("Mounted README.md as `readme` in .shipfr/project.md.");
		expect(descriptor(atlas)).toBe(
			original.replace(
				DESCRIPTOR_TAIL,
				`extensions:
  acme:
    team: "platform"
documentation:
  - key: docs
    path: docs
    exclude:
      - drafts
  - key: readme
    path: README.md
---`,
			),
		);

		const unmounted = await m.run(["doc", "unmount", "docs"], atlas);
		expect(unmounted.stdout).toContain(
			"Unmounted `docs` from .shipfr/project.md; docs is untouched.",
		);
		value(await m.run(["doc", "unmount", "readme", "--json"], atlas));
		// The last unmount takes the key with it: the descriptor is byte for byte as before (SHIP-305.1).
		expect(descriptor(atlas)).toBe(original);
		expect(snapshot(join(atlas, "docs"))).toStrictEqual(others);
	});

	it("lists and shows the mounted documents, from any folder of the project", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		await m.run(["project", "add"], atlas);
		await m.run(["doc", "mount", "docs", "--exclude", "drafts"], atlas);
		await m.run(["doc", "mount", "README.md"], atlas);

		const list = success<DocList>(await m.run(["doc", "list", "--json"], join(atlas, "src")));
		expect(list.data.documents.map((d) => [d.path, d.mount, d.title])).toStrictEqual([
			["README.md", "readme", "Atlas"],
			["docs/api/http.md", "docs", "HTTP API"],
			["docs/guide.md", "docs", "The guide"],
		]);
		expect(list.data.skipped).toStrictEqual([
			{ path: "docs/big.md", mount: "docs", reason: "too_large" },
			{ path: "docs/leak.md", mount: "docs", reason: "outside_mount" },
		]);
		const human = await m.run(["doc", "list"], atlas);
		expect(human.stdout).toMatch(/docs\/guide\.md\s+The guide\n/);

		// Paged in the same order, with the cursor for the rest (SHIP-273.2).
		const first = success<DocList>(await m.run(["doc", "list", "--limit", "2", "--json"], atlas));
		expect(first.data.documents.map((d) => d.path)).toStrictEqual([
			"README.md",
			"docs/api/http.md",
		]);
		expect(first.data.total).toBe(3);
		const cursor = first.data.next_cursor ?? "";
		const pagedHuman = await m.run(["doc", "list", "--limit", "2"], atlas);
		expect(pagedHuman.stdout).toContain(
			`2 shown. For the next page, run the same command with --cursor ${cursor}`,
		);
		const rest = success<DocList>(
			await m.run(["doc", "list", "--limit", "2", "--cursor", cursor, "--json"], atlas),
		);
		expect(rest.data.documents.map((d) => d.path)).toStrictEqual(["docs/guide.md"]);
		expect(rest.data.next_cursor).toBeNull();

		const shown = success<DocShow>(await m.run(["doc", "show", "docs/guide.md", "--json"], atlas));
		expect(shown.data.document).toMatchObject({
			path: "docs/guide.md",
			title: "The guide",
			title_from: "frontmatter",
			frontmatter: { title: "The guide" },
			body: "How to plan a trip.\n",
		});
		// A path that differs only in case: answered in the listed spelling where the volume finds it (APFS), else
		// refused with a hint naming the listed path (ADR 0010, Case and Unicode).
		const cased = JSON.parse(
			(await m.run(["doc", "show", "docs/Guide.md", "--json"], atlas)).stdout,
		) as Envelope<DocShow>;
		if (cased.ok) expect(cased.data.document.path).toBe("docs/guide.md");
		else {
			expect(cased.error.details).toMatchObject({
				reason: "missing",
				listed_path: "docs/guide.md",
			});
			expect(cased.error.hint).toContain("docs/guide.md");
		}
		const project = await m.run(["project", "show"], atlas);
		expect(project.stdout).toMatch(/Documentation\n\s+docs\s+docs\n\s+readme\s+README\.md\n/);
	});

	it("refuses a path that isn't a mountable folder or file, writing nothing", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		await m.run(["project", "add"], atlas);
		const before = snapshot(atlas);
		for (const [path, reason] of [
			["../secret", "path_form"],
			[".shipfr", "excluded"],
			["gone", "missing"],
			["src/trips.txt", "not_markdown"],
		] as const) {
			const run = await m.run(["doc", "mount", path, "--json"], atlas);
			expect(run.code).toBe(2);
			expect(failed(run).error).toMatchObject({ code: "invalid_input", details: { reason } });
		}
		await m.run(["doc", "mount", "docs"], atlas);
		const overlap = await m.run(["doc", "mount", "docs/api", "--json"], atlas);
		expect(overlap.code).toBe(4);
		expect(failed(overlap).error).toMatchObject({
			code: "conflict.mount_exists",
			details: { key: "docs" },
		});
		expect(snapshot(join(atlas, "docs"))).toStrictEqual(
			Object.fromEntries(
				Object.entries(before)
					.filter(([k]) => k.startsWith("./docs"))
					.map(([k, v]) => [k.replace("./docs", "."), v]),
			),
		);
	});

	it("repeats a keyed mount from its receipt and refuses a stale revision", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		await m.run(["project", "add"], atlas);
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
		const first = success<DocMountResult>(
			await m.run(["doc", "mount", "docs", "--idempotency-key", key, "--json"], atlas),
		);
		const again = success<DocMountResult>(
			await m.run(["doc", "mount", "docs", "--idempotency-key", key, "--json"], atlas),
		);
		expect(again.data).toStrictEqual(first.data);
		expect(again.meta.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		const stale = await m.run(
			["doc", "unmount", "docs", "--expected-revision", first.data.previous_revision, "--json"],
			atlas,
		);
		expect(failed(stale).error).toMatchObject({ code: "conflict.stale_revision" });
		expect(descriptor(atlas)).toContain("  - key: docs\n");
	});

	it("lists about 1000 documents in at most 50 times the work of reading them plainly, and says how long it took (for SHIP-13.3)", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const docs = join(atlas, "docs");
		for (let folder = 0; folder < 20; folder += 1) {
			const path = join(docs, `area-${folder}`);
			mkdirSync(path, { recursive: true });
			for (let file = 0; file < 50; file += 1) {
				writeFileSync(
					join(path, `page-${file}.md`),
					`---\ntitle: Page ${folder}.${file}\n---\n${"Text. ".repeat(200)}\n`,
				);
			}
		}
		await m.run(["project", "add"], atlas);
		await m.run(["doc", "mount", "docs"], atlas);
		// The budget is relative (SHIP-265). Wall time counts a busy machine's waits, and even CPU time doubles there
		// (Apple's efficiency cores, shared caches), so the listing's CPU time is set against that of a plain read of
		// the same files, each read taken just before a listing in this process, as medians of five. The ratio differs
		// by platform: Linux reads files plainly about 3.5 times faster than macOS, while listing costs about the same.
		// Until SHIP-279 each document took six promise-API calls, 11 to 16 times the plain read on macOS and 54 to 61
		// on Linux (CI failed at 54.5 and 55.4). Read synchronously, as the walk is, it is 4 to 6 times on macOS and 10
		// to 18 on Linux (Docker node:26-slim on the same Mac), with the machine at a load of 40 to 90. Fifty times
		// fails a listing about 3 times slower than today's on Linux, 9 times on macOS (a 0.6 ms delay per document
		// gave 56 on macOS before SHIP-279).
		const cpuOf = async (work: () => unknown): Promise<number> => {
			const usage = process.cpuUsage();
			await work();
			const used = process.cpuUsage(usage);
			return (used.user + used.system) / 1000;
		};
		const plainRead = (): void => {
			for (const name of readdirSync(docs, { recursive: true, encoding: "utf8" })) {
				if (name.endsWith(".md")) /^title: (.*)$/m.exec(readFileSync(join(docs, name), "utf8"));
			}
		};
		const plain: number[] = [];
		const cpu: number[] = [];
		const wall: number[] = [];
		for (let i = 0; i < 5; i += 1) {
			plain.push(await cpuOf(plainRead));
			const started = performance.now();
			cpu.push(
				await cpuOf(async () => {
					const run = await m.run(["doc", "list", "--json"], atlas);
					expect(success<DocList>(run).data.documents).toHaveLength(1000);
				}),
			);
			wall.push(performance.now() - started);
		}
		const median = (values: readonly number[]): number =>
			[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;
		const ratio = median(cpu) / Math.max(median(plain), 1);
		const list = (values: readonly number[]): string =>
			values.map((value) => `${value.toFixed(0)} ms`).join(", ");
		process.stderr.write(
			`doc list over 1000 documents: CPU ${list(cpu)}; plain read ${list(plain)}; median ratio ${ratio.toFixed(1)}; wall ${list(wall)}\n`,
		);
		expect(ratio).toBeLessThan(50);
	});
});

/** One refused or accepted read, as each client gets it. */
const PATHS: readonly string[] = [
	"docs/guide.md",
	"../secret.md",
	"/etc/passwd",
	"docs\\guide.md",
	"docs/%2e%2e/secret.md",
	"docs/a\nb.md",
	".shipfr/project.md",
	"docs/drafts/wip.md",
	"docs/notes.txt",
	"src/trips.md",
	"docs/nope.md",
	"docs/big.md",
	"docs/leak.md",
];

/** The error (or the document's path) an envelope or an HTTP outcome carries, without the command name. */
function essence(answer: Envelope<DocShow> | Outcome<DocShow>): unknown {
	if ("schema_version" in answer) {
		return answer.ok
			? answer.data.document.path
			: (({ category: _c, retryable: _r, ...error }) => ({
					...error,
					hint: error.hint ?? undefined,
				}))((answer as FailureEnvelope).error);
	}
	if (answer.ok) return answer.value.document.path;
	const error: ShipfrError = answer.error;
	return {
		code: error.code,
		message: error.message,
		hint: error.hint,
		details: error.details ?? {},
	};
}

describe("the path rules at every boundary", () => {
	it("answer the same from the CLI in-process, through the service, over MCP, and over HTTP with the token or the browser's cookie", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		await m.run(["project", "add"], atlas);
		await m.run(["doc", "mount", "docs", "--exclude", "drafts"], atlas);
		const before = snapshot(m.home);

		const inProcess = [];
		for (const path of PATHS) {
			inProcess.push(
				essence(JSON.parse((await m.run(["doc", "show", path, "--json"], atlas)).stdout)),
			);
		}
		expect(inProcess[0]).toBe("docs/guide.md");
		expect(
			inProcess.slice(1).map((e) => (e as { details: { reason: string } }).details.reason),
		).toStrictEqual([
			"path_form",
			"path_form",
			"path_form",
			"path_form",
			"path_form",
			"excluded",
			"excluded",
			"not_markdown",
			"outside_mount",
			"missing",
			"too_large",
			"outside_mount",
		]);

		const service = await startService(m);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service record");
		const opened = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], atlas, m).stdout,
		) as Envelope<WebOpen>;
		if (!opened.ok) throw new Error(JSON.stringify(opened));
		const signIn = await fetch(opened.data.url, {
			redirect: "manual",
			headers: { connection: "close" },
		});
		await signIn.body?.cancel();
		const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] as string;
		expect(cookie).toMatch(/^shipfr_session_/);

		const post = async (
			headers: Record<string, string>,
			path: string,
		): Promise<Outcome<DocShow>> => {
			const response = await fetch(`${service.address}/v1/showDoc`, {
				method: "POST",
				headers: { connection: "close", "content-type": "application/json", ...headers },
				body: JSON.stringify({ scope: { cwd: atlas }, path }),
			});
			return (await response.json()) as Outcome<DocShow>;
		};
		for (const [i, path] of PATHS.entries()) {
			const expected = inProcess[i];
			const viaService = JSON.parse(
				shipfr(["doc", "show", path, "--json"], atlas, m).stdout,
			) as Envelope<DocShow>;
			expect(essence(viaService), `service: ${path}`).toStrictEqual(expected);
			const mcp = (await mcpCall(m, atlas, "doc_show", { path })) as {
				structuredContent: Envelope<DocShow>;
			};
			expect(essence(mcp.structuredContent), `mcp: ${path}`).toStrictEqual(expected);
			const token = await post({ authorization: `Bearer ${record.token}` }, path);
			expect(essence(token), `http token: ${path}`).toStrictEqual(expected);
			const browser = await post(
				{ cookie, origin: service.address, "sec-fetch-site": "same-origin" },
				path,
			);
			expect(essence(browser), `http cookie: ${path}`).toStrictEqual(expected);
		}

		// None of them wrote a byte in a project; the data folder changed only by the service's own files.
		const after = snapshot(m.home);
		const project = (s: Record<string, string>) =>
			Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith("./dev/")));
		expect(project(after)).toStrictEqual(project(before));
	});
});

function value<T>(run: { stdout: string }): T {
	const envelope = JSON.parse(run.stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(run.stdout);
	return envelope.data;
}
