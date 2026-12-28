import type {
	Outcome,
	SiteExport,
	SiteLeftOutKind,
	SiteManifest,
	SitePage,
	SiteRendered,
	SiteRenderer,
	SiteTarget,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { compareIds, relativeHref } from "../src/export-site.ts";
import { createShipfr, type SiteOpen, type SitePorts, type SiteSink } from "../src/index.ts";
import { MemoryShipfrFiles } from "./archive-memory.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-357.8, ADR 0034: `shipfr export site`. The selection decides the pages; links outside it are text and listed in
// the manifest; the same selection gives the same bytes; an existing target, `.shipfr/`, a secret and a change while
// exporting each refuse, and leave nothing.

const ROOT = "/home/dana/ShipFR/atlas";
const OUT = "/home/dana/out/atlas-site";
const decoder = new TextDecoder();
const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
	0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
]);

/** An issue file with this body. */
function issue(n: number, body: string, changes: Record<string, string | null> = {}): string {
	return issueText(n, changes).replace(`Body of ${n}.`, body);
}

function comment(n: number, issueNumber: number, body: string): string {
	return [
		"---",
		"schema_version: 1",
		`uid: "${uid(900 + n)}"`,
		`id: "ATL-${issueNumber}-c${n}"`,
		`project_uid: "${ATLAS_UID}"`,
		`issue_uid: "${uid(issueNumber)}"`,
		'actor: "asha"',
		'created_at: "2026-11-30T10:00:00Z"',
		"---",
		body,
	].join("\n");
}

/** A site written in memory: the files added, and whether it was committed or aborted. */
class MemorySites {
	readonly taken = new Set<string>();
	readonly opened: string[] = [];
	files = new Map<string, Uint8Array>();
	committed: { target: string; at: string } | null = null;
	aborted = 0;

	ports(renderer: SiteRenderer): SitePorts {
		return {
			files: new MemoryShipfrFiles(),
			writer: {
				locate: async (target) => target,
				open: async (target): Promise<SiteOpen> => {
					if (this.taken.has(target)) return { kind: "exists" };
					this.opened.push(target);
					this.files = new Map();
					const sink: SiteSink = {
						add: async (path, bytes) => {
							this.files.set(path, bytes);
						},
						commit: async (at) => {
							this.committed = { target, at };
							this.taken.add(target);
							return { kind: "written" };
						},
						abort: async () => {
							this.aborted += 1;
							this.files = new Map();
						},
					};
					return { kind: "opened", sink };
				},
			},
			renderer: async () => renderer,
			version: "0.12.0-test",
		};
	}
}

/**
 * Renders each page as its JSON, and tells of every left-out target its links map, as the web app's renderer does for
 * the ones its Markdown shows; `during` runs once, in the middle of rendering.
 */
function fakeRenderer(during?: () => void): SiteRenderer {
	return {
		async render(pages: readonly SitePage[]): Promise<SiteRendered[]> {
			during?.();
			return pages.map((page) => {
				const left: { kind: SiteLeftOutKind; target: string }[] = [];
				if (page.kind !== "index") {
					const maps: Readonly<Record<string, SiteTarget>>[] = [
						page.links.issues,
						page.links.records,
						page.links.addresses,
						page.links.wiki,
					];
					const text = page.body ?? "";
					for (const [, src = ""] of text.matchAll(/!\[[^\]]*\]\(([^)]*)\)/g)) {
						if (!Object.hasOwn(page.links.images, src)) left.push({ kind: "image", target: src });
					}
					for (const map of maps) {
						for (const target of Object.values(map)) {
							if (target.kind === "left_out")
								left.push({ kind: target.what, target: target.target });
						}
					}
				}
				return { path: page.path, html: `${JSON.stringify(page)}\n`, left_out: left };
			});
		},
	};
}

