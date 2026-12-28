import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort } from "../../../test/ports.ts";
import { removeFolder } from "../../../test/temp.ts";
import { npmCommand } from "../scripts/installed.ts";
import { npmTarball } from "../scripts/npm-package.ts";

// The Release workflow's publish (SHIP-409, ADR 0036), run as the workflow runs it, with the real npm, against a fake
// registry that also stands in for GitHub's OIDC tokens. No npm token exists: the publish is taken only with the one the
// fake gives for GitHub's. What only a release can prove is npm's own side: its trusted publisher, and provenance, which
// npm signs only for a public repository (the fake's token says private, so no test reaches Sigstore).

const script = fileURLToPath(new URL("../scripts/npm-publish.ts", import.meta.url));
const VERSION = "0.13.0-beta.3";
const TARBALL = `shipfr-${VERSION}.tgz`;

interface Published {
	readonly dist: { readonly integrity: string; readonly tarball: string };
	readonly bytes: Buffer;
}

/** npm's registry and GitHub's token service, as much of both as a publish uses. */
class FakeRegistry {
	readonly versions = new Map<string, Published>();
	latest: string | undefined;
	/** The publishes it was sent, each with the dist-tags, the access and the token it came with. */
	readonly puts: { readonly tags: object; readonly access: string; readonly auth: string }[] = [];
	/** Whether the trusted publisher may publish directly. */
	direct = true;
	/** Install reads that still miss what was published last, as the CDN's copy does. */
	stale = 0;
	/** Reads answered 503 before the rest. */
	down = 0;
	/** Whether a publish's answer is lost once the version is taken. */
	losesAnswer = false;
	/** What a tarball's address serves in place of its bytes. */
	serves: Buffer | undefined;
	url = "";
	#server: Server | undefined;

