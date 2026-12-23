# Change Log

All notable changes to this project will be documented in this file.

# Chat-Widget

## [Unreleased]

### Changed
- Chat Widget prereleases on npm `next` now use `2.0.3` as the base so they sort above stable `2.0.2`.

### Fixed
- [Bug] A reload now restores the replacement chat even if another tab saves several edits to the previous chat during replacement. (AB#6872689)
- [Bug] A pending restore no longer recreates a removed chat. Error cleanup clears a reconnect after a token update and preserves a different chat with the same reconnect ID. (AB#6872689)
- [Bug] A reload waits for the first cache write. The widget honors removal by older versions and preserves new chats during expiry cleanup and reconnect ID changes. If the chat IDs differ, the widget stops the old connection even when both chats share a reconnect ID. (AB#6872689)
- [Bug] A new chat can replace malformed JSON in a supplied store and resume after reload. If the store fails to return the current chat, the widget defers startup instead of starting a duplicate chat. (AB#6872689)
- [Bug] The widget keeps context and minimize changes when another tab adds a reconnect token. Malformed cache JSON no longer blocks the next valid save. (AB#6872689)
- [Bug] The widget retries a failed initial cache read before it publishes a closed chat. Delayed writes no longer restore a discarded chat after a reset or replacement. (AB#6872689)
- [Bug] A token update during reconnect no longer hides a newer chat on reload. After a busy cache read stops a restore, later edits no longer discard the saved chat. (AB#6872689)
- [Bug] If another writer removes or closes a saved chat during startup, the widget stops the restore and releases the connection. (AB#6872689)
- [Bug] If another tab saves a different chat during restore, the widget stops the old restore and releases its connection. This also applies to reconnect-only chats, new chats after sign-out, and the final context lookup. The next reload can restore the replacement from shared local storage or a coordinated custom store. (AB#6872689)
- [Bug] When browser storage is blocked, the widget sends the actual loading state through the parent relay on broadcast delivery instead of saving an old chat as active during lookup. (AB#6872689)
- [Bug] When the host ends the SDK session, a late chat restore no longer replaces the post-chat survey. (AB#6872689)
- [Bug] The widget can refresh a legacy chat when storage quota blocks new keys. A delayed retry no longer replaces a newer legacy entry with the same expiry. (AB#6872689)
- [Bug] The widget saves the chat context after a reconnect ID refresh on legacy React roots. A delayed retry respects newer session storage updates and removals, including native `setItem`, `removeItem` and `clear` calls. (AB#6872689)
- [Bug] If an initial cache write fails, the widget keeps a newer update from another tab and does not retry a removed chat. (AB#6872689)
- [Bug] An expired legacy entry no longer hides a saved replacement chat. If the cache changes during chat selection, the widget stops the start attempt instead of opening a second chat. After sign-out, the widget can save the replacement in the existing cache key when quota blocks new keys. (AB#6872689)
- [Bug] A reload waits for a stable chat cache before it publishes widget state. Sign-out clears the previous chat even if storage quota blocks a new cache key. (AB#6872689)
- [Bug] After a local close or SDK end on a legacy React root, a delayed token or reconnect ID cannot reopen a persistent chat or replace a newer one. (AB#6872689)
- [Bug] A canceled reconnect lookup no longer clears the replacement chat's authentication token. (AB#6872689)
- [Bug] A reload during restore retries the saved chat with the latest custom context, authentication, disconnect and header state, including after pre-chat or outside operating hours. After sign-out, error cleanup discards both the previous chat and its canceled replacement. On legacy React roots, a delayed reconnect cannot reopen a chat or replace a newer chat after an error or a close in either tab. A late reconnect failure cannot reopen a canceled restore. If another tab closes the chat during lookup, the customer can start a new chat immediately. If the close occurs during SDK startup, the widget releases the late SDK connection without reopening the widget. A concurrent restore update, a startup error or cleanup of a closed or invalid chat preserves a different chat saved by another tab. A closed or wrap-up result clears the reconnect ID and chat token. The widget checks the supplied store for a reset or replacement before it writes. The browser cache retries reads across concurrent checkpoint changes. A late checkpoint or legacy cache upgrade cannot restore a removed chat. Concurrent upgrades preserve the replacement chat even if another tab upgrades the old chat first. Expiry cleanup preserves a refresh that starts before or after expiry without extending its deadline. Explicit removal cancels the refresh even during the initial cache read. If a cleanup checkpoint fails, the retry preserves the newer chat and its original expiration time. (AB#6872689)
- [Bug] The sign-in card no longer appears for a customer whose SSO succeeded when the host's result is ready late in the wait. `fetchBotAuthConfig` polls the host with the existing untagged `BotAuthConfigRequest` every `fetchBotAuthConfigRetryInterval`, and the first `true` or `false` reply ends the wait at once (`undefined`, `null` and other values are ignored; later replies can't change the result). With default timing, it sends one final request when the last interval ends and waits up to 100 ms for that reply, so a result the host stored during the last interval is still read. The default wait is about 3 seconds, or about 6 seconds when the host reports a registered `setBotAuthTokenProvider` callback (`functionIsSet: true`), to cover SSO token exchanges measured at 2.6-4.9 seconds; slower exchanges still end in `fallbackShowSignInCard`. If the flag first arrives in the reply to the 3-second final request and there's no decision yet, the widget keeps polling every second until the final request at about 6 seconds; the wait doesn't restart. A callback registered after the card arrived doesn't receive that card, so in that case the longer wait only delays the fallback. If `fetchBotAuthConfigRetries` or `fetchBotAuthConfigRetryInterval` is set, the wait is at most retries × interval, with no extension or final request. Without a registered callback, a sign-in card now waits about 3 seconds before it shows, about 1 second longer than the previous wait of about 2 seconds, which was an off-by-one bug. The host's reply isn't tied to a card: hosts that send `functionIsSet` clear their stored result when a new card arrives, but a late answer for the previous card can still answer it, older hosts can answer with a result stored for a previous card, and another tab with the same widget can reply. The widget uses one `BotAuthConfigResponse` subscription per card and always unsubscribes and clears its timer when the wait ends. Telemetry records the attempts, the elapsed wait, whether the widget actually polled past the 3-second base (`extendedWait`), and the response value. (AB#6698574)

## [2.0.2] - 2026-12-16

### Added
- [Docs] Document `webChatContainerProps.botAuthConfig.fallbackShowSignInCard` in the README and the `IBotAuthConfig` table: what the widget does with a bot sign-in card when the host's `setBotAuthTokenProvider` callback doesn't answer in time, and how to troubleshoot an unexpected sign-in card. (AB#6761551)

### Changed
- Pin `@microsoft/omnichannel-chat-components` to `1.2.1` to include the `decodeComponentString` fix.
- Main prereleases use `next` for both packages. Stable tags retain `latest`, and Chat Widget hotfix branches retain `hotfix`.
- Updated `@microsoft/omnichannel-chat-sdk` to the published `2.0.2-main.355218f` in the widget and automation tests. When SDK token recovery is enabled, rejected ACS polling and realtime notification requests share bounded credential renewal and replay. The widget consumes renewal notifications to keep the same active chat's token and existing saved context current for reload. This also retains the ended chat's session key for transcript and email calls after `endChat`, restores the session key for authenticated persistent chat after reload, and handles a failed voice/video call-ended request. (AB#6773561, AB#6807827)
- Remove the unused direct `sanitize-html` dependency, previously pinned at `2.17.7` (GHSA-x3q4-9hxx-gx8m, GHSA-374f-7chj-9948, GHSA-cv27-6wvh-8x7j). No widget code imports it, and `botframework-webchat` uses its own pinned `sanitize-html@2.14.0`. Apps that import `sanitize-html` must declare it themselves instead of relying on this package to install it.
- Add cross-repository local development guidance for GitHub Copilot (`.github/instructions/lcw-local-dev.instructions.md`).
- Add a `docs-pr` workflow that reports the required `build` check for PRs that change none of `chat-widget/`, `chat-components/`, `.github/workflows/`, or `.nvmrc`, so documentation-only PRs no longer wait on a check that never runs.

### Fixed
- [Bug] Closing an active persistent chat in v2 now minimizes the widget without ending the conversation (previously Close ended it when no post-chat survey was configured) or tearing down the adapter. Ordinary embedded hosts receive the minimize signal (`lcw:onMinimize`) rather than terminal-close signals (`lcw:onClose`/`lcw:closeChat`), and other tabs stay open. Hosts with `hideStartChatButton` also receive `CloseChat` (in the LCW v2 script, this raises `lcw:closeChat`) in addition to `lcw:onMinimize`, so they can close a popout window; the conversation stays open. Close-button telemetry retains the Close action with `PersistentCloseMinimized: true` and `ConversationEnded: false` on completion, without a conversation-end stage; only the minimize control logs a Minimize action. Use current lifecycle state, ignore v3-only customer-End settings, discard stale live-chat confirmations, and preserve existing terminal cleanup and programmatic End behavior. (Related: AB#6841396)
- [Bug] Remove telemetry listeners and loggers when their widget unmounts, preventing repeated failure records after remounts. Telemetry posted just before or during unmount (including child cleanup events) is delivered on a best-effort basis before the last widget's loggers are released; events still in the retry queue, or not delivered within the 5-second fallback, can be dropped. (AB#6849312, AB#6857338)
- [Bug 6667146] Emit recovery-eligibility decision fields as explicit scalar Aria properties while retaining the legacy `CustomProperties` payload, so production queries can distinguish cached `Loading`, missing-context, reconnect, and active-context decisions.
- [Bug] When the SDK supports `onChatTokenRenewed`, refresh the active widget's existing live-chat context and cached chat token through its existing reducer and state publisher, including renewals received while restoring that same saved session. Persistent chat also refreshes its cached token without creating a live-chat context or changing its reconnect path. Ignore snapshots from ended/replaced sessions and older overlapping renewals; unsubscribe on widget teardown or facade replacement. Older SDKs remain supported without notifications. Cache format, widget scope, reconnect IDs and expiry policy are unchanged. (AB#6773561)
- [Bug] Overlapping start chat calls for the same widget (chat button, `BroadcastEvent.StartChat`, proactive chat, pre-chat submit, reconnect) no longer create two conversations. `prepareStartChat` and `initStartChat` now use per-widget locks and drop concurrent calls, the chat button ignores clicks while a start is in progress, and `chatSDKStateCleanUp` disconnects and clears the previous `conversation`. Dropped calls are logged as `ConcurrentStartChatRejected`. (AB#6114594)
- [Bug] Chat button clicks are no longer dropped for several seconds after a chat starts. Post-start telemetry (`updateTelemetryData`, which waits on `getConversationDetails`) now runs in the background, so the start chat locks are released once the chat is Active; failures are logged as `UpdateTelemetryDataFailed` instead of ending the chat, results from an earlier chat no longer overwrite the next chat's telemetry data, a chat that ended before its lookup returned still gets its conversation data, and chat reconnect uses the `initStartChat` result instead of the not-yet-rendered conversation state so it does not start a second chat. (AB#6793648)
- [Bug] Start-chat custom context is no longer held in module-scoped state. `setCustomContextParams` now returns the resolved params instead of mutating a shared `optionalParams` variable, and the widget cache id it resolves against is computed locally. Previously two widgets on the same page starting at the same time could overwrite each other between the `await` and the read, so one widget could start its conversation with another widget's `customContext`. (AB#6114594)
- [A11Y] Make the suggested actions carousel Previous/Next focus indicator visible by default (solid 2px ring) and close its CSS rule.
- [A11Y] Announce sent files to screen readers as "File <name> sent" from a live region inside the chat dialog; the previous regions sat outside the aria-modal dialog and were not read. Adds `MIDDLEWARE_BANNER_FILES_SENT` and changes the `MIDDLEWARE_BANNER_FILE_SENT` default to "File {2} sent". (AB#5905569)
- [A11Y] Remove the Adaptive Card action button `title` when it repeats the button name, so screen readers read labels such as Submit once. (AB#5929337)
- [A11Y] Announce the text of incoming Adaptive Cards that have no `speak` property. Screen readers previously announced only "A card". (AB#6685673)

### Security
- Update transitive dependencies in the repository lockfiles and `resolutions` that Dependabot flags (consumers of the published package keep their own resolution; for example `botframework-webchat` still pins `katex` 0.16.21): `follow-redirects` 1.16.3, `source-map-js` 1.3.0 (chat-widget and chat-components) and `katex` 0.18.2 (runtime), and `fast-uri`, `proxy-addr`, `qs`, `shell-quote`, `cross-spawn` 7.1.2, `terser` 5.51.4, `postcss-selector-parser` and the OpenTelemetry `instrumentation-http`/`-mysql`/`-pg` packages (dev only). No source change.
- Run widget PR code with read-only permissions; changelog feedback uses trusted API-only reporting without checking out PR code.
- Build and pack both packages in read-only jobs without persisted checkout credentials. Separate checkout-free jobs publish tarballs with lifecycle scripts disabled.
- Pin workflow actions to commit SHAs and add a seven-day Dependabot cooldown for GitHub Actions.
- Pin the issue-to-ADO sync action to the `v2.5` commit SHA instead of the mutable `master` branch ref (upstream renamed it to `main`).
- Retain reviewed audit-only finding GHSA-238p-pmpm-9mq7 (low) for the required WebChat hotfix's pinned `katex@0.16.21`.
- Retain reviewed audit-only finding GHSA-c6wh-w8c3-cv3g (medium; fixed only in `glob@14.0.6`) for `glob@7.2.3`, reached only through `rimraf@3` in the Node-only `async-disk-cache` of the required WebChat hotfix's nested `microsoft-cognitiveservices-speech-sdk@1.17.0`.
- Pin `dompurify` to `3.5.0` (GHSA-hrxw-jjj6-2g2j, GHSA-qm7q-q8h9-jg8q, GHSA-cg2g-xh64-v4q7, GHSA-mrv2-3pqr-j5jr, GHSA-c6gr-qvv4-5v3f). Retain reviewed audit-only findings for the required WebChat hotfix's nested `sanitize-html@2.14.0` (GHSA-x3q4-9hxx-gx8m, GHSA-cv27-6wvh-8x7j) and `markdown-it@13.0.2` (GHSA-r7fv-28h4-cvq7, GHSA-vfgh-jcmw-g37q).
- Raise direct `markdown-it` to `^14.3.3` (GHSA-gfr2-rv44-r23c, GHSA-vfgh-jcmw-g37q, GHSA-r7fv-28h4-cvq7, GHSA-253c-mchw-3w2r).
- Raise the `nanoid` resolution from `3.3.18` to `^3.3.20` so it satisfies `postcss@8.5.30`'s range while keeping the CVE-2026-67213 / CVE-2026-67214 fix.
- Retain reviewed audit-only finding GHSA-gcqx-w48m-w2h4 (low, no patched release) for `deepmerge@4.3.1`, reached only through the required WebChat hotfix's nested `sanitize-html@2.14.0`.
- Retain reviewed audit-only finding GHSA-g3hv-75wg-m249 (medium) for `minimatch@3.1.5`, reached only through the required WebChat hotfix's Speech SDK (`microsoft-cognitiveservices-speech-sdk@1.17.0` → `rimraf@3` → `glob@7`). The fix is only in `minimatch` 11.0.1, which `glob@7` cannot use.

## [2.0.1] - 2026-10-05

### Fixed
- [A11Y] Keep Web Chat live regions inside the chat dialog so screen readers can announce incoming messages without moving focus.

### Security
- Pin `dompurify` to `3.4.16` (GHSA-55q2-fjhq-7xh7, GHSA-p98j-92pf-mc4p); keep strict-allowlist monitor telemetry reporting attributes of removed elements, which 3.4.16 no longer passes to attribute hooks.
- Pin `postcss` to `8.5.19` (CVE-2026-69153) and resolve nested `nanoid@3.3.18` (CVE-2026-67213 / CVE-2026-67214).
- Pin direct `sanitize-html` to `2.17.7`; retain reviewed audit-only findings for the required WebChat hotfix's nested `sanitize-html@2.14.0`.
- Retain reviewed audit-only finding GHSA-253c-mchw-3w2r for the required WebChat hotfix's nested `markdown-it@13.0.2`.

### Changed
- Bumped `@microsoft/omnichannel-chat-sdk` to `2.0.1` in Chat Widget and automation tests.
- Removed leftover Chat Widget tag and manual release workflows. Official `w-v*` tags now start only `npm-release.yml`.
- Stopped Storybook deploy from running on `w-v*` tags. Pushes to `main` still deploy Storybook.
- Consolidated the Chat Widget 2.0.0 notes into one Breaking, Changed, Added, Tests, Fixed, and Security section and removed mid-auth entries.

### Added
- Added a known-issue document for duplicate conversations with Chat SDK versions earlier than `1.11.6`, with the affected Chat Widget versions and upgrade steps.
- [Bug 6667146] Added privacy-safe recovery-eligibility decision telemetry without changing cached-chat recovery behavior.

## [2.0.0] - 2026-08-18

### Breaking

- Raised the supported consumer build runtime to Node.js `>=22.12.0`, matching chat SDK 2.0.0.
- Exported Web Chat middleware factories now use a structural `WebChatStoreMiddleware` type whose `action` is `unknown`. Runtime dispatch is unchanged. TypeScript callers must narrow with `isWebChatAction` instead of assuming `IWebChatAction`.

### Changed

- Bumped `@microsoft/omnichannel-chat-widget` from 1.8.4 to 2.0.0.
- Bumped `@microsoft/omnichannel-chat-components` to `1.2.0`.
- Bumped `@microsoft/omnichannel-chat-sdk` to `2.0.0`, which uses `@microsoft/ocsdk@0.6.0` and `@microsoft/omnichannel-amsclient@0.2.0`.
- Retained required product hotfix `botframework-webchat@4.18.1-hotfix.20260308.b15b405`.
- Added a PR check that rejects changes to the required Bot Framework Web Chat hotfix version.
- Migrated package, sample, UMD, and Storybook builds to Webpack 5 and standardized development and CI on Node.js 22.
- Updated Markdown-It, DOMPurify, and `sanitize-html` to patched compatible releases.
- Declared and pinned legacy RxJS `5.5.12` for adapters that still use RxJS 5 deep imports. Transcript download continues to load its separate RxJS 7 browser global.
- Removed the unused direct Redux 5 runtime dependency by making the middleware declaration structural and self-contained.
- Limited packed-consumer audit exceptions to exact package versions and their reviewed WebChat or chat SDK dependency roots.
- Preserved the Storybook Playwright screenshot-authoring panel in development while excluding its Webpack 5-incompatible preset from static builds.
- Added browser-bundler CI coverage for the published CommonJS package export.
- Deduplicated Trusted Types definitions across DOMPurify and the widget build.
- Pinned compatible `@types/glob` and `@types/minimatch` definitions required by the legacy Storybook/Jest toolchain.
- Pinned Valibot 1.4.2 for first-party builds and documented the remaining upstream WebChat/UUID audit-only advisories.
- Increased typing animation duration from 3500ms to 4500ms in default WebChat styles.
- Switched official npm publishing to GitHub Actions OIDC trusted publishing.

### Added

- Persistent chat history: fetch history messages, Adaptive Cards in history, force-close on `initiateEndChat`, and `config.LcwFcbConfiguration?.lcwPersistentChatHistoryEnabled`.
- `AppInsightsInstrumentationKey` from chat config, `typing` activity as first bot message for latency, horizontal flex for Adaptive Card buttons, and `botAuthConfig.fallbackShowSignInCard`.
- Accessibility foundation: axe-core and Accessibility Insights scanners, Storybook a11y profiles, NVDA/keyboard E2E scaffolding, and gated `image-alt` / `button-name` scans.
- [iOS] `inputFontSize` on `IAdaptiveCardStyles` (default `16px`) to prevent Safari auto-zoom on Adaptive Card inputs and the send box.
- Monitor-only HTML sanitization telemetry before stricter allowlist enforcement.

### Tests

- [A11y] Deterministic repro catchers for remaining TalkBack, browse-mode, live-region, and focus-trap defects, plus a ConfirmationPane focus-trap install/cleanup guard.
- [Bug 6525143] Contract test for the pre-chat pane flex sizing that keeps the header visible.

### Fixed

- Edited system messages now re-render with the latest text (AB#6523665).
- Pre-chat survey no longer clips the header or collapses to intrinsic content size (Bug 6525143 / 6423684).
- `createMarkdown` no longer crashes when `md.render` is called without `env`.
- Email transcript pane no longer persists across conversations.
- iOS Safari: 16px pre-chat inputs, no blank compact dropdown row, and restored system-message word spacing.
- File attachments work for npm consumers and Safari/iOS WebView through the official chat-sdk AMS CDN fallback.
- Accessibility: TalkBack labels, focus trap, chat-button browse mode, live regions, citation cards, Adaptive Card radios/selects/buttons, agent name announcements, and email-transcript focus.
- Persistent chat history flag, name override, Adaptive Card JSON, and post-chat survey close/MCS-end cases.
- XSS in URL rewriting: escape HTML/hrefs, block dangerous protocols, and sanitize before pattern checks.

### Security

- Removed unused ES5 forks, stale resolutions, and unused build-tool dependencies from the published package.
- The required WebChat hotfix still owns reviewed `markdown-it`, `linkify-it`, `@babel/runtime`, `uuid`, and `sanitize-html` 2.14.0 findings.
- Upgraded `yaml` to 1.10.3 and `brace-expansion` to 2.0.3.

## [1.8.3] - 2025-10-07

### Fixed

- [Persistent Chat History] Remove prop to disable persistent chat history from customer side, and enhancement of error handling
- IOS mobile doesnt display emoji when typing.
- Fix 400% zoom issue on citation pane
- Missing export for LiveChatWidgetMockType in index.ts
- Fixed issue where link post chat survey not displayed
- Adding lcwRuntimeId field to the payload for Maximize events
- Scrollbar selector contained to only widget div
- Added role to retry element for failed messages

### Added

- Double check conversation state before handling end conversation
- Enhance support for customization  for citation pane
- Adding Citation Handler to support citation pane rendering in chat widget.
- Adding runtimeId as part of events send to identify calls from different tabs.
- Masking custom properties for message event telemetry
- Fixed adaptive card error color issue
- Ensuring sendbox is enabled when starting a new chat
- A11Y fix for announcing incorrect bot initials and alt text
- Fixed carousel attachments alignment issue
- Bot authentication activity adaptive card visibility
- Fixed scrollbar thumb visibility in Windows High Contrast mode
- Improved designer mode to take mock messages as input
- Fixed keyboard focus issue for suggested actions previous and next button
- Telemetry info for tracking LCW modernization feature effectiveness

### Changed

- make citation props optional
- Uptake [@microsoft/omnichannel-chat-components@1.1.14](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.14)
- Uptake [@microsoft/omnichannel-chat-components@1.1.15](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.15)

### Changed

- Refined AppInsights telemetry with updated metadata and events

### Security

- CVE-2022-25883 : ensure semver 7.5.4 is default, other libs used for testing are using a lower version

## [1.8.2] - 2025-08-20

### Fixed

- Fixed agent user role in mock adapter to properly display agent messages in chat interface and also links in agent and customer messages
- Fixed startchat and endchat sychronization
- Fixed regression in ChatButtonStateful and LiveChatWidgetStateful components affecting control props order and out-of-office state logic
- Enhance to identify history messages , including an addition of 250 ms grace period to account for message processing delays
- Fixed null check logic in `DraggableChatWidget` to prevent runtime crashes when draggable element is null
- Fixed handling of history messages and missing broadcast for system message received
- Added `cross-env NODE_OPTIONS=--openssl-legacy-provider` to webpack build scripts to resolve OpenSSL compatibility issues on Windows
- Added deprecation notice for `react-scripts` with recommendation to use Vite build instructions instead
- Fixed `ChatButtonStateful` and `HeaderStateful` components to properly handle out-of-office mode initialization and state updates
- Remove `Important` from link gift , preventing new styles to be applied
- Fixed TypeScript sample application to work with modern Node.js versions by updating all dependencies to current stable versions
- Removed deprecated `crypto` package from TypeScript sample (now built into Node.js)
- Fixed TypeScript compilation error by removing unsupported `hideCurrentCallTitle` property
- Updated React from 16.14.0 to 18.3.1 and implemented React 18 createRoot API
- Updated Microsoft Omnichannel packages to latest versions:
  - `@microsoft/omnichannel-chat-widget`: ^1.0.4 → ^1.8.0
  - `@microsoft/omnichannel-chat-sdk`: ^1.4.0 → ^1.11.2
  - `@microsoft/omnichannel-chat-components`: ^1.0.1 → ^1.1.12
- Updated build tools including Babel, Webpack, and TypeScript to resolve compatibility issues
- Fix inefficient EmailRegex causing exponential backtracking vulnerability
- Fixed `adaptiveCardStyles.color` property not being honored for adaptive card text color
- Fixed textarea height issue using `sendBoxTextBox.textarea.minHeight` prop.
- Fixed Network reconnect notification issue
- Fixed markdown numbered list formatting to handle double line breaks and ensure proper continuous numbering
- Fixed transcript download issue for messages containing <br/> tags

### Added

- Added a timeout for messagegs tracker, 5 seconds as max wait for track of messages during conversations
- Added a timeout for first message tracker, 10 seconds since it tracks from WigetLoadComplete till first message received
- Added comprehensive README.md with setup and configuration instructions for TypeScript sample
- Added public/index.html template with proper styling and configuration guidance for TypeScript sample
- Added .gitignore file to exclude build artifacts and dependencies from TypeScript sample
- Added browserslist configuration to TypeScript sample package.json for better browser compatibility
- Add QueueOverflowHandleMiddleware to display disconnection banner if conversation is ended due to overflow
- Add support for bidirectional custom events support
- Added middleware to support call action type quick replies

### Changed

- uptake [@microsoft/omnichannel-chat-components@1.1.13](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.13)
- Uptake [@microsoft/omnichannel-chat-sdk@1.11.4](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.11.4)
- Uptake [@microsoft/omnichannel-chat-sdk@1.11.3](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.11.3)

## [1.8.1]

### Added

- Support sending context variables in auth chat
- Add `ErrorBoundary` component to log unexpected error
- Log `FormsError` telemetry events from `CustomerVoice`
- Add ChatSDKExceptionDetails to telemetry in startChatErrorHandler for enhanced error debugging
- Support conversational post chat survey with Microsoft Copilot Studio survey provider

### Fixed

- Fix authentication error pane not honoring customization
- Fix to ensure getReconnectableChat always include a valid token
- Adding missing closure success telemetry for GetChatReconnectContextSDKCallStarted
- Cleanup OOH Pane title obtained from props.
- Handling participant added/deleted in thread as system message
- Fix chat continuation beyond business hours for active conversations - allow customers to continue active chats when reloading widget outside operating hours

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.11.1](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.11.1)
- Uptake [@microsoft/omnichannel-chat-sdk@1.11.2](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.11.2)

### Fixed

- Removed cookieUsage config for appInsights
- Addressed scroll jump issue on close chat.

## [1.8.0] - 2025-06-03

### Changed

- version 1.7.8 is renamed to 1.8.0 to reflect all major changes.
- Uptake [@microsoft/omnichannel-chat-components@1.1.12](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.12)
- Uptake [@microsoft/omnichannel-chat-sdk@1.11.0](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.11.0)

### Fixed

- Adding missing handler as history messages for system messages.
- Fix for invisible pane for OOH Pane and webchat container
- Remove overloading calls to handleAuthentication
- Fix to load OOH from config always
- Enhancements to OOH scenarios
- Added additional span around time part of bubble timestamp
- Removing condition preventing to close the widget during pop-out + hide header condition
- Added conversation Id to signin card event
- Fixed issues found in transcript download after bridge removal
- When a Start chat event is received, generally from LCW:SDK, if there is an existent session, it wont create  new chat unless the chat is closed.(any other state will present the widget with the session messages).
- Fallback logic to check token from oc-chat-sdk for validity check
- Fixed transcript with attachments issue and blockquote issue
- Sanitize `OutOfOfficeHoursPaneStateful`'s `TitleText`
- Add domain restrictions on post-chat survey URLs
- Fixed post chat survey invite link space issue
- Added dynamic loading for app insights lib
- Reset `unreadMessageCount` on attempt to reconnect to conversation that's already been closed
- Reset `attachment` notification error on uploading new attachment

### Added

- Added application insights support

## [1.7.7] - 2025-04-16

### Added

- Adding new `First Message for Bot latency` tracker
- Adding new `First Response Latency` track mechanism for `copilot + c2` conversations
- Add support for Font Family config property in prechatpane
- Add sendbox textarea minHeight property as work-around for an issue on Android where some languages' placeholders are smaller than the text, creating an unnecessary scrollbar
- Added `opensMarkdownLinksInSameTab` and `honorsTargetInHTMLLinks` props to open hyperlinks in same tab or new tab
- Added documentation for few properties - opensMarkdownLinksInSameTab, honorsTargetInHTMLLinks, minHeight

### Changed

- upgrade React to v18 and additional adjustments
- Adding new logic to identify `history messages` by comparing epoch times
- Code cleanup by adding strategy pattern on newMessaheHandler component
- Uptake [@microsoft/omnichannel-chat-components@1.1.9](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.9)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.17](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.17)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.16](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.16)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.15](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.15)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.14](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.14)

### Fixed

- Fixed missing payload in new message recieved telemetry
- No internet connect message override fix
- Enable automatic send of attachment after file is selected.
- Switch to use atob instead of Buffer to decode payload token
- Fixed downloadTranscript issue for persistent chat after end chat on post chat survey
- Convert base64url tokens into base64 for exp validation.
- Fix "AM/PM" timestamp direction for RTL languages
- A11Y fix for keyboard auto-focus on chat restore.
- A11Y fix - added prop to update the web chat history accessibility label for mobile.
- Fixed script tag message issue for chat transcript and download transcript.

## [1.7.6] - 2025-03-04

### Added

- Add ability to override customer display name on downloading transcript using `downloadTranscriptProps.webChatTranscript.customerDisplayName`
- Add new props to handle features functionality

### Fixed

- Fixed issue where cx was unable to change string messages

### Changed

- Added event broadcast from loading pane unmount to update ariaLiveAlert innertext
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.11](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.11)
- Uptake [@microsoft/omnichannel-chat-components@1.1.8](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.8)
- uptake [dompurify](https://www.npmjs.com/package/dompurify/v/3.2.4)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.13](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.13)
- Disable polling of on new message for notifications to improve overall performance

## [1.7.5] - 2025-02-12

### Added

- Added event broadcast from loading pane unmount to update ariaLiveAlert innertext.
- Additional telemetry to identify UX start/end scenarios

## [1.7.4] - 2025-01-28

### Added

- Ability to call getAuthToken function to obtain a new JWT token when current token is already expired.
- Added correct OCChatSDKTelemetryData type when telemetry event builder is alled for logSDKEvent
- Added Event broadcast from OOH pane when minimized so that iframe width height is adjusted
- Padding property to control the padding size choice input adaptive card form field
- Telemetry to identify expected prechat survey.
- Added copilot survey context
- Fix for persistent helper.
- Fixed handling silent customer removal from the thread

### Fixed

- Refactored NetWorkReconnected to call only when there is an active chat
- Fix to reset chatsdk after a conversation with post survey with prechat present.
- Adding input element to the blocked list of html rendered elements.
- Fixed resetting request id when getConversationDetails returns wrap or closed state
- For disconnected chats, perform a soft end chat.
- Audio button visibility state is tied to audio mute state.
- Restriction of the elements allowed to be render in the UI, to avoid security vulnerabilities.
- New Error Event to notify CX regarding Error in widget
- Padding property to control the padding size choice input adaptive card form field

### Changed

- export renderingmiddlewares to be imported by hosts
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.6](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.6)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.4](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.4)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.3](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.3)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.2](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.2)
- Uptake [@opentelemetry/api@1.9.0](https://www.npmjs.com/package/@opentelemetry/api/v/1.9.0)
- Uptake [@azure/core-tracing@1.2.0](https://www.npmjs.com/package/@azure/core-tracing/v/1.2.0)

## [1.7.3] 2024-11-20

### Added

- Add mockChatSdk init call mock
- Export getMockChatSDKIfApplicable
- Fix to set the state of audio notification button through configuration props
- Fix to format the output when user do CTRL + COPY in transcript.html
- Add New adapter subscriber to ignore adaptive card message from rendering if it contains all invisible fields
- Add `mock` props to allow chat widget to run in `mock mode` with `DemoChatAdapter`
- Expose `IBotAuthConfig` to support configuration of `fetchBotAuthConfigRetries` and `fetchBotAuthConfigRetryInterval`

### Fixed

- Patch for multitab scenarios with perf changes
- Improve load performance for startchat logic
- Added attachment in message received event payload
- Removed `PreChat Survey` rendering on loading `Persistent Chat` on an existing chat
- Moved `AuthTokenAcquisition` to allow `auth` http calls to Omnichannel service before `StartChat`
- Added `AuthTokenAcquisition` to happen during `StartChat` by default to support `pop-out chat`
- When "offline" session recovers, detect if the session is active, otherwise hide send-box.
- Use of reconnectionId when calling reconnect API instead of orgId.

### Changed

- Change LCW Designer default custom chat.
- Using default component for SlackMarkDown, to avoid problems with the code transpiled when using webpack5
- Uptake [@microsoft/omnichannel-chat-sdk@1.9.10](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.10)
- Stopped logging the end chat exception when the conversation is disconnected or ended by the agent/bot.
- Updated dompurify version
- Uptake [@microsoft/omnichannel-chat-sdk@1.9.6](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.6)
- Uptake [@microsoft/omnichannel-chat-sdk@1.9.9](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.9)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.0](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.0)
- Uptake [@microsoft/omnichannel-chat-sdk@1.10.1](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.10.1)

## [1.7.2] 2024-09-03

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.9.5](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.5)
- Uptake [@microsoft/omnichannel-chat-sdk@1.9.4](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.4)
- Removed postchat telemetry logs when postchat survey is disabled
- Add disclaimer note for prechat sample.
- Uptake [@microsoft/omnichannel-chat-sdk@1.9.3](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.3)
- Updated `handleStartChatError` to log `AuthenticatedChatConversationRetrievalFailure` as warning using `logWidgetLoadCompleteWithError` instead of an error.

### Fixed

- Cleaning postsurvey state when ending the chat.
- Fixing disable strike through in markdown
- checking localStorage null or undefined

## [1.7.1] 2024-06-21

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.9.1](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.1)

### Added

- Add ability to pass external hosted URLs for the libraries of chat transcript

### Fixed

- Fixed an issue allowing multiple listeners to execute multiple times for the same event (GetLiveWorkItemDetail)
- Prechat payload from survey props get used when submitting response.
- Fixed external link icon color css issue for markdown messages.
- Fixed unread message count set to 0 on page refresh issue.
- Fixed the subsequent click issues in the multitab and popup modes when chat is in minimized state.

## [1.7.0] 2024-05-30

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.9.0](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.9.0)

### Added

- Send `omnichannel-chat-widget` as part of `ocUserAgent`

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.8.3](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.8.3)

## [1.6.5] 2024-05-10

### Added

- Uptake [@microsoft/omnichannel-chat-sdk@1.8.2](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.8.2)

### Changed

- Fix `suggestedActions` with `to` property not rendering by passing `userID` to `Composer`

### Fixed

- Fix for handling properly close chat for persistent chat with postsurvey
- Fix for emoji characters showing for combination like :0 and :-0

### Changed

- reverted - Fix `suggestedActions` with `to` property not rendering by passing `userID` to `Composer`

## [1.6.4] 2024-04-29

### Changed

- Uptake [@microsoft/omnichannel-chat-components@1.1.5](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.5)
- Uptake [@microsoft/omnichannel-chat-sdk@1.8.1](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.8.1)

### Fixed

- Fix system message dynamic themeing capability
- Fix systems messages are not being part of markdown rendering for active links

## [1.6.3] 2024-04-02

### Changed

- Update banner message for browser storage unavailable.
- Uptake [@microsoft/omnichannel-chat-components@1.1.3](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.3)
- Uptake [@microsoft/omnichannel-chat-sdk@1.8.0](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.8.0)
- Uptake [@microsoft/omnichannel-chat-components@1.1.4](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.4)

### Fixed

- Running startChat SDK multiple times on an active chat without local storage is treated as a no-op
- Reconnecting to an unauthenticated popout reconnect chat with pre-chat survey configured does not present the pre-chat survey again
- Fix data `Data Masking` being enabled when `msdyn_maskforcustomer` is set to `false` and `dataMaskingRules` is not empty.  
- Forcing failures on authenticated chats to be sent immediately during reconnect flow and don't allow to continue with the chat flow.
- Fix to handle pre-chat pane during reload and avoid the pane to be injected but no visible.
- Fix `ChatSDK.emailLiveChatTranscript()` not working after `ChatSDK.endChat()` is called by not clearing `liveChatContext` on `chatTokenCleanUp`
- Fix `ChatSDK.getLiveChatTranscript()` not working during post chat survey when user ends the conversation by retreving `liveChatContext` from `inMemoryState`

## [1.6.2] 2024-01-10

### Changed

- For Auth Reconnect, setting `controlProps.hideReconnectChatPane` to `true` no longer hides the pane UI, but will completely skip the ReconnectPane rendering process. If there is a reconnectable chat, it will directly be rehydrated. If not, the chat button will show up
- Uptake [@microsoft/omnichannel-chat-components@1.1.1](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.1)
- Added `OCChatSDKVersion`, `OCChatWidgetVersion`, and `OCChatComponentsVersion` to base telemetry contract

## [1.6.1] 2023-12-21

### Fixed

- Fixed an issue where AdaptiveCard push button does not have `cursor: pointer`
- Fixed an issue where StartChat event doesn't work after closing a refreshed chat

## [1.6.0] 2023-12-19

### Added

- Enabled customizations for the start chat error pane by adding new `IStartChatErrorPaneProps` interface
- Added `PrepareEndChat` Telemetry Event to identify end chat workflow
- Add specific error strings to start chat error pane for authentication related failure scenarios by including new texts to `IStartChatErrorPaneControlProps`

### Fixed

- Fixed an issue, where after the agent end the chat and C2 sees the disconnect banner after toggling, refreshing the browser does not show the message box.
- Clear ChatSDK's internal `liveChatContext` when `conversationState` is set to `Closed` on `startChat()`
- A11Y fix for JAWS screen reader, not able to read/navigate messages when scan mode is activated
- Fix for InitiateEndChat event, which now updates state for confirmation pane, to enable close of the widget when clicking on the close button.

### Changed

- Updated exception details on chat start to include http status code for all `WidgetLoadFailed` and `WidgetLoadComplete` events with error
- Uptake [@microsoft/omnichannel-chat-components@1.1.0](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.1.0)
- Uptake [@microsoft/omnichannel-chat-sdk@1.6.2](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.6.2)

## [1.5.0] - 2023-11-21

### Added

- [A11Y] Notification banner when e-mail address is introduced to receive transcript after chat ends
- Added `skipBroadcastChannelInit` prop to avoid duplicate initialization on BroadcastChannel

### Fixed

- Fixed an issue where invoking `StartChat` event will create different chats across all tabs
- Fixed an issue where post chat does not load on first chat on a browser session
- Fixed widget crashing due to `BroadcastChannel` not supported on `Safari` browsers below `15.4`
- Fixed an issue where Chat disconnect banner message is not showing localized text
- Fixed an issue where invoking `StartChat` opens pre-chat survey during out of operation hours
- Fixed an issue where new chat starts even after reconnectUrl is being used

### Changed

- Uptake [@microsoft/omnichannel-chat-components@1.0.8](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.0.8)
- Uptake [@microsoft/omnichannel-chat-sdk@1.5.7](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.5.7)

## [1.4.0] - 2023-10-25

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.5.2](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.5.2)

### Added

- Added customContext option in `StartChat` BroadcastEvent to pass in custom context variables synchronously
- Add ability to block attachments on file scanning and on malicious files

### Fixed

- Fixed an issue where C2 voice/video feed does not end despite C2 ending the chat
- Added workaround to render all adaptive card texts properly
- Fixed an issue where agent post chat survey is used when customer closes the chat with only bot engagement

## [1.3.0] - 2023-09-18

### Added

- Added toast middleware to override with custom notification pane for chat disconnect scenario

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.4.7](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.4.7)
- Uptake [@microsoft/omnichannel-chat-components@1.0.7](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.0.7)

## [1.2.3] - 2023-09-07

### Added

- Added new middleware (messageSequenceIdOverrideMiddleware) to ensure proper order of messages
- Added handling for OriginalMessageId in transcript component to fix sorting issues

### Changed

- Uptake [@microsoft/omnichannel-chat-components@1.0.6](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.0.6)

### Fixed

- Fixed an issue where sign-in card cannot be rendered
- Fixed an issue where video card cannot be rendered
- Fixed an issue where refreshing unauthenticated reconnect chat results in infinite loading
- Fixed an issue where unauthenticated reconnect chat doesn't work with valid reconnect id
- Fixed an issue where system message does not support html tags

## [1.2.2] - 2023-8-16

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.4.5](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.4.5)
- Added parity to NewMessage event payload, and renamed `HistoryMessageReceived` to `RehydrateMessageReceived` to avoid conflict with the same BroadcastEvent
- Added Pull Request Template

### Fixed

- Fixed an issue where opening a chat right after agent ends the previous chat doesn't work
- Fixed an issue where opening/refreshing a persistent chat shows the Reconnect Pane
- Fixed SSO magic code due to incompatibility of broadcast channel
- Fixed an issue where custom context disappears after state cache expires

## [1.2.1] - 2023-7-24

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.4.4](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.4.4)

## [1.2.0] - 2023-7-20

### Added

- Add ability for widget to be draggable on desktop browser
- Added warning banner for third party cookies blocked alert

### Fixed

- Code refactor for event listening for custom context in pop-out mode
- Fixed texts in adaptive cards having same color with background
- Validations to avoid empty telemetry data.
- Used slack-markdown-it package for v1 parity

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.4.3](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.4.3)

## [1.1.0] - 2023-6-8

### Added

- Exposed `adaptiveCardsHostConfig` from webchat and force button text wrap
- Add ability to render transcript using `WebChat`
- Added `OrganizationUrl` as a column in default logger
- Adding `sentMessageAnchorStyles` customization for anchors

### Fixed

- [A11Y] Fix `aria-labels` on PreChatSurvey
- Fix for storybooks issue with transcript properties
- Fix for visual tests

### Changed

- Uptake [@microsoft/omnichannel-chat-components@1.0.3](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.0.3)

## [1.0.5] - 2023-5-26

### Added

- Added `enablePrechat` in `ProactiveChatStartPopoutChat` broadcast event
- If `hidePreChatSurveyPane` is set, skip rendering prechat

### Fixed

- Fixed an issue where hideStartChatButton is true, and customer tries to reconnect from a new browser or InPrivate browser
- Fixed post chat survey not rendered for reconnect scnearios
- Fixed `ariaTelemetryLogger` not updating `collectorUri`
- Update `environmentVersion` to be `prod` by default in `defaultInternalTelemetryData`
- Do not log OOOH errors as WidgetLoadFailure

## [1.0.4] - 2023-5-8

### Added

- Added Broadcast event `ContactIdNotFound` when using OAuth 2.0 auth code grant

### Fixed

- Fixed custom context not showing for popout chat
- Fixed an issue where after ending chat and downloading transcript, a new chat cannot be started

### Changed

- Uptake [@microsoft/omnichannel-chat-sdk@1.4.1](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.4.1)

## [1.0.3] - 2023-4-24

### Added

- Add `hyperlinkTextOverride` props to override anchor element's `innerText` with `href` if they don't match to prevent URL spoofing

### Fixed

- Fixed an issue where data masking rule matching empty strings will cause infitnite loop
- Fixed custom context not showing for embed chat
- Fixed hyperlink not working in prechat pane
- Fixed multiple calls to EndChat when agent/bot ends conversation
- Reducing the number of duplicate logs for webchat client telemetry
- Fixed post chat survey is not rendering bot survey
- Code refactored for post chat survey
- Fixed popout chat is not showing Out of office pane
- Fixed popout chat is showing blank screen
- Better handling of end chat in case of multitab scenarios
- Prevent new chat creation failure after Proactive chat in Popout mode
- Fixed post chat having gap in popout mode
- Fixed initial custom context not being passed to OC
- Adding additional check for auth chats not to set custom context
- Fixed an issue where sending "InitiateEndChat" event doesn't end chat when no post chat is configured
- Fixed logging empty events
- Fixing reconnect message is appearing even after end chat

## [1.0.2] - 2023-4-6

### Added

- Added MIDDLEWARE_BANNER_FILE parameter `{2}` to show the user the file name when an exception occurs, also implementing standard for parameter to keep backwards compatibility
- Added initialCustomContext to ILiveChatWidgetProps
- Added `UpdateSessionDataForTelemetry` and `UpdateConversationDataForTelemetry` in `BroadcastEvents`

### Fixed

- Fixed custom context not showing for embed chat
- Fixed hyperlink not working in prechat pane

### Changed

- Uptake [@microsoft/omnichannel-chat-components@1.0.1](https://www.npmjs.com/package/@microsoft/omnichannel-chat-components/v/1.0.1)
- Uptake [@microsoft/omnichannel-chat-sdk@1.3.0](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk/v/1.3.0)

## [1.0.1] - 2023-3-23

### Added

- Added WebChat banner on chat disconnect depending on visibility events

## [1.0.0] - 2023-3-22

### Added

- Stitched all components in chat-components package with default Omnichannel chat flow
- Exposed CSS style customizations on all UI components
- Hooked up with BotFramework WebChat and exposed all WebChat styles
- Included Omnichannel features by default, including pre chat, post chat, voice/video call, operating hours, etc.
- Added various documentations on features and package usages

### Fixed

- Fixed various bugs on chat flow and customizability

# Chat-Components

## [Unreleased]

## [1.2.1] - 2026-12-16

### Changed
- Main prereleases use `next`. Stable tags retain `latest`.

### Security
- Update dev-only transitive dependencies in the repository lockfile that Dependabot flags: `fast-uri`, `source-map-js` 1.3.0 (reached only through the `postcss` devDependency, not shipped at runtime), `proxy-addr`, `qs`, `cross-spawn` 7.1.2, `terser` 5.51.4, `postcss-selector-parser` and the OpenTelemetry `instrumentation-http`/`-mysql`/`-pg` packages. No source change.
- Build and pack in a read-only job without persisted checkout credentials. A separate checkout-free job publishes the tarball with lifecycle scripts disabled.
- Pin `postcss` to `8.5.19` (CVE-2026-69153) and resolve nested `nanoid@3.3.18` (CVE-2026-67213 / CVE-2026-67214).
- `decodeComponentString` now rebuilds only plain HTML elements and fragments, and drops custom elements, `is` props, `svg` and `math` namespace roots, script, style, template, noscript and form tags, `dangerouslySetInnerHTML`, `innerHTML` / `outerHTML` props, `on*` props, and `javascript:` / `vbscript:` URLs from encoded component strings (CWE-502).

## [1.2.0] - 2026-08-18

GitHub Release automation starts with `1.2.0`. Versions `1.1.17`, `1.1.18`, and `1.1.19` were published to npm without matching GitHub Releases. Their notes are listed below.

### Added

- Added accessibility scans, Storybook profiles, Jest harnesses, and regression tests.
- Added XSS protection tests for URL sanitization and protocol validation.
- Added a CommonJS package validation command.
- Added a Babel 7.24.7 helper compatibility pin for Storybook 6.5.
- Added automated npm and GitHub Releases for official `c-v*` and `w-v*` tags.

### Changed

- Standardized local development and continuous integration on Node.js 22.
- Updated Babel and Storybook for Node.js 22 and Webpack 5.
- Updated Adaptive Cards to `3.0.6`, `broadcast-channel` to `7.3.0`, Fluent UI to `8.125.7`, and Swiper to `12.1.2`.
- Kept Adaptive Cards tree-shakeable for ESM consumers.
- Remapped Adaptive Cards to its UMD entry only in the CommonJS build.
- Updated the public package and release documentation.

### Fixed

- [A11Y] Added an accessible name and group role to the Cancel and Send button groups in InputValidationPane and ConfirmationPane.
- [A11Y] `ChatButton` no longer produces duplicate NVDA / JAWS browse-mode stops on the title / subtitle Labels.
- [iOS] Prevented automatic zoom for pre-chat text, multiline, and choice inputs by setting the default font size to 16px.
- [iOS] Removed the blank first row from compact pre-chat choice fields and corrected required-field validation when a ChoiceSet has one option.
- Limited long header titles to two lines with ellipsis and added a tooltip for the full title.
- Preserved the published CommonJS export by remapping Adaptive Cards only in the CommonJS build and marking `lib/cjs` as CommonJS.
- Stabilized Storybook visual tests on Node.js 22 and corrected the ConfirmationPane preset story export.

### Security

- Fixed XSS in `replaceURLWithAnchor` with `escapeHTML()`, `escapeHrefAttribute()`, and `isValidURL()`.
- Blocked dangerous URL protocols and accepted only HTTP, HTTPS, and `www` links.
- Updated YAML to `1.10.3` to prevent a stack overflow from deeply nested input.
- Updated Adaptive Cards and `broadcast-channel` to patched dependency lines.
- Removed stale Markdown, sanitizer, Lodash, Nano ID, and brace-expansion resolutions.
- Retained `glob-parent` `5.1.2` to block a vulnerable Storybook watch dependency.

## [1.1.19] - 2026-01-23

### Changed

- Updated Babel dependencies to latest versions.
- Updated Lodash to v4.17.23 to address security vulnerabilities.

## [1.1.18] - 2026-01-20

### Added

- Added XSS protection tests for URL sanitization (11 new tests).

## [1.1.17] - 2026-01-16

### Security

- Fixed XSS vulnerabilities in text handling and URL processing.

## [1.1.16] - 2025-10-14

### Fixed

- Fixed duplicate email error announcement for Android talkback

## [1.1.15]

### Fixed

- Citation pane will hide bottom close button at high zoom to prevent block of the content

## [1.1.14]

### Added

- New CitationPane component to render citations in chat conversations.

## [1.1.13] - 2025-07-22

### Added

- Add `EventQueue` to emit un-processed events as fallback to `BroadcastService`

### Changed

- Update `EventQueue` to not process events at interval by stopping queueing as soon as queue size is empty

## [1.1.12] - 2025-05-29

### Changed

- Uptake [botframework-webchat@4.18.1-main.20250213.4c7400a](https://www.npmjs.com/package/botframework-webchat/v/4.18.1-main.20250213.4c7400a)

## [1.1.11] - 2025-05-22

### Changed

- Rollback to [botframework-webchat@4.18.2-main.20250505.488ce72](https://www.npmjs.com/package/botframework-webchat/v/4.18.2-main.20250505.488ce72)

## [1.1.10] - 2025-05-20

### Changed

- upgrade react to v18 , and additional libs around the React

## [1.1.9] - 2025-05-14

### Changed

- Uptake [botframework-webchat@4.18.2-main.20250505.488ce72](https://www.npmjs.com/package/botframework-webchat/v/4.18.2-main.20250505.488ce72)

## [1.1.8] - 2025-02-24

### Changed

- Uptake [botframework-webchat@4.18.1-main.20250213.4c7400a](https://www.npmjs.com/package/botframework-webchat/v/4.18.1-main.20250213.4c7400a)
- Uptake [botframework-webchat@4.18.1-main.20250213.c8c5744](https://www.npmjs.com/package/botframework-webchat/v/4.18.1-main.20250213.c8c5744)

## [1.1.7] - 2025-02-24

### Fixed

- Remove tabIndex attribute from Header icon and label.

### Changed

- Uptake [botframework-webchat@4.18.0](https://www.npmjs.com/package/botframework-webchat/v/4.18.0)

## [1.1.6] - 2024-04-24

### Fixed

- Set resolution for 2.12.1 sanitize-html  to prevent security vulnerabilities coming from webchat.

## [1.1.5] - 2024-04-05

### Fixed

- Remove alert role from prechat component and use form role instead.

## [1.1.4] - 2024-04-01

### Fixed

- Replacing `end call` shortcut key of pressing `enter` with `ctrl + shift + h` to prevent call to end while sending message

## [1.1.3] - 2024-03-11

### Fixed

- A11Y missing heading for header

## [1.1.2] - 2024-02-13

### Fixed

- A11Y issue with buttons in reconnect pane.
- A11Y issue with missing H1 tag for input pane.
- A11Y issue with reconnect pane style when full screen mode is on.

## [1.1.1] 2024-1-4

### Changed

- Uptake [botframework-webchat@4.16.0](https://www.npmjs.com/package/botframework-webchat/v/4.16.0)

## [1.1.0] 2023-12-12

### Added

- Add ability to customize `PreChatSurveyPane`'s toggle inputs using `IPreChatSurveyPaneToggleInputStyles` & Use `baseline` by default

### Fixed

- Fixed loading pane icon image fit

## [1.0.9] 2023-10-31

### Changed

- Modify texts for email input validation

## [1.0.8] - 2023-10-31

### Added

- Added tooltips for header and footer action bar buttons

## [1.0.7] - 2023-9-13

### Added

- Added notification pane component to support chat disconnect notification customization

## [1.0.6] - 2023-8-18

### Fixed

- Fixed PreChatPane not showing full text for toggle input text

## [1.0.5] - 2023-7-20

### Added

- Added place holder for inputvalidationPane, to display the proper format of an email.

## [1.0.4] - 2023-6-20

### Fixed

- Fixed font family issue with pre-chat survey pane

## [1.0.3] - 2023-6-8

### Changed

- Uptake [botframework-webchat@4.15.8](https://www.npmjs.com/package/botframework-webchat/v/4.15.8)

## [1.0.2] - 2023-6-6

### Added

- [A11Y] Support text spacing for chat button.

### Fixed

- [A11Y] Remove unnecessary region landmarks from header and footer.
- Fixed issue with markdown render which exposed the chat for XSS attacks.

## [1.0.1] - 2023-4-4

### Changed

- Moved ids and strings to Constants file
- Changed Footer vertical alignment to "center", and changed footer padding

## [1.0.0] - 2023-3-15

### Added

- Added individual UI components like `Header`, `Footer`, and `ChatButton`, etc. with customizable `controlProps` and `styleProps`
- Added `BroadcastService` to communicate with package consumer layer, and for telemetry purposes
- Exposed `encodeComponentString` and `encodeComponentString`
