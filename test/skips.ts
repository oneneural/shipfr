import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, sep } from "node:path";
import type { Reporter, TestModule, Vitest } from "vitest/node";

// A skipped test says why. `skipped` puts the reason in the test's title, so every reporter shows it (Vitest's own
// skip note, `ctx.skip(note)`, reaches neither the JSON nor the JUnit report), and `SkipReport` lists every skip of a
// run with its reason, for a run on a machine nobody can look at (.github/workflows/platforms.yml).

/** A test's title, with why it is skipped on this machine when it is: `it.skipIf(why !== undefined)(skipped("…", why), …)`. */
export function skipped(title: string, why: string | undefined): string {
	return why === undefined ? title : `${title} (skipped: ${why})`;
}

/** A skipped test in the report: its project, its file from the repository's root, its full name and its reason. */
interface Skip {
	readonly project: string;
	readonly file: string;
	readonly test: string;
	readonly reason: string | null;
}

/** The reason a skipped test gives: the note of `ctx.skip(note)`, else its title's, else none. */
export function skipReason(name: string, note: string | undefined): string | null {
	if (note !== undefined && note !== "") return note;
	return /\(skipped: (.+?)\)(?: > |$)/.exec(name)?.[1] ?? null;
}

/**
 * Writes every skipped test of the run, with its reason, to `file` as JSON, and says on the console how many skipped
 * and how many gave no reason.
 */
export class SkipReport implements Reporter {
	readonly #root: string;
	readonly #file: string;
	#log: (line: string) => void = () => undefined;

	constructor(root: string, file: string) {
		this.#root = root;
		this.#file = file;
	}

	onInit(vitest: Vitest): void {
		this.#log = (line) => vitest.logger.log(line);
	}

	onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
		const skips: Skip[] = [];
		for (const module of modules) {
			for (const test of module.children.allTests("skipped")) {
				const result = test.result();
				const note = result.state === "skipped" ? result.note : undefined;
				skips.push({
					project: test.project.name,
					file: relative(this.#root, module.moduleId).split(sep).join("/"),
					test: test.fullName,
					reason: skipReason(test.fullName, note),
				});
			}
		}
		mkdirSync(dirname(this.#file), { recursive: true });
		writeFileSync(this.#file, `${JSON.stringify(skips, null, "\t")}\n`);
		const silent = skips.filter((skip) => skip.reason === null).length;
		this.#log(`Skipped ${skips.length}, ${silent} without a reason: ${this.#file}`);
	}
}
