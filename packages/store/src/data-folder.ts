import { join, win32 } from "node:path";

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
	if (platform === "darwin") return join(home, "Library", "Application Support", "shipfr");
	if (platform === "win32") {
		return win32.join(nonEmpty(env.LOCALAPPDATA) ?? win32.join(home, "AppData", "Local"), "shipfr");
	}
	const xdg = nonEmpty(env.XDG_DATA_HOME);
	// The XDG spec ignores a relative XDG_DATA_HOME.
	return join(xdg?.startsWith("/") === true ? xdg : join(home, ".local", "share"), "shipfr");
}

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}
