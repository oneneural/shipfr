import { createServer } from "node:http";
import type { ServiceStart } from "@shipfr/contracts";
import { describe, expect, it, onTestFinished } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { here } from "./open-in-harness.ts";
import { shipfr, startService, track } from "./service-harness.ts";
import {
	accessible,
	data,
	noticeKind,
	older,
	pagesOf,
	project,
	recordOf,
	TYPED,
	typeTitle,
	value,
} from "./unsaved-harness.ts";
import { browser, js, mcpCall, shows } from "./web-harness.ts";

// What answers at the page's address after its service went away: another program, another ShipFR, another version
// (`unsaved-harness.ts`).

describe.skipIf(browser === null)("unsaved text and what answers next (SHIP-517)", () => {
	it(
		"never sends it to another program or another ShipFR that takes the address, and goes on with its own",
		spawns,
		async () => {
			const at = project();
			const { address, port } = await startService(at.m);
			const context = await pagesOf();
			// Interception off (test/chrome.ts): the page still reads its other screens' code as the service stops, and a
			// request held here through that blocking command would go out to the program that is there after it.
			await context.unrouteAll();
			const title = await typeTitle(context, address);
			await js(title, `document.querySelector("[data-create-title]").focus()`);
			const saveNow = async (): Promise<void> => {
				await title.focus("[data-create-title]");
				await title.keyboard.press("Enter");
				await title.waitForSelector("[data-create-error]");
				expect(await js(title, value("[data-create-title]"))).toBe(TYPED.title);
			};
			shipfr(["service", "stop"], at.m.home, at.m);
			await shows(title, `${noticeKind} === "stopped"`);

			// A program that says ShipFR's events and answers everything, but doesn't have the page's key.
			const got: string[] = [];
			const program = createServer((request, response) => {
				got.push(`${request.method} ${request.url}`);
				if (request.url === "/v1/events") {
					response.writeHead(200, { "content-type": "text/event-stream" });
					response.write(
						`data: ${JSON.stringify({ type: "ready", cursor: "x.1", at: new Date().toISOString() })}\n\n`,
					);
					return;
				}
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ ok: true, value: { key: "bm90IHRoZSBrZXk" }, warnings: [] }));
			});
			await new Promise<void>((resolve) => program.listen(port, "127.0.0.1", resolve));
			const close = (): Promise<void> =>
				new Promise((resolve) => {
					program.close(() => resolve());
					program.closeAllConnections();
				});
			onTestFinished(() => close());
			await shows(title, `${noticeKind} === "other"`);
			await saveNow();
			await close();
			// Only what finds out who answers: no project, search or text.
			expect([...new Set(got)].sort()).toStrictEqual(["GET /v1/events", "GET /v1/web/key"]);

			// Another data folder's ShipFR, at the same address.
			const other = machine();
			track(
				data<ServiceStart>(
					shipfr(["service", "start", "--port", String(port), "--json"], other.home, other),
				).status.pid as number,
				other,
			);
			await shows(title, `${noticeKind} === "other"`);
			await saveNow();
			await accessible(title, "another ShipFR's notice");
			shipfr(["service", "stop"], other.home, other);

			const again = shipfr(["service", "start", "--port", String(port), "--json"], at.m.home, at.m);
			track(data<ServiceStart>(again).status.pid as number, at.m);
			await shows(title, `${noticeKind} === "none"`);
			await title.focus("[data-create-title]");
			await title.keyboard.press("Enter");
			await shows(title, `${value("[data-create-title]")} !== ${JSON.stringify(TYPED.title)}`);
		},
	);

	for (const scheme of ["light", "dark"] as const) {
		it(
			`says another version answers, and reloads only on the person's word (${scheme})`,
			spawns,
			async () => {
				const at = project();
				const { address } = await startService(at.m);
				const context = await pagesOf(scheme);
				// The older service here is this build, so its status says an older version to the page.
				await context.route("**/v1/service", async (route) => {
					const response = await route.fetch();
					const body = (await response.json()) as { value: object };
					await route.fulfill({
						response,
						json: { ...body, value: { ...body.value, version: "0.0.1-old" } },
					});
				});
				const title = await typeTitle(context, address);
				await context.unrouteAll({ behavior: "wait" });
				older(at.m);
				await mcpCall(at.m, at.atlas, "project_show", {});
				track(recordOf(at.m).pid, at.m);
				await shows(title, `${noticeKind} === "updated"`);
				expect(await js(title, value("[data-create-title]"))).toBe(TYPED.title);
				await accessible(title, `the notice, ${scheme}`);

				await title.click("[data-service-reload]");
				await title.waitForSelector("[data-unsaved-leave] [data-unsaved-list]");
				expect(
					await js<string>(title, `document.querySelector("[data-unsaved-list]").textContent`),
				).toContain(TYPED.title);
				await accessible(title, `the question, ${scheme}`);
				await title.click("[data-unsaved-stay]");
				await shows(title, `document.querySelector("[data-unsaved-leave]") === null`);
				expect(await js(title, value("[data-create-title]"))).toBe(TYPED.title);

				await title.click("[data-service-reload]");
				await title.click("[data-unsaved-drop]");
				await shows(
					title,
					`${noticeKind} === "none" && document.querySelector("footer")?.textContent.includes("Live") && document.querySelector("[data-unsaved-leave]") === null`,
				);
			},
		);
	}

	const why = here === undefined ? "no private address on this machine" : undefined;
	it.skipIf(why !== undefined)(
		skipped("asks a page at the network address before it goes on, and then saves", why),
		spawns,
		async () => {
			const at = project();
			const set = shipfr(["service", "set", "--network", "--json"], at.m.home, at.m);
			expect(set.code, set.stderr).toBe(0);
			const { port } = await startService(at.m);
			const title = await typeTitle(await pagesOf(), `http://${here}:${port}`);
			shipfr(["service", "stop"], at.m.home, at.m);
			await shows(title, `${noticeKind} === "stopped"`);
			const again = shipfr(["service", "start", "--port", String(port), "--json"], at.m.home, at.m);
			track(data<ServiceStart>(again).status.pid as number, at.m);
			await shows(title, `${noticeKind} === "unsure"`);
			expect(await js(title, value("[data-create-title]"))).toBe(TYPED.title);
			await title.click("[data-service-go-on]");
			await shows(title, `${noticeKind} === "none"`);
			await title.focus("[data-create-title]");
			await title.keyboard.press("Enter");
			await shows(title, `${value("[data-create-title]")} !== ${JSON.stringify(TYPED.title)}`);
		},
	);
});
