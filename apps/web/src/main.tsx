import "./styles.css";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { service, serviceStatusQuery } from "./api.ts";
import { TooltipProvider } from "./components/ui/tooltip.tsx";
import { openedWith, waitsForService } from "./connection.ts";
import { pauseReadsWhileAway } from "./live.ts";
import { loadPrivateCookies } from "./private-cookies.ts";
import { createAppRouter } from "./router.tsx";
import { retries } from "./state.ts";
import { followSystemTheme } from "./theme.ts";

const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			// The event stream says when data changes, so nothing refetches on a timer or on focus.
			staleTime: Number.POSITIVE_INFINITY,
			refetchOnWindowFocus: false,
			// A service that refused this page, or an unavailable project, won't answer a retry otherwise; one that went away
			// under an open page is waited for.
			retry: (failures, error) => retries(failures, error) || waitsForService(failures, error),
		},
	},
});
pauseReadsWhileAway();
const router = createAppRouter(queryClient);
followSystemTheme();
// Whether this page is on the machine's loopback decides Add a folder and Mount a folder against their commands (ADR
// 0034): asked now, beside the private preferences, so an empty screen doesn't show one and then the other.
void queryClient.prefetchQuery(serviceStatusQuery);

const root = document.getElementById("root");
if (root === null) throw new Error("The page has no #root element.");

// The private preferences (where you were in each project, the names you go by) are opened first, so the first
// screen can go back to where you were (ADR 0033). Without the key they live in memory, and the page still opens.
void loadPrivateCookies(() => {
	const key = service.webKey();
	// The page knows its service again by the same key, after it went away (SHIP-517).
	openedWith(key);
	return key;
}).finally(() => {
	createRoot(root).render(
		<StrictMode>
			{/* The page's CSP allows no inline styles, so Base UI writes none. */}
			<CSPProvider disableStyleElements>
				<QueryClientProvider client={queryClient}>
					<TooltipProvider delay={400}>
						<RouterProvider router={router} />
					</TooltipProvider>
				</QueryClientProvider>
			</CSPProvider>
		</StrictMode>,
	);
});