	async start(): Promise<void> {
		this.#server = await bindTestPort(
			(port) =>
				new Promise<Server | undefined>((resolve, reject) => {
					const server = createServer((request, response) => void this.#answer(request, response));
					server.once("error", (error: NodeJS.ErrnoException) =>
						error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
					);
					server.listen(port, "127.0.0.1", () => resolve(server));
				}),
		);
		this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/`;
	}

	async stop(): Promise<void> {
		this.#server?.closeAllConnections();
		await new Promise((resolve) => this.#server?.close(resolve));
	}

	add(version: string, bytes: Buffer): void {
		const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
		const tarball = `${this.url}tarballs/${version}`;
		this.versions.set(version, { dist: { integrity, tarball }, bytes });
		this.latest = version;
	}

	async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const send = (status: number, body: object): void => {
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(body));
		};
		const url = new URL(request.url ?? "/", this.url);
		const auth = request.headers.authorization ?? "";
		if (url.pathname === "/github-token") {
			const part = (value: object): string =>
				Buffer.from(JSON.stringify(value)).toString("base64url");
			const value = `${part({ alg: "none" })}.${part({ repository_visibility: "private" })}.x`;
			return auth === "Bearer the-job" ? send(200, { value }) : send(401, {});
		}
		if (url.pathname.startsWith("/-/npm/v1/oidc/token/exchange/package/"))
			return auth.endsWith(".x") ? send(201, { token: "exchanged" }) : send(401, {});
		if (url.pathname.startsWith("/tarballs/")) {
			const found = this.versions.get(url.pathname.slice("/tarballs/".length));
			response.writeHead(found ? 200 : 404);
			response.end(this.serves ?? found?.bytes);
			return;
		}
		if (url.pathname.toLowerCase() !== "/@oneneural%2fshipfr") return send(404, {});
		if (request.method === "PUT") {
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			this.puts.push({ tags: body["dist-tags"], access: body.access, auth });
			if (auth !== "Bearer exchanged") return send(401, { error: "sign in" });
			if (!this.direct) return send(403, { error: "this trusted publisher may only stage" });
			const [version] = Object.keys(body.versions) as [string];
			const [file] = Object.values(body._attachments) as [{ data: string }];
			this.add(version, Buffer.from(file.data, "base64"));
			// A 4xx, which npm doesn't send again.
			return this.losesAnswer ? send(400, { error: "lost" }) : send(200, { ok: true });
		}
		if (this.down > 0) {
			this.down--;
			return send(503, {});
		}
		const versions = [...this.versions];
		const install = request.headers.accept?.startsWith("application/vnd.npm.install-v1+json");
		const old = install === true && this.puts.length > 0 && this.stale > 0;
		if (old) this.stale--;
		const shown = old ? versions.slice(0, -1) : versions;
		if (shown.length === 0) return send(404, { error: "Not found" });
		send(200, {
			name: "@oneneural/shipfr",
			"dist-tags": { latest: old ? shown.at(-1)?.[0] : this.latest },
			versions: Object.fromEntries(
				shown.map(([version, { dist }]) => [version, { name: "@oneneural/shipfr", version, dist }]),
			),
		});
	}
}

describe("the npm-publish script", () => {
	let folder: string;
	let registry: FakeRegistry;
	let bytes: Buffer;

	const env = (): Record<string, string> => {
		const home = join(folder, "home");
		return childEnv({
			PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
			HOME: home,
			npm_config_cache: join(folder, "cache"),
			npm_config_userconfig: join(home, ".npmrc"),
			npm_config_globalconfig: join(folder, "npmrc-global"),
			npm_config_update_notifier: "false",
			npm_config_fetch_retries: "0",
			GITHUB_ACTIONS: "true",
			ACTIONS_ID_TOKEN_REQUEST_URL: `${registry.url}github-token`,
			ACTIONS_ID_TOKEN_REQUEST_TOKEN: "the-job",
		});
	};

	/** Runs a program to its end: never spawnSync, which would stop the fake registry in this process answering. */
	const start = (file: string, args: readonly string[], cwd: string) =>
		new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
			const child = spawn(file, args, { cwd, env: env() });
			let [out, err] = ["", ""];
			child.stdout.on("data", (chunk) => (out += chunk));
			child.stderr.on("data", (chunk) => (err += chunk));
			child.once("error", reject);
			child.once("close", (code) => resolve({ code, out, err }));
		});
	const run = (wait = 20, tarball = TARBALL) =>
		start(
			process.execPath,
			[script, tarball, "--registry", registry.url, "--wait", String(wait)],
			folder,
		);

	beforeEach(async () => {
		registry = new FakeRegistry();
		await registry.start();
		folder = mkdtempSync(join(tmpdir(), "npm-publish-"));
		const source = join(folder, "package");
		mkdirSync(join(folder, "home"));
		mkdirSync(source);
		writeFileSync(
			join(source, "package.json"),
			JSON.stringify({ name: "@oneneural/shipfr", version: VERSION }),
		);
		const npm = npmCommand();
		const packed = await start(npm.file, [...npm.args, "pack"], source);
		expect(packed.code, packed.err).toBe(0);
		bytes = readFileSync(join(source, npmTarball(VERSION)));
		writeFileSync(join(folder, TARBALL), bytes);
		const sum = createHash("sha256").update(bytes).digest("hex");
		writeFileSync(join(folder, `${TARBALL}.sha256`), `${sum}  ${TARBALL}\n`);
		registry.add("0.13.0-beta.2", Buffer.from("the last release"));
	});

	afterEach(async () => {
		await registry.stop();
		await removeFolder(folder);
	});

	it("publishes the Release's bytes under latest, public, signed in by OIDC alone", async () => {
		const { code, out, err } = await run();
		expect(code, err).toBe(0);
		expect(registry.puts).toStrictEqual([
			{ tags: { latest: VERSION }, access: "public", auth: "Bearer exchanged" },
		]);
		expect(registry.versions.get(VERSION)?.bytes.equals(bytes)).toBe(true);
		expect(out).toContain(`npm serves @oneneural/shipfr@${VERSION} with the Release's bytes`);
		expect(out).toContain(`latest is ${VERSION}\n`);
	});

	it("publishes a package's first version", async () => {
		registry.versions.clear();
		registry.latest = undefined;
		const { code, err } = await run();
		expect(code, err).toBe(0);
		expect(registry.latest).toBe(VERSION);
	});

	it("succeeds without publishing when npm has the version with the same bytes", async () => {
		registry.add(VERSION, bytes);
		const { code, out, err } = await run();
		expect(code, err).toBe(0);
		expect(registry.puts).toHaveLength(0);
		expect(out).toContain("already on npm with the Release's bytes: nothing to publish");
	});

	it("leaves latest where a maintainer moved it when it runs again", async () => {
		registry.add(VERSION, bytes);
		registry.latest = "0.13.0-beta.2";
		const { code, out, err } = await run();
		expect(code, err).toBe(0);
		expect(registry.puts).toHaveLength(0);
		expect(registry.latest).toBe("0.13.0-beta.2");
		expect(out).toContain("latest is 0.13.0-beta.2, left as it is");
	});

	it("fails, saying so, when npm has the version with other bytes", async () => {
		registry.add(VERSION, Buffer.from("other bytes"));
		const { code, err } = await run();
		expect(code).toBe(1);
		expect(registry.puts).toHaveLength(0);
		expect(err).toContain(`@oneneural/shipfr@${VERSION} is already on npm with other bytes`);
		expect(err).toContain("release the next one");
	});

	it("never moves latest back to an older version", async () => {
		registry.add("0.13.0-beta.10", Buffer.from("a newer release"));
		const { code, err } = await run();
		expect(code).toBe(1);
		expect(registry.puts).toHaveLength(0);
		expect(err).toContain(`npm's latest is 0.13.0-beta.10, newer than ${VERSION}`);
	});

	it("publishes nothing when the tarball doesn't match its SHA-256", async () => {
		writeFileSync(join(folder, `${TARBALL}.sha256`), `${"0".repeat(64)}  ${TARBALL}\n`);
		const { code, err } = await run();
		expect(code).toBe(1);
		expect(registry.puts).toHaveLength(0);
		expect(err).toContain(`not ${"0".repeat(64)}, as its .sha256 file says`);
	});

	it("fails when npm refuses the publish, as it does a publisher that may only stage", async () => {
		registry.direct = false;
		const { code, err } = await run();
		expect(code).toBe(1);
		expect(registry.versions.has(VERSION)).toBe(false);
		expect(err).toContain("this trusted publisher may only stage");
		expect(err).toContain(`and @oneneural/shipfr@${VERSION} is not on npm`);
	});

	it("goes by what npm holds when the publish's answer is lost", async () => {
		registry.losesAnswer = true;
		const { code, out, err } = await run();
		expect(code, err).toBe(0);
		expect(registry.puts).toHaveLength(1);
		expect(out).toContain(`latest is ${VERSION}\n`);
	});

	it("waits out a failed read and npm's cached metadata", async () => {
		registry.down = 1;
		registry.stale = 2;
		const { code, err } = await run();
		expect(code, err).toBe(0);
		expect(registry.down + registry.stale).toBe(0);
	});

	it("gives up after its wait, saying what npm still shows", async () => {
		registry.stale = Number.POSITIVE_INFINITY;
		const { code, err } = await run(2);
		expect(code).toBe(1);
		expect(err).toContain(`npm doesn't show @oneneural/shipfr@${VERSION} yet`);
	});

	it("fails when npm serves other bytes than the Release's", async () => {
		registry.serves = Buffer.from("other bytes");
		const { code, err } = await run();
		expect(code).toBe(1);
		expect(err).toContain("doesn't serve the Release's bytes");
	});

	it("refuses a file that isn't a Release's tarball", async () => {
		const { code, err } = await run(1, "package.json");
		expect(code).toBe(1);
		expect(err).toContain("is not a Release's tarball");
	});
});
