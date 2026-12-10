import { posix, win32 } from "node:path";

export interface DataFolderInput {
	/** The environment, passed in so nothing reads `process.env` directly. */
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly platform: NodeJS.Platform;
	readonly home: string;
}

/**
 * The user data folder: `SHIPFR_HOME` when set, otherwise the platform's convention (doc-3): Application Support
 * on macOS, `%LOCALAPPDATA%` on Windows, and `$XDG_DATA_HOME` or `~/.local/share` elsewhere.
 */
export function resolveDataFolder({ env, platform, home }: DataFolderInput): string {
	const override = nonEmpty(env.SHIPFR_HOME);
	if (override !== undefined) return override;
	// Each platform's path joins with its own separator, whatever system works it out (SHIP-364.3).
	if (platform === "win32") {
		return win32.join(nonEmpty(env.LOCALAPPDATA) ?? win32.join(home, "AppData", "Local"), "shipfr");
	}
	if (platform === "darwin") return posix.join(home, "Library", "Application Support", "shipfr");
	const xdg = nonEmpty(env.XDG_DATA_HOME);
	// The XDG spec ignores a relative XDG_DATA_HOME.
	return posix.join(
		xdg?.startsWith("/") === true ? xdg : posix.join(home, ".local", "share"),
		"shipfr",
	);
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}
