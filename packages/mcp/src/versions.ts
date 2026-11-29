/**
 * The MCP protocol revisions this server speaks, pinned here so an SDK upgrade can't add or drop one silently.
 * 2026-07-28 is negotiated with `server/discover`; the 2025 revisions with the `initialize` handshake, which offers
 * the first of them.
 */
export const MCP_PROTOCOL_VERSIONS: readonly string[] = ["2026-07-28", "2025-11-25", "2025-06-18"];
