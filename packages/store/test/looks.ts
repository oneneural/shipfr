import type * as Fs from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";

// Every look the store takes at the disk, by where it really lands (SHIP-709, SHIP-712): a call that follows links at
// its path's target, one that doesn't (`lstat`, `readlink`) at the name in its real folder. A test mocks `node:fs` and
// `node:fs/promises` with these, then asks which looks landed in a folder. Nothing is changed about any call.

const FOLLOWS = [
	"access",
	"accessSync",
	"existsSync",
	"open",
	"openSync",
	"opendir",
	"readFile",
	"readFileSync",
];
const FOLLOWS_TOO = [
	"readdir",
	"readdirSync",
	"realpath",
	"realpathSync",
	"stat",
	"statSync",
	"watch",
];
const STAYS = ["lstat", "lstatSync", "readlink", "readlinkSync"];

let real: ((path: string) => string) | null = null;
let looks: { readonly call: string; readonly path: string; readonly at: string }[] = [];

function note(call: string, path: unknown, follows: boolean): void {
	if (real === null || typeof path !== "string") return;
	let at = path;
	try {
		at = follows ? real(path) : join(real(dirname(path)), basename(path));
	} catch {
		// Nothing is there to look at.
	}
	looks.push({ call, path, at });
}

/** The module with each call that looks at a path noted. */
export function noting<M extends typeof Fs | typeof FsPromises>(module: M): M {
	if ("realpathSync" in module) real = module.realpathSync.native;
	const noted: Record<string, unknown> = { ...module };
	for (const name of [...FOLLOWS, ...FOLLOWS_TOO, ...STAYS]) {
		const call = (module as unknown as Record<string, unknown>)[name];
		if (typeof call !== "function") continue;
		const wrapped = (path: unknown, ...rest: unknown[]): unknown => {
			note(name, path, !STAYS.includes(name));
			return call(path, ...rest);
		};
		const { native } = call as { native?: (path: string) => string };
		noted[name] =
			native === undefined
				? wrapped
				: Object.assign(wrapped, {
						native: (path: string) => {
							note(`${name}.native`, path, true);
							return native(path);
						},
					});
	}
	return { ...noted, default: noted } as unknown as M;
}

/** The looks since the last call of this that landed at `folder` or below it, as `call path`. */
export function looksIn(folder: string): string[] {
	const found = looks.filter(({ at }) => at === folder || at.startsWith(`${folder}${sep}`));
	looks = [];
	return found.map(({ call, path }) => `${call} ${path}`);
}
