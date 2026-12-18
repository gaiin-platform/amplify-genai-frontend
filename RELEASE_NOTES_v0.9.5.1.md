# Release Notes: v0.9.5.1 - Frontend

**Release Date**: 2026-12-18
**Previous Version**: v0.9.5 (November 9, 2026)
**Branch**: `main`
**Requires**: backend v0.9.5.1 - see [`amplify-genai-backend/RELEASE_NOTES_v0.9.5.1.md`](https://github.com/gaiin-platform/amplify-genai-backend/blob/main/RELEASE_NOTES_v0.9.5.1.md). **Deploy the backend first.**

---

## Summary

v0.9.5.1 is a maintenance release on top of v0.9.5 (New UI). It is mostly bug fixes and quality-of-life improvements, plus a round of security and container hardening. No new feature flag is required to keep your current experience, and no new environment variables or build arguments are needed.

Compared with `v0.9.5` it contains **105 merged pull requests**, **436 commits** and **478 changed files** (+42,232 / -5,460). About 145 of those files (roughly 18,500 added lines) are a new hand-run `e2e/` verification suite that does not ship in the app, so the application change is closer to 333 files (+23,762 / -5,460).

### Highlights at a Glance

- **Streaming performance.** Twelve fixes cut per-token re-rendering while a reply streams (code blocks, LaTeX, sidebar sorting, scroll handling, observers). This addresses browser freezes reported on long chats.
- **New UI chat tools.** Attach saved artifacts and previous chats, turn individual datasources on and off from the attach menu, build **Action Sets** from connector abilities, and pick manual tools when automatic routing is off.
- **Unsent text is kept per chat.** A half-written prompt now survives switching chats and refreshing the page.
- **Ordinary-chat routing is now ON by default** for deployments that never saved the setting (a saved OFF stays OFF). See [Behavior changes](#2-behavior-changes-for-existing-deployments).
- **Organization-neutral defaults.** Documentation and Support Email controls come from admin settings instead of Vanderbilt-specific values.
- **Hardened container image.** The runtime image is now a slim Alpine standalone Next.js server, with a Trivy scan gating every image push. There is no change to local development, container count or ports (still one container on port 3000). See [Container image and CI](#3-container-image-and-ci-changes).
- **Admin quality of life.** Faster admin panel open, Integrations renamed **Connectors**, and a reworked **Supported Models** form (copy from an existing model, per-1M / per-1K price entry, sortable columns).
- **Winter holidays theme** behind a new `holidays` feature flag.

### Terms used in this document

- **New UI / Classic UI**: the redesigned interface introduced in v0.9.5, and the original interface. Both are still available.
- **Action Sets**: saved groups of connector actions that a chat can use.
- **COA account**: a billing account with a chart-of-accounts value on file. "No COA On File" is the general account.

---

# Part 1 - Before you upgrade

## 1. Deploy order and backend pairing

1. **Deploy backend v0.9.5.1 first.** Keep the gap between the backend and frontend deploys short.
2. Rebuild the frontend image and update your ECS service (see section 3 first).

Some frontend changes depend on a backend change. Everything else is safe to deploy before the backend.

| Frontend change | Needs backend | Why |
|---|---|---|
| #382 Billing accounts protected from unsafe saves | #420 | Backend now versions billing account lists and rejects stale writes. |
| #383 Routing on by default, manual tool chips | #421 | Backend decides the routing default. |
| #450 "Allow request access" on layered assistants | #518 | New `availableOnRequest` setting. |
| #400 Action sets with validated manual parameters | #426 | Backend validates parameter bindings. |
| #444 PowerPoint template problems shown to admins | #506 | Backend stores the validation result. |
| #423, #434 Outlook draft-edit, create-folder, shared mailbox draft-edit actions | #449, #450, #468 deployed **and registered** | See the backend notes for the `force_register` step. |
| #426, #430 Faster admin panel open | #451 | Safe against the old backend; deploy the matching backend admin change for the full speedup. |

Backend PR numbers above refer to the backend repository.

## 2. Behavior changes for existing deployments

- **Ordinary-chat automatic routing defaults to ON** when an admin has never saved the setting (Admin > Deployment). A stored OFF stays OFF. When routing is off, the New UI now offers Web search, Artifacts and Code interpreter chips so users can choose tools manually (#383).
- **Documentation URL and Support Email are admin-controlled.** The Documentation link and Support Email buttons only appear when set in admin settings. The Documentation URL must be an absolute `https` URL (or blank to clear). The built-in Helper text no longer mentions Vanderbilt (#381).
- **Billing account saves are stricter.** Saving a stale copy of the billing account list is rejected instead of silently overwriting newer changes (#382).
- **Legacy "Automation Template" prompt templates** now run as normal prompts in both UIs. Previously submitting one in the Classic UI did nothing. The "Automation Template" type can no longer be newly created, but existing ones can be edited and converted (#479).
- **Keyboard shortcuts removed.** The New UI shortcuts (Cmd/Ctrl+, and Cmd+U) and their hints are gone (#369, #411).
- **Account settings cost display.** "This month" cost is shown on COA accounts and hidden on the "No COA On File" account (#527, corrected in #532).

## 3. Container image and CI changes

The runtime image changed shape, but there is **no change to local development, container count or ports**. `npm run dev`, `npm run build` and `npm start` work as before, and it is still one container on port 3000. Only what is inside the production image, and the command that starts it, changed.

Why: the image scan added in this release (Trivy) kept flagging operating system packages and the dependencies bundled with `npm`. The runtime image no longer includes `npm` or the full `node_modules`, which removes most of what could be flagged. `output: "standalone"` was already set in `next.config.js` in v0.9.5, so the build already produced the standalone server; the image now uses it.

If you build and deploy your own image, check these before rolling out:

- Build stage is `node:22-alpine3.24`; the production stage is `alpine:3.24` running the Next.js **standalone** server with `node server.js` (previously `npm start`). The image runs as a non-root user and no longer includes `npm`, `node_modules`, `package.json` or `next.config.js`.
- **Check your ECS task definition** for a command override, a health check that relies on `npm`, or anything else that expects those files in the runtime image.
- `busybox`, `busybox-binsh` and `ssl_client` are pinned to `>= 1.37.0-r35`, and `libssl3` / `libcrypto3` to `>= 3.5.10-r0`, to clear the Trivy gate (#366, #401, #470, #530).
- The image workflow job is renamed **`build-scan-push`** (was `docker`). **Update branch protection** if it requires the old name. The image is built once, scanned with Trivy (CRITICAL always blocks, HIGH blocks only when a fix exists), and pushed only if the scan passes. Pushes are serialized so the newest commit publishes `:latest` last (#451).
- New `.github/dependabot.yml` (weekly npm, docker and GitHub Actions updates, targeting `dev`, majors ignored, grouped) and `.trivyignore` (policy only, no exceptions).

## 4. Feature flags

No flag changes are required. These are new or affected:

| Flag | Effect |
|---|---|
| `holidays` (new) | Turns on the winter holidays theme: snowfall, string lights, a snowflake mark, "Happy Holidays" on the new-chat page, and a snowflake flurry on send. Create the flag in Admin > Feature Flags > Add Feature and set it to `true`. Users can opt out of the theme and the send animation in Settings. |
| `thanksgiving` (new) | Thanksgiving theme with the same style of controls. When several seasonal flags are on, the theme whose month it is wins. |
| `promptOptimizer` (existing) | Now also honored in the New UI template and assistant dialogs (#399). It does not yet appear in the New UI chat composers. |

## 5. Post-deploy checks

After deploying, these are the areas that changed most:

- Stream a long reply and scroll, stop, and switch chats while it streams (performance changes, #386-#397).
- Type an unsent prompt, switch chats, refresh, and confirm it is restored (#424).
- Attach a saved artifact, a previous chat and a datasource from the attach menu (#384, #431).
- Create and use an Action Set from a connector (#400, #452).
- Open Admin and each tab, including Connectors and Supported Models (#404, #426, #430, #536).
- Upload an image attachment and a PDF and watch the Uploading / Processing labels (#524).

---

# Part 2 - What's changed

PR numbers refer to this repository unless noted.

## New UI: chat and composer

- Attach **saved artifacts** and **previous chats** (a whole chat or selected messages) from the attach menu (#384).
- **Datasource on/off list** in the attach menu (#431).
- **Action Sets** with validated manual parameters (#400), now built from **connector abilities** (#452). The menu row is renamed "Action sets" and existing sets keep working. The Action Sets info icon uses the shared tooltip (#517).
- **Manual tool chips** (Web search, Artifacts, Code interpreter) when routing is off (#383).
- **Unsent prompt text is kept per chat** across switching and refresh. An explicit log out clears it (#424).
- The **message edit box** is restyled to match the composer, and "Save a Copy" gains a Cancel button (#425).
- **Prompt optimizer** in the New UI template and assistant dialogs (#399).
- **Outlook actions** are offered in the UI: draft edit, create folder, and shared-mailbox draft edit (#423, #434). Backend registration is required first.
- Open a **new chat with a skill attached** from Settings > Skills (#518). Skills preview renders Markdown, the editor no longer resets metadata, and category dropdowns use the shared select control (#513, #514).
- A **pasted or dropped image** no longer races the upload: file type is detected from content, upload failures are shown, and Enter will not send until the upload finishes (#376).
- Attachment cards show **Uploading** and **Processing** as separate stages (#524).
- **Agent-mode** final answers now include a bounded amount of earlier conversation (the newest 10 text messages, capped in length) so follow-up questions have context (#522).
- **URL assistant pages** now require the Data Disclosure agreement and show the assistant disclaimer. Accepting waits for the save to succeed, and a failed agreement load offers Retry instead of loading forever (#523).
- Backend errors that arrive as HTTP 200 with a JSON body are now shown to the user (#398). Backend 4xx reasons are forwarded through `/api/requestOp` (#373).

## Chat reliability and display

- **Multi-byte characters and emoji** split across network chunks no longer turn into replacement characters in streamed replies (#507).
- The "saved cloud copy has more content" toast no longer appears for stale blank saves (#417).
- The app no longer restores the previous chat after you have already started a new one (#422).
- A chat shows as selected in the sidebar only while it is on screen, and clicking it returns to the chat (#429).
- Modals no longer grab focus again on every parent re-render (#416).
- **Truncate from End** in prompt variables used the wrong option value and is fixed (#375).
- Custom Instructions and response length carry into new conversations, the in-conversation settings panel shows temperature, response length and instructions, and the Custom Instructions dropdown is themed so options are readable in dark mode (#437, #441, #440). The Custom Instructions Back button is an icon pill (#510).

## Streaming performance

Twelve changes by @timothyzhbw-jpg (tracked in #361) reduce the work done for every streamed token:

- Removed a dead transcript scan (#386).
- Code blocks stay mounted while a reply streams (#387).
- LaTeX preprocessing no longer re-runs for every message on every token (#388).
- The sidebar no longer re-sorts conversations on every token (#389).
- One scroll throttle is kept across renders (#390).
- Chat search is debounced and no longer decompresses every chat per keystroke (#391).
- A leaked 100 ms interval in the layered assistant builder is fixed (#392).
- Markdown is no longer mounted twice on load (#393).
- Streamed text is dispatched at most every 50 ms (#394).
- Three transcript observers do less per-token work (#395).
- Reasoning output is merged into one status entry and the status wave animates in CSS (#396).
- The composer no longer re-measures the chat container on every DOM change (#397).

Figures quoted in those PRs come from development builds with short chats. Issue #361 stays open for the remaining items.

## Artifacts

- The completion marker (`~END_A~`) is stripped from streamed chat and artifact text. This is a defensive frontend fix; the root-cause fix is in backend v0.9.5.1 (#516).
- The artifact pane divider is stable (#519), the chat and artifact split stays usable at high zoom and in narrow windows (#520), and the "Writing..." card no longer remounts per token. Spinners slow down instead of freezing under reduced motion (#521).
- The header and composer no longer slide in after leaving artifact fullscreen (#512).
- Plain-HTML artifacts open as a page in the vanilla preview (#340).

## Library, templates, instructions and assistants

- Files-only Library header controls show only on the Files tab (#508).
- New prompt templates open with an empty name and are saved only when you press Save, instead of being pre-saved as "Template N" (#509).
- Importing a shared template or assistant uses a real accent Import button (#511).
- **Imported assistants are saved server-side**, so they appear in other browsers (#442).
- Sharing an assistant with a **System ID** (system API key) works in the New UI, and layered publishing accepts System IDs with an `@` System ID picker (#433, #447).
- Layered assistants gain an **"Allow request access"** toggle (#450).
- Fixed "Failed to create team" when creating a new group for a group assistant (#368).
- Duplicate Actions shortcuts (chevron and rail bolt) were removed from the sidebar (#515).
- The Classic UI plugin selector is restored (#385).

## Scheduled tasks

- Ask before deleting a scheduled task (#453).
- No "No scheduled tasks yet" flash before the list loads (#454).
- The scheduled-task assistant select has an accessible name (#455).

## Admin panel

- **Connectors**: the admin Integrations tab is renamed Connectors and uses shared controls (#404). Connector lists load when the tab opens, and heavy tabs are lazy-loaded (#430).
- **Faster open**: the admin panel shows the fast load immediately and merges the slower look-ups when they arrive (#426).
- **Supported Models**: a searchable "Start from" template when adding a model, a labelled Pricing section with a per-1M / per-1K token toggle (storage is unchanged at per-1K and conversion is exact), multi-line fields for descriptions and system prompts, and sortable columns (#536).
- The "OpenAI Endpoints" tab is shown with a provider-neutral label, "LLM Endpoints" (#436).
- The Create Admin Group dialog no longer opens scrolled to the bottom (#438).
- Feature Data shows the live Data Disclosure agreement and asks for confirmation of uploads (#439).
- **PowerPoint templates**: admins see validation problems, and users are warned when a template could not be applied (#444).
- **Billing accounts** are protected from unsafe saves (#382).

## White labeling and organization neutrality

- Defaults no longer assume Vanderbilt. The Documentation URL is validated in both admin panels and in `/api/requestOp`, and the Support Email and Documentation controls appear only when configured (#381). An earlier environment-variable approach (#352) was reverted (#410), so no `NEXT_PUBLIC_SUPPORT_EMAIL`, `RESOURCES_URL` or `DATA_POLICY_URL` variables ship.
- The unused `NewAssistantTypeSelector` was removed (#372).

## Seasonal themes

- **Thanksgiving theme** with a centered landing layout, live reduced-motion handling and unified seasonal controls (#367, #370). Adds the `lottie-web` 5.13.0 dependency.
- **Winter holidays theme** (`holidays` flag): snowfall, string lights, a symmetric snowflake mark and a snowflake flurry on send (#435, #528, #531).

## Security and dependency updates

| Package or item | Change | PR |
|---|---|---|
| `dompurify` | `^3.2.5` to `^3.5.1` (CVE fix) | #407 |
| `mermaid` | `^10.5.0` to `^10.9.8` | #366 |
| `multer` | removed (unused) | #366 |
| `cross-spawn` override | raised to `^7.1.2` | #401, #475 |
| `vite`, `unzipper` | lock-only security bumps (vite 8.3.7, unzipper 0.12.5) | #475 |
| `minimatch` override under `@typescript-eslint/typescript-estree` | `^9.0.7` | #366 |
| `lottie-web` | 5.13.0 added | #367 |
| Dockerfile | Alpine 3.24 standalone runtime, pinned busybox / ssl_client / openssl floors | #366, #401, #470, #530 |
| GitHub Actions | version bumps (grouped) | #472 |

Dependency majors that need code changes (for example `zod` 4, `katex` 0.18, `i18next` 27, `uuid` 14) are intentionally not part of this release and are tracked separately.

## Docs and tests

- README now points to the organization contributing guide, and frontend CONTRIBUTING and SECURITY guides are current (#409, #412, #413, #414).
- A hand-run **`e2e/`** verification suite (Playwright UI tests plus backend service checks) was added. It runs against a named environment, is not part of CI, and changes no application source (#456).
- Test fixes: a date-dependent API key test now pins the clock (#458), and jsdom `localStorage` setup works on newer Node (#533).
- Legacy Automation Template code that nothing used was removed (#479).

---

## Not included

- Dependabot security PR #477 and others that require major version upgrades (see above).
- Remaining items of the streaming performance tracker #361.

## Stats

- **105 merged pull requests** (including release and branch-sync merges), **436 non-merge commits**, **478 files changed** (+42,232 / -5,460) since v0.9.5.
- Excluding the new `e2e/` suite: 333 files, +23,762 / -5,460.
- Merged between 2026-11-19 and 2026-12-18.

## Contributors

- **Max Moundas** (@maxmoundas) - Majority of fixes and features, admin, security and CI
- **@timothyzhbw-jpg** - Streaming performance (#361), prompt optimizer in the New UI, group assistant team creation, backend error display
- **Jianing Luo** (@jamiel28797-rgb) - Organization-neutral defaults, billing account protection, action sets, attach saved artifacts and chats, routing defaults, Connectors admin
- **Karely Rodriguez** (@karelyrodri) - Admin load performance, layered assistant request access and System ID publishing
- **Harsha Raj Kumar** (@harsharajkumar-273) - Classic UI plugin selector, plain-HTML artifact preview
- **Jagadeesh Reddy Vanga** (@jagadeesh-r1) - Seasonal themes
- **@prestonmhorne** - Organization-neutral cleanup (reverted in favor of #381)

## Deployment instructions

1. **Deploy backend v0.9.5.1 first.** See the [backend release notes](https://github.com/gaiin-platform/amplify-genai-backend/blob/main/RELEASE_NOTES_v0.9.5.1.md).
2. Rebuild the frontend image (with `--no-cache` and any white-label `--build-arg` values), push it to ECR and update the ECS service. Check the [container image changes](#3-container-image-and-ci-changes) first.
3. Optionally create the `holidays` flag in Admin > Feature Flags to show the winter theme.

Coming from v0.9.4 or earlier? Read the [v0.9.5 release notes](./RELEASE_NOTES_NEW_UI.md) first. Coming from v0.8.x or earlier? Read the backend [Migration Guide](https://github.com/gaiin-platform/amplify-genai-backend/blob/main/scripts/MIGRATION_README.md) as well.

See the full [deployment guide](https://github.com/gaiin-platform/.github/blob/main/profile/README.md).

## Links

- [Backend v0.9.5.1 release notes](https://github.com/gaiin-platform/amplify-genai-backend/blob/main/RELEASE_NOTES_v0.9.5.1.md)
- [v0.9.5 (New UI) release notes](./RELEASE_NOTES_NEW_UI.md)
- [Organization profile and deployment guide](https://github.com/gaiin-platform/.github/blob/main/profile/README.md)
