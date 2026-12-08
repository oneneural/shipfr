import type { ImageRefusal, Outcome, ShipfrError } from "@shipfr/contracts";
import { MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	gifHeader,
	jpegHeader,
	LFS_POINTER,
	pngHeader,
	SVG_TEXT,
	webpHeader,
} from "./image-bytes.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-305.3, ADR 0010's amendment of 2026-12-05: an image a document or an issue body shows, resolved and bounded
// by the path rules, typed by its bytes, under the limits. Reads only.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };

const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"    exclude:",
	"      - drafts",
	"  - key: readme",
	"    path: README.md",
];

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS),
	);
	content
		.document(ROOT, "README.md", "# Atlas\n")
		.document(ROOT, "docs/guide.md", "# Guide\n")
		.document(ROOT, "docs/deep/page.md", "# Deep\n")
		.document(ROOT, "docs/img/flow.png", pngHeader(640, 480))
		.document(ROOT, "docs/img/photo.JPG", jpegHeader(800, 600))
		.document(ROOT, "docs/img/anim.gif", gifHeader(20, 10))
		.document(ROOT, "docs/img/shot.webp", webpHeader(300, 200))
		.document(ROOT, "docs/img/my flow.png", pngHeader(2, 2))
		.document(ROOT, "docs/img/really-png.jpg", pngHeader(4, 3))
		.document(ROOT, "docs/img/fake.png", "<html><script>alert(1)</script></html>")
		.document(ROOT, "docs/img/drawing.png", SVG_TEXT)
		.document(ROOT, "docs/img/drawing.svg", SVG_TEXT)
		.document(ROOT, "docs/img/pointer.png", LFS_POINTER)
		.document(ROOT, "docs/img/huge.png", pngHeader(MAX_IMAGE_SIDE + 1, 10))
		.document(ROOT, "docs/img/notes.txt", "secret")
		.document(ROOT, "docs/drafts/wip.png", pngHeader(1, 1))
		.document(ROOT, "docs/.hidden/a.png", pngHeader(1, 1))
		.document(ROOT, "assets/logo.png", pngHeader(64, 64))
		.document(ROOT, ".shipfr/attachments/a.png", pngHeader(1, 1))
		.document(ROOT, "node_modules/pkg/a.png", pngHeader(1, 1))
		.document(ROOT, ".git/a.png", pngHeader(1, 1));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	return { content, api: createShipfr(ports) };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** The reason an image is refused for, checking the code. */
async function refusal(outcome: Promise<Outcome<unknown>>): Promise<ImageRefusal> {
	const failed = error(await outcome);
	expect(failed.code).toBe("not_found.image");
	return failed.details?.reason as ImageRefusal;
}

