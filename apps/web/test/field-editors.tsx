import { SIMPLE_WORKFLOW } from "@shipfr/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { issuesQuery } from "../src/api.ts";
import { TextPicker } from "../src/components/edit-fields.tsx";
import { BlockEditor, DueEditor, EstimateEditor } from "../src/components/field-forms.tsx";
import { DocumentPicker, IssuePicker, MilestonePicker } from "../src/components/find-picker.tsx";

// The pickers and forms of an issue's fields with no issue at all, as a form that makes one holds them (SHIP-430.1).
// apps/shipfr/test/web-field-editors.test.ts bundles this page and drives it; what each gives back is in `window.given`.

const PROJECT = "019b3fa1-2ce8-7000-8000-000000000001";
const given: Record<string, unknown> = {};
Object.assign(window, { given });
const give =
	(field: string) =>
	(...answer: readonly unknown[]): void => {
		given[field] = answer;
	};

const client = new QueryClient();
client.setQueryData(issuesQuery(PROJECT).queryKey, {
	states: SIMPLE_WORKFLOW.states,
	issues: [{ uid: "u-1", id: "ATL-1", title: "Plan the trip page", status: "todo" }],
	// biome-ignore lint/suspicious/noExplicitAny: only what the picker reads of a list.
} as any);

const milestone = { uid: "u-m-1", id: "m-1", title: "Public beta", status: "open" };

createRoot(document.querySelector("main") as HTMLElement).render(
	<QueryClientProvider client={client}>
		<TextPicker
			field="type"
			label="Type"
			value={null}
			choices={[{ value: "bug", hint: null }]}
			placeholder="feature, bug…"
			onPick={give("type")}
		/>
		<IssuePicker
			projectUid={PROJECT}
			left={[]}
			field="parent"
			name="Parent: None"
			label="Find the parent"
			placeholder="ID or title"
			trigger="None"
			onPick={give("parent")}
		/>
		<MilestonePicker
			// biome-ignore lint/suspicious/noExplicitAny: only what the picker reads of a milestone.
			milestones={[milestone as any]}
			value={null}
			field="milestone"
			name="Milestone: None"
			label="Find a milestone"
			placeholder="ID or title"
			trigger="None"
			onPick={give("milestone")}
		/>
		<DocumentPicker
			projectUid={PROJECT}
			left={[]}
			field="documents"
			name="Link a document"
			label="Link a document"
			placeholder="Title or path"
			trigger="None"
			onPick={give("documents")}
		/>
		<DueEditor value={null} name="Due date: None" trigger="None" onSave={give("due")} />
		<EstimateEditor value={null} name="Estimate: None" trigger="None" onSave={give("estimate")} />
		<BlockEditor value={null} name="Blocked: None" trigger="None" onSave={give("blocked")} />
	</QueryClientProvider>,
);
