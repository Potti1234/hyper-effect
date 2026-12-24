# Releasing

Three packages are published to npm, always together and at the same version:

| Package | What it is |
| --- | --- |
| `@hyper-effect/core` | the server: pages, sessions, the browser client, stores |
| `@hyper-effect/island` | Effect UI islands for hyper-effect pages |
| `create-hyper-effect` | `npm create hyper-effect <name>` |

Everything else in the repository (apps, examples, the root) is private and never published.

## How a release happens

1. **Every PR that changes a published package adds a changeset:** `npx changeset`, pick patch/minor, write one line for the changelog. The file goes in `.changeset/` with the PR.
2. **On `main`, the Release workflow** (`.github/workflows/release.yml`) opens or updates a **Version Packages** PR. That PR bumps the three versions, writes the `CHANGELOG.md` files and deletes the consumed changesets.
3. **Merging the Version Packages PR publishes.** The workflow runs `npm run release`:
   - `tools/build/pack.mjs` compiles and stages the packages, pins workspace dependencies, and includes the skill and Effect patch in `create-hyper-effect`. It imports the staged server entries under Node and builds the browser entry with the client bundler.
   - `tools/build/publish.mjs` publishes the staged directories in dependency order with provenance, skips versions already on npm, and puts prereleases on the `alpha` dist-tag;
   - changesets/action then pushes the tags (from the `CHANGESETS_OUTPUT` events `publish.mjs` writes) and creates the GitHub releases.

In the workspace, `package.json` exports keep pointing at `src/*.ts` and the packages stay `"private": true`. That keeps tsx, Vite and Vitest on the source, and makes a stray `npm publish` from a package directory fail.

## Versions and dist-tags

`0.1.0-alpha.0` was published from changesets pre mode on the `alpha` dist-tag (npm also set `latest` to it, as a package's first publish always does). The repository then left pre mode, so releases from `0.1.0` on go to `latest`, and `npm install @hyper-effect/core` and `npm create hyper-effect` get them. The `alpha` dist-tag stays on `0.1.0-alpha.0`.

0.x releases may still change the API (a minor bump). For a prerelease line again: `npx changeset pre enter <tag>` in a PR; `tools/build/publish.mjs` publishes any prerelease version on the dist-tag named in it.

Core and island run on Effect UI, which ships inside `effect` and is marked unstable. Their peer range covers one Effect minor (`~4.2.1`, from the patch release that ships what they need), and each Effect minor needs a hyper-effect release.

Effect UI needs a patch applied by `patch-package` on install. The monorepo and standalone apps from `create-hyper-effect` apply it through their own `postinstall`. Apps assembled directly from the packages need to apply the patch themselves. [The Effect patch](guide.md#the-effect-patch)

## Checks

| Command | What it checks |
| --- | --- |
| `npm run check:pack` | build, stage, import the server entries under Node, bundle the browser entry, and run `npm pack` |
| `npm run check:create` | create a standalone app from the tarballs, verify the Effect patch, typecheck, test, and build CSS |
| `node tools/build/publish.mjs --dry-run` | after `check:pack` on a versioned tree: what `npm publish` would upload |

## Jellyware preview

`npm run check:pack` builds the Jellyware tarball and checks its entry points. Jellyware remains outside the automatic release group until its first npm publication and trusted publisher setup. Its package README describes the temporary Graft peer override required in consuming apps.

## npm setup

Done once, and kept here for reference:

- the `hyper-effect` npm organization owns the three packages;
- GitHub repository Settings → Actions → General → Workflow permissions allows GitHub Actions to create and approve pull requests (the Version Packages PR);
- `0.1.0-alpha.0` was published with a temporary npm token, because npm trusted publishing can only be configured on a package that already exists; the token is revoked and the `NPM_TOKEN` secret deleted;
- each package has a trusted publisher (npmjs.com → the package → Settings → Trusted Publisher): GitHub Actions, user `Potti1234`, repository `hyper-effect`, workflow `release.yml`, no environment; publishing access is "Require two-factor authentication and disallow tokens".

So the Release workflow publishes with OIDC and stores no npm token. A publish that fails with `E404` or `ENEEDAUTH` usually means a trusted publisher setting does not match the workflow.

If the repository moves to the `hyper-effect` GitHub organization, update the trusted publishers, the `repo` in `.changeset/config.json` and the `repository` fields in the three `package.json` files.
