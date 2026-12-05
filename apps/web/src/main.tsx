import "./styles.css";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "./components/ui/tooltip.tsx";
import { createAppRouter } from "./router.tsx";
import { accessOf } from "./state.ts";
import { followSystemTheme } from "./theme.ts";

const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			// The event stream says when data changes, so nothing refetches on a timer or on focus.
			staleTime: Number.POSITIVE_INFINITY,
			refetchOnWindowFocus: false,
			// A service that refused this page or stopped won't answer a retry either.
			retry: (failures, error) => accessOf(error) === "error" && failures < 2,
		},
	},
});
const router = createAppRouter(queryClient);
followSystemTheme();

const root = document.getElementById("root");
if (root === null) throw new Error("The page has no #root element.");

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
