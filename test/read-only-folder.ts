import { execFileSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";

// A folder this user can't add files or folders to, so a write's failure path can be tested (SHIP-364.4). On macOS
// and Linux that is mode 0555. On Windows `chmod` only sets the read-only attribute, which a folder ignores, so an
// `icacls` deny for everyone (S-1-1-0) of adding files (WD) and folders (AD) does it; a deny applies to administrators
// too. Root writes anywhere: a test that needs this skips for root.

/** Makes `folder` refuse new files and folders, and gives back the call that undoes it. */
export function readOnlyFolder(folder: string): () => void {
	if (process.platform === "win32") {
		execFileSync("icacls", [folder, "/deny", "*S-1-1-0:(WD,AD)"], { stdio: "ignore" });
		return () => {
			execFileSync("icacls", [folder, "/remove:d", "*S-1-1-0"], { stdio: "ignore" });
		};
	}
	const mode = statSync(folder).mode & 0o777;
	chmodSync(folder, 0o555);
	return () => chmodSync(folder, mode);
}
