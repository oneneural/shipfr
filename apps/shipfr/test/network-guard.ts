// Loaded into a process with `node --import <this file>` (as NODE_OPTIONS, so every `shipfr` process the test starts
// loads it, the service and MCP server included), it records each attempt to reach beyond this machine and refuses it:
// a TCP or TLS connection (`net`, `tls`, `http`, `https`, `fetch` and WebSocket all connect through `net.Socket`), a
// UDP send, and a DNS lookup of a name other than localhost. Loopback and local sockets pass. Each line goes to the
// file SHIPFR_NETWORK_LOG names: `loaded <pid>` once per process, then `attempt <pid> <kind> <target>` per attempt.
// The no-network test (no-network.test.ts) reads it; it never ships.
import dgram from "node:dgram";
import dns from "node:dns";
import { appendFileSync } from "node:fs";
import net from "node:net";
import process from "node:process";

const log = process.env.SHIPFR_NETWORK_LOG;

function write(line: string): void {
	if (log !== undefined) appendFileSync(log, `${line}\n`);
}

function local(host: unknown): boolean {
	if (host === undefined || host === null || host === "") return true; // Node's default host is localhost.
	const name = String(host)
		.toLowerCase()
		.replace(/^\[|\]$/g, "");
	return (
		name === "localhost" ||
		name.endsWith(".localhost") ||
		name === "::1" ||
		/^127\./.test(name) ||
		/^::ffff:127\./.test(name)
	);
}

function refused(kind: string, target: string): Error {
	write(`attempt ${process.pid} ${kind} ${target}`);
	return Object.assign(new Error(`network guard: ${kind} to ${target} refused`), {
		code: "ECONNREFUSED",
	});
}

write(`loaded ${process.pid} ${process.argv.slice(1).join(" ")}`);

// TCP and TLS: `socket.connect(options | path | port, host?)`, or the normalized array Node passes itself.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(this: net.Socket, ...args: unknown[]): net.Socket {
	const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
	let host: unknown;
	let port: unknown;
	if (typeof first === "object" && first !== null) {
		const options = first as { path?: unknown; host?: unknown; port?: unknown };
		if (typeof options.path === "string" && options.path !== "")
			return Reflect.apply(connect, this, args) as net.Socket;
		host = options.host;
		port = options.port;
	} else if (typeof first === "string" && Number.isNaN(Number(first))) {
		return Reflect.apply(connect, this, args) as net.Socket; // A local socket's path.
	} else {
		port = first;
		host = typeof args[1] === "string" ? args[1] : undefined;
	}
	if (local(host)) return Reflect.apply(connect, this, args) as net.Socket;
	const error = refused("tcp", `${String(host)}:${String(port)}`);
	process.nextTick(() => this.destroy(error));
	return this;
};

// UDP.
const send = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function guarded(this: dgram.Socket, ...args: unknown[]): void {
	const address = args.find((arg, i) => i > 0 && typeof arg === "string");
	if (address !== undefined && !local(address)) {
		const error = refused("udp", String(address));
		const callback = args.at(-1);
		if (typeof callback === "function") process.nextTick(() => callback(error));
		return;
	}
	Reflect.apply(send, this, args);
};

// DNS: every lookup and resolve of a name other than localhost.
function guardLookups(target: Record<string, unknown>, promises: boolean): void {
	for (const name of Object.getOwnPropertyNames(target)) {
		if (!/^(lookup|lookupService|resolve.*|reverse)$/.test(name)) continue;
		const original = target[name];
		if (typeof original !== "function") continue;
		target[name] = function guarded(this: unknown, ...args: unknown[]): unknown {
			if (local(args[0])) return Reflect.apply(original, this, args);
			const error = Object.assign(refused(`dns.${name}`, String(args[0])), { code: "ENOTFOUND" });
			if (promises) return Promise.reject(error);
			const callback = args.at(-1);
			if (typeof callback === "function") process.nextTick(() => callback(error));
			return undefined;
		};
	}
}
guardLookups(dns as unknown as Record<string, unknown>, false);
guardLookups(dns.promises as unknown as Record<string, unknown>, true);
guardLookups(dns.Resolver.prototype as unknown as Record<string, unknown>, false);
guardLookups(dns.promises.Resolver.prototype as unknown as Record<string, unknown>, true);
