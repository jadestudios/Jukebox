# Contributing

Open pull requests against `staging`. Only `staging` itself can be merged into `main`.

## Releasing

1. On `staging`, raise the `version` of every package that changed, run `npm install` to update the lockfile, and add the changes to [CHANGELOG.md](CHANGELOG.md).
2. Merge `staging` into `main` with a merge commit. Squashing makes the two branches drift apart.
3. GitHub Actions runs the checks again and publishes each version that is not on npm yet.

`node scripts/publish.mjs --dry-run` shows what would be published. If publishing stops halfway, run the job again.
