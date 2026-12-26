import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEAD_PORT } from "../../../test/ports.ts";
import { main } from "../src/compose.ts";
import { localFetch } from "../src/local-client.ts";
import { machine, snapshot, VERSION } from "./harness.ts";

// `shipfr feedback` (SHIP-366) from a project's folder, as bin.ts runs it: the link names the ShipFR, OS and Node
// versions and nothing of the project, and ShipFR itself makes no request, starts no service and writes nothing.

afterEach(() => {
	vi.restoreAllMocks();
});

const OS: Readonly<Record<string, string>> = { darwin: "macOS", linux: "Linux", win32: "Windows" };

describe("shipfr feedback", () => {
	it("builds the form's link and hands it to the browser, with no request, no service and no write", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const before = snapshot(m.root);
		// Every way out of the process: fetch, and the sockets http, https and fetch itself connect through.
		const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
			throw new Error("shipfr feedback made a request");
		});
		const connected = vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
			throw new Error("shipfr feedback opened a socket");
		});
		const opened: string[] = [];
		let stdout = "";
		let stderr = "";
		const code = await main({
			argv: ["feedback", "--json"],
			cwd: atlas,
			env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: "dana" },
			platform: process.platform,
			node: process.version,
			arch: process.arch,
			home: m.home,
			stdout: { write: (text: string) => (stdout += text) },
			stderr: { write: (text: string) => (stderr += text) },
			browser: {
				open: async (url) => {
					opened.push(url);
					return true;
				},
			},
		});
		expect(code, stderr).toBe(0);
		expect(fetched).not.toHaveBeenCalled();
		expect(connected).not.toHaveBeenCalled();
		// Nothing written: no data folder, no service, no log, and the project as it was.
		expect(snapshot(m.root)).toEqual(before);

		const url = `https://github.com/oneneural/shipfr/issues/new?${new URLSearchParams({
			template: "bug_report.yml",
			version: VERSION,
			os: OS[process.platform] ?? process.platform,
			node: process.version,
		}).toString()}`;
		expect(opened).toEqual([url]);
		expect(JSON.parse(stdout)).toMatchObject({
			ok: true,
			command: "feedback",
			data: { form: "bug", url, opened: true },
		});
		for (const privateValue of [m.root, "atlas", "ATL", "dana"]) {
			expect(url).not.toContain(privateValue);
		}
		// The watch on sockets does see this app's own way to its service, had feedback used it.
		await expect(localFetch(`http://127.0.0.1:${DEAD_PORT}/`)).rejects.toThrow("opened a socket");
		expect(connected).toHaveBeenCalledOnce();
	});
});
