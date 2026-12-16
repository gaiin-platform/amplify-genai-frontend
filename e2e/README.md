# Amplify e2e (Playwright + service checks)

End-to-end checks for a **deployed** Amplify site, run from your laptop against any environment you name (a dev site, a staging site, production), with one report at the end.

- **UI half** (Playwright): drives the real web app as a dedicated, signed-in **test account** and calls the backend through the app's own proxy.
- **Services half** (`services/`, Python + boto3): read-only checks of the deployed backend. Credential-free probes always run; the AWS tiers need credentials you load into your own terminal.

**What it deliberately does not do:** it never runs in CI as shipped (see the last section); it never touches data it did not create (everything it makes starts with a run prefix); it never clicks *Run Task*, *Switch to Classic UI*, *Log out* or an OAuth connect; it never mutates AWS; and **production is read-only unless you say otherwise, loudly** (see "Safety").

Nothing organisation-specific is in this repo. Every URL, account id and name lives in a local file outside it (`~/.amplify-e2e/`).

**What the safety guards are for.** They stop *mistakes*: a wrong environment name, a mis-tagged test, a pasted override, a forgotten `--grep`. They are not a sandbox against someone who writes their own spec or config: a spec outside this folder that uses Playwright's own `test` and its own config can open any site you point it at. Review code you add, the same as any code you run with your test account's session.

## 1. Prerequisites

| Need | Why |
| --- | --- |
| Node **22.18+** (developed and tested on 26) | runs the TypeScript scripts directly |
| `cd e2e && npm install && npx playwright install chromium` | Playwright and its browser |
| Python 3.10+ (tested on 3.14) and `pip install -r services/requirements.txt` | only for the services half |
| macOS for the Keychain (otherwise `E2E_CRED_SOURCE=env`) | see "Credentials" |

Check your setup without any account: `npm run typecheck && npm run test:unit && npm run coverage -- --check` (all work with no config, but `test:unit` launches the Chromium you just downloaded; without it, about a hundred mock tests fail with "Executable doesn't exist").

## 2. Create a dedicated, non-admin test account

Create **one account per environment that only this suite uses**, as a regular (non-admin) user.

- *Why a dedicated account:* the suite creates and deletes assistants, conversations, files, skills and scheduled tasks. Its cleanup is safe because it only removes items whose name starts with its run prefix, but a person's real data should never be in the same account.
- *Why non-admin:* a least-privilege account cannot do admin damage if a test misbehaves. Admin-only checks exist (`tests/admin/`) and run only if you set `"role": "admin"` for that environment.
- *One-time:* sign in as that account once in a browser and accept any agreement the app shows (for example the data disclosure notice). The suite will not accept it for you.
- Use **separate accounts** (and separate credentials) for dev and prod.
- *What the account needs:* nothing beyond a working sign-in. A brand-new account with no chats, assistants, files or API keys is fine. Checks that need something the account does not have **skip with a reason** (for example the API key filters on an account with no keys; the *Documentation* entry and the assistant tabs a deployment does not show are noted in the report and left unchecked). A missing sidebar area or Settings section skips too, unless you list it under `expectedAreas` / `expectedSections` (section 3), which turns the skip into a failure.

## 3. Local config (outside the repo)

```bash
mkdir -p ~/.amplify-e2e && chmod 700 ~/.amplify-e2e
cp config.example.json ~/.amplify-e2e/config.json && chmod 600 ~/.amplify-e2e/config.json
$EDITOR ~/.amplify-e2e/config.json
```

There is **one layout**: everything about a deployment lives under `environments.<name>`. Start from the committed example that is closest to you. All three use placeholders (`<...>`) and `example.org` hosts only; replace every placeholder, and delete any key you do not need. (JSON has no comments, so the keys are explained in the table below.)

