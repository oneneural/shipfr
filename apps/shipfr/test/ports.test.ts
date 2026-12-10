import { createServer, type Server } from "node:net";
import { API_ROUTES, type ShipfrApi } from "@shipfr/contracts";
import { createServiceFiles, createServiceSettings } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import {
	bindTestPort,
	excludedPort,
	excludedRanges,
	portRefused,
	portUnavailable,
	sharedPorts,
	testPorts,
} from "../../../test/ports.ts";
import { createServiceControl } from "../src/service-control.ts";
import { machine } from "./harness.ts";
import { portInUse, serveOnTestPort, shipfr, startService } from "./service-harness.ts";

// SHIP-325: two checkouts' test runs on one machine never fail on each other's ports. Each listener binds its port
// itself and moves to the next when it finds one taken, whoever holds it; each checkout can also take its own block
// (`SHIPFR_TEST_PORTS`). Here another program holds the first port a start tries, as another run's service would.

const held: Server[] = [];
const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
	for (const server of held.splice(0)) await new Promise((resolve) => server.close(resolve));
});

/** Holds a test port, as another run's listener would, and returns it. */
function hold(): Promise<number> {
	return bindTestPort(
		(port) =>
			new Promise<number | undefined>((resolve, reject) => {
				const server = createServer();
				server.once("error", (error: NodeJS.ErrnoException) =>
					error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
				);
				server.listen(port, "127.0.0.1", () => {
					held.push(server);
					resolve(port);
				});
			}),
	);
}

/** The ports a start tries: the held one first, then the rest of this worker's. */
const after = (taken: number): number[] => [taken, ...testPorts().filter((port) => port !== taken)];

const api = Object.fromEntries(
	Object.keys(API_ROUTES).map((name) => [
		name,
		async () => ({ ok: true, value: name, warnings: [] }),
	]),
) as unknown as ShipfrApi;

describe("the test ports", () => {
	it("are 4300 to 4389 unless SHIPFR_TEST_PORTS names a block of its own", () => {
		expect(sharedPorts("")).toStrictEqual(sharedPorts("4300-4389"));
		expect(sharedPorts(" ")).toHaveLength(90);
		expect(sharedPorts("4520-4539")).toStrictEqual(Array.from({ length: 20 }, (_, i) => 4520 + i));
		expect(sharedPorts("4600-4600")).toStrictEqual([4600]);
	});

	it.each(["4520", "4539-4520", "port", "80-90", "4500-70000", "4520 4539"])(
		"refuse SHIPFR_TEST_PORTS=%j",
		(text) => {
			expect(() => sharedPorts(text)).toThrow("not a range of ports such as 4520-4539");
		},
	);

	it("refuse a block that takes in the --port tests' ports or the one nothing listens on", () => {
		expect(() => sharedPorts("4380-4395")).toThrow("takes in 4391, 4392, 4393, 4394, 4395");
		expect(() => sharedPorts("4399-4410")).toThrow("takes in 4399");
	});

	it("start every port of the run's block once, this worker's first", () => {
		const ports = testPorts();
		expect([...ports].sort((a, b) => a - b)).toStrictEqual(sharedPorts());
	});
});

describe("a port another run holds", () => {
	it("moves a service in the test's process to the next port", async () => {
		const { data } = machine();
		const taken = await hold();
		const control = createServiceControl({
			files: createServiceFiles(data),
			settings: createServiceSettings(data),
			version: "0.0.0-test",
			env: {},
			pid: process.pid,
			serving: () => ({ api }),
			log: () => undefined,
			alive: () => false,
		});
		const refused = await control.serve({ port: taken });
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(portInUse(refused.error)).toBe(true);

		const served = await serveOnTestPort(control, after(taken));
		stops.push(() => control.stop());
		const port = Number(new URL(served.value.status.address ?? "").port);
		expect(port).not.toBe(taken);
		expect(testPorts()).toContain(port);
	});

	it("moves the binary's service to the next port", async () => {
		const m = machine();
		const taken = await hold();
		const refused = JSON.parse(
			shipfr(["service", "start", "--port", String(taken), "--json"], m.home, m).stdout,
		) as { ok: boolean; error: { details: Record<string, unknown> } };
		expect(refused.ok).toBe(false);
		expect(portInUse(refused.error)).toBe(true);

		const service = await startService(m, {}, undefined, after(taken));
		expect(service.port).not.toBe(taken);
		expect(testPorts()).toContain(service.port);
	});
});

