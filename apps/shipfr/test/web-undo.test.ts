import type { Envelope, IssueDetail, IssueList, IssueShow, WebOpen } from "@shipfr/contracts";
import type { Browser, ConsoleMessage, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-240: undoing and redoing the moves a page made, in a real browser (web-harness.ts) against the built binary and
// web build. An undo is a new move through the same edit, so the workflow's gates, claims and reopens apply to it, and
// it goes only while the issue is where the move left it: another page's, the CLI's or an agent's move since is never
// written over.

/** Chrome's own console line for a refusal's HTTP status, which no page code can stop. */
const refusedStatus = (text: string): boolean =>
	/the server responded with a status of 4\d\d/.test(text) || text.includes("ERR_");

interface Opened {
	readonly m: Machine;
	/** Runs `shipfr` in Atlas as `actor`, and fails the test if it does. */
	readonly run: (args: string[], actor?: string) => void;
	/** A page on Atlas's board; `live: false` follows no events, as one a change hasn't reached. */
	readonly open: (options?: { live?: boolean; dark?: boolean }) => Promise<Page>;
	readonly errors: () => string[];
	readonly show: (ref: string) => IssueDetail;
	/** Every issue of a status, in the order the CLI lists them. */
	readonly cli: (status: string) => string;
}

/** Atlas (ATL-9 in Review, ATL-31 In Progress, ATL-41 Done, ATL-42 and ATL-43 To Do), with ATL-44 and ATL-45 To Do. */
async function openAtlas(workflow?: string[]): Promise<Opened> {
	const m = machine();
	const atlas = m.project("atlas");
	const run = (args: string[], actor?: string): void => {
		const ran = shipfr(args, atlas, m, actor === undefined ? {} : { SHIPFR_ACTOR: actor });
		expect(ran.code, ran.stderr).toBe(0);
	};
	const read = <T>(args: string[]): T => {
		const out = JSON.parse(shipfr([...args, "--json"], atlas, m).stdout) as Envelope<T>;
		if (!out.ok) throw new Error(JSON.stringify(out.error));
		return out.data;
	};
	run(["project", "add"]);
	for (const title of ["Pack the bags", "Book the train"])
		run(["issue", "create", "--title", title]);
	if (workflow !== undefined) run(["workflow", "use", ...workflow]);
	await startService(m);
	const logged: string[] = [];
	const open = async (options: { live?: boolean; dark?: boolean } = {}): Promise<Page> => {
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
			colorScheme: options.dark === true ? "dark" : "light",
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		page.on("console", (message: ConsoleMessage) => {
			if (message.type() === "error") logged.push(message.text());
		});
		page.on("pageerror", (error) => logged.push(error.message));
		if (options.live === false) await page.route("**/v1/events", (route) => route.abort());
		await page.goto(read<WebOpen>(["open", "--no-browser"]).url);
		await page.waitForSelector('[data-issue="ATL-45"]');
		await page.click('[data-layout="board"]');
		await page.waitForSelector('[data-issue-board] [data-issue="ATL-45"]');
		return page;
	};
	return {
		m,
		run,
		open,
		errors: () => logged.filter((line) => !refusedStatus(line)),
		show: (ref) => read<IssueShow>(["issue", "show", ref]).issue,
		cli: (status) =>
			read<IssueList>(["issue", "list", "--status", status])
				.issues.map((issue) => issue.id)
				.join(),
	};
}

/** Waits until the column of `status` shows `cards`, in order. */
const column = (page: Page, status: string, cards: string): Promise<void> =>
	shows(
		page,
		`[...document.querySelectorAll('[data-column="${status}"] [data-issue]')].map((card) => card.dataset.issue).join() === ${JSON.stringify(cards)}`,
	);

/** Drags the card `ref` into the column of `status`. */
async function drag(page: Page, ref: string, status: string): Promise<void> {
	const boxOf = async (selector: string) => {
		const box = await page.locator(selector).first().boundingBox();
		if (box === null) throw new Error(`nothing at ${selector}`);
		return box;
	};
	const card = await boxOf(`[data-issue="${ref}"]`);
	const to = await boxOf(`[data-column="${status}"]`);
	await page.mouse.move(card.x + card.width / 2, card.y + 12);
	await page.mouse.down();
	await page.mouse.move(to.x + to.width / 2, to.y + 300, { steps: 10 });
	await page.mouse.up();
}

const NOTICE = `document.querySelector("[data-undo-notice]")`;
const announced = `document.querySelector("[data-order-announce]").textContent`;
const focused = `(document.activeElement?.dataset.issue ?? null)`;
const button = (direction: string): string =>
	`document.querySelector('[data-undo="${direction}"]')`;
const named = (direction: string): string => `${button(direction)}?.getAttribute("aria-label")`;
const moveNotice = (ref: string): string => `document.querySelector('[data-move-notice="${ref}"]')`;

/** Waits until the page says `words`, on the page and to a screen reader. */
async function says(page: Page, words: string): Promise<void> {
	await shows(page, `${NOTICE}?.querySelector("p").textContent === ${JSON.stringify(words)}`);
	await shows(page, `${announced}.startsWith(${JSON.stringify(words)})`);
}

describe.skipIf(browser === null)("undoing a move on the board (SHIP-240)", () => {
	it("puts a dragged card back with the button, a moved one with Ctrl+Z, and redoes each", async () => {
		const { open, errors, show, cli } = await openAtlas();
		const page = await open();
		// Nothing to undo yet: no buttons, and the key says so.
		expect(await js(page, `${button("undo")} === null`)).toBe(true);
		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("Control+z");
		await shows(page, `${announced} === "Nothing to undo."`);

		// A drag to Review, undone by the header's button: back in its place between ATL-42 and ATL-44.
		await drag(page, "ATL-43", "review");
		await shows(page, `${named("undo")} === "Undo moving ATL-43 to Review"`);
		expect(show("ATL-43").status).toBe("review");
		await page.click('[data-undo="undo"]');
		await says(page, "Undid ATL-43's move to Review. It's back in To Do.");
		await column(page, "todo", "ATL-42,ATL-43,ATL-44,ATL-45");
		expect(cli("todo")).toBe("ATL-42,ATL-43,ATL-44,ATL-45");
		// The button keeps focus, dimmed now that there is nothing left.
		expect(await js(page, `document.activeElement === ${button("undo")}`)).toBe(true);
		expect(await js(page, `${button("undo")}.ariaDisabled`)).toBe("true");

		// Redo, from the line that says what happened.
		await page.click('[data-undo-notice-run="redo"]');
		await says(page, "Moved ATL-43 to Review again.");
		await column(page, "review", "ATL-9,ATL-43");
		await until(() => show("ATL-43").status === "review");

		// From the keys: a column move and two moves in the order, undone one by one, focus on the card each time.
		await page.focus('[data-issue="ATL-44"]');
		await page.keyboard.press("Alt+ArrowRight");
		await column(page, "in_progress", "ATL-31,ATL-44");
		await page.keyboard.press("Alt+ArrowUp");
		await column(page, "in_progress", "ATL-44,ATL-31");
		// Asked at once, while the last move may still be on its way: the undo waits for it.
		await page.keyboard.press("Control+z");
		await says(page, "Undid ATL-44's move in the order. It's back where it was in In Progress.");
		await column(page, "in_progress", "ATL-31,ATL-44");
		expect(cli("in_progress")).toBe("ATL-31,ATL-44");
		expect(await js(page, focused)).toBe("ATL-44");
		await page.keyboard.press("Control+z");
		await says(page, "Undid ATL-44's move to In Progress. It's back in To Do.");
		await column(page, "todo", "ATL-42,ATL-44,ATL-45");
		await shows(page, `${focused} === "ATL-44"`);

		// Both again, in the order they were made.
		await page.keyboard.press("Control+Shift+z");
		await says(page, "Moved ATL-44 to In Progress again.");
		await page.keyboard.press("Control+Shift+z");
		await says(page, "Moved ATL-44 in the order again.");
		await column(page, "in_progress", "ATL-44,ATL-31");
		expect(cli("in_progress")).toBe("ATL-44,ATL-31");

		// Quickly, three back: the drag redone at the start is the last to go.
		for (let i = 0; i < 3; i += 1) await page.keyboard.press("Control+z");
		await says(page, "Undid ATL-43's move to Review. It's back in To Do.");
		expect([cli("todo"), cli("in_progress"), cli("review")]).toStrictEqual([
			"ATL-42,ATL-43,ATL-44,ATL-45",
			"ATL-31",
			"ATL-9",
		]);
		expect(errors()).toStrictEqual([]);
	});

	it("waits for a move still being sent, and does nothing when the service refuses that move", async () => {
		const { run, open, errors, show } = await openAtlas();
		const page = await open({ live: false });
		// A slow service: each edit waits for its release.
		const held: (() => void)[] = [];
		await page.route("**/v1/editIssue", async (route) => {
			await new Promise<void>((resolve) => held.push(resolve));
			await route.continue();
		});
		const release = async (): Promise<void> => {
			await until(() => held.length > 0);
			held.shift()?.();
		};

		await drag(page, "ATL-43", "review");
		await until(() => held.length === 1);
		await page.keyboard.press("Control+z");
		expect(await js(page, `${NOTICE} === null`)).toBe(true);
		await release();
		await release();
		await says(page, "Undid ATL-43's move to Review. It's back in To Do.");
		expect(show("ATL-43").status).toBe("todo");

		// One that lands, then one the service refuses, since an agent claimed the issue: its undo touches neither.
		await drag(page, "ATL-44", "review");
		await release();
		await until(() => show("ATL-44").status === "review");
		run(["issue", "claim", "ATL-45"], "agent-a");
		await drag(page, "ATL-45", "review");
		await until(() => held.length === 1);
		await page.keyboard.press("Control+z");
		await release();
		await shows(page, `${moveNotice("ATL-45")}?.textContent.includes("agent-a (cli) holds")`);
		await column(page, "review", "ATL-9,ATL-44");
		await shows(page, `${named("undo")} === "Undo moving ATL-44 to Review"`);
		expect(held).toHaveLength(0);
		expect([show("ATL-44").status, show("ATL-45").status]).toStrictEqual(["review", "todo"]);
		expect(errors()).toStrictEqual([]);
	});

	it("leaves Ctrl+Z in a text field to the field, and to a dialog what is under it", async () => {
		const { open, errors, show } = await openAtlas();
		const page = await open();
		await drag(page, "ATL-43", "review");
		await shows(page, `${named("undo")} === "Undo moving ATL-43 to Review"`);
		const revision = show("ATL-43").revision;

		await page.keyboard.press("c");
		await page.waitForSelector("input:focus, textarea:focus");
		await page.keyboard.type("Buy maps");
		const typed = `document.activeElement.value`;
		expect(await js(page, typed)).toBe("Buy maps");
		await page.keyboard.press("Control+z");
		await shows(page, `${typed} !== "Buy maps"`);
		await page.keyboard.press("Escape");
		await page.keyboard.press("?");
		await page.waitForSelector("[data-shortcut-reference]");
		await page.keyboard.press("Control+z");
		await page.keyboard.press("Escape");
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(show("ATL-43").revision).toBe(revision);
		expect(await js(page, `${NOTICE} === null`)).toBe(true);

		// The palette undoes it, once the dialog is gone.
		await page.keyboard.press("Control+k");
		await page.keyboard.type("undo the last move");
		await shows(
			page,
			`document.querySelector('[data-palette-item="command:move.undo"][data-active]')`,
		);
		await page.keyboard.press("Enter");
		await says(page, "Undid ATL-43's move to Review. It's back in To Do.");
		expect(errors()).toStrictEqual([]);
	});

	it("counts a status chosen with S and a bulk change, each undone in one step", async () => {
		const { open, errors, show, cli } = await openAtlas();
		const page = await open();
		await page.focus('[data-issue="ATL-42"]');
		await page.keyboard.press("s");
		await page.waitForSelector("[data-palette-input]");
		await page.keyboard.type("Review");
		await page.keyboard.press("Enter");
		await shows(page, `${named("undo")} === "Undo moving ATL-42 to Review"`);

		await page.focus('[data-issue="ATL-31"]');
		for (const ref of ["ATL-31", "ATL-42", "ATL-45"]) {
			await page.focus(`[data-issue="${ref}"]`);
			await page.keyboard.press("x");
		}
		await page.keyboard.press("s");
		await page.waitForSelector("[data-palette-input]");
		await page.keyboard.type("Canceled");
		await page.keyboard.press("Enter");
		await shows(page, `${named("undo")} === "Undo moving 3 issues to Canceled"`);
		await until(() => cli("canceled") === "ATL-31,ATL-42,ATL-45");
		await page.keyboard.press("Escape");

		await page.focus('[data-issue="ATL-43"]');
		await page.keyboard.press("Control+z");
		await says(page, "Undid moving 3 issues to Canceled. They're back where they were.");
		expect(["ATL-31", "ATL-42", "ATL-45"].map((ref) => show(ref).status)).toStrictEqual([
			"in_progress",
			"review",
			"todo",
		]);
		await page.keyboard.press("Control+z");
		await says(page, "Undid ATL-42's move to Review. It's back in To Do.");
		expect(errors()).toStrictEqual([]);
	});

	it("offers a notice's link only for the moves it is about, never for an older undone one", async () => {
		const { run, open, errors, show } = await openAtlas();
		const page = await open();
		const link = `document.querySelector("[data-undo-notice-run]")?.dataset.undoNoticeRun ?? null`;
		const inProgress = async (): Promise<void> => {
			await page.keyboard.press("s");
			await page.waitForSelector("[data-palette-input]");
			await page.keyboard.type("In Progress");
			await page.keyboard.press("Enter");
		};
		for (const ref of ["ATL-44", "ATL-45"]) {
			await page.focus(`[data-issue="${ref}"]`);
			await page.keyboard.press("x");
		}
		await inProgress();
		await shows(page, `${named("undo")} === "Undo moving 2 issues to In Progress"`);
		await page.keyboard.press("Escape");
		await page.focus('[data-issue="ATL-43"]');
		await inProgress();
		await shows(page, `${named("undo")} === "Undo moving ATL-43 to In Progress"`);
		await page.keyboard.press("Control+z");
		await says(page, "Undid ATL-43's move to In Progress. It's back in To Do.");
		expect(await js(page, link)).toBe("redo");

		// Someone else moves both of the bulk change's issues: its undo moves nothing, so its notice offers nothing.
		for (const ref of ["ATL-44", "ATL-45"]) run(["issue", "move", ref, "--to", "todo"], "bob");
		await column(page, "todo", "ATL-42,ATL-43,ATL-44,ATL-45");
		await page.click('[data-undo="undo"]');
		await says(page, "Couldn't undo moving 2 issues to In Progress.");
		expect(await js(page, link)).toBeNull();
		// ATL-43's undone move is still the header's to redo, by its name.
		expect(await js(page, named("redo"))).toBe("Redo moving ATL-43 to In Progress");
		expect(show("ATL-43").status).toBe("todo");
		await page.click('[data-undo="redo"]');
		await says(page, "Moved ATL-43 to In Progress again.");
		expect(await js(page, link)).toBe("undo");

		// The link takes its own move back, and keeps focus as the way forward again.
		await page.focus("[data-undo-notice-run]");
		await page.keyboard.press("Enter");
		await says(page, "Undid ATL-43's move to In Progress. It's back in To Do.");
		await shows(page, `document.activeElement?.dataset.undoNoticeRun === "redo"`);
		expect(show("ATL-43").status).toBe("todo");

		// The same the other way: a bulk change undone, moved by someone else, then redone from the notice.
		for (const ref of ["ATL-44", "ATL-45"]) {
			await page.focus(`[data-issue="${ref}"]`);
			await page.keyboard.press("x");
		}
		await inProgress();
		await shows(page, `${named("undo")} === "Undo moving 2 issues to In Progress"`);
		await page.keyboard.press("Escape");
		await page.click('[data-undo="undo"]');
		await says(page, "Undid moving 2 issues to In Progress. They're back where they were.");
		await page.focus("[data-undo-notice-run]");
		for (const ref of ["ATL-44", "ATL-45"]) run(["issue", "move", ref, "--to", "review"], "bob");
		await column(page, "review", "ATL-9,ATL-44,ATL-45");
		await page.keyboard.press("Enter");
		await says(page, "Couldn't redo moving 2 issues to In Progress.");
		expect(await js(page, link)).toBeNull();
		// The link is gone, so focus is on the notice's Dismiss, not lost.
		await shows(page, `document.activeElement?.getAttribute("aria-label") === "Dismiss"`);
		expect(errors()).toStrictEqual([]);
	});

	it("never writes over another page's move: it says who moved the issue, or what changed, and writes nothing", async () => {
		const { run, open, errors, show, cli } = await openAtlas();
		const first = await open();
		const second = await open();
		// A page that hears of no change until it reads the issue again.
		const deaf = await open({ live: false });

		// The other page moves the card on, between the move and the undo.
		await drag(first, "ATL-43", "review");
		await column(second, "review", "ATL-9,ATL-43");
		await drag(second, "ATL-43", "done");
		await column(first, "done", "ATL-41,ATL-43");
		const revision = show("ATL-43").revision;
		await first.focus('[data-issue="ATL-42"]');
		await first.keyboard.press("Control+z");
		await shows(
			first,
			`/^\\S.* moved ATL-43 to Done since, so the undo didn't move it\\./.test(${moveNotice("ATL-43")}?.textContent ?? "")`,
		);
		await column(first, "done", "ATL-41,ATL-43");
		expect(show("ATL-43").revision).toBe(revision);

		// An agent moves one on where the page can't hear it: the write's own check finds it, nobody guessed at.
		await drag(deaf, "ATL-44", "review");
		await until(() => show("ATL-44").status === "review");
		run(["issue", "move", "ATL-44", "--to", "canceled"], "agent-a");
		const canceled = show("ATL-44").revision;
		await deaf.keyboard.press("Control+z");
		await shows(
			deaf,
			`${moveNotice("ATL-44")}?.textContent.includes("ATL-44 was moved to Canceled since, so the undo didn't move it.")`,
		);
		await column(deaf, "canceled", "ATL-44");
		expect(show("ATL-44").revision).toBe(canceled);

		// Moved in the order since, though the column is the same: refused too, by name on the live page.
		await drag(first, "ATL-45", "review");
		await column(first, "review", "ATL-9,ATL-45");
		run(["issue", "rank", "ATL-45", "--top"], "agent-a");
		await column(first, "review", "ATL-45,ATL-9");
		await first.keyboard.press("Control+z");
		await shows(
			first,
			`${moveNotice("ATL-45")}?.textContent.includes("agent-a put ATL-45 elsewhere in the order since, so the undo didn't move it.")`,
		);
		expect(cli("review")).toBe("ATL-45,ATL-9");

		// Another field isn't the move: the undo goes, and the change stays.
		await drag(deaf, "ATL-42", "review");
		await until(() => show("ATL-42").status === "review");
		run(["issue", "edit", "ATL-42", "--priority", "high"], "agent-a");
		await deaf.keyboard.press("Control+z");
		await says(deaf, "Undid ATL-42's move to Review. It's back in To Do.");
		expect([show("ATL-42").status, show("ATL-42").priority]).toStrictEqual(["todo", "high"]);
		expect(errors()).toStrictEqual([]);
	});

	it("is refused in a move's words by a gate or a claim, and says what an undone reopen leaves", async () => {
		const { run, open, errors, show, cli } = await openAtlas(["software", "--map", "todo=ready"]);
		const page = await open();

		// Back into In Progress needs a claim, which the browser never holds.
		await drag(page, "ATL-31", "ready");
		await shows(page, `${named("undo")} === "Undo moving ATL-31 to Ready"`);
		await page.keyboard.press("Control+z");
		await shows(page, `${moveNotice("ATL-31")} !== null`);
		const words = await js<string>(page, `${moveNotice("ATL-31")}.textContent`);
		expect(words).toContain("ATL-31 can't move from Ready to In Progress");
		expect(words).toMatch(/claim/i);
		expect(await js(page, `${NOTICE} === null`)).toBe(true);
		await shows(
			page,
			`document.querySelector('[data-column="ready"] [data-issue="ATL-31"]') !== null`,
		);
		expect(show("ATL-31").status).toBe("ready");
		// It isn't offered again, so the next undo isn't stuck behind it.
		await shows(page, `${named("undo")} === "Nothing to undo"`);

		// Someone claims the issue after the move.
		await drag(page, "ATL-43", "specification");
		await until(() => show("ATL-43").status === "specification");
		run(["issue", "claim", "ATL-43"], "agent-a");
		await page.keyboard.press("Control+z");
		await shows(
			page,
			`${moveNotice("ATL-43")}?.textContent.includes("agent-a (cli) holds ATL-43's claim, so only they can change its status.")`,
		);
		expect(cli("specification")).toBe("ATL-43");
		expect(errors()).toStrictEqual([]);
	});

	it("says an undone reopen's review and stale evidence stay", async () => {
		const { open, errors, show } = await openAtlas();
		const page = await open();
		await drag(page, "ATL-41", "todo");
		await shows(page, `${moveNotice("ATL-41")}?.textContent.includes("Reopened ATL-41")`);
		await page.keyboard.press("Control+z");
		await says(page, "Undid ATL-41's move to To Do. It's back in Done.");
		const left =
			"ATL-41's reopen stays on record (ATL-41-r1), and evidence from before it stays stale.";
		await shows(page, `${NOTICE}.querySelector("li").textContent === ${JSON.stringify(left)}`);
		await shows(page, `${announced}.endsWith(${JSON.stringify(left)})`);
		expect(show("ATL-41").status).toBe("done");
		expect(errors()).toStrictEqual([]);
	});

	it.each(["light", "dark"] as const)(
		"has no serious or critical axe violations with the buttons, a report and a refusal, at 1440 and 390 px, in %s",
		async (scheme) => {
			const { run, open, errors } = await openAtlas();
			const page = await open({ dark: scheme === "dark" });
			const accessible = async (where: string): Promise<void> => {
				const found = await axeViolations(page);
				expect(
					found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`),
					where,
				).toStrictEqual([]);
			};
			await drag(page, "ATL-41", "todo");
			await shows(page, `${named("undo")} === "Undo moving ATL-41 to To Do"`);
			await accessible("the buttons");
			await page.keyboard.press("Control+z");
			await says(page, "Undid ATL-41's move to To Do. It's back in Done.");
			await accessible("the report");
			await page.setViewportSize({ width: 390, height: 844 });
			await accessible("the report at 390 px");
			// The page itself never scrolls sideways, and both are in the toolbar's "..." menu (SHIP-433.3).
			expect(await js(page, "document.documentElement.scrollWidth <= innerWidth")).toBe(true);
			// The report goes first: the menu covers part of it, where nothing can be pressed.
			await page.click('button[aria-label="Dismiss"]');
			await page.click("[data-more-menu]");
			await page.waitForSelector('[data-more="redo"]');
			expect(
				await js(
					page,
					`["undo", "redo"].map((each) => document.querySelector('[data-more="' + each + '"]').textContent)`,
				),
			).toStrictEqual(["Nothing to undo", "Redo moving ATL-41 to To Do"]);
			for (const direction of ["undo", "redo"]) {
				const box = `document.querySelector('[data-more="${direction}"]').getBoundingClientRect()`;
				expect(await js(page, `${box}.left >= 0 && ${box}.right <= innerWidth`)).toBe(true);
				expect(await js(page, `${box}.width >= 24 && ${box}.height >= 24`)).toBe(true);
			}
			await accessible("the menu that holds them");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-more-content]") === null`);
			await page.setViewportSize({ width: 1440, height: 900 });
			await drag(page, "ATL-43", "review");
			await shows(page, `${named("undo")} === "Undo moving ATL-43 to Review"`);
			run(["issue", "move", "ATL-43", "--to", "canceled"], "agent-a");
			await column(page, "canceled", "ATL-43");
			await page.keyboard.press("Control+z");
			await shows(page, `${moveNotice("ATL-43")} !== null`);
			await accessible("a refusal");
			expect(errors()).toStrictEqual([]);
		},
	);
});
