# Deploy: Cloudflare Workers Builds

Cloudflare builds the site from GitHub and deploys a merge to `main` that changes one of the watch paths below; any other merge builds nothing. Other branches and pull requests get preview links. `wrangler.jsonc` names the Worker (`shipfr-site`) and serves `dist` with `404.html` for a miss. Nothing is deployed from a laptop.

| Setting | Value |
| --- | --- |
| Git repository | `oneneural/shipfr` |
| Production branch (Git branch) | `main` |
| Root directory | `apps/site` |
| Build command | `pnpm install --frozen-lockfile --filter "@shipfr/site..." && pnpm build` |
| Deploy command | `npx wrangler deploy` (the default) |
| Preview command | `npx wrangler preview` (the default; it runs only with a `previews` block in `wrangler.jsonc`, empty for the defaults) |
| Branch control | Enable Preview Builds: on |
| Build variables | `NODE_VERSION` = `26.13.1`, `PNPM_VERSION` = `12.23.0`, `SKIP_DEPENDENCY_INSTALL` = `1` |
| Build watch paths, include | `apps/site/*`, `docs/assets/*`, `apps/shipfr/package.json`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json` |
| Build watch paths, exclude | none |
| API token | the one Cloudflare generates |

Why these:

- **Node and pnpm:** Cloudflare's [build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) (page updated 2026-10-29, read 2026-12-09) defaults to Node 24.22.1 and pnpm 9.10.0 and says "All versions are available for override": Node through `NODE_VERSION` (or a `.node-version` or `.nvmrc` file in the root directory), pnpm through Corepack from `packageManager` or `PNPM_VERSION`. It names no version list or limit, and preinstalls only Node 22 and 24, so Node 26 is fetched at build time; the first build after connecting the repo shows both versions in its log. The root directory has neither `.node-version` nor `packageManager` (they are at the repo root), so the variables pin the repo's versions.
- **The install:** Cloudflare's automatic install doesn't document where it runs or which lockfile it reads, so it is off (`SKIP_DEPENDENCY_INSTALL`) and the build command runs pnpm itself. In the workspace, pnpm installs the site and the packages it uses, from the root lockfile, with the repo's `minimumReleaseAge`.
- **Watch paths:** the site builds only when its own files, the brand files and screenshots it shows (`docs/assets/`, where its lockups and the docs' screenshots come from) or its install inputs change, or at a release. A release always sets the version in `apps/shipfr/package.json` ([releasing](../../../docs/releasing.md)), and that rebuild refreshes the changelog page and the reference. `CHANGELOG.md` and the CLI's source change in most pull requests (66 and 105 of the 238 commits on `main` from 2026-12-01 to 2026-12-09), so watching them would build the site on nearly every merge. The root `package.json`, `pnpm-workspace.yaml` and `tsconfig.base.json` are the install's inputs (the site's `tsconfig.json` extends the last). A change to the site's own dependencies also changes `apps/site/package.json`, so the lockfile isn't watched. Cloudflare's page on build watch paths (updated 2026-05-29) documents only `*`, which "will match zero or more characters", so `apps/site/*` covers the whole folder.
- **Wrangler** is a dev dependency of the site, so `npx wrangler` runs the locked version.

## Connect the repo (the maintainers, once)

1. In the Cloudflare dashboard, go to **Workers & Pages** and select **Create application**.
2. Choose to import an existing Git repository, and select **GitHub**.
3. When GitHub asks, install Cloudflare's GitHub app on `oneneural` with **Only select repositories**, and pick `oneneural/shipfr` alone.
4. Select `oneneural/shipfr`. Name the Worker `shipfr-site` (it must match `name` in `wrangler.jsonc`, or the build fails).
5. Enter the settings in the table above, then select **Save and Deploy**.
6. Check: the first build passes, a pull request that changes the site gets a preview link, and merging it deploys.

`shipfr.dev` is the Worker's custom domain (`wrangler.jsonc`). The redirect from `www.shipfr.dev` is still to be added: a proxied `www` record and a redirect rule in the `shipfr.dev` zone.
