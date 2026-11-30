# Versioning and Releases

Operators deploy and upgrade their own copy of this sample, so a version
number tells an operator what an upgrade asks of them. Versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Pick the bump by
the most demanding change in the release:

- **Patch (`1.1.x`)**: bug and security fixes. Upgrading is a normal
  redeploy, with no new parameters and no operator action.
- **Minor (`1.x.0`)**: new features; new or changed parameters in
  `parameters.json`, `cdk.json` or `scripts/deploy-pipeline.yaml`; new
  stacks; or anything an operator must do after the deploy, such as
  repointing a Mimir or Saga custom action.
- **Major (`x.0.0`)**: breaking upgrades, such as a removed or renamed
  parameter, a manual migration step, possible loss of data, or dropped
  support for a platform.

**Cadence.** Release once per batch of related work, not after every pull
request. Security fixes are the exception: they ship as a patch release as
soon as they merge.

**Changelog.** Each pull request adds its entry under `## [Unreleased]` in
[CHANGELOG.md](../CHANGELOG.md), as [CONTRIBUTING.md](../CONTRIBUTING.md)
describes. To release, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD`,
add a new empty `## [Unreleased]` above it, and update the compare links at
the bottom of the file.

**Tags.** Tag the release commit on `main` with an annotated tag, then push
the tag:

```bash
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
```

**Release notes.** Title the GitHub release `vX.Y.Z — <theme>` and use these
sections. Leave out any that would be empty, except **Upgrade notes**, which
every release has:

- **What's new**: one or two sentences on what the release does.
- **Fixes**: each bug or security fix, and what an operator would have seen.
- **New**: each new feature or parameter.
- **Upgrade notes**: always say plainly whether an operator needs to do
  anything, even when the answer is "No action needed; redeploy." List any
  new or changed parameter with its default. State **Pipeline template
  changed: yes** or **no**, from a comparison of
  `scripts/deploy-pipeline.yaml` between the previous tag and this one:
  `git diff --quiet vA.B.C vX.Y.Z -- scripts/deploy-pipeline.yaml` exits 0
  when the file is unchanged. Link the upgrade guide,
  [docs/UPGRADING.md](https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/blob/main/docs/UPGRADING.md),
  for the steps, and add only what this release needs on top of them.
- **Follow-ups**: one line of the issue numbers filed for work left out.
- **Full changelog**: the compare link,
  `https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines/compare/vA.B.C...vX.Y.Z`.
