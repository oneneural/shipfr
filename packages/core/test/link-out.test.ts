import { describe, expect, it } from "vitest";
import {
	emptyWhenLinkedOut,
	folderFailure,
	linkOutReason,
	linkOutWarning,
	withoutTargets,
} from "../src/link-out.ts";

const LINK = { path: ".shipfr/issues", target: "../../private/.shipfr/issues" };

describe("a link out of the project, in words (SHIP-709)", () => {
	it("names the link, where it leads as written, and the two ways on", () => {
		const read = { kind: "unreadable", message: linkOutReason(LINK), link: LINK } as const;
		expect(folderFailure(".shipfr/issues", "/work/atlas", read)).toMatchObject({
			ok: false,
			error: {
				code: "io.failure",
				message:
					'.shipfr/issues at /work/atlas can\'t be read: .shipfr/issues is a symbolic link that leads out of the project, to "../../private/.shipfr/issues", so ShipFR reads nothing through it. ' +
					"Put the folder or file itself in the link's place, or work in the folder the link leads to.",
				hint: "When the link is out of the way, run the command again.",
				details: { path: "/work/atlas", link: ".shipfr/issues" },
			},
		});
	});

	it("shows a Windows link's text as written, and escapes only what could end or hide it", () => {
		const said = (target: string): string => linkOutReason({ path: ".shipfr", target });
		expect(said("..\\..\\outside")).toContain('to "..\\..\\outside", so');
		expect(said("\\\\computer\\new")).toContain('to "\\\\computer\\new", so');
		expect(said('a"b\nc\u001b[2J')).toContain('to "a\\u0022b\\nc\\u001b[2J", so');
	});

	it("says of any other folder only why it can't be read", () => {
		const read = { kind: "unreadable", message: "permission denied" } as const;
		expect(folderFailure(".shipfr/issues", "/work/atlas", read)).toMatchObject({
			error: {
				message: ".shipfr/issues at /work/atlas can't be read: permission denied.",
				details: { path: "/work/atlas" },
			},
		});
	});

	it("takes out where a link leads, whatever its text holds, and keeps the rest", () => {
		for (const target of ["../../private", "/srv/x", '\\\\computer\\"share"\\x', 'a" b', "a\\"]) {
			const said = linkOutWarning("ATL", { path: ".shipfr", target }).message;
			const told = withoutTargets(`${said} And "this" stays.`);
			expect(told).toBe(
				"ATL: .shipfr is a symbolic link that leads out of the project, to a place that is only shown on the machine ShipFR runs on, so ShipFR reads nothing through it. " +
					'Put the folder or file itself in the link\'s place, or work in the folder the link leads to. And "this" stays.',
			);
		}
	});

	it("takes only a folder linked out as empty, never one that can't be listed for now", () => {
		const empty = { kind: "read", names: [] as string[] } as const;
		const linked = { kind: "unreadable", message: linkOutReason(LINK), link: LINK } as const;
		const now = { kind: "unreadable", message: "permission denied" } as const;
		expect(emptyWhenLinkedOut(linked, empty)).toBe(empty);
		expect(emptyWhenLinkedOut(now, empty)).toBe(now);
	});
});
