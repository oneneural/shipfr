/**
 * The copy buttons beside a command (components/landing/CopyCommand.astro). A click puts the command on the clipboard;
 * the button shows a check and its live region says "Copied" for 1.5 s. Where the clipboard refuses (an old browser, a
 * page not served over HTTPS), the command is selected instead, ready to copy by hand, and the live region says so.
 * That message is for screen readers only: shown, it would cover the command it has just selected.
 */

const SHOWN_MS = 1500;
// A live region announces a change, so a repeated message is cleared first and set again after a pause long enough
// for the accessibility tree to see the empty region (one frame can merge both changes into none).
const GAP_MS = 100;
const timers = new WeakMap<HTMLElement, number>();

// The buttons stay hidden until this script runs, so a page without JavaScript shows no button that does nothing.
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
	button.classList.remove("invisible");
}

/** Says `message` in the box's live region: in the visible bubble, or to screen readers only. */
function say(
	box: HTMLElement,
	button: HTMLButtonElement,
	message: { shown?: string; spoken?: string },
): void {
	const bubble = box.querySelector<HTMLElement>("[data-copy-bubble]");
	const note = box.querySelector<HTMLElement>("[data-copy-note]");
	if (bubble === null || note === null) return;
	clearTimeout(timers.get(button));
	bubble.textContent = "";
	note.textContent = "";
	timers.set(
		button,
		window.setTimeout(() => {
			bubble.textContent = message.shown ?? "";
			note.textContent = message.spoken ?? "";
			timers.set(
				button,
				window.setTimeout(() => {
					delete button.dataset.copied;
					bubble.textContent = "";
					note.textContent = "";
				}, SHOWN_MS),
			);
		}, GAP_MS),
	);
}

async function copy(button: HTMLButtonElement): Promise<void> {
	const box = button.closest<HTMLElement>("[data-copy-box]");
	if (box === null) return;
	try {
		await navigator.clipboard.writeText(button.dataset.copy ?? "");
	} catch {
		delete button.dataset.copied;
		const text = box.querySelector("[data-copy-text]");
		if (text !== null) getSelection()?.selectAllChildren(text);
		say(box, button, { spoken: "Selected. Copy it with your keyboard." });
		return;
	}
	button.dataset.copied = "";
	say(box, button, { shown: "Copied" });
}

document.addEventListener("click", (event) => {
	const button = (event.target as Element | null)?.closest<HTMLButtonElement>("[data-copy]");
	if (button !== null && button !== undefined) void copy(button);
});
