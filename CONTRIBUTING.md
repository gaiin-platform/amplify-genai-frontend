# Contributing to Amplify GenAI Frontend

Thanks for helping improve Amplify! This is the contributing guide for **`amplify-genai-frontend`** (the Next.js / React / TypeScript web UI). The general guidance for all Amplify repositories lives in the [organization contributing guide](https://github.com/gaiin-platform/.github/blob/main/CONTRIBUTING.md); this file is the frontend version.

Please also read our [Code of Conduct](https://github.com/gaiin-platform/.github/blob/main/CODE_OF_CONDUCT.md).

## Where things go

| I want to... | Go to |
|---|---|
| Ask a question, or discuss an idea or feature | [Org Discussions](https://github.com/orgs/gaiin-platform/discussions) (Q&A, Ideas, Show and tell). Start with [where to post what](https://github.com/orgs/gaiin-platform/discussions/41). |
| Report a UI bug or request a specific change to the web UI | [Issues in this repository](https://github.com/gaiin-platform/amplify-genai-frontend/issues/new) |
| Report an API, model, or integration problem | [Issues in `amplify-genai-backend`](https://github.com/gaiin-platform/amplify-genai-backend/issues/new) |
| Report an infrastructure or deployment problem | [Issues in `amplify-genai-iac`](https://github.com/gaiin-platform/amplify-genai-iac/issues/new) |
| Report a security vulnerability | **Not** a public issue or PR. See [SECURITY.md](SECURITY.md). |

Rule of thumb: **questions and ideas go to Discussions (org); bugs and concrete work items go to Issues (the repo the problem lives in).** Discussions are turned off on this repository.

## Before you start

1. **Search first.** Check open and closed issues, open pull requests, and Discussions for the same problem or idea.
2. **Open or comment on an issue for anything non-trivial** (new features, behavior changes, refactors, anything touching more than a few files). Agree on the approach before you invest time. Small fixes, typos, and docs improvements can go straight to a pull request.
3. **Say you're working on it.** Comment on the issue so two people don't do the same work.
4. **If the change also needs a backend change,** open an issue or PR in `amplify-genai-backend`, link the two, and say which must be deployed first. The backend and frontend are deployed together.

## Setting up

- **External contributors:** fork this repository, then clone your fork.
- **Maintainers and team members:** branch directly in this repository.

See the [README](README.md) for how to configure and run the app locally.

Create your branch from `dev`, not `main`:

```
git fetch origin
git checkout -b fix/123-short-description origin/dev
```

Branch names use a short type prefix, ideally with the issue number: `fix/`, `feature/`, `chore/`, `docs/` (for example `fix/371-requestop-error-passthrough`).

## Making your change

- **Keep it small and focused.** One logical change per pull request. Don't mix a bug fix with unrelated cleanup, renames, or reformatting; split those into separate PRs.
- **Follow the surrounding code.** Match existing patterns, naming, and structure. Don't reformat files you aren't changing.
- **Add or update tests** for behavior you change or add, and update documentation when behavior or configuration changes.
- **No secrets or private data, ever.** Never commit API keys, tokens, passwords, `.env*` files, or real user data. This includes screenshots, test fixtures, and logs. If you accidentally commit a secret, tell a maintainer right away; rotating the secret is required, deleting the commit is not enough.
- **Keep the code organization-agnostic.** Don't hard-code a specific university, company, domain, email address, or internal URL. Use configuration instead (see [docs/WHITE_LABEL.md](docs/WHITE_LABEL.md) for branding options).
- **Mind dependencies.** Only add one when it's really needed, prefer well-maintained packages, and keep `package-lock.json` in sync. Dependency scans run on pull requests.
- **Call out breaking changes** (API request/response shapes, stored data, required environment variables) in the PR, with migration steps.

### Checks to run before you open the PR

```
npm ci
npm run lint
npx vitest run     # or `npm test` for watch mode
npm run build
npm run format     # Prettier (also sorts imports and Tailwind classes)
```

Keep test files next to the code or in a `__tests__` folder. Don't put tests under `pages/`, because Next.js treats files there as routes. If you can't run something (for example it needs a deployed backend), say so in the PR instead of skipping it silently.

## Commits

- Write a short summary line in the imperative mood that says what the commit does, for example `Fix pasted image upload race`. Aim for 72 characters or fewer.
- Use the body to explain **why**, not just what, when it isn't obvious.
- You don't need a specific commit-message format and you don't need to squash; maintainers merge PRs with a merge commit.
- Keep your branch up to date with `dev` (merge or rebase) and resolve conflicts before asking for review.

## Opening the pull request

1. **Target `dev`.** `main` holds released code, and only maintainers merge `dev` into `main` for a release.
2. **Title:** a clear, specific, imperative summary. Not `Update file` or `Fixes`.
3. **Fill in the pull request template.** Link the issue with `Fixes #123` (or `Refs #123`), describe what changed and why, and say how you tested it.
4. **UI changes:** include before/after screenshots or a short recording (with no real user data).
5. **Mark it as a Draft** if it isn't ready for review yet, and mark it Ready when it is.
6. **Make sure CI passes.**
7. **Keep it reviewable.** If a PR grows large, split it up. Include only files that belong to the change (no editor settings, build output, or `.DS_Store`).

## Review and merging

- A maintainer review and at least **one approval** are required before merging into `dev`.
- Respond to review comments by pushing follow-up commits to the same branch, and reply to each comment (or resolve it) when addressed. Please avoid force-pushing after review has started, so reviewers can see what changed.
- Reviews are done by maintainers as time allows. If you haven't heard back in about a week, a polite comment on the PR is welcome.
- Maintainers merge approved PRs. After merge, the linked issue is closed (by `Fixes #123` or by a maintainer).
- Not every contribution will be accepted. A PR may be declined if it doesn't fit the project's direction, and that is not a judgment on you. Discussing the change in an issue first avoids wasted effort.

## You are responsible for what you submit

Whether you wrote it by hand or used tools (including AI coding assistants), you are responsible for the pull request: you should understand every change, have tested it, and be able to explain it during review. Don't submit code you don't have the right to contribute.

## License

By contributing, you agree that your contributions will be licensed under this repository's [MIT license](license). There is no separate CLA to sign.

## Thank you

Documentation fixes, bug reports with clear reproduction steps, tests, and reviews are all valuable contributions. We appreciate your time.
