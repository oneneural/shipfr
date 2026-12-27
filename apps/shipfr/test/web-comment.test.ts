import { describe, expect, it } from "vitest";
import {
	bodies,
	COUNT,
	commentFiles,
	EDITOR,
	FIELD,
	HEAD,
	HELD,
	ids,
	openIssue,
	PROBLEM,
	SAID,
	send,
	sent,
	TEXT,
	write,
	writing,
} from "./comment-harness.ts";
import { accessible, openAtlas } from "./issue-harness.ts";
import { GITHUB_TOKEN } from "./secret-values.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-428: a person comments on an issue from its page and from the pane beside the list, with real keys, against the
// comment's file on disk. What changes meanwhile is in web-comment-changes.test.ts.

describe.skipIf(browser === null)("a comment written in the browser (SHIP-428)", () => {
	it.each([
		["page", "light"],
		["pane", "dark"],
	] as const)(
		"lands in the thread and in a file as the local user's, from the web (%s, %s)",
		async (view, colorScheme) => {
			const { page, address, atlas, as } = await openAtlas({ view, colorScheme, full: false });
			const loaded: string[] = [];
			page.on("request", (request) => loaded.push(new URL(request.url()).pathname));
			await openIssue(page, address);
			await shows(page, `document.querySelector("[data-comment-text]") !== null`);
			await shows(
				page,
				`document.querySelector("[data-description-add], [data-description-text]") !== null`,
			);
			// Nobody has commented yet, so the editor hasn't been asked for.
			expect(loaded.filter((path) => /markdown-editor/.test(path))).toStrictEqual([]);
			await accessible(page, "the field at rest");

			await write(page, "Works on **my phone**, see ATL-43.");
			expect(loaded.some((path) => /markdown-editor/.test(path))).toBe(true);
			await accessible(page, "the field with the editor");
			await send(page);
			await sent(page);
			await shows(page, `${COUNT} === "1"`);
			expect(await js(page, TEXT)).toBe("");
			// The cursor stays, to write the next one.
			await writing(page);

			const files = commentFiles(atlas);
			expect(Object.keys(files)).toStrictEqual(["ATL-42-c1.md"]);
			const { head = "", body } = files["ATL-42-c1.md"] ?? {};
			expect(body).toBe("Works on **my phone**, see ATL-43.\n");
			expect(head).toMatch(/^via: "web"$/m);
			expect(head).not.toMatch(/^(agent|session):/m);
			// The author on the page is the file's, whom the service named.
			const actor = /^actor: "(.+)"$/m.exec(head)?.[1];
			const comment = `document.querySelector('[data-comment="ATL-42-c1"]')`;
			expect(await js(page, `${comment}.querySelector("[data-comment-author]").textContent`)).toBe(
				actor,
			);
			expect(await js(page, `${comment}.querySelector("[data-comment-via]").textContent`)).toBe(
				" · web",
			);
			expect(await js(page, `${comment}.querySelector("strong").textContent`)).toBe("my phone");
			// And to every other client.
			const { data } = JSON.parse(
				as("agent-1", ["issue", "comments", "ATL-42", "--json"]).stdout,
			) as { data: { comments: readonly unknown[] } };
			expect(data.comments).toMatchObject([{ actor, via: "web", agent: null, session: null }]);
			// The activity log says where it was made, as of a page's edit.
			expect(as("dana", ["activity", "--limit", "1"]).stdout).toMatch(/ATL-42.*via web/);

			// And by the button, with the next one's number.
			await page.keyboard.type("Second.");
			expect(await js(page, SAID)).toBe("");
			await page.click("[data-comment-send]");
			await shows(page, `${COUNT} === "2"`);
			expect(await ids(page)).toStrictEqual(["ATL-42-c1", "ATL-42-c2"]);
			expect(bodies(atlas)[1]).toBe("Second.\n");
		},
	);

	it("gives Enter to the menu of issues while it is open, and Mod+Enter still sends (SHIP-431)", async () => {
		const { page, address, atlas } = await openAtlas({ full: false });
		await openIssue(page, address);
		await write(page, "See @email");
		await shows(page, `document.querySelector('#lv-suggest [aria-selected="true"]') !== null`);
		await page.keyboard.press("Enter");
		await shows(page, `${TEXT} === "See ATL-42"`);
		expect(commentFiles(atlas)).toStrictEqual({});

		await page.keyboard.type(" and @email");
		await shows(page, `document.querySelector('#lv-suggest [aria-selected="true"]') !== null`);
		await send(page);
		await sent(page);
		expect(bodies(atlas)).toStrictEqual(["See ATL-42 and @email\n"]);
	});

	it("keeps every key typed while the editor loads, where the cursor was, and never as a shortcut", async () => {
		const { page, address, atlas } = await openAtlas({ full: false });
		let release = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route(/markdown-editor/, async (route) => {
			await held;
			await route.continue();
		});
		await openIssue(page, address);
		await page.click("[data-comment-text]");
		// C, J and E are keys of the page; here they are letters.
		await page.keyboard.type("cje end");
		for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowLeft");
		release();
		await writing(page);
		expect(await js(page, TEXT)).toBe("cje end");
		expect(await js(page, HEAD)).toBe(3);
		await page.keyboard.type("!");
		await send(page);
		await sent(page);
		expect(bodies(atlas)).toStrictEqual(["cje! end\n"]);
	});

	it("never swaps under a word an input method is writing, and undo takes back what was pasted before", async () => {
		const { page, address, atlas, context } = await openAtlas({ full: false });
		let release = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route(/markdown-editor/, async (route) => {
			await held;
			await route.continue();
		});
		await openIssue(page, address);
		const arrived = page.waitForResponse(/markdown-editor/);
		await page.keyboard.press("m");
		await page.keyboard.type("See ");
		const ime = await context.newCDPSession(page);
		const compose = (text: string) =>
			ime.send("Input.imeSetComposition", {
				text,
				selectionStart: text.length,
				selectionEnd: text.length,
			});
		await compose("に");
		release();
		await (await arrived).finished();
		await page.waitForTimeout(300);
		// The editor is there to be used, and the word goes on in the box it began in.
		expect(await js(page, `document.querySelector("${EDITOR}") === null`)).toBe(true);
		await compose("にほ");
		await ime.send("Input.insertText", { text: "日本" });
		await writing(page);
		expect(await js(page, TEXT)).toBe("See 日本");
		expect(await js(page, HEAD)).toBe("See 日本".length);
		await page.keyboard.type("!");
		await shows(page, `${TEXT} === "See 日本!"`);
		// Undo right after the change takes back what was written, before the editor too, and redo brings it again.
		await page.keyboard.press("ControlOrMeta+z");
		await page.keyboard.press("ControlOrMeta+z");
		await shows(page, `${TEXT} === ""`);
		for (let i = 0; i < 2; i += 1) await page.keyboard.press("ControlOrMeta+Shift+Z");
		await shows(page, `${TEXT} === "See 日本!"`);
		await send(page);
		await sent(page);
		expect(bodies(atlas)).toStrictEqual(["See 日本!\n"]);
	});

	it("keeps a paste made before the editor loads, and undoes it alone after", async () => {
		const { page, address, context } = await openAtlas({ full: false });
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		let release = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route(/markdown-editor/, async (route) => {
			await held;
			await route.continue();
		});
		await openIssue(page, address);
		await js(page, `navigator.clipboard.writeText("- one\\n- two\\n")`);
		await page.keyboard.press("m");
		await page.keyboard.press("ControlOrMeta+v");
		await shows(page, `${HELD} === "- one\\n- two\\n"`);
		release();
		await writing(page);
		expect(await js(page, TEXT)).toBe("- one\n- two\n");
		await page.keyboard.press("ControlOrMeta+z");
		await shows(page, `${TEXT} === ""`);
		await page.keyboard.press("ControlOrMeta+Shift+Z");
		await shows(page, `${TEXT} === "- one\\n- two\\n"`);
	});

	it("still sends when the editor can't be loaded, as after an upgrade", async () => {
		const { page, address, atlas } = await openAtlas({ full: false });
		await page.route(/markdown-editor/, (route) => route.abort());
		await openIssue(page, address);
		await page.keyboard.press("m");
		await page.keyboard.type("Plain.");
		await page.waitForTimeout(300);
		expect(await js(page, HELD)).toBe("Plain.");
		await send(page);
		await sent(page);
		expect(await js(page, HELD)).toBe("");
		expect(bodies(atlas)).toStrictEqual(["Plain.\n"]);
	});

	it.each([
		["a checklist", "- [ ] one"],
		["code", "```\ncode"],
		["a table", "| a | b |\n| --- | --- |\n| 1 | 2 |"],
	])(
		"Mod+Enter sends from %s too, where it does something else in a document",
		async (_in, text) => {
			const { page, address, atlas } = await openAtlas({ full: false });
			await openIssue(page, address);
			await page.focus("[data-comment-text]");
			await writing(page);
			await js(page, `document.execCommand("insertText", false, ${JSON.stringify(text)})`);
			const typed = await js<string>(page, TEXT);
			await send(page);
			await sent(page);
			expect(bodies(atlas)).toStrictEqual([`${typed.trimEnd()}\n`]);
		},
	);

	it("keeps each issue's draft through J, K, Back, the list and the other view, and Escape drops none", async () => {
		const { page, address, atlas } = await openAtlas({ view: "pane", full: false });
		await openIssue(page, address);
		await write(page, "For 42.");
		await page.keyboard.press("Escape");
		// Escape left the field, not the issue: the page's keys work again.
		await shows(page, `!document.querySelector("${FIELD}").contains(document.activeElement)`);
		expect(await js(page, HELD)).toBe("For 42.");
		await page.keyboard.press("j");
		await shows(page, `!location.pathname.endsWith("ATL-42")`);
		await page.waitForSelector(FIELD);
		const other = await js<string>(page, `location.pathname.split("/").at(-1)`);
		await shows(page, `${HELD} === ""`);
		await write(page, "For the other.");
		await page.keyboard.press("Escape");
		await page.keyboard.press("k");
		await shows(page, `location.pathname.endsWith("ATL-42") && ${HELD} === "For 42."`);
		// The next Escape closes the pane, and nothing asks.
		await page.keyboard.press("Escape");
		await shows(page, `document.querySelector("[data-open-issue]") === null`);
		expect(await js(page, `document.querySelector("[data-unsaved-leave]") === null`)).toBe(true);
		await page.goBack();
		await shows(page, `${HELD} === "For 42."`);
		await page.keyboard.press("m");
		await writing(page);
		await send(page);
		await sent(page);
		expect(Object.keys(commentFiles(atlas))).toStrictEqual(["ATL-42-c1.md"]);
		expect(bodies(atlas)).toStrictEqual(["For 42.\n"]);
		await page.click(`[data-issue="${other}"]`);
		await shows(page, `${HELD} === "For the other."`);
	});

	it("keeps the button in view under a comment that grows", async () => {
		const { page, address } = await openAtlas({ full: false, height: 600 });
		await openIssue(page, address);
		await write(page, "One.");
		for (let line = 0; line < 30; line += 1) await page.keyboard.press("Enter");
		await page.keyboard.type("The end.");
		await shows(
			page,
			`(() => { const foot = document.querySelector("[data-comment-send]").getBoundingClientRect(); return foot.bottom <= document.querySelector("[data-issue-page-body]").getBoundingClientRect().bottom; })()`,
		);
	});

	it("asks before the tab is closed or loaded again with a comment in it", async () => {
		const { page, address } = await openAtlas({ full: false });
		await openIssue(page, address);
		await write(page, "Not sent.");
		const asked = new Promise<string>((resolve) => {
			page.once("dialog", (dialog) => {
				resolve(dialog.type());
				void dialog.dismiss();
			});
		});
		await page.close({ runBeforeUnload: true });
		expect(await asked).toBe("beforeunload");
		expect(await js(page, TEXT)).toBe("Not sent.");
		// The status bar doesn't say all is saved over it.
		const saved = `document.querySelector("[data-save-state]").textContent`;
		expect(await js(page, saved)).toBe("Unsaved text");
		await send(page);
		await shows(page, `${saved} === "All saved"`);
	});

	it("says beside the field why an empty, a too long and a secret one isn't sent, and keeps the text", async () => {
		const { page, address, atlas } = await openAtlas({ full: false });
		await openIssue(page, address);
		await page.click("[data-comment-send]");
		await shows(page, `${PROBLEM}?.includes("Write something first.")`);

		const long = `${"x".repeat(64 * 1024)}y`;
		await page.focus("[data-comment-text]");
		await writing(page);
		await js(page, `document.execCommand("insertText", false, ${JSON.stringify(long)})`);
		await shows(page, `${PROBLEM} === undefined`);
		await send(page);
		await shows(page, `${PROBLEM}?.includes("at most 64 KiB")`);
		expect(await js(page, `${TEXT}.length`)).toBe(long.length);
		expect(await js(page, `document.querySelector("[data-comment-problem]").role`)).toBe("alert");
		await accessible(page, "refused");
		expect(bodies(atlas)).toStrictEqual([]);

		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type(`The token is ${GITHUB_TOKEN}`);
		await send(page);
		await page.waitForSelector("[data-secret-confirm]");
		await page.click("[data-secret-cancel]");
		await page.waitForSelector("[data-comment-problem]");
		expect(await js(page, TEXT)).toContain(GITHUB_TOKEN);
		expect(bodies(atlas)).toStrictEqual([]);
		// Confirmed, it is written, once, though the answer is lost.
		let answers = 0;
		await page.route("**/v1/addComment", async (route) => {
			const input = route.request().postDataJSON() as { allow_secret?: boolean };
			if (input.allow_secret !== true || answers > 0) return route.continue();
			answers += 1;
			await route.fetch();
			return route.abort("connectionreset");
		});
		await page.click("[data-comment-send]");
		await page.click("[data-secret-save]");
		await sent(page);
		expect(answers).toBe(1);
		expect(bodies(atlas)).toStrictEqual([`The token is ${GITHUB_TOKEN}\n`]);
	});
});
