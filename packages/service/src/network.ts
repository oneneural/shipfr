import { createSocket } from "node:dgram";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";

/** What the service listens on when it listens on the local network too: every IPv4 interface (ADR 0022). */
export const ANY_IPV4 = "0.0.0.0";

/**
 * This machine's own IPv4 addresses on its network interfaces, loopback left out, such as `192.168.1.20`: the only
 * hosts besides 127.0.0.1 and localhost a service on the local network answers for (ADR 0022). Read each time, so an
 * address the machine gets later (DHCP, a new interface) is answered for without a restart. It isn't every address a
 * program here can call from: an interface that isn't running is left out (`isOwnAddress`).
 */
export function machineAddresses(): readonly string[] {
	const addresses: string[] = [];
	for (const list of Object.values(networkInterfaces())) {
		for (const item of list ?? []) {
			if (item.family === "IPv4" && !item.internal && !addresses.includes(item.address)) {
				addresses.push(item.address);
			}
		}
	}
	return addresses;
}

/** What `isOwnAddress` asks the system; tests fake it. */
export interface AddressProbe {
	/** Whether a program here may bind the address: false only when the system says it isn't this machine's. */
	bind(address: string): Promise<boolean>;
	/** Whether a program here could call `service` from the address: false only when the system finds no way to. */
	reaches(address: string, service: string): Promise<boolean>;
	/** Whether the system lets a program bind any address, this machine's or not (Linux's `ip_nonlocal_bind`). */
	bindsAny(): Promise<boolean>;
}

/**
 * Whether an IPv4 address is this machine's own, asked of the system: only a machine's own address can be bound, or
 * called from. It knows those no list of interfaces has: an interface that is down (Docker's bridge with no
 * container), a range routed to loopback. Nothing is sent. An answer other than a plain no counts as yes, so a
 * connection from it goes to the owner check, which refuses what it can't tell (ADR 0033).
 */
export async function isOwnAddress(
	address: string,
	service: string,
	probe: AddressProbe = systemProbe,
): Promise<boolean> {
	if (!(await probe.bind(address))) return false;
	return !(await probe.bindsAny()) || (await probe.reaches(address, service));
}

const systemProbe: AddressProbe = {
	bind: async (address) => (await udpError(address)) !== "EADDRNOTAVAIL",
	// By its kernel's version, Linux answers a connect from an address that isn't its own with one or the other.
	reaches: async (address, service) => {
		const code = await udpError(address, service);
		return code !== "EINVAL" && code !== "ENETUNREACH";
	},
	bindsAny: async () => {
		try {
			return (await readFile("/proc/sys/net/ipv4/ip_nonlocal_bind", "utf8")).trim() === "1";
		} catch {
			return false;
		}
	},
};

/**
 * The error of binding a UDP socket to an address and, given `to`, connecting it there; undefined when there is none.
 * Connecting a UDP socket only picks its route: nothing is sent, so the port is any.
 */
function udpError(address: string, to?: string): Promise<string | undefined> {
	return new Promise((resolve) => {
		const socket = createSocket("udp4");
		const done = (error?: NodeJS.ErrnoException): void => {
			socket.close();
			resolve(error === undefined ? undefined : (error.code ?? "error"));
		};
		socket.once("error", done);
		socket.bind({ address, port: 0, exclusive: true }, () => {
			if (to === undefined) return done();
			// Its callback gets the error, if any, though its type names none.
			socket.connect(9, to, (error?: NodeJS.ErrnoException) => done(error));
		});
	});
}

/**
 * Whether a request's peer is this machine or on a private network (ADR 0022): loopback (127/8, `::1`), the private
 * ranges (10/8, 172.16/12, 192.168/16), link-local (169.254/16) and shared address space (100.64/10, which Tailscale
 * uses). Anything else, a public address or another IPv6 one, is refused even when the service listens on the network.
 */
export function isLocalPeer(address: string | undefined): boolean {
	if (isLoopbackPeer(address)) return true;
	const octets = ipv4(unmapped(address));
	if (octets === undefined) return false;
	const [a, b] = octets as [number, number, number, number];
	return (
		a === 10 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 169 && b === 254) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

/**
 * Whether a request's peer is this machine's loopback (127/8, `::1`, `::ffff:127.x`): the only peer whose request for
 * 127.0.0.1 or localhost is answered while the service listens on the network (ADR 0022).
 */
export function isLoopbackPeer(address: string | undefined): boolean {
	if (address === "::1") return true;
	return ipv4(unmapped(address))?.[0] === 127;
}

/** An IPv4-mapped IPv6 address (`::ffff:192.168.1.30`) as its IPv4 address. */
export function unmapped<T extends string | undefined>(address: T): T | string {
	return address?.startsWith("::ffff:") ? address.slice(7) : address;
}

/** The four octets of a dotted IPv4 address, or undefined when it isn't one. */
function ipv4(address: string | undefined): number[] | undefined {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address ?? "");
	if (match === null) return undefined;
	const octets = match.slice(1).map(Number);
	return octets.every((octet) => octet <= 255) ? octets : undefined;
}
