import type { ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { revisionOpened, revisionRefused, revisionShown } from "../src/form-revision.ts";

const stale: ShipfrError = {
	code: "conflict.stale_revision",
	message: "The file changed since it was read.",
};
const other: ShipfrError = { code: "validation.failed", message: "Not a date." };

describe("a form's revision (ADR 0020)", () => {
	it("writes under the revision shown when it opened, even once the page shows a newer one", () => {
		const opened = revisionOpened("sha256:a");
		expect(opened.current).toBe("sha256:a");
		// A change on disk while the form is open is refused, never written unseen.
		expect(revisionShown(opened, "sha256:b")).toBe(opened);
	});

	it("after a stale refusal, takes the revision the page reads next, so the next save can land", () => {
		const opened = revisionOpened("sha256:a");
		// Refused before the page read the change: the form waits for it.
		const waiting = revisionRefused(opened, "sha256:a", stale);
		expect(waiting).toStrictEqual({ current: "sha256:a", stale: "sha256:a" });
		expect(revisionShown(waiting, "sha256:a")).toBe(waiting);
		expect(revisionShown(waiting, null)).toBe(waiting);
		// The page shows the change: the next save goes under it.
		expect(revisionShown(waiting, "sha256:b")).toStrictEqual({ current: "sha256:b", stale: null });
	});

	it("takes the newer revision at once when the page already shows it as the refusal arrives", () => {
		const refused = revisionRefused(revisionOpened("sha256:a"), "sha256:b", stale);
		expect(refused).toStrictEqual({ current: "sha256:b", stale: null });
	});

	it("moves on only once a stale refusal said the person has seen the change", () => {
		const opened = revisionOpened("sha256:a");
		// Any other refusal keeps the revision: the person hasn't been shown a change.
		expect(revisionRefused(opened, "sha256:b", other)).toBe(opened);
		// A form that opened with no revision has nothing to move on from.
		const none = revisionOpened(null);
		expect(revisionRefused(none, "sha256:b", stale)).toBe(none);
		// Opening again takes the revision shown now and forgets a refusal.
		expect(revisionOpened("sha256:c")).toStrictEqual({ current: "sha256:c", stale: null });
	});
});
