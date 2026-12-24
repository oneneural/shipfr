import { spawn } from "node:child_process";
import type { Browser } from "@shipfr/cli";
import { windowsTool } from "@shipfr/store";

/** The program that opens a link, its args (the link last, one word) and how it is started. */
export interface BrowserCommand {
	readonly program: string;
	readonly args: readonly string[];
}

/** How the opener is started: detached, with no shell and no console window (Windows). */
export const BROWSER_SPAWN = {
	detached: true,
	stdio: "ignore",
	shell: false,
	windowsHide: true,
} as const;

/**
 * What opens `url` in the person's default browser: `$BROWSER` when set (one program, given the link as its only
 * argument), else `open` on macOS, `rundll32.exe url.dll,FileProtocolHandler` on Windows (ADR 0036), from its system
 * folder and not the PATH, and `xdg-open` elsewhere. No shell parses the link, so cmd's `&`, `%` and `^` mean nothing
 * in it.
 */
export function browserCommand(
	platform: NodeJS.Platform,
	env: Readonly<Record<string, string | undefined>>,
	url: string,
): BrowserCommand {
	const named = env.BROWSER?.trim();
	if (named) return { program: named, args: [url] };
	if (platform === "darwin") return { program: "open", args: [url] };
	if (platform === "win32") {
		return { program: windowsTool("rundll32", env), args: ["url.dll,FileProtocolHandler", url] };
	}
	return { program: "xdg-open", args: [url] };
}

/** `child_process.spawn`, or a stand-in for a test. */
export type Spawn = (
	program: string,
	args: readonly string[],
	options: typeof BROWSER_SPAWN,
) => ReturnType<typeof spawn>;

/** The person's default browser, as `browserCommand` names it, started detached. */
export function systemBrowser(
	platform: NodeJS.Platform,
	env: Readonly<Record<string, string | undefined>>,
	start: Spawn = spawn,
): Browser {
	return {
		open: (url) =>
			new Promise((resolve) => {
				const { program, args } = browserCommand(platform, env, url);
				let child: ReturnType<typeof spawn>;
				try {
					child = start(program, args, BROWSER_SPAWN);
				} catch {
					resolve(false);
					return;
				}
				child.once("error", () => resolve(false));
				// `open`, `xdg-open` and rundll32 hand the link over and exit; a browser named in $BROWSER may keep running.
				child.once("spawn", () => {
					child.unref();
					resolve(true);
				});
			}),
	};
}
