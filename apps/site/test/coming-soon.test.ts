import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { expect, test } from "vitest";
import ComingSoon from "../src/components/docs/ComingSoon.astro";

// SHIP-353: a docs section for a feature on `main` that no release has yet carries <ComingSoon />, a Starlight note,
// until the release step removes it (docs/releasing.md).

test("says the feature comes in the next release", async () => {
	const container = await AstroContainer.create();
	const html = await container.renderToString(ComingSoon);
	expect(html).toContain('class="starlight-aside starlight-aside--note"');
	expect(html).toContain("Coming in the next release.");
});
