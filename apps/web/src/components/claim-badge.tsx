import type { ClaimView } from "@shipfr/contracts";
import { UserRound } from "lucide-react";
import type { ReactElement } from "react";
import { fullTime, holderVia, shortTime } from "../issues.ts";

/**
 * The list's mark of a claimed issue, beside its title (SHIP-260): who holds it, with how they reach ShipFR, their
 * agent profile and when the lease ends on hover. Display only, as the detail's `Claimed by` is.
 */
export function ClaimBadge({ claim }: { claim: ClaimView }): ReactElement {
	const until = shortTime(claim.expires_at);
	return (
		<span
			data-claim-badge={claim.actor}
			title={`Claimed by ${claim.actor} (${holderVia(claim)}) until ${fullTime(claim.expires_at)}`}
			className="inline-flex min-w-0 max-w-40 shrink items-center gap-1 rounded-sm border px-1.5 text-muted-foreground text-xs leading-5"
		>
			<UserRound className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			<span className="truncate">{claim.actor}</span>
			<span className="sr-only">holds the claim until {until}</span>
		</span>
	);
}
