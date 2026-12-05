import { networkInterfaces } from "node:os";

/** What the service listens on when it listens on the local network too: every IPv4 interface (ADR 0022). */
export const ANY_IPV4 = "0.0.0.0";

/**
 * This machine's own IPv4 addresses on its network interfaces, loopback left out, such as `192.168.1.20`: the only
 * hosts besides 127.0.0.1 and localhost a service on the local network answers for (ADR 0022). Read each time, so an
 * address the machine gets later (DHCP, a new interface) is answered for without a restart.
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
function unmapped(address: string | undefined): string | undefined {
	return address?.startsWith("::ffff:") ? address.slice(7) : address;
}

/** The four octets of a dotted IPv4 address, or undefined when it isn't one. */
function ipv4(address: string | undefined): number[] | undefined {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address ?? "");
	if (match === null) return undefined;
	const octets = match.slice(1).map(Number);
	return octets.every((octet) => octet <= 255) ? octets : undefined;
}
