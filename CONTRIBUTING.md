# Contributing

Open pull requests against `staging`. Only `staging` itself can be merged into `main`.

## Releasing

1. On `staging`, raise the `version` of every package that changed, run `npm install` to update the lockfile, and describe the changes in [CHANGELOG.md](CHANGELOG.md) under a heading like `## jukebox 1.2.3`.
2. Merge `staging` into `main` with a merge commit. Squashing makes the two branches drift apart.
3. GitHub Actions runs the checks again and publishes each version that is not on npm yet. It then creates a GitHub release for it, with the changelog section as its notes.

`node scripts/publish.mjs --dry-run` shows what would be published, and `node scripts/release.mjs --dry-run` shows the release notes. If publishing stops halfway, run the job again.