describe("showImage in a document", () => {
	it("resolves a relative address against the document's folder and reads type and size from the bytes", async () => {
		const { api } = atlas();
		const shown = value(
			await api.showImage({ scope, document: "docs/guide.md", src: "./img/flow.png" }),
		);
		expect(shown.project).toMatchObject({ uid: ATLAS_UID, key: "ATL", path: ROOT });
		expect({ ...shown, project: null }).toStrictEqual({
			project: null,
			path: "docs/img/flow.png",
			mount: "docs",
			type: "image/png",
			size: pngHeader(640, 480).length,
			width: 640,
			height: 480,
		});
		const deep = { scope, document: "docs/deep/page.md" };
		expect(value(await api.showImage({ ...deep, src: "../img/photo.JPG" }))).toMatchObject({
			path: "docs/img/photo.JPG",
			type: "image/jpeg",
			width: 800,
		});
		expect(value(await api.showImage({ ...deep, src: "../img/anim.gif?raw=1#top" }))).toMatchObject(
			{
				type: "image/gif",
			},
		);
		expect(value(await api.showImage({ ...deep, src: "../img/shot.webp" }))).toMatchObject({
			type: "image/webp",
			height: 200,
		});
	});

	it("decodes the address once, as a link's", async () => {
		const { api } = atlas();
		expect(
			value(await api.showImage({ scope, document: "docs/guide.md", src: "img/my%20flow.png" }))
				.path,
		).toBe("docs/img/my flow.png");
		expect(
			value(await api.showImage({ scope, document: "docs/guide.md", src: "img/my flow.png" })).path,
		).toBe("docs/img/my flow.png");
		expect(
			await refusal(api.showImage({ scope, document: "docs/guide.md", src: "img/a%zz.png" })),
		).toBe("path_form");
		expect(
			await refusal(api.showImage({ scope, document: "docs/guide.md", src: "img/a%2525.png" })),
		).toBe("path_form");
		expect(
			await refusal(api.showImage({ scope, document: "docs/guide.md", src: "img%2Fflow.png" })),
		).toBe("path_form");
	});

	it("serves the type the bytes have, whatever the name says", async () => {
		const { api } = atlas();
		expect(
			value(await api.showImage({ scope, document: "docs/guide.md", src: "img/really-png.jpg" }))
				.type,
		).toBe("image/png");
	});

	it("refuses a climb out of the mount, and out of the project", async () => {
		const { api } = atlas();
		const at = { scope, document: "docs/guide.md" };
		const climb = error(await api.showImage({ ...at, src: "../assets/logo.png" }));
		expect(climb.details).toStrictEqual({
			path: "../assets/logo.png",
			resolved: "assets/logo.png",
			reason: "outside_mount",
		});
		expect(await refusal(api.showImage({ ...at, src: "../../etc/x.png" }))).toBe("outside_root");
	});

	it("refuses a symbolic link out of the mount", async () => {
		const { api, content } = atlas();
		content.document(ROOT, "docs/img/link.png", pngHeader(1, 1));
		content.outsideMount.add(`${ROOT}/docs/img/link.png`);
		expect(
			await refusal(api.showImage({ scope, document: "docs/guide.md", src: "img/link.png" })),
		).toBe("outside_mount");
	});

	it("refuses an excluded file: the mount's patterns and the defaults", async () => {
		const { api } = atlas();
		const at = { scope, document: "docs/guide.md" };
		expect(await refusal(api.showImage({ ...at, src: "drafts/wip.png" }))).toBe("excluded");
		expect(await refusal(api.showImage({ ...at, src: ".hidden/a.png" }))).toBe("excluded");
	});

	it("refuses a missing file, naming the listed spelling when only the case differs", async () => {
		const { api } = atlas();
		const at = { scope, document: "docs/guide.md" };
		expect(await refusal(api.showImage({ ...at, src: "img/none.png" }))).toBe("missing");
		const near = error(await api.showImage({ ...at, src: "img/Flow.png" }));
		expect(near.details?.reason).toBe("missing");
		expect(near.hint).toContain("docs/img/flow.png");
	});

	it("refuses a wrong type disguised by its extension, SVG and an LFS pointer, each by name", async () => {
		const { api } = atlas();
		const at = { scope, document: "docs/guide.md" };
		expect(await refusal(api.showImage({ ...at, src: "img/fake.png" }))).toBe("not_image");
		expect(await refusal(api.showImage({ ...at, src: "img/drawing.png" }))).toBe("svg");
		expect(await refusal(api.showImage({ ...at, src: "img/drawing.svg" }))).toBe("svg");
		const pointer = error(await api.showImage({ ...at, src: "img/pointer.png" }));
		expect(pointer.details?.reason).toBe("lfs_pointer");
		expect(pointer.hint).toContain("git lfs pull");
	});

	it("never opens a file whose name is not an image's", async () => {
		const { api, content } = atlas();
		content.documentCalls.length = 0;
		expect(
			await refusal(api.showImage({ scope, document: "docs/guide.md", src: "img/notes.txt" })),
		).toBe("not_image");
		expect(
			await refusal(api.showImage({ scope, document: "docs/guide.md", src: "img/drawing.svg" })),
		).toBe("svg");
		expect(content.documentCalls.filter((call) => call.includes("img/"))).toStrictEqual([]);
	});

	it("refuses a file over the size limit without reading it, and one too wide", async () => {
		const { api, content } = atlas();
		const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
		big.set(pngHeader(10, 10));
		content.document(ROOT, "docs/img/big.png", big);
		content.documentCalls.length = 0;
		const failed = error(
			await api.showImage({ scope, document: "docs/guide.md", src: "img/big.png" }),
		);
		expect(failed.details?.reason).toBe("too_large");
		expect(failed.message).toContain("larger than image_bytes (10,485,760 bytes)");
		expect(failed.details).toMatchObject({
			limit: "image_bytes",
			max: MAX_IMAGE_BYTES,
			size: MAX_IMAGE_BYTES + 1,
		});
		expect(content.documentCalls).not.toContain("readDocument docs/img/big.png");
		const wide = error(
			await api.showImage({ scope, document: "docs/guide.md", src: "img/huge.png" }),
		);
		expect(wide.details?.reason).toBe("too_large");
		expect(wide.message).toContain(`${MAX_IMAGE_SIDE} px`);
	});

	it("refuses addresses that aren't relative paths: remote, data, script, absolute, a backslash", async () => {
		const { api, content } = atlas();
		const at = { scope, document: "docs/guide.md" };
		content.documentCalls.length = 0;
		expect(await refusal(api.showImage({ ...at, src: "https://example.com/a.png" }))).toBe(
			"remote",
		);
		expect(await refusal(api.showImage({ ...at, src: "HTTP://example.com/a.png" }))).toBe("remote");
		for (const src of [
			"data:image/png;base64,iVBORw0KGgo=",
			"javascript:alert(1)",
			"file:///etc/passwd",
			"/etc/x.png",
			"//host/a.png",
			"\\\\host\\a.png",
			"img\\flow.png",
			"",
			"  ",
		]) {
			expect(await refusal(api.showImage({ ...at, src })), src).toBe("path_form");
		}
		expect(content.documentCalls.filter((call) => call.includes(".png"))).toStrictEqual([]);
	});

	it("needs the document to be one, and holds no image in a file mount", async () => {
		const { api } = atlas();
		const missing = error(
			await api.showImage({ scope, document: "docs/none.md", src: "img/flow.png" }),
		);
		expect(missing.code).toBe("not_found.document");
		expect(
			await refusal(api.showImage({ scope, document: "README.md", src: "assets/logo.png" })),
		).toBe("outside_mount");
	});
});

