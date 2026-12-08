import { defineCollection } from "astro:content";
import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";

// Starlight's docs, from src/content/docs/. They live under docs/ there, so they're served at /docs/.
export const collections = {
	docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
};
