import type { LinkEntry } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { blockerOf, splitLinks } from "../src/dependencies.ts";
import type { IssueFile } from "../src/issue-view.ts";
import { readRepositories } from "../src/repositories.ts";

const HOME = "019b3fa1-2ce8-7000-8000-000000000001";
const OTHER = "019b3fa1-2ce8-7000-8000-000000000002";
const uid = (n: number): string => `019b3fa1-2ce8-7000-8001-${String(n).padStart(12, "0")}`;

describe("long lists in a file", () => {
	it("keep each link once, the first as written", () => {
		const cross = (project: string, n: number): LinkEntry => ({
			project_uid: project,
			issue_uid: uid(n),
		});
		const list = [uid(2), cross(OTHER, 1), uid(1), cross(HOME, 2), cross(OTHER, 1), uid(1)];
		expect(splitLinks(list, HOME)).toStrictEqual({
			same: [uid(2), uid(1)],
			cross: [cross(OTHER, 1)],
		});
	});

	it("name the first of two issues with one UID, and say when none has it", () => {
		const file = (id: string, of: string | null): IssueFile =>
			({ detail: { uid: of, id, title: id, status: "todo" } }) as IssueFile;
		const files = [file("ATL-1", null), file("ATL-2", uid(1)), file("ATL-3", uid(1))];
		expect(blockerOf(files, uid(1))).toMatchObject({ resolved: true, id: "ATL-2" });
		expect(blockerOf(files, uid(9))).toStrictEqual({
			uid: uid(9),
			resolved: false,
			id: null,
			title: null,
			status: null,
		});
	});

	it("take time in proportion to their number", () => {
		const count = 20_000;
		const links: LinkEntry[] = Array.from({ length: count }, (_, i) =>
			i % 2 === 0 ? uid(i) : { project_uid: OTHER, issue_uid: uid(i) },
		);
		const files = links.map(
			(_, i) =>
				({ detail: { uid: uid(i), id: `ATL-${i}`, title: "T", status: "todo" } }) as IssueFile,
		);
		const repositories = links.map((_, i) => ({ key: `r${i}`, remote: `github.com/acme/r${i}` }));
		// Each entry on its own: the same work without the list around it.
		const alone = cpuOf(() => {
			for (const link of links) splitLinks([link], HOME);
			for (const repository of repositories) readRepositories([repository], undefined);
		});
		const work = cpuOf(() => {
			splitLinks(links, HOME);
			for (let i = 0; i < count; i += 1) blockerOf(files, uid(i));
			readRepositories(repositories, undefined);
		});
		expect(work).toBeLessThan(alone * 5 + 100);
	});
});
