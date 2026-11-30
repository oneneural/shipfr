import { spawn } from "node:child_process";
import type { Browser } from "@shipfr/cli";

/**
 * The person's default browser: `$BROWSER` when set (one program, given the link as its only argument), else
 * `open` on macOS and `xdg-open` elsewhere. Started detached with no shell, so the link is never parsed by one.
 */
export function systemBrowser(
	platform: NodeJS.Platform,
	env: Readonly<Record<string, string | undefined>>,
): Browser {
	const program = env.BROWSER?.trim() || (platform === "darwin" ? "open" : "xdg-open");
	return {
		open: (url) =>
			new Promise((resolve) => {
				let child: ReturnType<typeof spawn>;
				try {
					child = spawn(program, [url], { detached: true, stdio: "ignore" });
				} catch {
					resolve(false);
					return;
				}
				child.once("error", () => resolve(false));
				// `open` and `xdg-open` hand the link over and exit; a browser named in $BROWSER may keep running.
				child.once("spawn", () => {
					child.unref();
					resolve(true);
				});
			}),
	};
}