// SHIP-364.2: Windows reserves ranges of ports (Hyper-V, WSL, Docker) and refuses a bind there with EACCES, where
// another program's port gives EADDRINUSE. Either way the port can't be had, so the picker moves on.
describe("a port Windows refuses (EACCES)", () => {
	const refusal = (code: string, port: number): NodeJS.ErrnoException =>
		Object.assign(new Error(`listen ${code}: permission denied 127.0.0.1:${port}`), {
			code,
			syscall: "listen",
		});

	it("is told apart from any other failure, as an error, a message or a log", () => {
		expect(portRefused(refusal("EACCES", 4312))).toBe(true);
		expect(portRefused(refusal("EADDRINUSE", 4312))).toBe(true);
		expect(
			portRefused(
				"The service could not listen on 127.0.0.1:4312: listen EACCES: permission denied 127.0.0.1:4312",
			),
		).toBe(true);
		expect(portRefused(new Error('{"ok":false,"error":{"log_tail":"listen EACCES: …"}}'))).toBe(
			true,
		);
		expect(portRefused(new Error("EACCES: permission denied, open '/data/service.json'"))).toBe(
			false,
		);
		expect(portRefused(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(false);
		expect(portRefused(undefined)).toBe(false);
	});

	it("is told by the service's own reason too, whose message no longer quotes EACCES (SHIP-364.5)", () => {
		expect(portUnavailable("port_reserved")).toBe(true);
		expect(portUnavailable("port_in_use")).toBe(true);
		expect(portUnavailable("owner")).toBe(false);
		expect(portUnavailable(undefined)).toBe(false);
	});

	it("finds a port in one of Windows' excluded ranges from netsh's list, or says why there is none (SHIP-364.5)", () => {
		const netsh = [
			"",
			"Protocol tcp Port Exclusion Ranges",
			"",
			"Start Port    End Port",
			"----------    --------",
			"        80          80",
			"      5357        5357",
			"     50000       50059     *",
			"     50060       50159",
			"",
			"* - Administered port exclusions.",
			"",
		].join("\r\n");
		expect(excludedRanges(netsh)).toStrictEqual([
			[80, 80],
			[5357, 5357],
			[50000, 50059],
			[50060, 50159],
		]);
		expect(excludedPort("win32", () => netsh)).toStrictEqual({ port: 50060 });
		expect(
			excludedPort("win32", () => "Protocole tcp\r\n\r\nPort de début    Port de fin\r\n"),
		).toStrictEqual({
			why: "this Windows excludes no port range",
		});
		expect(
			excludedPort("win32", () => {
				throw new Error("spawn netsh ENOENT");
			}),
		).toStrictEqual({ why: "netsh could not list the excluded port ranges (spawn netsh ENOENT)" });
		expect(excludedPort("linux", () => netsh)).toStrictEqual({
			why: "only Windows excludes ranges of ports",
		});
	});

	it("moves a listener to the next port, and throws any other failure as it is", async () => {
		const [first, second, third] = testPorts();
		const tried: number[] = [];
		const bound = await bindTestPort(
			async (port) => {
				tried.push(port);
				if (port === first) throw refusal("EACCES", port);
				return port === second ? undefined : port;
			},
			[first, second, third] as number[],
		);
		expect(tried).toStrictEqual([first, second, third]);
		expect(bound).toBe(third);

		const other = new Error("EACCES: permission denied, open '/data/service.json'");
		await expect(
			bindTestPort(async () => Promise.reject(other), [first, second] as number[]),
		).rejects.toBe(other);
	});

	it("names the last refusal when every port was refused", async () => {
		const [first, second] = testPorts() as number[];
		const failed = bindTestPort<number>(
			async (port) => {
				throw refusal("EACCES", port);
			},
			[first, second] as number[],
		);
		await expect(failed).rejects.toThrow(
			`every test port was taken or refused: ${first} to ${second}`,
		);
		await expect(failed).rejects.toMatchObject({
			cause: { code: "EACCES", message: expect.stringContaining(`${second}`) },
		});
	});

	it("moves a service in the test's process to the next port", async () => {
		const [first, second] = testPorts() as number[];
		const control = {
			serve: async ({ port }: { port?: number | "auto" }) =>
				port === first
					? ({
							ok: false,
							error: {
								code: "service.start_failed",
								message: `The service could not listen on 127.0.0.1:${port}: listen EACCES: permission denied 127.0.0.1:${port}`,
								details: { port, host: "127.0.0.1" },
							},
						} as const)
					: ({ ok: true, value: { port }, warnings: [] } as const),
		} as unknown as Parameters<typeof serveOnTestPort>[0];
		const served = await serveOnTestPort(control, [first, second] as number[]);
		expect(served.value).toStrictEqual({ port: second });
	});
});