describe("showImage in an issue body", () => {
	it("resolves against the project root, anywhere inside it", async () => {
		const { api } = atlas();
		expect(value(await api.showImage({ scope, src: "assets/logo.png" }))).toMatchObject({
			path: "assets/logo.png",
			mount: null,
			width: 64,
		});
		expect(value(await api.showImage({ scope, src: "./docs/img/flow.png" })).path).toBe(
			"docs/img/flow.png",
		);
	});

	it("refuses a climb above the root, the default exclusions and a link out of the root", async () => {
		const { api, content } = atlas();
		expect(await refusal(api.showImage({ scope, src: "../x.png" }))).toBe("outside_root");
		expect(await refusal(api.showImage({ scope, src: ".shipfr/attachments/a.png" }))).toBe(
			"excluded",
		);
		expect(await refusal(api.showImage({ scope, src: "node_modules/pkg/a.png" }))).toBe("excluded");
		expect(await refusal(api.showImage({ scope, src: ".git/a.png" }))).toBe("excluded");
		content.outsideMount.add(`${ROOT}/assets/logo.png`);
		expect(await refusal(api.showImage({ scope, src: "assets/logo.png" }))).toBe("outside_root");
	});
});

describe("readImage", () => {
	it("answers the bytes with what showImage answers", async () => {
		const { api } = atlas();
		const read = value(
			await api.readImage({ scope, document: "docs/guide.md", src: "img/flow.png" }),
		);
		expect(read.bytes).toStrictEqual(pngHeader(640, 480));
		const { bytes: _bytes, ...shown } = read;
		expect(shown).toStrictEqual(
			value(await api.showImage({ scope, document: "docs/guide.md", src: "img/flow.png" })),
		);
	});

	it("refuses alike", async () => {
		const { api } = atlas();
		expect(await refusal(api.readImage({ scope, src: "../x.png" }))).toBe("outside_root");
	});
});
