# AGENTS.md — installed by `just-github-actions-n-workflows init`

> **Owned by the toolkit.** This file is generated and overwritten by `init` and `update` from the `docs/AGENTS.template.md` of the [just-github-actions-n-workflows](https://github.com/justAnArthur/just-github-actions-n-workflows) toolkit. To customize agent-facing instructions for this specific repo, create a separate `CONTRIBUTING.md` or repo-level instructions — do NOT hand-edit this file.

## TL;DR

This repo's release machinery is wired by workflows from `justAnArthur/just-github-actions-n-workflows`. As an AI agent you need three things to be useful here:

1. **Use Conventional Commits with a scope** — missing scope = silent no-bump, except for members of a release group (`release.groups` in `.justactions.yml`), which are also found by the files a commit changes.
2. **The scope maps to a package** via `gitCommitScopeRelatedNames` in that package's manifest (`package.json` `properties`, `pom.xml` `<properties>`, `Cargo.toml` `metadata.justactions`, `gradle.properties` `justactions.*`). Read it BEFORE editing.
3. **Tags carry JSON annotations** that control which publish/deploy workflows fire. Inspect with `git tag -l --format='%(contents)' <tag>` if anything looks skipped.
4. **Packages in one release group share one version.** Never bump one member by hand; a change to any member releases all of them together.

## 1. Repo layout after install

- `.github/workflows/*.yml` — workflows owned by the toolkit. Do not hand-edit.
- `.github/workflows/.toolkit-lock.json` — tracks installed `{name, file, ref, installedAt}`. `update` reads this; deleting it forces a full re-install.
- `.github/AGENTS.md` — this file (symlinked to `./AGENTS.md` at repo root).
- `.justactions.yml` — deploy config: targets (`driver` ssh/dokploy, `channel` manual/stable/canary), ssh deploy `upload` / `command` / `env`, Dokploy url, PR previews. read by `deploy-docker-compose.yml`, `deploy.yml`, `deploy-on-release.yml`, `preview.yml`, `preview-cleanup.yml`.

The `# toolkit-ref: <ref>` comment at the top of each workflow YAML is injected by `init`. The `uses: justAnArthur/just-github-actions-n-workflows/...@main` references inside the workflow bodies are rewritten to `@<sha>` at install time.

## 2. Commit format — the part you MUST get right

Conventional Commits. Scope is mandatory.

```
<type>(<scope>[,<scope>,...]): <subject>
```

Type → version bump:

| Type    | Bump  |
|---------|-------|
| `feat`  | minor |
| `fix`   | patch |
| `perf`  | minor |
| `feat(x)!:` or `feat!(x):` (any type) | major |
| `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer | major, for the scope of the line above it |
| `BREAKING-CHANGE(x): …` line | major, for `x` |
| anything else | patch |

Breaking is major on `0.x` too: `0.4.3` → `1.0.0`. A breaking commit still needs a scope.

Multiple scopes (comma-separated) bump multiple packages at once. To suppress a bump entirely, include `[skip bump]` anywhere in the commit message; that commit counts for nothing, also when it is in the middle of a push with other commits.

A prerelease id is the release channel, whatever its name: `1.3.0-next.2` is published with the npm dist-tag `next` and deploys on the `next` channel, never as `latest`.

## 3. Scope → package mapping

The mapping lives in each package's manifest, not in any single file. Example:

```jsonc
// packages/api/package.json
{
  "name": "@myorg/api",
  "properties": {
    "gitCommitScopeRelatedNames": "api,backend"
  }
}
```

In a Rust repo the settings live in `[package.metadata.justactions]` of a crate, or in `[workspace.metadata.justactions]` of the root `Cargo.toml` when the whole workspace shares one version (`[workspace.package] version`, members use `version.workspace = true`):

```toml
# Cargo.toml (workspace root)
[workspace.package]
version = "0.1.0"

[workspace.metadata.justactions]
name = "my-game"
gitCommitScopeRelatedNames = ["core", "client", "server"]
```

Then `feat(client): ...` bumps the whole workspace, tagged `my-game@0.2.0`. Member crates that inherit the workspace version are not modules of their own — use one of the workspace's scopes for them.

Then `feat(api): ...` AND `feat(backend): ...` both bump `@myorg/api`. Match logic is in the toolkit (`findManifestsByScope` in `lib/src/manifests/discovery.ts`), in three tiers, and the first tier with a match wins: the full `name` (`@myorg/api`); the name without its npm scope (`api`), when exactly one package has it; then every manifest listing the scope in `gitCommitScopeRelatedNames`. So a scope that is one package's own name bumps only that package, even if another lists it as an alias, and an alias several manifests share bumps them all. Manifests without a version are skipped before matching.

**Before editing code in this repo:** read every `package.json`, `pom.xml` or `Cargo.toml` under the path you'll touch, plus the root `Cargo.toml` in a Rust workspace. Check its `gitCommitScopeRelatedNames`. Use one of those values as your commit scope.

If you use a scope that isn't in any manifest, your commit is **silently dropped** — no version bump occurs and no error surfaces — unless it changes files of a release-group member (below).

### Release groups and path detection

Packages that must always have one version — one capability in several languages, a Tauri app's `package.json` and `src-tauri/Cargo.toml` — are a group in `.justactions.yml`:

```yaml
release:
  groups:
    claude-code:              # group name
      - spec/claude-code      # capability.json
      - ts/claude-code        # package.json
      - rust/crates/claude-code  # Cargo.toml
      - swift                 # VERSION next to Package.swift
  path_detection: groups      # groups (default) | all | off
```

Members are manifest folders (from the repo root) or manifest names, in any mix of `package.json`, `Cargo.toml`, `pom.xml`, `gradle.properties`, `capability.json` and Swift `VERSION`. What it means for you:

- A commit scoped to **any** member (or to the group's name when that is a manifest's name) bumps **every** member to one version. Each member still gets its own tag `<name>@<version>`.
- With `path_detection: groups` (the default), a commit that changes files under a member's folder bumps the group even without a matching scope. The deepest manifest folder owns a file. The level comes from the commit type (`feat` → minor), or patch when the commit's scope names another package. `all` does this for every package; `off` never.
- After a stable promotion, the prerelease ghcr images of the promoted channel and major are deleted. Images that must survive (e.g. a customer frozen on an old prerelease) are listed as `release.retain: [<image-name>:<tag>]` in `.justactions.yml`, the image name as ghcr names it (`just-agents-controller:1.0.0-rc.48`); a malformed entry fails the run.
- Members that drifted apart are released from the highest version and brought back in step.
- `bump_manifest_names` accepts the group name or any member's name and bumps the whole group.
- A member can be a **git submodule** (e.g. `swift/` → the Swift mirror). The bump commits and tags its `VERSION` in the submodule (plain `0.2.0` tag), pushes the mirror, then pushes the parent's bump commit with the moved gitlink. Never update that gitlink or `swift/VERSION` by hand for a release, and never commit to the mirror's branch directly: a mirror branch with other changes than the bump's version commits stops the next release. If a bump run reports that the parent push failed after the mirror push, the listed mirror tag is left as it is for a person to decide.

To see what a range of commits would release without releasing it (a PR check, "does this need a major?"), run the `actions/plan-release` action with `base` (and `head`): it uses the bump's own commit reading and prints `[{unit, members, level}]`. Never re-implement commit-marker parsing in a script.

### Cascade

When a package is released, packages in this repo that depend on it (npm dependencies, Cargo dependencies with a `version`) and whose range no longer admits the new version are released too, at patch, with the range rewritten (`^0.1.0` → `^0.2.0`). `workspace:*` / `workspace:^` never cascade; they are pinned at publish.

## 4. Tags and deploy targets

When the `bump-version.yml` workflow runs (push to `main`, or via `workflow_dispatch`), it:

1. Parses commits since the last tag, finds the highest-bump-type per scope.
2. Updates `package.json` / `pom.xml` / `Cargo.toml` / `gradle.properties` / `capability.json` / Swift `VERSION` versions (for Cargo, also the matching local entries in `Cargo.lock`), for every member of a released group, and the ranges of cascaded dependents.
3. Commits and pushes the version bump as a `chore[skip bump]: bumping ...` commit.
4. Creates **annotated git tags** in the form `<name>@<version>` (e.g. `@myorg/api@0.2.0`, or `my-game@0.2.0` for an unscoped name) and pushes them all in one `git push --atomic`: the remote gets every tag of the release or none.
5. The tag's annotation message is **JSON**:

   ```json
   {"deployTargets":["npm","docker"]}
   ```

   This JSON controls which publish/deploy workflows fire.
6. **Dispatches the tag workflows** for each new tag. The tag workflows have no `push` trigger (GitHub starts nothing from tags pushed with the default `GITHUB_TOKEN`, and no tag events for a push of more than three tags), so `bump-version.yml` itself starts every workflow in `.github/workflows/` that declares a `workflow_dispatch` `tag` input, via `workflow_dispatch` on the tag ref with `tag=<tag>` (step "Dispatch tag-triggered workflows"; needs `actions: write`, already in the file). No PAT is involved. Contract: any workflow with a `workflow_dispatch` input named `tag` is a tag workflow and declares its target in a top-level `env: { RELEASE_TARGET: npm|docker|vercel|crates|swift-mirror|maven|all }`; it is started only for release tags whose annotation names that target (`all` for every tag; a tag whose annotation can't be read fails the step), and one without a known target fails the step. So a manual redeploy or rollback workflow must name its input differently. A tag workflow that still has `on.push.tags`, or can't be dispatched, fails the step.

`deployTargets` is inferred from each manifest's properties:

| Property                              | Adds target |
|---------------------------------------|-------------|
| `private` not `true`                  | `npm`       |
| `DockerfilePath` (PascalCase) or `dockerfilePath` | `docker` |
| `vercelProjectId`                     | `vercel`    |
| `Cargo.toml` `[package] publish = true` (or `["crates-io"]`) | `crates` |
| Swift `VERSION` next to a `Package.swift` | `swift-mirror` |
| `deployTargets` (explicit, comma-separated; `justactions.deployTargets` in `gradle.properties`) | overrides the above |

A `capability.json` has no target: its tag only marks the capability's version.

## 5. Why a publish or deploy silently skipped

**No run at all for a new tag** → open the `bump-version` run that created it and check the "Dispatch tag-triggered workflows" step. It names every workflow it started and fails if a dispatch was rejected (most often: `actions: write` missing because a reusable-workflow caller didn't grant it). A tag workflow with an `on.push.tags` trigger, or one that takes a `tag` but can't be dispatched (another required input), fails the step; a workflow without a `tag` input is not a tag workflow and is ignored. To recover, run the tag workflow from the Actions tab with the tag as `tag` input.

Each of `publish-npm-on-tag.yml`, `publish-docker-on-tag.yml`, `deploy-vercel-on-tag.yml`, `publish-crates-on-tag.yml`, `publish-swift-mirror-on-tag.yml` runs `resolve-tag-meta` first, then guards the main job or steps with `if:`. It skips when the tag annotation doesn't list its target.

- **A crate was not published** → its `Cargo.toml` needs `publish = true`; check the `publish_crates` output. A crate that depends on a workspace crate with `publish = false` fails.
- **The Swift mirror refused (submodule mode)** → the mirror has no plain tag at the commit the release pins: the bump's mirror push failed, or the tag was moved. The workflow names both commits.
- **The Swift mirror refused** → the mirror's real visibility differs from `SWIFT_MIRROR_VISIBILITY` (default `private`), or `swift/VERSION` doesn't match the tag, or the mirror has commits the split doesn't (create it empty).
- **A publish workflow ran for another kind of tag** → bump-version dispatches a workflow only for tags whose annotation names its `RELEASE_TARGET`, so this is a run started by hand. Such a run skips, successfully, a tag whose annotation doesn't name its target (`... nothing to publish` in the log). A red run on a foreign tag is a bug in the workflow.
- **`NPM_TOKEN` missing** (any registry except `npm.pkg.github.com`) → the publish step fails naming it: set the secret, or point the package's `publishConfig.registry` at `npm.pkg.github.com`.
- **npm asked for a one-time password / a browser login** → `NPM_TOKEN` lacks "Bypass two-factor authentication": create a granular access token with it.
- **crates.io: "A verified email address is required"** → verify the email of the crates.io account that owns `CARGO_REGISTRY_TOKEN`, then re-run `publish-crates-on-tag.yml` for the tag.
- **npm published without provenance** → the repo is private; provenance needs a public source repo. The log says so.

To inspect a tag's annotation:

```sh
git fetch --tags
git tag -l --format='%(contents)' '@myorg/api@0.2.0'
```

- **Empty output or non-JSON** → legacy tag. Re-dispatch the workflow manually to fall back to runtime detection (`check-publishable` for npm, `get-dockerfile-path` for docker).
- **JSON without the target you want** → fix `properties.deployTargets` (or the inferred source property) and trigger a new bump.
- **JSON with the target, but workflow still skipped** → check `resolve-tag-meta.outputs.has_annotation` and the matching `publish_*` output in the workflow run logs.

## 5a. Deploys, release channels and PR previews

- **Images are built in CI, Dokploy only deploys.** `publish-docker-on-tag.yml` (releases) and `preview.yml` (pull requests) push to ghcr.io; Dokploy gets the new tag via the compose env (`DOCKER_<NAME>_IMAGE_TAG`). Don't add a `build:` section to a Dokploy compose or a registry webhook.
- **Which targets a release reaches** is the target's `channel` in `.justactions.yml`: `stable` gets versions without a prerelease, `canary` gets `canary` / `beta` / `alpha` / `rc` versions, `manual` (default) only `deploy.yml` dispatches. `deploy-on-release.yml` does this; it waits for the image on ghcr.io first, so a failed docker publish shows up there as a timeout.
- **A release deployed nothing** → check the tag has the `docker` deploy target, a target has the matching `channel`, and the `Resolve targets on the release channel` step of the `deploy-on-release` run.
- **A deploy waits forever** → the GitHub Environment named like the target has required reviewers; approve it in the run.
- **PR previews** are `pr-<n>` composes in `deploy.previews.dokploy.environment_id`, images tagged `pr-<n>-<sha8>`. A PR with merge conflicts gets no preview. `preview-cleanup.yml` removes it on close. Previews are started by a repo-owned caller workflow, not by `preview.yml` itself.

## 6. Manual dispatch inputs

| Workflow                       | Inputs |
|--------------------------------|--------|
| `bump-version.yml`             | `bump_type` (e.g. `minor:canary`), `bump_to_calculated_stable`, `bump_manifest_names` (comma-separated), `bump_prerelease_channel` |
| `publish-npm-on-tag.yml`       | `tag` (e.g. `@scope/pkg@1.2.3`), `dry_run` |
| `publish-crates-on-tag.yml`    | `tag`, `dry_run` (`cargo publish --dry-run`) |
| `publish-swift-mirror-on-tag.yml` | `tag`, `dry_run`, `mirror_repo`, `mirror_visibility` |
| `publish-maven-central-on-tag.yml` | `tag` — a stub, publishes nothing yet |
| `publish-docker-on-tag.yml`    | `tag` |
| `deploy-vercel-on-tag.yml`     | `tag` |
| `release-on-tag.yml`           | `tag` |
| `deploy-docker-compose.yml`    | `environment`, `module_versions` (JSON), `ssh_target_path`, `compose_file` |
| `deploy.yml`                   | `environment` (a `deploy.targets` key), `module_versions` (JSON) |
| `deploy-on-release.yml`        | `tag` |
| `preview.yml`                  | `pr` (number) |
| `preview-cleanup.yml`          | `pr` (number) |

Re-dispatch is the right tool when a tag annotation is missing or the workflow errored non-deterministically.

## 7. Required secrets (set in repo Settings → Secrets → Actions)

| Secret | Used by |
|--------|---------|
| `NPM_TOKEN` | `publish-npm-on-tag.yml`, for any registry except `npm.pkg.github.com` (which uses `GITHUB_TOKEN`): an npm granular access token with read and write on the packages and "Bypass two-factor authentication" checked (without it CI can't publish). Its install step never sees this secret: there `$NPM_TOKEN` is the job's own token, for a scope at `npm.pkg.github.com` only; optional in `publish-docker-on-tag.yml` (BuildKit secret via `.justactions.yml` `docker.secrets`, never a build arg) |
| `CARGO_REGISTRY_TOKEN` | `publish-crates-on-tag.yml`: crates.io token with publish-new and publish-update; the account needs a verified email |
| `SWIFT_MIRROR_DEPLOY_KEY` or `SWIFT_MIRROR_TOKEN` | `bump-version.yml` when a release group member is a submodule; `publish-swift-mirror-on-tag.yml`, with the repository variables `SWIFT_MIRROR_REPO` (owner/name), `SWIFT_MIRROR_VISIBILITY` (`private` default, or `public`) and optionally `SWIFT_MIRROR_BRANCH` |
| `VERCEL_DEPLOY_HOOK_URL` | `deploy-vercel-on-tag.yml` |
| `SSH_PRIVATE_KEY`, `SERVER_USERNAME`, `DOCKER_USERNAME`, `DOCKER_PASSWORD` | `deploy-docker-compose.yml` (and `deploy.yml` for ssh targets) |
| `DOKPLOY_API_KEY` | `deploy.yml` / `deploy-on-release.yml` for dokploy targets, `preview.yml`, `preview-cleanup.yml` |
| `SSH_PRIVATE_KEY`, `SERVER_USERNAME` | also `preview.yml` (`previews.seed`) and `preview-cleanup.yml` (`previews.cleanup_command`) |

All workflows use the auto-provided `GITHUB_TOKEN` — no PAT required. If you need a PAT with elevated scopes for a specific run, set `GH_TOKEN` in secrets and forward it via `workflow_call`.

## 8. Updating the toolkit

```sh
just-github-actions-n-workflows status    # show installed vs latest
just-github-actions-n-workflows update    # upgrade to latest
just-github-actions-n-workflows update --ref v1.2.3   # pin to version
just-github-actions-n-workflows status --check   # CI: fail if a workflow or a toolkit pin differs from the lock (needs GITHUB_TOKEN in env; a lock at a branch fails: pin with update --ref <tag|sha>)
```

All three commands accept `--cwd <path>` (added in CLI v1.0.2), so you can run the CLI from anywhere — `--cwd` points at this repo:

```sh
npx @justanarthur/just-github-actions-n-workflows-cli@1.0.2 update --cwd /path/to/this-repo --yes
```

If you can't run the CLI for some reason (e.g. CI), re-curl the workflow files manually from the new tag and re-commit. Since CLI v1.0.2, `npx` works from any directory — the lib dep is rewritten at publish time, so no local clone is needed.

## 9. Don't edit the workflows or this file directly

`.github/workflows/*.yml` and `.github/AGENTS.md` are owned by the toolkit. Local edits get blown away on the next `update` or `init --force`. Adding `# local-edit:` or `# toolkit-ref:` comments does not protect them — the next refresh rewrites the whole file.

**If you need a different publish behavior, do NOT edit `publish-npm-on-tag.yml`.** Override at the package level instead:

| need | where to put it |
|------|-----------------|
| publish to a different npm registry (`npm.pkg.github.com`, private registry, etc.) | `publishConfig.registry` in the package's `package.json`. `npm.pkg.github.com` uses `GITHUB_TOKEN`, any other registry the `NPM_TOKEN` secret |
| the package's access (`public` / `restricted`) | `publishConfig.access` (default `public` on npmjs; on another registry the registry's own default) |
| extra pre-publish steps (codegen, asset build) | `publish-npm-on-tag.yml` runs `bun run build` in the package's transitive `workspace:` dependencies that have a `build` script, dependencies first, then in the package itself; a failing build fails the run and names the package. declare a sibling it needs with `workspace:`, commit `bun.lock`, add a `build` script to `package.json`, and don't insert new steps into the workflow |
| bump logic / tag format / which deploy targets fire | `properties` in `package.json` (`gitCommitScopeRelatedNames`, `deployTargets`, `dockerfilePath`, `vercelProjectId`) |
| deploy config (ssh target, compose profiles, Dokploy compose, release channel, previews) | `.justactions.yml` at the repo root |
| extra docker build args / BuildKit secrets / build network / a service container (e.g. a database) for one package's image | `modules.overrides[].docker` in `.justactions.yml` — never edit `build-args`, `secrets` or `services` in `publish-docker-on-tag.yml` / `preview.yml` |
| approval before deploying a target | required reviewers on the GitHub Environment named like the target |

The relevant publish step in `publish-npm-on-tag.yml` is:

```yaml
- name: Publish to npm
  if: steps.go.outputs.publish == 'true'
  working-directory: ${{ steps.pkg.outputs.dir }}
  env:
    NODE_AUTH_TOKEN: ${{ steps.registry.outputs.github == 'true' && github.token || secrets.NPM_TOKEN }}
  run: |
    bun pm pack --destination "$out"        # workspace: and catalog: resolved
    npm publish "$out"/*.tgz --registry "$REGISTRY" --tag "$NPM_TAG" [--access "$ACCESS"] [--provenance]
```

`bun pm pack` builds the tarball, `npm publish` uploads it from the package directory to the package's `publishConfig.registry` (`--provenance` only to npmjs from a public repository; the workflow has `id-token: write`). A version already on the registry is skipped with a log line. The dist-tag is the release tag's channel (`latest` or the prerelease id), never `publishConfig.tag`. bun's version is the root `package.json`'s `packageManager`; without it bun falls back to the latest. **That is the supported override surface.**

**Breaking:** `workflow_call` callers must grant `packages: write`, and the `publish-gh-packages.yml` dual-registry copy is gone; set `publishConfig.registry` instead.

Things you must NOT do, even if they look like the right call:

- Replace the publish step with a `.npmrc` swap + a second publish call to hit a second registry. A package publishes to the one registry in its `publishConfig.registry`; do not patch the workflow or copy it per registry.
- Comment out or remove the `Create GitHub release` step from `publish-npm-on-tag.yml`. That release is bundled by design. If you don't want it, either accept it, or stop using `publish-npm-on-tag.yml` and write your own (then you own the maintenance — updates won't help you).
- Add `# toolkit-ref: <sha>` / `# local-edit:` banner comments to track your changes. These are deleted on next `update`. The lockfile at `.github/workflows/.toolkit-lock.json` already tracks the ref — read it.

If you genuinely need behavior the toolkit doesn't support (e.g. you need to *skip* the bundled release, or run a second publish that the existing dual-workflow pattern can't express), open an issue upstream with a concrete use case. Don't patch locally and ship.

Adjusting the `push.branches` pattern of `bump-version.yml` after install is expected and survives updates — `init` does NOT customize triggers, so the user is responsible for them. The tag workflows have no `push.tags` trigger by design: dispatch is the only way they start, so a tag pushed by hand starts nothing (run the workflow with the tag as input).

For repo-specific agent instructions, write a separate `CONTRIBUTING.md` or root-level `AGENTS.md` outside the toolkit's managed path.

## 10. Common agent mistakes in this repo

- `feat: add endpoint` — missing scope, silent no-bump.
- `feat(API): ...` — uppercase scope; manifests use lowercase by convention.
- Adding a new package without setting `properties.gitCommitScopeRelatedNames` — bumps for it will never fire.
- Adding a crate to a Rust workspace without adding its scope to `[workspace.metadata.justactions] gitCommitScopeRelatedNames` — commits scoped to it bump nothing.
- Editing `version` in `Cargo.toml` or `Cargo.lock` by hand — the bump does both; a hand edit desyncs them and breaks `cargo --locked`.
- Bumping one member of a release group by hand (e.g. only `swift/VERSION`) — the group's members must stay in step; the next release brings them back to the highest version anyway.
- Adding a package to a group's folder without adding it to `release.groups` — it is released on its own, with its own version.
- Removing `[skip bump]` from the toolkit's `chore[skip bump]` commits, or adding it to a real change — the former re-releases, the latter loses the change's bump.
- Pushing a tag like `v1.2.3` by hand instead of letting `bump-version.yml` create `@scope/name@1.2.3` — the release machinery expects `name@version` tags, and a tag pushed by hand starts nothing.
- Running `npm version patch` directly — bypasses the conventional-commit-driven bump and produces a tag without the JSON annotation, which downstream workflows then fall back to legacy detection for.
- Hand-editing `bump-version.yml` to change the bump logic — overwritten by `update`.
- Adding a `workflow_run` on `publish-docker-on-tag` to deploy after the image is built — `deploy-on-release.yml` already waits for the image.
- Adding a `workflow_run` / `gh workflow run` workflow to "publish after bump" — `bump-version.yml` already dispatches the tag workflows, so this publishes twice. Delete such a workaround after updating.
- Copying a tag workflow under another name and removing its `workflow_dispatch` `tag` input — bump-version can then no longer start it.
- Hand-editing `publish-npm-on-tag.yml` to swap `.npmrc` for dual-registry, comment out the release step, or hard-code a registry — overwritten by `update`. Use `publishConfig` / `.justactions.yml` instead (see section 9).
- Adding `# toolkit-ref:` / `# local-edit:` comments to track manual workflow edits — deleted on next `update`. The lockfile already tracks the ref.
