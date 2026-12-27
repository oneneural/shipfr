import { readFileSync, writeFileSync } from "node:fs";
import type { ServiceStart, ServiceStop } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { spawns } from "../../../test/timeouts.ts";
import { editorText } from "./editor-harness.ts";
import { alive, shipfr, startService, track } from "./service-harness.ts";
import {
	answerField,
	asksOn,
	data,
	docState,
	GUIDE,
	kept,
	notice,
	noticeKind,
	older,
	pagesOf,
	project,
	recordOf,
	saves,
	TYPED,
	typeAnswer,
	typeInDoc,
	typeTitle,
} from "./unsaved-harness.ts";
import { browser, copiedBy, js, mcpCall, shows } from "./web-harness.ts";

// The service that served the page goes away, and answers again (`unsaved-harness.ts`).

describe.skipIf(browser === null)("unsaved text and the service that goes away (SHIP-517)", () => {
	it(
		"stays when an agent's call replaces an older service, and saves through the new one",
		spawns,
		async () => {
			const at = project();
			const { address } = await startService(at.m);
			const context = await pagesOf();
			const doc = await typeInDoc(context, address);
			const answer = await typeAnswer(context, address);
			const title = await typeTitle(context, address);

			const old = older(at.m);
			await mcpCall(at.m, at.atlas, "project_show", {});
			// The open pages didn't keep the old service (SHIP-421), and the new one has its address.
			const now = recordOf(at.m);
			track(now.pid, at.m);
			expect([alive(old), now.pid === old, now.address]).toStrictEqual([false, false, address]);

			for (const page of [doc, answer, title]) {
				await shows(page, `document.querySelector("footer")?.textContent.includes("Live")`);
			}
			await kept(doc, answer, title);
			await saves(at, doc, answer, title);
		},
	);

	it(
		"stays when the service is stopped by hand: it says so, sends nothing, copies, asks before it goes, and saves later",
		spawns,
		async () => {
			const at = project();
			const { address, port } = await startService(at.m);
			const context = await pagesOf();
			const doc = await typeInDoc(context, address);
			const answer = await typeAnswer(context, address);
			const title = await typeTitle(context, address);

			expect(
				data<ServiceStop>(shipfr(["service", "stop", "--json"], at.m.home, at.m)).outcome,
			).toBe("stopped");
			for (const page of [doc, answer, title]) await shows(page, `${noticeKind} === "stopped"`);
			await kept(doc, answer, title);
			expect(await js<string>(doc, `${notice}.textContent`)).toContain(
				`shipfr service start --port ${port}`,
			);

			// Saving says nothing was sent, and keeps the text.
			const sent: string[] = [];
			for (const page of [doc, answer, title]) {
				page.on("request", (request) => {
					if (request.method() === "POST") sent.push(request.url());
				});
			}
			await doc.focus("[data-doc-editor]");
			await doc.keyboard.press("ControlOrMeta+s");
			await shows(doc, `${docState} === "failed"`);
			await answer.focus(answerField);
			await answer.keyboard.press("ControlOrMeta+Enter");
			await answer.waitForSelector("[data-request-problem]");
			await title.focus("[data-create-title]");
			await title.keyboard.press("Enter");
			await title.waitForSelector("[data-create-error]");
			await kept(doc, answer, title);
			expect(sent).toStrictEqual([]);

			// Each can be copied from the notice's list.
			for (const [page, text] of [
				[doc, `${GUIDE}${TYPED.doc}`],
				[answer, TYPED.answer],
				[title, TYPED.title],
			] as const) {
				await page.bringToFront();
				await page.click("[data-service-notice] [data-unsaved-show]");
				await page.waitForSelector("[data-unsaved-list]");
				const copied = await copiedBy(page, async () => {
					await page.click("[data-unsaved-list] [data-unsaved-copy]");
					await shows(
						page,
						`document.querySelector("[data-unsaved-list]").textContent.includes("Copied")`,
					);
				});
				expect(copied).toBe(text);
				await page.keyboard.press("Escape");
				await shows(page, `document.querySelector("[data-unsaved-list]") === null`);
			}

			// Reloading or closing the page asks, and a link inside it does too.
			for (const page of [doc, answer, title]) {
				expect(await asksOn(page, "location.reload()")).toBe("beforeunload");
			}
			await title.click('a[href="/my-work"]');
			await title.waitForSelector("[data-unsaved-leave]");
			await title.click("[data-unsaved-stay]");
			await shows(title, `document.querySelector("[data-unsaved-leave]") === null`);
			await kept(doc, answer, title);

			// The command the notice gives brings the pages back, and everything saves.
			const again = shipfr(["service", "start", "--port", String(port), "--json"], at.m.home, at.m);
			track(data<ServiceStart>(again).status.pid as number, at.m);
			for (const page of [doc, answer, title]) await shows(page, `${noticeKind} === "none"`);
			await kept(doc, answer, title);
			await saves(at, doc, answer, title);
		},
	);

	it(
		"refuses a save over a file that changed while the service was away, and keeps both texts",
		spawns,
		async () => {
			const at = project();
			const { address, port } = await startService(at.m);
			const doc = await typeInDoc(await pagesOf(), address);
			shipfr(["service", "stop"], at.m.home, at.m);
			await shows(doc, `${noticeKind} === "stopped"`);
			const theirs = `${GUIDE}Theirs.\n`;
			writeFileSync(at.guide, theirs);
			const again = shipfr(["service", "start", "--port", String(port), "--json"], at.m.home, at.m);
			track(data<ServiceStart>(again).status.pid as number, at.m);
			await shows(doc, `${noticeKind} === "none"`);
			await doc.waitForSelector("[data-text-changed-on-disk]");
			await doc.focus("[data-doc-editor]");
			await doc.keyboard.press("ControlOrMeta+s");
			await doc.waitForSelector("[data-text-compare]");
			expect(readFileSync(at.guide, "utf8")).toBe(theirs);
			expect(await js(doc, editorText)).toBe(`${GUIDE}${TYPED.doc}`);
		},
	);
});