function atlas(during?: (content: MemoryContent) => void) {
	const content = new MemoryContent()
		.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"documentation:",
				"  - key: docs",
				"    path: docs",
			]),
		)
		.issue(
			ROOT,
			"ATL-1-sign-in.md",
			issue(
				1,
				"Read [the guide](docs/guide.md), [hidden](docs/hidden.md), decision-1 and ATL-2.\n\n![flow](docs/flow.png) ![far](https://example.com/a.png)\n",
				{ status: "done" },
			),
		)
		.issue(ROOT, "ATL-2-later.md", issue(2, "Later.\n"))
		.issue(ROOT, "ATL-10-tenth.md", issue(10, "Tenth.\n", { status: "done" }))
		.document(
			ROOT,
			"docs/guide.md",
			"# Guide\n\nBack to ATL-1. See [[use-links]] and [[hidden]].\n",
		)
		.document(ROOT, "docs/hidden.md", "# Hidden\n")
		.document(
			ROOT,
			"docs/decisions/use-links.md",
			"---\nid: decision-1\ntitle: Use links\nstatus: accepted\ndate: 2026-12-01\n---\nBecause.\n",
		)
		.document(ROOT, "docs/flow.png", PNG)
		.comment(ROOT, "ATL-1-c1.md", comment(1, 1, "Done, see [[guide]].\n"));
	const sites = new MemorySites();
	const registry = new MemoryRegistry().with({
		uid: ATLAS_UID,
		path: ROOT,
		added_at: "2026-11-01T09:00:00Z",
	});
	const api = createShipfr({
		...memoryPorts(content, registry),
		site: sites.ports(fakeRenderer(during === undefined ? undefined : () => during(content))),
	});
	const scope = { cwd: ROOT, project: "ATL" };
	return { api, content, sites, scope };
}

function manifestOf(sites: MemorySites): SiteManifest {
	const bytes = sites.files.get("shipfr-site.json");
	if (bytes === undefined) throw new Error("no manifest");
	return JSON.parse(decoder.decode(bytes)) as SiteManifest;
}

function pageOf(sites: MemorySites, path: string): SitePage {
	const bytes = sites.files.get(path);
	if (bytes === undefined) throw new Error(`no ${path}`);
	return JSON.parse(decoder.decode(bytes)) as SitePage;
}

function value(outcome: Outcome<SiteExport>): SiteExport {
	if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
	return outcome.value;
}

