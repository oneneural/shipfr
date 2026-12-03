import type { IssueCriteria } from "@shipfr/contracts";

// ADR 0012's ATL-44 example: the body starts on file line 10, so AC-1 (file line 17) is body line 8.
export const BODY = `
## Goal

Anyone with the link sees the trip, read-only, without an account.

## Acceptance criteria

- [x] AC-1 The link opens the trip without signing in.
- [ ] AC-2 A revoked link says the trip is no longer shared.
- [ ] AC-3 ~~The link expires after seven days.~~
- [ ] AC-4: The owner revokes the link from the \`trip\` page.

## Definition of Done

- [x] DOD-1 Tests cover the change
- [ ] DOD-2 The docs the change affects are updated

## Notes

- [ ] Ask Dana about link previews
`;

export const CRITERIA: IssueCriteria = {
	acceptance_criteria: {
		items: [
			{
				id: "AC-1",
				text: "The link opens the trip without signing in.",
				checked: true,
				removed: false,
				line: 17,
			},
			{
				id: "AC-2",
				text: "A revoked link says the trip is no longer shared.",
				checked: false,
				removed: false,
				line: 18,
			},
			{
				id: "AC-3",
				text: "The link expires after seven days.",
				checked: false,
				removed: true,
				line: 19,
			},
			{
				id: "AC-4",
				text: "The owner revokes the link from the `trip` page.",
				checked: false,
				removed: false,
				line: 20,
			},
		],
		checked: 1,
		total: 3,
	},
	definition_of_done: {
		items: [
			{ id: "DOD-1", text: "Tests cover the change", checked: true, removed: false, line: 24 },
			{
				id: "DOD-2",
				text: "The docs the change affects are updated",
				checked: false,
				removed: false,
				line: 25,
			},
		],
		checked: 1,
		total: 2,
	},
	checked_is_self_reported: true,
};
