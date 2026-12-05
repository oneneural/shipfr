import { mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IMAGE_ROUTE, MAX_IMAGE_BYTES, type Outcome } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { serviceFiles, shipfr, startService } from "./service-harness.ts";

// SHIP-305.3: the service's image route over real files and the real store: the bytes of an allowed image, and a
// refusal for a climb, a symbolic link out of the mount, an excluded file, a wrong type disguised by its name, an
// oversized file, a wrong token and another site's request. Nothing is written.

const PNG_1X1 = Buffer.from(
	"89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
		"1f15c4890000000d4944415478da63f8cfc0f01f0005000201a1d6b3c00000000049454e44ae426082",
	"hex",
);

async function served() {
	const m = machine();
	const atlas = m.project("atlas");
	const docs = join(atlas, "docs");
	mkdirSync(join(docs, "img"), { recursive: true });
	mkdirSync(join(docs, "drafts"), { recursive: true });
	writeFileSync(join(docs, "guide.md"), "# Guide\n\n![Dot](img/dot.png)\n");
	writeFileSync(join(docs, "img", "dot.png"), PNG_1X1);
	writeFileSync(join(docs, "img", "page.png"), "<!doctype html><script>alert(1)</script>");
	writeFileSync(join(docs, "drafts", "wip.png"), PNG_1X1);
	const big = Buffer.alloc(MAX_IMAGE_BYTES + 1);
	PNG_1X1.copy(big);
	writeFileSync(join(docs, "img", "big.png"), big);
	writeFileSync(join(atlas, "outside.png"), PNG_1X1);
	writeFileSync(join(m.home, "secret.png"), PNG_1X1);
	symlinkSync(join(m.home, "secret.png"), join(docs, "img", "escape.png"));
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs", "--exclude", "drafts"], atlas, m).code).toBe(0);
	const { address } = await startService(m);
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service record");
	const get = (
		query: Record<string, string>,
		token: string | null = record.token,
		headers: Record<string, string> = {},
	) =>
		fetch(`${address}${IMAGE_ROUTE}?${new URLSearchParams(query)}`, {
			headers: { ...headers, ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
		});
	return { atlas, get };
}

/** Every file and folder under `root` with its size and modification time, to show nothing was written. */
function snapshot(root: string): string[] {
	return readdirSync(root, { recursive: true, encoding: "utf8" })
		.sort()
		.map((name) => {
			const info = statSync(join(root, name), { throwIfNoEntry: false });
			return `${name} ${info?.size ?? "link"} ${info?.mtimeMs ?? ""}`;
		});
}

async function reason(response: Response): Promise<unknown> {
	const outcome = (await response.json()) as Outcome<never>;
	return outcome.ok ? null : [outcome.error.code, outcome.error.details?.reason];
}

describe("GET /v1/image over real files (SHIP-305.3)", () => {
	it("answers an allowed image's bytes, typed by them, and refuses the rest, writing nothing", async () => {
		const { atlas, get } = await served();
		const before = snapshot(atlas);
		const doc = { project: "ATL", document: "docs/guide.md" };

		const ok = await get({ ...doc, src: "img/dot.png" });
		expect(ok.status).toBe(200);
		expect(ok.headers.get("content-type")).toBe("image/png");
		expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
		expect(ok.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
		expect(Buffer.from(await ok.arrayBuffer())).toStrictEqual(PNG_1X1);

		const refused: [string, unknown][] = [];
		for (const src of [
			"../outside.png",
			"../../../secret.png",
			"img/escape.png",
			"drafts/wip.png",
			"img/page.png",
			"img/big.png",
			"img/none.png",
		]) {
			const response = await get({ ...doc, src });
			expect(response.status, src).toBe(404);
			expect(response.headers.get("content-type"), src).toContain("application/json");
			refused.push([src, await reason(response)]);
		}
		expect(refused).toStrictEqual([
			["../outside.png", ["not_found.image", "outside_mount"]],
			["../../../secret.png", ["not_found.image", "outside_root"]],
			["img/escape.png", ["not_found.image", "outside_mount"]],
			["drafts/wip.png", ["not_found.image", "excluded"]],
			["img/page.png", ["not_found.image", "not_image"]],
			["img/big.png", ["not_found.image", "too_large"]],
			["img/none.png", ["not_found.image", "missing"]],
		]);
		// An issue body's image resolves against the project root; `.shipfr/` stays out.
		expect((await get({ project: "ATL", src: "outside.png" })).status).toBe(200);
		expect(await reason(await get({ project: "ATL", src: ".shipfr/project.md" }))).toStrictEqual([
			"not_found.image",
			"excluded",
		]);

		// The app's page needs no token (ADR 0023); another site's request and a wrong token are refused.
		const fromPage = await get({ ...doc, src: "img/dot.png" }, null, {
			"sec-fetch-site": "same-origin",
		});
		expect(fromPage.status).toBe(200);
		await fromPage.body?.cancel();
		const crossSite = await get({ ...doc, src: "img/dot.png" }, null, {
			"sec-fetch-site": "cross-site",
		});
		expect(crossSite.status).toBe(403);
		expect((await get({ ...doc, src: "img/dot.png" }, "wrong")).status).toBe(401);
		expect(snapshot(atlas)).toStrictEqual(before);
	});
});
