import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	bodies,
	COUNT,
	FIELD,
	HEAD,
	HELD,
	ids,
	openIssue,
	PROBLEM,
	send,
	sent,
	TEXT,
	write,
	writing,
} from "./comment-harness.ts";
import { issueFile } from "./description-harness.ts";
import { openAtlas } from "./issue-harness.ts";
import { shipfr, track } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-428 AC-4: an issue, its thread or ShipFR changes while a comment is written or sent. Nothing typed is ever lost,
// and a comment lands once. Two writers: the page, and the CLI or an editor.

/** Where the field's top is on the screen, once what was drawn last is painted: a frame sets it right before that. */
const TOP = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
	done(Math.round(document.querySelector("${FIELD}").getBoundingClientRect().top)))))`;

/** ATL-42's comment `n` as a file. */
function commentFile(n: number): string {
	return `---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-00000000c${String(n).padStart(3, "0")}"
id: "ATL-42-c${n}"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000042"
actor: "lee"
via: "cli"
created_at: "2026-12-05T09:${String(n).padStart(2, "0")}:00Z"
---
Comment ${n}.
`;
}

describe.skipIf(browser === null)(
	"a thread that changes while a comment is written (SHIP-428)",
	() => {
		it.each(["page", "pane"] as const)(
			"somebody else's comment moves neither the text, the cursor nor the field on the %s",
			async (view) => {
				const { as, page, address } = await openAtlas({ view, full: false, height: 600 });
				for (let n = 1; n <= 8; n += 1) as("lee", ["issue", "comment", "ATL-42", `Before ${n}.`]);
				await openIssue(page, address);
				await write(page, "Half a thought");
				for (let i = 0; i < 7; i += 1) await page.keyboard.press("ArrowLeft");
				const top = await js<number>(page, TOP);
				const at = await js<number>(page, HEAD);
				as("agent-1", ["issue", "comment", "ATL-42", "One\n\ntwo\n\nthree\n\nfour."]);
				await shows(page, `${COUNT} === "9"`);
				expect(await js(page, TOP)).toBe(top);
				expect(await js(page, TEXT)).toBe("Half a thought");
				expect(await js(page, HEAD)).toBe(at);
				await writing(page);
				await page.keyboard.type("way ");
				expect(await js(page, TEXT)).toBe("Half a way thought");
				// Its own lands above it, and it stays too.
				await send(page);
				await sent(page);
				await shows(page, `${COUNT} === "10"`);
				expect(await js(page, TOP)).toBe(top);
			},
		);

		it("counts right past the latest 20, with the earlier ones folded and shown", async () => {
			const { page, address, atlas } = await openAtlas({ full: false });
			const folder = join(atlas, ".shipfr", "comments");
			mkdirSync(folder, { recursive: true });
			for (let n = 1; n <= 22; n += 1)
				writeFileSync(join(folder, `ATL-42-c${n}.md`), commentFile(n));
			await openIssue(page, address);
			await shows(page, `${COUNT} === "22"`);
			await write(page, "The 23rd.");
			await send(page);
			await sent(page);
			await shows(page, `${COUNT} === "23"`);
			const earlier = `document.querySelector("[data-comments-earlier]")?.textContent`;
			await shows(page, `${earlier} === "Show 3 earlier comments"`);
			expect(await ids(page)).toHaveLength(20);
			expect((await ids(page)).at(-1)).toBe("ATL-42-c23");
			await page.click("[data-comments-earlier]");
			await shows(page, `document.querySelectorAll("[data-comment]").length === 23`);
			await write(page, "The 24th.");
			await send(page);
			await shows(page, `${COUNT} === "24"`);
			await shows(page, `document.querySelectorAll("[data-comment]").length === 24`);
			expect((await ids(page)).at(-1)).toBe("ATL-42-c24");
		});

		it("a comment whose answer is lost lands once, and two quick presses send one", async () => {
			const { page, address, atlas } = await openAtlas({ full: false });
			await openIssue(page, address);
			const keys: string[] = [];
			await page.route("**/v1/addComment", async (route) => {
				keys.push((route.request().postDataJSON() as { idempotency_key: string }).idempotency_key);
				if (keys.length > 1) return route.continue();
				await route.fetch();
				return route.abort("connectionreset");
			});
			await write(page, "Once.");
			await send(page);
			await send(page);
			await sent(page);
			await send(page);
			expect(keys).toHaveLength(2);
			expect(new Set(keys).size).toBe(1);
			await shows(page, `${COUNT} === "1"`);
			expect(bodies(atlas)).toStrictEqual(["Once.\n"]);
			expect(await js(page, `${PROBLEM} === undefined`)).toBe(true);
			await page.unroute("**/v1/addComment");

			// No answer at all, though it was written: the page says it may be there, and the next press adds none.
			await page.route("**/v1/addComment", async (route) => {
				await route.fetch();
				return route.abort("connectionreset");
			});
			await page.keyboard.type("Twice?");
			await send(page);
			await shows(page, `${PROBLEM}?.includes("may have been added")`);
			expect(await js(page, TEXT)).toBe("Twice?");
			await page.unroute("**/v1/addComment");
			await shows(page, `document.querySelector("[data-service-notice]") === null`);
			await send(page);
			await sent(page);
			expect(bodies(atlas)).toStrictEqual(["Once.\n", "Twice?\n"]);

			// Said again on purpose, the same words are another comment.
			await page.keyboard.type("Twice?");
			await send(page);
			await shows(page, `${COUNT} === "3"`);
			expect(bodies(atlas)).toStrictEqual(["Once.\n", "Twice?\n", "Twice?\n"]);
		});

		it("text typed while it is sent stays, and one left meanwhile still lands on its own issue", async () => {
			const { page, address, atlas } = await openAtlas({ view: "pane", full: false });
			await openIssue(page, address);
			let release = (): void => undefined;
			const holdNext = async (): Promise<void> => {
				const held = new Promise<void>((resolve) => {
					release = resolve;
				});
				await page.route(
					"**/v1/addComment",
					async (route) => {
						await held;
						await route.continue();
					},
					{ times: 1 },
				);
			};
			await holdNext();
			await write(page, "First.");
			await send(page);
			await page.keyboard.type(" Second");
			release();
			await shows(page, `${COUNT} === "1"`);
			await shows(page, `${TEXT} === "Second"`);
			await page.keyboard.type(".");
			expect(await js(page, TEXT)).toBe("Second.");

			await holdNext();
			await send(page);
			await page.keyboard.press("Escape");
			await page.keyboard.press("j");
			await shows(page, `!location.pathname.endsWith("ATL-42")`);
			await page.waitForSelector(FIELD);
			release();
			await expect
				.poll(() => bodies(atlas), { message: "both comments in the files" })
				.toStrictEqual(["First.\n", "Second.\n"]);
			expect(await js(page, HELD)).toBe("");
			await page.keyboard.press("k");
			await shows(page, `${COUNT} === "2" && ${HELD} === ""`);
		});

		it("keeps the text while the service is stopped, and sends it once it runs again", async () => {
			const { m, page, address, atlas } = await openAtlas({ full: false });
			await openIssue(page, address);
			await write(page, "Through a restart.");
			expect(shipfr(["service", "stop"], m.home, m).code).toBe(0);
			await page.waitForSelector("[data-service-notice]");
			await send(page);
			await shows(page, `${PROBLEM}?.includes("can't be reached")`);
			expect(await js(page, TEXT)).toBe("Through a restart.");
			expect(bodies(atlas)).toStrictEqual([]);
			const again = JSON.parse(
				shipfr(["service", "start", "--port", new URL(address).port, "--json"], m.home, m).stdout,
			) as Envelope<{ status: { pid: number } }>;
			if (!again.ok) throw new Error(again.error.message);
			track(again.data.status.pid, m);
			await shows(page, `document.querySelector("[data-service-notice]") === null`);
			// Nothing goes out by itself.
			expect(bodies(atlas)).toStrictEqual([]);
			expect(await js(page, TEXT)).toBe("Through a restart.");
			await page.focus("[data-comment-editor]");
			await send(page);
			await sent(page);
			expect(bodies(atlas)).toStrictEqual(["Through a restart.\n"]);
		});

		it("a project archived meanwhile keeps the text and says why it isn't sent", async () => {
			const { as, page, address, atlas } = await openAtlas({ full: false });
			await openIssue(page, address);
			await write(page, "Too late.");
			as("dana", ["project", "archive", "ATL"]);
			await send(page);
			await shows(page, `/archived/.test(${PROBLEM})`);
			expect(await js(page, TEXT)).toBe("Too late.");
			expect(bodies(atlas)).toStrictEqual([]);
			// An issue without a draft has no field there, since nothing can be written.
			await page.keyboard.press("ControlOrMeta+a");
			await page.keyboard.press("Backspace");
			await shows(page, `document.querySelector("${FIELD}") === null`);
		});

		it.each(["page", "pane"] as const)(
			"an issue removed meanwhile keeps the text on the %s, and leaving asks before it goes",
			async (view) => {
				const { page, address, atlas } = await openAtlas({ view, full: false });
				await openIssue(page, address);
				await write(page, "On nothing.");
				rmSync(issueFile(atlas).path);
				await send(page);
				await shows(page, `${PROBLEM}?.includes("ATL-42 isn't in this project any more")`);
				await page.waitForSelector("[data-comment-gone] [data-comment-copy]");
				expect(await js(page, HELD)).toBe("On nothing.");
				expect(bodies(atlas)).toStrictEqual([]);
				await page.click('[data-nav="overview"], a[href$="/projects/ATL"]');
				await page.waitForSelector("[data-unsaved-leave]");
				await page.click("[data-unsaved-stay]");
				expect(await js(page, HELD)).toBe("On nothing.");
				await page.click('[data-nav="overview"], a[href$="/projects/ATL"]');
				await page.click("[data-unsaved-drop]");
				await shows(page, `document.querySelector("${FIELD}") === null`);
				// Dropped, so nothing asks again.
				await page.goBack();
				await shows(page, `document.body.innerText.includes("is no longer in")`);
				expect(await js(page, `document.querySelector("${FIELD}") === null`)).toBe(true);
			},
		);

		it("a comment on an issue renamed meanwhile lands on it, under its new ID", async () => {
			const { as, page, address, atlas } = await openAtlas({ full: false });
			await openIssue(page, address);
			await write(page, "Still yours.");
			const { path, read } = issueFile(atlas);
			const renamed = path.replace("ATL-42", "ATL-420");
			const text = read().replace(/^id: .*$/m, 'id: "ATL-420"');
			renameSync(path, renamed);
			writeFileSync(renamed, text);
			await send(page);
			await expect
				.poll(() => bodies(atlas), { message: "the comment in a file" })
				.toStrictEqual(["Still yours.\n"]);
			expect(as("dana", ["issue", "comments", "ATL-420"]).stdout).toContain("Still yours.");
			expect(readFileSync(renamed, "utf8")).toBe(text);
		});
	},
);