| Example | Use it when |
| --- | --- |
| `config.minimal.example.json` | You only want the browser tests against one site and will sign in by hand (`npm run login -- <env> --test-account`). No AWS, no backend checkout. |
| `config.example.json` | One dev and one production site, with the backend (`services`) checks for dev. A good default. |
| `config.multi-environment.example.json` | Several deployments: a dev, a staging and a production whose name is your own (`campus-live` here, which therefore has to say `"kind": "prod"`), each with its own test account and AWS account; also shows `expectedAreas` / `expectedSections`. |

Each entry under `environments` is a name you choose (lowercase letters, digits and `-`; not `local`, which is built in):

| Key | Meaning |
| --- | --- |
| `url` | the site's base URL |
| `kind` | `dev`, `staging`, `prod` or `local`. Drives the safety policy. Required unless the name is `dev`, `staging` or `prod` (no guessing) |
| `expectedUser` | what the app must report for the test account (email, username or name). **Required for `prod`.** The run refuses to continue if the app reports someone else |
| `role` | `user` (default) or `admin` |
| `login.adapter` | `identifier-first-example` (default), your own adapter, or `manual` (no automated sign-in) |
| `expectedAreas`, `expectedSections` | optional. Sidebar areas (e.g. `Library`) and Settings sections (e.g. `Skills`) this deployment **must** show. Without them a missing area makes its tests *skip*; listed here, a missing one makes them *fail* |
| `services` | only for the services half: `allowedAccountIds`, `region`, `stage`, `stackPrefix` (all required), plus optional `apiBase`, `userPoolId`, `appClientId`, `profile` (an AWS SSO profile name), `deployBranch`, `frontend.cluster`, `frontend.targetGroup`, `repos.{backend,frontend,pycommon}` |

`defaultEnvironment` picks one when `E2E_ENV` is not set. With a single environment or a default you never type it; with several and no default the tools refuse to guess. A mistake in the file (a bad URL, a missing `kind`, an unknown `defaultEnvironment`, two environments naming one site with different kinds) stops the command with a message that names the key, never its value.

`E2E_ENV=<name>` selects an environment for any command. `local` is built in (`http://localhost:3000`, for the app you run yourself).

## 4. Credentials and sessions

Everything secret lives **outside the repo**, mode 600/700, and is never printed.

