import { mkdirSync, readFileSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ArchiveExport,
	BackupCreated,
	BackupRestored,
	SiteExport,
	SiteManifest,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine, success } from "./harness.ts";
import { filesUnder, PNG } from "./site-fixture.ts";

// SHIP-586, ADR 0010's amendment of 2026-12-28: a picture that a mount excludes is in no site, archive or backup,
// whatever shows it, and each command names it; a picture outside every mount, or in a mount that doesn't exclude it,
// goes out as before.

type M = ReturnType<typeof machine>;

const P = ["--project", "ATL"];

async function ok(m: M, args: readonly string[], stdin?: string): Promise<string> {
	const run = await m.run(args, m.home, undefined, stdin);
	expect(run.code, `${args.join(" ")}\n${run.stderr}`).toBe(0);
	return run.stdout;
}

/** Each picture's own bytes, so a copy under another name is found too. */
function picture(n: number): Buffer {
	return Buffer.concat([PNG, Buffer.from(`picture ${n}`)]);
}

/** ATL with `docs` mounted without `private`, and the pictures at `paths`, whose issue and comment are `body` and `said`. */
async function project(
	m: M,
	paths: readonly string[],
	body: string,
	said: string,
	links: (root: string) => void = () => {},
): Promise<string> {
	await ok(m, ["project", "create", "ATL", "--name", "Atlas"]);
	const root = join(m.home, "ShipFR", "atlas");
	links(root);
	for (const [n, path] of paths.entries()) {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), picture(n));
	}
	writeFileSync(join(root, "docs", "guide.md"), "# Guide\n");
	await ok(m, ["doc", "unmount", "docs", ...P]);
	await ok(m, ["doc", "mount", "docs", ...P, "--exclude", "private"]);
	await ok(m, ["issue", "create", ...P, "--title", "One", "--body-file", "-"], body);
	await ok(m, ["issue", "comment", "ATL-1", ...P, "--actor", "dana", "--body-file", "-"], said);
	return root;
}

/** The names in a zip's central directory, read here so the test needs no unzip program. */
function namesIn(zip: Buffer): string[] {
	const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
	const names: string[] = [];
	let at = zip.readUInt32LE(end + 16);
	for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
		const [name, extra, comment] = [28, 30, 32].map((field) => zip.readUInt16LE(at + field)) as [
			number,
			number,
			number,
		];
		names.push(zip.toString("utf8", at + 46, at + 46 + name));
		at += 46 + name + extra + comment;
	}
	return names;
}

