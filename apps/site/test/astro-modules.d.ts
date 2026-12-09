// The site's typecheck is plain tsc, which knows no `.astro` file (Astro's own checker types them): a test imports a
// component as what the container renders (coming-soon.test.ts).
declare module "*.astro" {
	const component: Parameters<
		import("astro/container").experimental_AstroContainer["renderToString"]
	>[0];
	export default component;
}