| What | Where | Rotate |
| --- | --- | --- |
| Test account password | macOS Keychain item `amplify-e2e-<environment>-resource` (one per environment) | `./scripts/store-credentials.sh <environment>` again (it replaces the item) |
| Test account session ("resource" is just this suite's word for the automated test account) | `~/.amplify-e2e/<environment>-resource.json` | refreshed automatically; delete it to force a new sign-in |
| Sign-in cool-down marker | `~/.amplify-e2e/<environment>-login-failed.json` (a timestamp) | created (atomically) right before an automated sign-in types the password, removed when that sign-in succeeds; so a failed, crashed or still-running sign-in blocks others. Delete it after fixing the credentials |
| Your own session (manual runs) | `~/.amplify-e2e/<environment>.json`; automation never reads it | `npm run login -- <environment>` |
| Run folders, reports, traces | `~/.amplify-e2e/runs/<runId>/`; manual runs: `~/.amplify-e2e/manual/<environment>/`. Folders are 0700 and files 0600 (the run sets `umask 077`, and `verify` repairs older folders at the end). Only `verify` removes old run folders: it keeps the 10 newest (`services-…` folders count too) plus the current one | delete freely |

**Credential sources** (`E2E_CRED_SOURCE`, default `keychain`):

- `keychain`: **macOS only.** `./scripts/store-credentials.sh <environment>` asks for the username and hands the password prompt to the system, so it never appears in a variable, `ps`, shell history or a file. Add `--strict` to be prompted on every read.
- `env`: any OS. Set `E2E_USERNAME` and `E2E_PASSWORD` in the shell that runs the command (one environment per process). Use your secret manager to set them; do not write them into a file in the repo.
- `op`: 1Password CLI. Set `E2E_OP_USERNAME_REF` and `E2E_OP_PASSWORD_REF` (`op://...`).

`npm run check-credentials` (with `E2E_ENV=<name>` if needed) proves the credentials can be read and prints **only** whether they are present.

### Signing in

Two ways to get the test account a session. Use whichever your identity provider allows.

1. **By hand (works with any identity provider, SSO and MFA included).** `npm run login -- <environment> --test-account` opens a browser. Sign in *as the test account*, wait for the app to load, press Enter. The session is saved and checked against `expectedUser` (a wrong user is not kept). Repeat when it expires. Set `"login": { "adapter": "manual" }` for such an environment so the suite asks you instead of trying to type a password.
2. **Automated (optional).** With stored credentials the suite signs in by itself when the saved session is missing or about to expire, using a **login adapter**: the only part that knows an identity provider's pages. The one shipped, `identifier-first-example`, is **an example for one kind of provider** (username, Next, password, Verify). If yours looks different, write your own (last section). A sign-in types the password **once and never retries**. To keep that true across commands too, the marker file above is taken (exclusively) just before the password is typed and kept for 15 minutes unless the sign-in succeeds. Two commands started at the same moment cannot both type it: one wins, the other stops. A wrong password is tried once per cool-down however many commands you run. A second factor makes automation stop with a clear message.

## 5. Add an environment (end to end)

1. Create the test account there (section 2) and sign in once by hand.
2. Add it to `~/.amplify-e2e/config.json` under `environments`, starting from the closest example in section 3: the name you choose, then `url`, `kind` (`prod` for production; a name other than `dev`, `staging` or `prod` must always say its `kind`), `expectedUser`. Add `services` if you will run the services half. Check it with `E2E_ENV=<name> npm run check-credentials`; the first lines of any run print the environment, host, kind and mode, so a wrong entry shows before anything happens.
3. Store the credentials, or choose the manual path: `./scripts/store-credentials.sh <name>` (macOS), or set `E2E_CRED_SOURCE=env`; or `"login": {"adapter": "manual"}` and `npm run login -- <name> --test-account`.
4. `E2E_ENV=<name> npm run check-credentials`, then `E2E_ENV=<name> npm run test:smoke` (or `npm run verify -- --smoke`). The first lines of output name the environment, host, kind, a masked account and the mode (read-only or read-write).
5. Nothing else changes: no code, no scripts. Session file, Keychain item and run folders are all per environment.

## 6. Running things

```bash
npm run verify                      # everything: services half, gate, UI half, cleanup, report
npm run verify -- --smoke           # about 3 minutes (about 1 minute for the services half), one tiny model call
npm run verify -- --skip-costly     # no model calls at all
```

`verify` flags: `[--ui | --services] [--smoke] [--skip-costly] [--no-gate] [--grep TEXT] [--cap USD]`. `verify` always creates its own run id (an `E2E_RUN_ID` in your shell is ignored); the id is printed first and names the folder under `~/.amplify-e2e/runs/`. Exit codes: 0 passed, 1 something failed (or the gate closed, or a secret was found in an artifact), 2 refused before running, 3 stopped on the spend cap.

| Command | What | Cost / side effects |
| --- | --- | --- |
| `npm run test:smoke` | identity, healthy load, models list, navigation, settings, one tiny chat | one tiny model call (`@costly`); `--grep-invert @costly` skips it |
| `npm run test:areas` | tour of every area and settings section; read-only except two tests that change a setting and put it back (Sidebar Items, Appearance; `@side-effect`, so not on production) | none |
| `npm run test:api` | authenticated read-only backend checks through the app proxy | none |
| `npm run test:depth` | nested features: forms that open and cancel, Edit message, Share dialog, an assistant, a skill, a library file and scheduled tasks of its own | creates and deletes its own data; the chat ones call a model |
| `npm run test:chat` | four tests: Stop mid-stream; Copy and Retry; Edit message; the Share dialog (nothing is sent) | **model calls** (`@costly`) |
| `npm run test:models` | one tiny chat per model the app offers | **model calls, many; `@expensive` for the priciest tier**; `--grep-invert @expensive` skips those |
| `npm run test:settings` | Custom Instructions and Folders: create, verify, delete | none (creates and deletes its own) |
| `npm run test:assistants` | create, edit and delete an assistant | none |
| `npm run test:scheduled` | four tests: the New Task form (saving it empty creates nothing); create and delete a task; an action-set task (edited, activated with a far-future start, deleted); an API Action task. **Never runs one** | none |
| `npm run test:session` | inactivity sign-out in a throwaway browser with a fake clock (`@side-effect`: it runs the app's sign-out flow, so not on production) | none |
| `npm run test:resource` | the whole UI suite as the test account | includes the costly ones |
| `npm run test:local` / `npm test` | manual mode (you signed in yourself) | as above |
| `npm run services` / `services:edge` | backend checks (`python3 services/run.py --tier infra,schedules` / `--only edge.api.chat-billing,infra.stack` select part of them; a selection that matches nothing is refused with exit 2, not reported as a pass): all tiers (needs AWS credentials) / credential-free tiers only | every AWS call is a read (enforced). The edge tier also sends unauthenticated `POST/PUT/PATCH/DELETE` with an empty body to every API route, expecting a 401 (that is how it finds an unprotected route); **on production it sends only GET/HEAD/OPTIONS** unless the named override is set. The drift tier runs `git fetch` in your clones |
| `npm run janitor` | **dry run**: list test data a crashed run left behind | none |

Tags: `@smoke @areas @readonly @chat @models @settings @assistants @skills @library @scheduled @session @api @side-effect @costly @expensive @role-user @admin @regression`. (`@skills` and `@library` run under `test:depth` and `test:resource`.) Select with `--grep` / `--grep-invert`, for example `E2E_PIPELINE=1 npx playwright test --project=chromium --grep @readonly`.

**Spend control:** `verify` computes a spend *ceiling* before the UI half and refuses above `--cap` (default $2); during the run it reads the account's own spend meter every 45 s and stops the run if the measured increase passes the cap. The report shows the measured number and, separately, an upper-bound *estimate*. `E2E_MODELS="Model A,Model B"` narrows the model test to named models.

**Tests skip with a reason, not fail,** when this deployment does not offer a feature: a missing sidebar area (Workflows, Notebook, Scheduled), a missing Settings section (for example Skills), a model not in the picker, or no admin role.

**AWS tiers (services):** load temporary credentials into your terminal, then run. `source scripts/aws-env.sh` (silent prompts; `--from-clipboard` is macOS only and wipes the clipboard; `--clear` removes them). `npm run services` also honours `AWS_PROFILE` (an SSO profile), but **`verify` does not**: it treats AWS credentials as present only if `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` **and** `AWS_SESSION_TOKEN` are all set; otherwise it runs the credential-free tiers only and says so. With a profile, run `npm run services` yourself. `python3 services/preflight.py` checks they belong to an account on the environment's `allowedAccountIds`.

Environment variables you may need: `E2E_ENV`, `E2E_HEADED=1` (watch the automated sign-in and the janitor's browser; it does not affect the tests, use `npx playwright test --headed` for those), `E2E_SESSION_DIR` (move `~/.amplify-e2e`), `E2E_CRED_SOURCE`, `E2E_USERNAME` / `E2E_PASSWORD` / `E2E_OP_USERNAME_REF` / `E2E_OP_PASSWORD_REF`, `E2E_KEYCHAIN_SERVICE`, `E2E_MODELS`, `E2E_ALLOW_PROD_WRITES`. Set by the scripts themselves (you normally leave them alone): `E2E_PIPELINE=1` (automated runs as the test account), `E2E_RUN_ID`, `E2E_TRACE=1` (`verify` only), `E2E_BANNER_PRINTED` (a marker naming the environment and time, so child processes do not repeat the banner; an old or hand-made value is ignored). `E2E_SESSION=<name>` picks another saved session file by plain name, **manual runs only** (automated runs ignore it). `E2E_EFFORT` and `E2E_TRACE_POSTS` are for diagnosing the model and trace tests.

## 7. Safety

- **Run prefix.** Everything a test creates starts with `e2e-<yyyymmdd>-<4 hex>-` and is recorded in `created.jsonl` *before* it is created. Each write test deletes what it made in a `finally` block with its own time budget; a cleanup failure fails the test. Tests compare the account's lists before and after and fail if anything that is not theirs changed, **without naming any item** (so it works on any account).
- **Janitor** (`npm run janitor`, dry run by default; `-- --apply` deletes; `-- --check` exits 1 if anything is left; `-- --run <runId>` one run only). It cleans conversations, custom instructions, assistants, library files, skills, scheduled tasks and action sets, matched only by the exact run prefix, and refuses more than 50 deletions per kind without `--force`. It never touches anything else. Folders live in the browser, not the account, so they need none.
- **Never clicked:** *Run Task* (it spends model money; `guardRuns` aborts any run request), *Switch to Classic UI*, *Log out*, any OAuth connect. Tests that make a scheduled task active first set its start date at least a year away.
- **Production (`kind: prod`) is read-only by default.** Only tests tagged `@readonly` run. `@side-effect`, `@costly`, `@expensive` and **untagged** tests are refused (two layers: the config's filter, which a command-line `--grep` cannot widen because Playwright ANDs them, and an automatic check in the guarded `test` from `fixtures/test.ts`. That check looks at the URL the page will really open, so a `--config` file that points at production gets the production policy even if `E2E_ENV` is unset; a URL that belongs to no configured environment is refused. The check also uses the test's own `baseURL` (so a `test.use({ baseURL })` is judged), and when several configured environments name one site the production one wins. A *site* is the host: scheme, port, upper or lower case, user info and a trailing dot do not make a different one, so `http://host`, `https://host:8443` and `https://host.` are all production if `host` is. A config that gives one site two different kinds is refused at load. Tests fail if the check is removed, if the config's filter is removed, or if any code file reaches Playwright's bare `test` (imports, `export ... from`, `require`, `import()`, in any file, not only specs).) Backend calls made through `callOp` are also limited, on a read-only environment and whatever a test is tagged, to a GET or a POST that both sets `reads: true` and has a route ending in a read verb (`get`, `list`, `search` ... see `READ_VERBS` in `lib/api/requestOp.ts`) **with no write word in it** (`get_and_delete`, `list-and-remove`, `usage-reset` are refused; see `WRITE_WORDS`); anything else is refused before it is sent (the rule follows the same decision as the check above). `janitor --apply` is refused. `verify` on prod only *checks* for leftovers. The only override is **`E2E_ALLOW_PROD_WRITES=<environment name>`**, set for that one command, with the exact name (`1` or `true` do nothing). Every run prints which environment, host, kind and (masked) account it is about to use, and the mode, before anything happens. The `expectedUser` identity check is required on prod and runs per environment.
- **Identity check.** After every sign-in or session reuse the app is asked who it is; a different user stops the run.
- **Secrets.** Credentials live in memory only. Errors and logs are redacted. In automated runs traces are only on for `verify`, which then scrubs and leak-checks every artifact (next section). Manual runs (`npm test`) keep traces and an HTML report on failure under `~/.amplify-e2e/manual/<environment>/`: private and outside the repo, but **not** scrubbed. Screenshots are not read: they show the account's pages.
- **One run at a time per environment (on this computer).** A writing `verify` run takes a lock (`~/.amplify-e2e/<environment>-run.lock`); a second one, or a hand-run `npm run janitor -- --apply`, refuses while it is alive, because the cleanup deletes by run prefix and would delete the other run's data. A lock whose process is gone, or older than 12 hours, is ignored; delete the file if you are sure no run is going. The lock cannot see other computers: two people or CI jobs on the **same test account** must still take turns. `verify` only cleans up the data of its own run at the end (earlier leftovers are cleaned at the start), and reports another run's data without touching it.
- **Secrets go only where they are used.** A child process gets only the secrets it needs (`lib/childEnv.ts`): the Python services never see the test account's password; the Playwright run started by `verify` never gets AWS keys; and `playwright.config.ts` removes AWS keys from its own process before any worker or browser starts, so even `npm run test:*` typed in a terminal that holds AWS keys does not pass them on. A launched browser (Playwright's, the sign-in's, the janitor's, `npm run login`'s) gets neither AWS keys nor the password, and the global setup drops `E2E_PASSWORD` right after the sign-in so the workers never hold it. Only the Python services half uses AWS keys.
- **Services half.** Every AWS call passes a guard (`services/lib/guard.py`) that allows only an **exact list** of about 20 `(service, operation)` pairs the checks use (a name rule such as "Describe*/Get*/List*" would let through reads that return secrets, for example a Lambda function's environment variables or a Cognito client secret). Fields known to carry plaintext secrets inside an allowed response (Lambda `Environment`, ECS container `environment`) are removed before a check sees them, presigned URLs are refused, and a test fails if the code calls an operation that is not on the list. Any account not on the environment's `allowedAccountIds` is refused. Log lines read by `diagnose_logs.py` are data: they are redacted before they are printed. The unauthenticated HTTP probes are described in the table above (production: GET only unless overridden).

### Artifact safety

After every `verify` run `services/tools/artifacts.py` (1) **scrubs** every text file and every file inside every trace zip (whole `Cookie`/`Set-Cookie`/`Authorization` values, bearer tokens, JWTs, AWS key ids, AWS secrets next to their names, `password=` pairs, and the known secret values in plain, URL-encoded, JSON-escaped and base64 form), then (2) **leak-checks** the whole folder, binaries and zips included, for the known secret values *and* for secret *shapes* (JWT, AWS key id, bearer header, session cookie, AWS secret). A hit fails the run, deletes the file, and the report says so. Secrets are passed on stdin, never argv. **Limits:** the known values are not searched for in gzip, UTF-16-BE, HTML-escaped form, or as base64 that starts at an odd byte offset of a larger string. This matters little because the browser that types the password is never traced or recorded, and session cookies appear as plain header values, which are scrubbed.

Self-tests: `E2E_FAULT` takes a comma list: `backend-500` (every backend call fails; the UI tests must go red), `services-critical` (the gate must close), `plant-leak` (a fake secret is planted; the leak check must find, delete and fail).

## 8. Coverage tracking

`coverage/features.json` is the inventory: one row per feature, plus what it claims (feature flags, sidebar view, Settings sections, backend route groups `service:/segment`). A test says what it covers with `annotation: covers('chat.stop@flow')`; depth is `loads`, `reads` or `flow`.

```bash
npm run coverage                    # the table
npm run coverage -- --check         # only the problems; exit 1 if any. Needs no config or account
npm run coverage -- --run <runId>   # add last results from a finished run
npm run coverage -- --md FILE       # also write the table as Markdown
```

The check fails when a flag, section, view or route group is claimed by no feature, a row claims something that no longer exists, a test names an unknown feature or none, or a scan finds nothing. **Add a feature:** add a row (the check says what is unclaimed). **Add a test:** put it in `tests/`, import `test` from `fixtures/test.ts` (a unit test enforces it), tag it (`@readonly` if it changes nothing), and annotate it with `covers(...)`. `verify` builds the table into every report and fails the run if it has problems. After the backend adds routes: `npm run gen:manifest`; `npm run check:manifest` fails when `services/manifest.json` is stale. Both read a **checkout of the backend** (`services.repos.backend` in your local config, or `-- --backend PATH`) and cannot run without one. They read your working tree and say so when it has uncommitted changes to the files they use; add `-- --ref origin/main` (or the deployed branch) to read a git ref instead; `npm run test:services` tests the generator against a tiny stub instead.

## 9. Reading a report

`~/.amplify-e2e/runs/<runId>/report.md` and `report.html`. It names the target environment and mode, then lists **passed**, **failed**, **flaky** (failed, then passed on the one retry), **skipped with the reason**, an explicit **NOT run** list, the services table, trace links for failures, model cost (measured and estimated), the account's state afterwards, and the artifact scrub result. Every UI test declares the backend services it depends on (`annotation: { type: 'svc', description: 'lambda' }`); for a failure the report says "likely caused by" a red dependency, or that they looked healthy. When the infra tier did not run, a backend fault is **not** ruled out. Raw files: `ui.json`, `services.json`, `created.jsonl`, `model-plan.json`, `artifacts/`.

The **drift** tier (needs AWS credentials and your clones under `services.repos`) says what is deployed older than the environment's deploy branch (`services.deployBranch`, default the stage name). Backend drift is an **inference** (no stack records its commit) and is labelled `INFERRED`; the frontend check is exact (running image digest to its sha tag).

## 10. Troubleshooting

| Symptom | Do |
| --- | --- |
| `No saved session` / the run signs in at start | normal on first run; with `manual` adapter: `npm run login -- <env> --test-account` |
| Session expired, automated sign-in fails | `E2E_HEADED=1 npm run login:resource` to watch the sign-in; or sign in by hand (section 4). The sign-in never retries, so fix the credentials, then re-run |
| `Several environments are configured ... none was chosen` | set `E2E_ENV=<name>` or `defaultEnvironment` |
| `Refusing ... production is read-only` | intended. Run read-only tests, or set `E2E_ALLOW_PROD_WRITES=<name>` for that command |
| `Signed in as an unexpected user` | the session or credentials belong to another account; fix `expectedUser` or the credentials |
| `The backend failed N call(s) while the app was loading` (5xx) | the environment is unhealthy; run `npm run services:edge` to see which service |
| Timeouts / network | check the site is reachable and not behind a VPN you are off; re-run one spec with `npx playwright test --headed <file>` (with `E2E_PIPELINE=1 E2E_ENV=<name>` set) to watch it |
| `A test assistant/file/... is still on the account` | leftovers from a crashed run: `npm run janitor` (dry run), then `-- --apply` |
| Keychain prompt every time / `security: command not found` | `--strict` prompts by design; off macOS use `E2E_CRED_SOURCE=env` |
| Disclosure/agreement screen at sign-in | accept it once by hand as the test account (section 2) |
| `automated sign-in is paused for N more minute(s)` | a previous automated sign-in typed the password and failed. Fix the credentials (or sign in by hand), then delete the `<environment>-login-failed.json` file it names |
| A test *failed* with `... is missing, but this environment lists it under "expectedAreas"` | the deployment really lacks that area or section (or it was hidden in Settings > Sidebar Items); fix the deployment, or remove it from `expectedAreas` / `expectedSections` |
| A test shows as *skipped* with a reason about missing content (no API keys, an area or tab not offered) | normal: the deployment or the test account does not have it. To make a missing area or section a failure, list it in `expectedAreas` / `expectedSections` |
| `the top-level key(s) "devUrl", ... are no longer read` | your `config.json` is in the layout from before environments existed. Move each deployment under `environments.<name>` (`devUrl` becomes `environments.dev.url`; the top-level `expectedUser`, `role` and `services` go inside the environment they belong to) and keep `defaultEnvironment` if you rely on a default. Compare with `config.example.json` |
| `Unknown login adapter` | the name in `login.adapter` is not registered in `lib/auth/adapters/index.ts` |

## 11. Adding a login adapter for your identity provider

Only needed for the automated sign-in; the manual path needs none. An adapter (`lib/auth/adapters/types.ts`) has: `name`, `detect(page)` (which identity-provider screen is showing: `idp-username`, `idp-password`, `idp-authenticator-list` or `unknown`), `submitUsername(page, username)`, `submitPassword(page, password)`, optional `chooseAuthenticator(page)`, and `errorSelector`.

1. Copy `lib/auth/adapters/identifierFirst.ts` to `lib/auth/adapters/<yours>.ts`; change the selectors to your provider's pages and set `name`.
2. Register it in `lib/auth/adapters/index.ts` (one import, one line).
3. Set `"login": { "adapter": "<yours>" }` on the environment.
4. Try it with `E2E_HEADED=1 npm run login:resource`. The core owns the state machine and the safety rules (one attempt, no retries, redaction); `lib/auth/login.mock.test.ts` shows an adapter for a differently built provider.

An adapter must never log or return the values it is given, and must not start tracing, video or screenshots. A provider that needs a second factor cannot be automated: use the manual path.

## 12. Checks of the tooling itself

```bash
npm run typecheck
npm run test:unit        # every lib/**/*.test.ts, mock tests included (a few minutes)
npm run test:mock        # only the janitor, UI helpers and login flow against fake pages
npm run test:services    # the services half against stubs, the artifact scrub and leak check, the manifest generator
npm run coverage -- --check
```

`lib/hygiene.test.ts` (part of `test:unit`) reads every text file in this folder (any extension, `package-lock.json` and `services/manifest.json` included; only `node_modules`, `scratch` and report folders are skipped) and fails if one holds a secret shape (AWS key id, JWT, bearer token, private key), a personal path, a real-looking host (also without a scheme under `.edu`, `.gov`, `.ac.xx`, or assembled from pieces), an AWS account id (in an ARN or as a bare 12-digit number), a Cognito pool id or a non-example email; if any code file reaches Playwright's bare `test` in any way; or if a spec opens another site than the guard judged (`test.use({ baseURL })`, an absolute `page.goto`). These are text rules: they cannot see indirect forms (a module name built from pieces, `createRequire`, `fetch` or `page.request.post` with an absolute URL, `page.goto(variable)`), so code review still matters. Keep personal probe scripts outside this folder (a git-ignored `scratch/` is skipped by the test, and it is the first place a company name ends up).

Terms specific to your own organisation (its name, your username, your hostnames) must never be written into the repo: list them as a JSON array in `~/.amplify-e2e/hygiene-terms.json` and the same test checks for them locally.

## Layout

- `config.example.json`, `config.minimal.example.json`, `config.multi-environment.example.json`: the committed config templates (placeholders only; tests keep them valid). Your real config is `~/.amplify-e2e/config.json`, outside the repo.
- `playwright.config.ts`: environment, session and guards, output folders, the read-only filter for prod.
- `lib/config.ts`: environments, sessions, the prod policy. `lib/credentials.ts`, `lib/redact.ts`, `lib/auth/` (session logic, `login.ts` core, `adapters/`).
- `lib/fsModes.ts`: private file modes for everything a run writes. `lib/ui/`: UI helpers. `lib/janitor.ts`, `lib/ledger.ts`, `lib/report/`, `lib/verify/`, `lib/coverage/`, `lib/api/`.
- `fixtures/test.ts`: the `app` fixture and the production guard. `tests/`: `smoke`, `api`, `areas`, `depth`, `models`, `chat`, `settings`, `session`, `admin`, regression specs.
- `scripts/`: `verify.mjs`, `janitor.mjs`, `save-session.mjs`, `login-resource.mjs`, `check-credentials.mjs`, `store-credentials.sh`, `aws-env.sh`, `coverage.mjs`.
- `services/`: `checks/`, `lib/`, `tools/` (`artifacts.py`, `gen_manifest.py`), `manifest.json` (generated from the backend, committed, route paths and stack suffixes only).
- The app's own `package.json`, root `tsconfig.json` and Vitest config ignore this folder.

## What would change for CI

Built for a laptop; do not move it as-is. For CI you would need: the password and session in a secret store (`E2E_CRED_SOURCE=env` already exists); AWS access by OIDC federation with a read-only role instead of pasted credentials, with the account allowlist enforced in the role; the run folder uploaded as a private, short-retention artifact with the scrub and leak check as a required step; a decision on a single shared account (workers is 1 because tests share state, so jobs must be serialised or each get an account); and a runner that can reach your identity provider without an interactive step. None of that is set up here.

## Licence

MIT, the same licence as the rest of the repository (see `LICENSE` at the repository root; `package.json` says `"license": "MIT"`).
