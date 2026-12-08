/**
 * The copy buttons beside a command (components/landing/CopyCommand.astro). A click puts the command on the clipboard;
 * the button shows a check and its live region says "Copied" for 1.5 s. Where the clipboard refuses (an old browser, a
 * page not served over HTTPS), the command is selected instead, ready to copy by hand.
 */

const SHOWN_MS = 1500;
const timers = new WeakMap<HTMLElement, number>();

// The buttons stay hidden until this script runs, so a page without JavaScript shows no button that does nothing.
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
	button.classList.remove("invisible");
}

async function copy(button: HTMLButtonElement): Promise<void> {
	const box = button.closest<HTMLElement>("[data-copy-box]");
	const status = box?.querySelector<HTMLElement>("[data-copy-status]");
	try {
		await navigator.clipboard.writeText(button.dataset.copy ?? "");
	} catch {
		const text = box?.querySelector("[data-copy-text]");
		if (text !== null && text !== undefined) getSelection()?.selectAllChildren(text);
		return;
	}
	button.dataset.copied = "";
	if (status !== null && status !== undefined) status.textContent = "Copied";
	clearTimeout(timers.get(button));
	timers.set(
		button,
		window.setTimeout(() => {
			delete button.dataset.copied;
			if (status !== null && status !== undefined) status.textContent = "";
		}, SHOWN_MS),
	);
}

document.addEventListener("click", (event) => {
	const button = (event.target as Element | null)?.closest<HTMLButtonElement>("[data-copy]");
	if (button !== null && button !== undefined) void copy(button);
});