describe("export site", () => {
	it("refuses no selection, naming the flags, before anything is opened", async () => {
		const { api, sites, scope } = atlas();
		const outcome = await api.exportSite({ scope, output: OUT, comments: true });
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "invalid_input",
			message: expect.stringContaining("--all-issues, --docs or --decisions"),
		});
		expect(sites.opened).toEqual([]);
	});

	it("writes the selected issues, documents and decisions, with every link decided by the selection", async () => {
		const { api, sites, scope } = atlas();
		const result = value(
			await api.exportSite({
				scope,
				output: OUT,
				status: ["done"],
				docs: ["docs/guide.md"],
				decisions: true,
				comments: true,
			}),
		);
		expect(result).toMatchObject({
			output: OUT,
			title: "Atlas",
			issues: 2,
			documents: 2,
			images: 1,
		});
		expect([...sites.files.keys()].sort()).toEqual([
			"assets/docs/flow.png",
			"docs/docs/decisions/use-links.html",
			"docs/docs/guide.html",
			"index.html",
			"issues/ATL-1.html",
			"issues/ATL-10.html",
			"shipfr-site.json",
		]);
		expect(sites.files.get("assets/docs/flow.png")).toEqual(PNG);

		const manifest = manifestOf(sites);
		expect(Object.keys(manifest)).toEqual([
			"shipfr_site",
			"shipfr_version",
			"project",
			"title",
			"selection",
			"pages",
			"files",
			"left_out",
			"allowed_secrets",
		]);
		expect(manifest).toMatchObject({
			shipfr_site: 1,
			shipfr_version: "0.12.0-test",
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas" },
			selection: {
				issues: { refs: [], query: { status: ["done"] }, view: null, all: false },
				docs: ["docs/guide.md"],
				decisions: true,
				comments: true,
			},
			allowed_secrets: [],
		});
		expect(manifest.pages.map((page) => [page.path, page.kind, page.id])).toEqual([
			["docs/docs/decisions/use-links.html", "document", "decision-1"],
			["docs/docs/guide.html", "document", null],
			["index.html", "index", null],
			["issues/ATL-1.html", "issue", "ATL-1"],
			["issues/ATL-10.html", "issue", "ATL-10"],
		]);
		expect(manifest.files.map((file) => file.path)).toEqual(
			[...sites.files.keys()].filter((path) => path !== "shipfr-site.json").sort(),
		);
		expect(manifest.left_out).toEqual([
			{
				target: "docs/hidden.md",
				kind: "document",
				from: ["docs/docs/guide.html", "issues/ATL-1.html"],
			},
			{ target: "https://example.com/a.png", kind: "image", from: ["issues/ATL-1.html"] },
			{ target: "ATL-2", kind: "issue", from: ["issues/ATL-1.html"] },
		]);

		const one = pageOf(sites, "issues/ATL-1.html");
		if (one.kind !== "issue") throw new Error("not an issue page");
		expect(one.links).toEqual({
			key: "ATL",
			issues: {
				"ATL-2": { kind: "left_out", what: "issue", target: "ATL-2" },
			},
			records: {
				"decision-1": {
					kind: "page",
					href: "../docs/docs/decisions/use-links.html",
					title: "Use links",
					status: "accepted",
				},
			},
			addresses: {
				"docs/guide.md": {
					kind: "page",
					href: "../docs/docs/guide.html",
					title: "Guide",
					status: null,
				},
				"docs/hidden.md": { kind: "left_out", what: "document", target: "docs/hidden.md" },
			},
			wiki: {},
			images: { "docs/flow.png": { src: "../assets/docs/flow.png", width: 1, height: 1 } },
		});
		expect(one.comments?.map((each) => [each.author, each.body])).toEqual([
			["asha", "Done, see [[guide]]."],
		]);
		expect(one.comments?.[0]?.links.wiki).toEqual({
			guide: { kind: "page", href: "../docs/docs/guide.html", title: "Guide", status: null },
		});

		const guide = pageOf(sites, "docs/docs/guide.html");
		if (guide.kind !== "document") throw new Error("not a document page");
		expect(guide.links.issues).toEqual({
			"ATL-1": { kind: "page", href: "../../issues/ATL-1.html", title: "Issue 1", status: "Done" },
		});
		expect(guide.links.wiki).toEqual({
			"use-links": {
				kind: "page",
				href: "decisions/use-links.html",
				title: "Use links",
				status: "accepted",
			},
			hidden: { kind: "left_out", what: "document", target: "docs/hidden.md" },
		});

		const index = pageOf(sites, "index.html");
		if (index.kind !== "index") throw new Error("not the index");
		// By number, not by text: ATL-10 after ATL-1.
		expect(index.issues.map((each) => each.id)).toEqual(["ATL-1", "ATL-10"]);
		expect(index.search.map((entry) => [entry.id, entry.page, entry.text])).toEqual([
			["ATL-1", "issues/ATL-1.html", "Read the guide, hidden, decision-1 and ATL-2.\nflow far"],
			["ATL-10", "issues/ATL-10.html", "Tenth."],
			["decision-1", "docs/docs/decisions/use-links.html", "Because."],
			[null, "docs/docs/guide.html", "Guide\nBack to ATL-1. See [[use-links]] and [[hidden]]."],
		]);
	});

	it("links a wiki target named after a name every object inherits like any other", async () => {
		const { api, content, sites, scope } = atlas();
		content
			.document(
				ROOT,
				"docs/notes.md",
				"# Notes\n\nSee [[constructor]], [[__proto__]] and [[toString]].\n",
			)
			.document(ROOT, "docs/constructor.md", "# `constructor`\n")
			.document(ROOT, "docs/__proto__.md", "# `__proto__`\n")
			.document(ROOT, "docs/toString.md", "# `toString`\n");
		value(
			await api.exportSite({
				scope,
				output: OUT,
				docs: ["docs/notes.md", "docs/constructor.md", "docs/__proto__.md", "docs/toString.md"],
			}),
		);
		const notes = pageOf(sites, "docs/docs/notes.html");
		if (notes.kind !== "document") throw new Error("not a document page");
		expect(Object.entries(notes.links.wiki)).toStrictEqual(
			["constructor", "__proto__", "toString"].map((name) => [
				name,
				{ kind: "page", href: `${name}.html`, title: name, status: null },
			]),
		);
	});

	it("gives the same bytes for the same selection, and the files the newest record's time", async () => {
		const first = atlas();
		value(
			await first.api.exportSite({
				scope: first.scope,
				output: OUT,
				all_issues: true,
				docs: ["docs"],
			}),
		);
		const second = atlas();
		value(
			await second.api.exportSite({
				scope: second.scope,
				output: OUT,
				all_issues: true,
				docs: ["docs"],
			}),
		);
		expect(second.sites.files).toEqual(first.sites.files);
		expect(first.sites.committed?.at).toBe(second.sites.committed?.at);
	});

	it("picks issues by ref, any case or a comma list, and by view; --all-issues stands alone", async () => {
		const { api, sites, scope } = atlas();
		value(await api.exportSite({ scope, output: OUT, issues: ["atl-2,ATL-10"] }));
		expect(manifestOf(sites).pages.map((page) => page.id)).toEqual([null, "ATL-10", "ATL-2"]);
		const both = await api.exportSite({
			scope,
			output: `${OUT}-2`,
			issues: ["ATL-1"],
			all_issues: true,
		});
		expect(both.ok ? null : both.error.code).toBe("invalid_input");
		const missing = await api.exportSite({ scope, output: `${OUT}-3`, issues: ["ATL-99"] });
		expect(missing.ok ? null : missing.error.code).toBe("not_found.issue");
		expect(sites.aborted).toBe(1);
	});

	it("refuses --docs naming no mount and no document", async () => {
		const { api, scope } = atlas();
		const outcome = await api.exportSite({ scope, output: OUT, docs: ["notes"] });
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "invalid_input",
			details: { field: "docs", value: "notes" },
		});
	});

	it("never replaces a target, and refuses one inside .shipfr before making anything", async () => {
		const { api, sites, scope } = atlas();
		sites.taken.add(OUT);
		const exists = await api.exportSite({ scope, output: OUT, all_issues: true });
		expect(exists.ok ? null : exists.error).toMatchObject({
			code: "export.exists",
			details: { path: OUT },
		});
		const inside = await api.exportSite({
			scope,
			output: `${ROOT}/.shipfr/site`,
			all_issues: true,
		});
		expect(inside.ok ? null : inside.error.code).toBe("invalid_input");
		expect(sites.opened).toEqual([]);
	});

	it("refuses a secret in a selected page with content.secret, unless --allow-secret names it", async () => {
		const { api, content, sites, scope } = atlas();
		const token = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
		content.document(ROOT, "docs/notes.md", `# Notes\n\nToken ${token} here.\n`);
		const refused = await api.exportSite({ scope, output: OUT, docs: ["docs"] });
		expect(refused.ok ? null : refused.error).toMatchObject({
			code: "content.secret",
			details: { path: "docs/notes.md", field: "body", pattern: "github_token", line: 3 },
		});
		expect(JSON.stringify(refused)).not.toContain(token);
		expect(sites.committed).toBeNull();
		expect(sites.aborted).toBe(1);

		const allowed = await api.exportSite({
			scope,
			output: OUT,
			docs: ["docs"],
			allow_secret: true,
		});
		// The page, and the index, whose search data holds the page's text.
		const both = [
			{ path: "docs/docs/notes.html", pattern: "github_token" },
			{ path: "index.html", pattern: "github_token" },
		];
		// The answer says where each is; the manifest, published with the site, only the page and the kind.
		const at = { field: "body", line: 3, source: "docs/notes.md" };
		expect(value(allowed).allowed_secrets).toEqual(both.map((each) => ({ ...each, ...at })));
		expect((allowed.ok ? allowed.warnings : []).map((warning) => warning.code)).toEqual([
			"content.secret_allowed",
			"content.secret_allowed",
		]);
		expect(manifestOf(sites).allowed_secrets).toEqual(both);
	});

	it("checks every text a page shows: a secret in a milestone's title refuses too (review r1)", async () => {
		const { api, content, sites, scope } = atlas();
		const token = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
		content.milestone(
			ROOT,
			"m-1-launch.md",
			`---\nschema_version: 1\nuid: "${uid(500)}"\nid: "m-1"\nproject_uid: "${ATLAS_UID}"\ntitle: "Launch ${token}"\nstatus: open\n---\n`,
		);
		content.issue(
			ROOT,
			"ATL-1-sign-in.md",
			issue(1, "Signs in.\n", { status: "done", milestone_uid: `"${uid(500)}"` }),
		);
		const refused = await api.exportSite({ scope, output: OUT, issues: ["ATL-1"] });
		expect(refused.ok ? null : refused.error).toMatchObject({
			code: "content.secret",
			details: { path: "issues/ATL-1.html", field: "milestone", pattern: "github_token", line: 1 },
		});
		expect(JSON.stringify(refused)).not.toContain(token);
		expect(sites.committed).toBeNull();

		const allowed = await api.exportSite({
			scope,
			output: OUT,
			issues: ["ATL-1"],
			allow_secret: true,
		});
		// No selected file writes it: the answer names the page's field.
		expect(value(allowed).allowed_secrets).toEqual([
			{
				path: "issues/ATL-1.html",
				pattern: "github_token",
				field: "milestone",
				line: 1,
				source: null,
			},
		]);
	});

	it("names a secret two issues show from one milestone one time in the refusal, and each page when allowed", async () => {
		const { api, content, scope } = atlas();
		const token = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
		content.milestone(
			ROOT,
			"m-1-launch.md",
			`---\nschema_version: 1\nuid: "${uid(500)}"\nid: "m-1"\nproject_uid: "${ATLAS_UID}"\ntitle: "Launch ${token}"\nstatus: open\n---\n`,
		);
		const filed = { milestone_uid: `"${uid(500)}"` };
		content.issue(ROOT, "ATL-1-sign-in.md", issue(1, "One.\n", filed));
		content.issue(ROOT, "ATL-2-later.md", issue(2, "Two.\n", filed));
		const ask = { scope, output: OUT, issues: ["ATL-1", "ATL-2"] };
		const refused = await api.exportSite(ask);
		expect(refused.ok ? null : refused.error.message).toBe(
			"issues/ATL-1.html would show a secret in its milestone (github_token), so no site was written.",
		);
		const allowed = value(await api.exportSite({ ...ask, allow_secret: true }));
		expect(allowed.allowed_secrets.map((each) => [each.path, each.field])).toEqual([
			["issues/ATL-1.html", "milestone"],
			["issues/ATL-2.html", "milestone"],
		]);
	});

	it("shows a body nested too deep as its text, with nothing a drawn page leaves out (SHIP-711)", async () => {
		const { api, content, sites, scope } = atlas();
		content.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"documentation:",
				"  - key: docs",
				"    path: docs",
				"    exclude:",
				"      - private",
			]),
		);
		content.document(ROOT, "docs/private/plan.png", PNG);
		const deep = [
			`${"> ".repeat(120)}deep words`,
			"",
			"See [the hidden](hidden.md), [the",
			"split](",
			"hidden.md), [[hidden|that page]], ATL-2 and [guide](guide.md). <!-- kept -->",
			"",
			"![the plan[[hidden]]](private/plan.png) ![a flow](",
			"flow.png) ![by name[[hidden]]][later] [![inner](private/plan.png)](hidden.md)",
			"",
			"[later]:",
			"  private/plan.png",
		].join("\n");
		content.document(ROOT, "docs/deep.md", `# Deep\n\n${deep}\n`);
		content.comment(ROOT, "ATL-1-c2.md", comment(2, 1, `${"- ".repeat(101)}far in\n`));
		content.comment(ROOT, "ATL-1-c3.md", comment(3, 1, `${"- ".repeat(100)}as drawn\n`));

		const outcome = await api.exportSite({
			scope,
			output: OUT,
			issues: ["ATL-1"],
			docs: ["docs/deep.md"],
			comments: true,
		});
		const result = value(outcome);
		const page = pageOf(sites, "docs/docs/deep.html");
		if (page.kind !== "document") throw new Error("not a document page");
		expect(page.body.split("\n")).toEqual([
			"Deep",
			"deep words",
			"See the hidden, the",
			"split, that page, ATL-2 and guide. <!-- kept -->",
			"the plan a flow by name inner",
		]);
		const left = [
			{ kind: "issue", target: "ATL-2" },
			{ kind: "document", target: "docs/hidden.md" },
			{ kind: "document", target: "docs/guide.md" },
			{ kind: "image", target: "private/plan.png" },
			{ kind: "image", target: "flow.png" },
		];
		expect(page.links.undrawn).toHaveLength(left.length);
		expect(page.links.undrawn).toEqual(expect.arrayContaining(left));
		expect(page.links.images).toEqual({});
		// The picture that only the deep page has is not copied; the issue's own is.
		expect(result.images).toBe(1);
		const search = pageOf(sites, "index.html");
		expect(JSON.stringify(search)).not.toContain("plan.png");

		const issuePage = pageOf(sites, "issues/ATL-1.html");
		if (issuePage.kind !== "issue") throw new Error("not an issue page");
		expect(issuePage.links.undrawn).toBeUndefined();
		expect(issuePage.comments?.map((each) => each.links.undrawn)).toEqual([
			undefined,
			[],
			undefined,
		]);
		expect(issuePage.comments?.[1]?.body).toMatch(/far in$/);
		expect((outcome.ok ? outcome.warnings : []).map((each) => [each.code, each.message])).toEqual([
			[
				"file.unreadable",
				expect.stringMatching(
					/^\.shipfr\/comments\/ATL-1-c2\.md, docs\/deep\.md can't be drawn.*more than 100 levels deep\. The site shows their text/,
				),
			],
		]);
	});

	it("shows the text of a page the renderer fails on, and draws the others (SHIP-711)", async () => {
		const { content, scope } = atlas();
		const sites = new MemorySites();
		const drawn = fakeRenderer();
		const renderer: SiteRenderer = {
			render: async (pages) =>
				(await drawn.render(pages)).map((each, i) => {
					const page = pages[i];
					const fails = page?.kind === "document" && page.links.undrawn === undefined;
					return fails ? { path: each.path, html: "", left_out: [], undrawn: true } : each;
				}),
		};
		const registry = new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
		});
		const api = createShipfr({ ...memoryPorts(content, registry), site: sites.ports(renderer) });
		const outcome = await api.exportSite({
			scope,
			output: OUT,
			issues: ["ATL-1"],
			docs: ["docs/guide.md"],
		});
		value(outcome);
		const guide = pageOf(sites, "docs/docs/guide.html");
		expect(guide).toMatchObject({ body: "Guide\nBack to ATL-1. See use-links and hidden." });
		expect(pageOf(sites, "issues/ATL-1.html")).toMatchObject({ links: { key: "ATL" } });
		expect((outcome.ok ? outcome.warnings : []).map((each) => each.message)).toEqual([
			expect.stringContaining("docs/guide.md can't be drawn"),
		]);
	});

	it("names a secret in a body nested too deep by its file, kind and line (SHIP-711)", async () => {
		const { api, content, sites, scope } = atlas();
		const token = `ghp_${"a1B2".repeat(9)}`;
		content.document(
			ROOT,
			"docs/deep.md",
			`# Deep\n\n${"> ".repeat(120)}deep\n\nThe key is ${token}.\n`,
		);
		const refused = await api.exportSite({ scope, output: OUT, docs: ["docs/deep.md"] });
		expect(refused.ok ? null : refused.error).toMatchObject({ code: "content.secret" });
		expect(JSON.stringify(refused.ok ? null : refused.error)).toMatch(
			/docs\/deep\.md.*line.{0,3}5/,
		);
		expect(sites.files.size).toBe(0);
	});

	it("leaves out an excluded picture of an issue, telling why in the answer and not in the manifest", async () => {
		const { api, content, sites, scope } = atlas();
		content.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"documentation:",
				"  - key: docs",
				"    path: docs",
				"    exclude:",
				"      - private",
				"  - key: shown",
				"    path: docs/private/shown",
			]),
		);
		content
			.document(ROOT, "docs/private/pay.png", PNG)
			.document(ROOT, "docs/private/shown/ok.png", PNG)
			.issue(
				ROOT,
				"ATL-1-sign-in.md",
				issue(1, "![a](docs/private/pay.png) ![b](docs/private/shown/ok.png)\n"),
			);
		const result = value(await api.exportSite({ scope, output: OUT, issues: ["ATL-1"] }));
		// One mount leaves the second out and another holds it: it goes out, as its documents do.
		expect([...sites.files.keys()].filter((path) => path.startsWith("assets/"))).toEqual([
			"assets/docs/private/shown/ok.png",
		]);
		const left = {
			target: "docs/private/pay.png",
			kind: "image",
			from: ["issues/ATL-1.html"],
		};
		expect(result.left_out).toEqual([{ ...left, reason: "excluded" }]);
		expect(manifestOf(sites).left_out).toEqual([left]);
		// The board still shows it to its owner.
		const shown = await api.showImage({ scope, src: "docs/private/pay.png" });
		expect(shown.ok).toBe(true);
	});

	it("names a parent, child or blocker outside the selection by its ID alone (review r1)", async () => {
		const { api, content, sites, scope } = atlas();
		content.issue(ROOT, "ATL-2-later.md", issue(2, "Later.\n", { title: '"Secret plans"' }));
		content.issue(
			ROOT,
			"ATL-3-child.md",
			issueText(3, { parent_uid: `"${uid(2)}"` }, [`blocked_by:\n  - "${uid(2)}"`]),
		);
		value(await api.exportSite({ scope, output: OUT, issues: ["ATL-3"] }));
		const page = pageOf(sites, "issues/ATL-3.html");
		if (page.kind !== "issue") throw new Error("not an issue page");
		expect(page.parent).toEqual({ id: "ATL-2", title: null, href: null });
		expect(page.blocked_by).toEqual([{ id: "ATL-2", title: null, href: null }]);
		expect(
			[...sites.files.values()].some((bytes) => decoder.decode(bytes).includes("Secret plans")),
		).toBe(false);
		value(await api.exportSite({ scope, output: `${OUT}-2`, issues: ["ATL-2"] }));
		const parent = pageOf(sites, "issues/ATL-2.html");
		if (parent.kind !== "issue") throw new Error("not an issue page");
		expect(parent.children).toEqual([{ id: "ATL-3", title: null, href: null }]);
	});

	it("encodes each page's address on the index and in search, and keeps raw HTML as search text (review r1)", async () => {
		const { api, content, sites, scope } = atlas();
		content.document(ROOT, "docs/a#b?.md", "# Odd name\n\nBefore <!-- never closed\n\nAfter it.\n");
		value(await api.exportSite({ scope, output: OUT, docs: ["docs/a#b?.md"] }));
		expect(manifestOf(sites).pages.map((page) => page.path)).toEqual([
			"docs/docs/a#b?.html",
			"index.html",
		]);
		const index = pageOf(sites, "index.html");
		if (index.kind !== "index") throw new Error("not the index");
		expect(index.documents.map((doc) => doc.href)).toEqual(["docs/docs/a%23b%3F.html"]);
		expect(index.search.map((entry) => [entry.page, entry.text])).toEqual([
			["docs/docs/a%23b%3F.html", "Odd name\nBefore <!-- never closed\nAfter it."],
		]);
	});

	it("fails with export.changed, leaving nothing, when a selected record changes while exporting", async () => {
		const { api, sites, scope } = atlas((content) => {
			content.issue(ROOT, "ATL-1-sign-in.md", issue(1, "Changed.\n", { status: "done" }));
		});
		const outcome = await api.exportSite({ scope, output: OUT, status: ["done"] });
		expect(outcome.ok ? null : outcome.error).toMatchObject({
			code: "export.changed",
			details: { paths: [".shipfr/issues/ATL-1-sign-in.md"] },
		});
		expect(sites.committed).toBeNull();
		expect(sites.aborted).toBe(1);
	});

	it("fails with export.changed when a document or a comment changes while exporting", async () => {
		const doc = atlas((content) => content.document(ROOT, "docs/guide.md", "# Guide, changed\n"));
		const outcome = await doc.api.exportSite({
			scope: doc.scope,
			output: OUT,
			docs: ["docs/guide.md"],
		});
		expect(outcome.ok ? null : outcome.error.code).toBe("export.changed");
		const said = atlas((content) =>
			content.comment(ROOT, "ATL-1-c1.md", comment(1, 1, "Edited.\n")),
		);
		const commented = await said.api.exportSite({
			scope: said.scope,
			output: OUT,
			issues: ["ATL-1"],
			comments: true,
		});
		expect(commented.ok ? null : commented.error.code).toBe("export.changed");
	});
});

describe("the site's paths", () => {
	it("are relative and name a file", () => {
		expect(relativeHref("issues/ATL-1.html", "docs/docs/guide.html")).toBe(
			"../docs/docs/guide.html",
		);
		expect(relativeHref("docs/docs/guide.html", "docs/docs/decisions/a.html")).toBe(
			"decisions/a.html",
		);
		expect(relativeHref("docs/docs/decisions/a.html", "docs/docs/guide.html")).toBe(
			"../guide.html",
		);
		expect(relativeHref("index.html", "docs/a b/c#d.html")).toBe("docs/a%20b/c%23d.html");
		expect(relativeHref("docs/x.html", "assets/docs/flow.png")).toBe("../assets/docs/flow.png");
	});

	it("list issues by number", () => {
		expect(["ATL-10", "ATL-2", "ATL-1.2", "ATL-1"].sort(compareIds)).toEqual([
			"ATL-1",
			"ATL-1.2",
			"ATL-2",
			"ATL-10",
		]);
	});
});
