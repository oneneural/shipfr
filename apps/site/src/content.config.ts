import { defineCollection } from "astro:content";
import { docsLoader, i18nLoader } from "@astrojs/starlight/loaders";
import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";

// Starlight's docs, from src/content/docs/. They live under docs/ there, so they're served at /docs/. The i18n
// collection (src/content/i18n/en.json) changes a few of Starlight's English labels to the approved design's.
export const collections = {
	docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
	i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
};
