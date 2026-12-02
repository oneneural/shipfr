import { link, open, rename, unlink } from "node:fs/promises";
import type { FileOps, WriteHandle } from "../src/index.ts";

export type Step =
	| "open"
	| "writeFile"
	| "chmod"
	| "sync"
	| "close"
	| "rename"
	| "link"
	| "folder-sync";

/**
 * The real calls, except that `step` fails with ENOSPC (only for a temporary file, or the folder for `folder-sync`).
 * With `temp`, a step of a temporary file fails only for the one opened in that place (1 for the first).
 */
export function failing(step: Step, { temp }: { temp?: number } = {}): FileOps {
	const enospc = (): Error =>
		Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
	let temps = 0;
	return {
		async open(path, flags, mode) {
			const isTemp = path.endsWith(".tmp");
			if (isTemp) temps += 1;
			const fails = isTemp && (temp === undefined || temps === temp);
			if (step === "open" && fails) throw enospc();
			const handle = await open(path, flags, mode);
			const bound = bind(handle);
			if (step === "folder-sync" && !isTemp) {
				return { ...bound, sync: async () => Promise.reject(enospc()) };
			}
			if (!fails || ["open", "rename", "link", "folder-sync"].includes(step)) return bound;
			return {
				...bound,
				[step]: async () => {
					if (step === "close") await handle.close();
					throw enospc();
				},
			};
		},
		async rename(from, to) {
			if (step === "rename") throw enospc();
			await rename(from, to);
		},
		async link(from, to) {
			if (step === "link") throw enospc();
			await link(from, to);
		},
		unlink,
	};
}

export function bind(handle: WriteHandle): WriteHandle {
	return {
		writeFile: (data) => handle.writeFile(data),
		chmod: (mode) => handle.chmod(mode),
		sync: () => handle.sync(),
		close: () => handle.close(),
	};
}
