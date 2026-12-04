# Releasing

Releases are tag-driven: pushing a `v*` tag runs `.github/workflows/publish.yml`,
which refuses to publish if the tag does not match `package.json`, runs the whole
suite, and skips `npm publish` when that version is already on npm.

## One-time setup

1. Create an npm **granular access token** (Read and write, this package only,
   *Bypass 2FA* on) at <https://www.npmjs.com/settings/~your-name/tokens>.
2. In the GitHub repo: **Settings → Secrets and variables → Actions → New
   repository secret**, name `NPM_TOKEN`, paste the token.
3. Without the secret the workflow still runs the tests and then fails at publish;
   publishing by hand stays possible (`npm publish` with an interactive 2FA code).

## Cutting a release

```bash
# 1. bump the version (patch / minor / major)
npm version patch --no-git-tag-version

# 2. move the changelog: rename "Unreleased" to the new version and date it,
#    add a fresh "Unreleased" heading on top

# 3. prove it locally
node test/runner.js

# 4. commit and push
git add -A
git commit -m "release: 0.6.1"
git push origin main

# 5. tag and let CI publish
git tag v0.6.1
git push origin v0.6.1
```

After the run is green, `npm view dsh-self-study version` should report the new
version within a few minutes. The DSH plugin market reads npm versions, so
existing installs see the update from the plugin's update check.

## Version rules

- Patch: copy fixes, wording, tests, docs.
- Minor: new tool actions, new endpoints, new settings — anything a user can
  notice; keep old data readable.
- Major: changing the shape of `units.json` / `materials.json` in a way old
  files cannot be read. Ship a migration in the same release.

## Never

- Never re-tag a published version to different code (0.6.0 had to, once, for a
  test-only fix; do not make it a habit).
- Never publish from a dirty working tree.
- Never edit `CHANGELOG.md` after tagging without a new version.

## 中文速记

改版本 → 改 CHANGELOG → 本地跑 `node test/runner.js` → 提交推送 → `git tag vX.Y.Z`
→ 推 tag。CI 自动测试并发布。首次需要在仓库里配 `NPM_TOKEN` secret。