/** The three exports, each with the pictures it holds (by their bytes) and those it names as left out. */
async function exported(m: M): Promise<Record<string, { holds: string[]; names: string[] }>> {
	const site = join(m.root, "site");
	const zip = join(m.root, "a.zip");
	const kept = join(m.root, "b.zip");
	const all = ["--all-issues", "--docs", "docs", "--comments"];
	const sited = success<SiteExport>(
		await m.run(["export", "site", ...P, ...all, "--output", site, "--json"]),
	).data;
	const manifest = JSON.parse(readFileSync(join(site, "shipfr-site.json"), "utf8")) as SiteManifest;
	// The manifest is published with the site: it says nothing of why.
	expect(manifest.left_out).toEqual(sited.left_out.map(({ reason: _, ...each }) => each));
	expect(JSON.stringify(manifest)).not.toContain("excluded");
	const archived = success<ArchiveExport>(
		await m.run(["export", "archive", ...P, "--output", zip, "--json"]),
	).data;
	const backed = success<BackupCreated>(
		await m.run(["backup", "create", ...P, "--output", kept, "--json"]),
	).data;
	const inZip = (path: string): string[] =>
		namesIn(readFileSync(path))
			.filter((name) => name.endsWith(".png"))
			.map((name) => name.replace(/^atlas\//, ""))
			.sort();
	const named = (skipped: ArchiveExport["skipped"]): string[] =>
		skipped.filter((file) => file.reason === "excluded").map((file) => file.path);
	return {
		site: {
			holds: filesUnder(site)
				.filter((path) => path.endsWith(".png"))
				.map((path) => path.replace(/^assets\//, "")),
			names: sited.left_out.filter((each) => each.reason === "excluded").map((each) => each.target),
		},
		archive: { holds: inZip(zip), names: named(archived.skipped) },
		backup: { holds: inZip(kept), names: named(backed.skipped) },
	};
}

describe("a picture a mount excludes", () => {
	it("is in no site, archive or backup when an issue or a comment shows it, and each names it (AC-1, AC-2)", async () => {
		const m = machine();
		await project(
			m,
			["docs/private/pay.png", "docs/private/said.png", "docs/open/ok.png", "assets/out.png"],
			"![a](docs/private/pay.png) ![b](docs/open/ok.png) ![c](assets/out.png)\n",
			"![d](docs/private/said.png)\n",
		);
		const left = {
			holds: ["assets/out.png", "docs/open/ok.png"],
			names: ["docs/private/pay.png", "docs/private/said.png"],
		};
		expect(await exported(m)).toEqual({ site: left, archive: left, backup: left });
	});

	it("says why, for a person, and the backup lists each record that shows it", async () => {
		const m = machine();
		await project(
			m,
			["docs/private/pay.png"],
			"![a](docs/private/pay.png)\n",
			"![a](docs/private/pay.png)\n",
		);
		const site = await ok(m, [
			"export",
			"site",
			...P,
			"--all-issues",
			"--output",
			join(m.root, "s"),
		]);
		expect(site).toContain(
			"docs/private/pay.png  image, from issues/ATL-1.html: the exclusions leave it out",
		);
		const zip = await ok(m, ["export", "archive", ...P, "--output", join(m.root, "a.zip")]);
		expect(zip).toContain("docs/private/pay.png  its mount's exclusions leave it out");
		const dry = success<BackupCreated>(
			await m.run(["backup", "create", ...P, "--dry-run", "--json"]),
		).data;
		expect(dry.links_leaving.map(({ from, to, why }) => [from.split("/")[1], to, why])).toEqual([
			["comments", "docs/private/pay.png", "skipped"],
			["issues", "docs/private/pay.png", "skipped"],
		]);
	});

	it("is no loss for a restore, which names it as not carried", async () => {
		const a = machine();
		await project(
			a,
			["docs/private/pay.png"],
			"![a](docs/private/pay.png)\n",
			"![a](docs/private/pay.png)\n",
		);
		const zip = join(a.root, "b.zip");
		await ok(a, ["backup", "create", ...P, "--output", zip]);
		// The board still shows it, so doctor doesn't call it a link to nowhere.
		const { stdout } = await a.run(["doctor", "--all", "--json"]);
		expect(stdout).not.toContain("docs/private/pay.png");
		const b = machine();
		await ok(b, ["backup", "restore", zip]);
		const verified = success<BackupRestored>(
			await b.run(["backup", "restore", zip, "--verify", "--json"]),
		).data;
		expect(verified.links.missing).toEqual([]);
		expect(verified.attachments.not_carried.map(({ to, why }) => [to, why])).toEqual([
			["docs/private/pay.png", "excluded"],
			["docs/private/pay.png", "excluded"],
		]);
	});

	it("is kept out by every way that leads to it: a link to its folder, to it, and a mount that is a link", async () => {
		const m = machine();
		await project(
			m,
			["real/private/pay.png", "real/open/ok.png"],
			[
				"![mount](docs/private/pay.png)",
				"![real](real/private/pay.png)",
				"![folder](way/pay.png)",
				"![file](one.png)",
				"![open](real/open/ok.png)",
			].join("\n\n"),
			"Nothing.\n",
			(root) => {
				// `docs` is a link to `real`: what it excludes is excluded by its own path too.
				mkdirSync(join(root, "real", "private"), { recursive: true });
				const docs = join(root, "docs");
				if (filesUnder(docs).length > 0) throw new Error("docs isn't empty");
				rmdirSync(docs);
				symlinkSync("real", docs, "junction");
				symlinkSync(join("real", "private"), join(root, "way"), "junction");
				symlinkSync(join("real", "private", "pay.png"), join(root, "one.png"), "file");
			},
		);
		const names = ["docs/private/pay.png", "one.png", "real/private/pay.png", "way/pay.png"];
		const found = await exported(m);
		for (const [what, { holds, names: said }] of Object.entries(found)) {
			expect(
				holds.filter((path) => !path.endsWith("ok.png")),
				what,
			).toEqual([]);
			expect(holds, what).toContain("real/open/ok.png");
			expect(said, what).toEqual(names);
		}
	});

	it("leaves the default exclusions as they are for a path no mount holds", async () => {
		const m = machine();
		await project(
			m,
			[".cache/a.png", "node_modules/b.png", "assets/out.png"],
			"![a](.cache/a.png) ![b](node_modules/b.png) ![c](assets/out.png)\n",
			"Nothing.\n",
		);
		const zip = { holds: ["assets/out.png"], names: [] };
		expect(await exported(m)).toEqual({
			site: { holds: ["assets/out.png"], names: [".cache/a.png", "node_modules/b.png"] },
			archive: zip,
			backup: zip,
		});
	});
});
