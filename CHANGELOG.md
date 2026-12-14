# Changelog

All notable changes are listed here, newest first.

## 0.13.3

- Dashboard card: model chips now carry a dot, border and faint tint in the colour of the company that made the model (Anthropic orange, OpenAI blue, Google purple, Cursor silver, Meta cyan, DeepSeek green, xAI pink, anything else grey). The tool share bar uses the same palette (Claude Code orange, Codex blue, Antigravity purple, Cursor silver), with matching dots on its labels, so it reads as a legend for tokens by tool, not a quota gauge. The palette is one set of CSS variables in `template/panel/metrics.css`.
- Day by day chart: each day is now a stacked bar split by company, largest at the bottom, with a per-company tooltip. The busiest day is outlined instead of solid. Per-day model data is recorded for Claude, Codex and Cursor.
- Fixed "Time spent" showing 0h in the All view: merging Claude and Codex activity dropped the Claude session spans. Ranges where no source measures time now show a dash with an explanation instead of 0h.

## 0.13.2

- Marketplace page: the first image now shows the 30-day dashboard card at the top of the Metrics tab (tokens, cost at API prices, daily chart, session tiles, models, Claude and Codex split), and the plan-usage image shows the plan sections below it. Both are rendered from the real sidebar with invented data (`node design/build-metrics-image.js dashboard`).

## 0.13.1

- **Same digest card on every Metrics tab.** All shows the totals; Claude, Codex, Antigravity and Cursor show their own numbers in the same card. A tab without its own data shows no card instead of All's numbers.

## 0.13.0

- **Digest share card.** Metrics opens with the same card on every tab (All, or one agent's own numbers) in Claude Desktop neutrals: Today / 7 days / 30 days / Project tabs, hero tokens with a rough API-price value, a day (or hour) chart with dashed weekly-reset lines, stat tiles, model chips, and a source share bar. Messages are prompts plus replies; edits count Claude file writes; time is Claude session spans.
- **Richer plan sections.** History stats (5-hour caps, typical time to cap, average weekly peak), even-pace ticks on quota gauges, a stale-reading banner, top sessions ranked per window with rough per-session API-price dollars, and Codex live gauges from session logs.
- **Sidebar refresh.** Claude Desktop orange accent in dark and light mode; the source submenu sits under the main Sessions/Metrics/Report/Connect tabs.
- **Antigravity live quota.** Pool gauges with weekly bars, 24-hour trends, credits, and cache sizes from the IDE's local language server (read-only, localhost only, history kept 8 days). Stale numbers are never shown; the tab names the failed check. Off via `claudeReport.antigravityQuota.enabled`.
- **Session search and timelines.** Sessions filter live by text; Search scans prompt text across scanned projects. Each session opens a Timeline of its prompts with copy-context to the clipboard. Changes loads the open project's recent commits.
- **Prompting memory (opt-in).** The Report tab can remember the last coaching cards and show them for the next report; edit or clear anytime. Stored locally in `~/.claude-report/prompting-memory.json`, off by default.

## 0.12.10

- Marketplace page: the usage image now shows the current sidebar Metrics tab and status bar, rendered from the real panel with invented data (`node design/build-metrics-image.js`).
- **Unslop Metrics.** Shorter UI copy; less verbose runtime-log detail; zero cache fields hidden; no truth removed (`notSeen`, `estimated`, `not reported`, `failed`, `unknown`, `stale`, source limits, caveats).
- Added `pw-session` session progress separate from `pw-bar` measured attribution. `pw-bar` `pw-empty` `No measured change`; no fake progress; `estimated` label-only.
- Green→yellow→red gradient, moderate saturation. `--progress-green`, `--progress-yellow`, `--progress-red`, `--progress-gradient`. `pw-session`, `.pw-seg`, `.plan-track`, sparkline `trendColor`; `pw-report`/`pw-unexplained` unchanged. `role="progressbar"`.
- Keep `USAGE_CAVEAT`, `Not seen on this computer`, `Report runs`, `Other`, `measured`, `estimated`, `not reported`, `notSeen`, `unknown`, `failed`, `stale`, `window reset`, `quota impact unavailable`.

## 0.12.9

- Added a one-page monthly AI report with project colours, ranked timed examples, editable monthly notes and a collapsible Details appendix. PDF exports can include the appendix.
- Each timed example shows hours (one decimal), where its times came from (self-reported or AI estimate) and how much faster it was. A project strip gives each project one line, a legend explains the statuses, and the time-saved tile shows the change from the previous month when that report exists.
- Shortened project cards and capped displayed commits at five per repository.
- Quick and Deep reports use clipped, redacted agent replies from Claude Code, Codex and Cursor to describe user follow-ups. Raw reply excerpts are kept in private evidence.
- Fixed duplicated Git evidence on Windows, hidden Claude transcript records counted as prompts, Cursor simulated prompts, and the ignore rule for the local reference.

## 0.12.8

**Edit a report in place**
- A saved report opens in one tab. Press **✎ Edit report** and the same page switches into edit mode, styled like the report. Click any text to change it: the title, the period, the overview cards, project names and one-liners, examples and list items. Hover a section to comment, add or remove items, rename or remove a project.
- Renaming a project replaces the old name everywhere in the report (you can opt out) and can be remembered for future reports, stored under `project.profiles` in `~/.claude-report/prefs.json`. Clearing the name brings back the folder name.
- Comments go to Sonnet (the selected cloud hook's overview model) in one request with **Apply N comments with Sonnet**. Comments inside one project revise only that project, with its saved evidence; comments elsewhere revise the whole report from its cards. Changed text is highlighted, with **Undo**. A project comment can be kept as context for that project's future reports, where it guides naming and framing but never adds facts.
- The edit bar leads with **Undo**, **Discard**, **Save** and **Done**. Nothing is written until you save, and each save is a new revision. Exported files never contain editing controls.
- Edited overview cards survive **Enhance report** and **Run Deep prompting review**, and a rename or headline edit no longer marks the overview stale.

**Saved reports and the report page**
- Each saved report in the sidebar has **Edit**, **Export** and **Remove** buttons; **More** keeps the other actions.
- Reports list every project, with the cards collapsed.
- The custom date range is entered inline in the sidebar, with **Last 7 days**, **Last 30 days** and **Last month** presets, instead of input popups.
- The sidebar's **Model** section starts folded; its header still shows Cloud or Local.

**Token usage**
- After a report run, the sidebar shows the tokens each model used and how the 5-hour and weekly limits moved, next to the estimate made before the run. The runtime log has the per-model rows, and each saved report's tooltip has the summary. Nothing about usage is exported.
- The **Sessions** tab shows each chat's tokens, main model and share of the 5-hour limit.
- **Metrics** has a **5-hour limit · what used it** card: the current session first, earlier windows folded and labelled by date, shares grouped by project, report runs, and usage not seen on this computer.

## 0.12.6

- The bottom status — the VS Code status bar gauges and the Claude Code terminal status line — shows each reading as a small horizontal bar of filled cells (`██░░░`) instead of a ring glyph.
- The Metrics Trend line is colored by height: green under 50%, yellow from 50%, red from 80%, so a window that refills and climbs again reads green before it turns red. The latest-reading dot draws again.
- A sharp drop of 8 points or more before the scheduled reset is marked on the Trend as an early refill, like a reset. When both the session and the weekly refill within a day, a note says the weekly was probably refreshed.
- Long lists fold: Tools shows ten rows; By model, By project, the Report projects, Saved reports and local models show five; each Sessions group shows eight. A small arrow below the list opens the rest, and the whole list then scrolls as one area.
- Sidebar sections fold from their headings — Projects, Model, Output and Saved reports on Report, the Sessions groups, and Bottom bar and Report model on Connect. Folded sections and opened lists are remembered across refreshes and reloads.

## 0.12.5

- Metrics rows stack like Claude Code's own usage panel, so a narrow sidebar no longer cuts figures off. Plan gauges put the label and percentage on one line, the bar at full width below, and the reset under it ("Resets in 1h 30m · 2:10 AM", with the weekday when it is after today). Burn rates put the estimate on its own line. Tools, By model and By project put the name and figures above a full-width bar, and a tool's failure rate now reads "7% failed". Trend labels shorten instead of running into their percentage.

## 0.12.4

- Plan usage no longer loses newer status-line readings: reading an older shared usage file kept only readings up to that file's time, deleting newer points from the Metrics history and replacing the newer saved window. Login expiry is read in milliseconds, as Claude Code writes it, so an expired login is recognised before a request is sent. The sidebar no longer falls back to older plan numbers when the API answers before its scan finishes, and it builds its state once per refresh instead of twice.
- The sidebar loads faster, following Claude Control: the plan gauges, burn rate and trend appear as soon as the sidebar opens instead of waiting for the 30-day transcript scan, and the last scan is kept in `~/.claude-report/scan-cache.json`, so after a restart Metrics and the Report project list show at once while a new scan runs. The Metrics banner asking to connect Claude Code appears only when there is no plan reading at all, since the gauges no longer need the hook.

## 0.12.3

- Fixes plan-usage freezing after the first OAuth success: reading a fresh shared cache no longer rewrites the file (that reset its mtime and blocked further API calls, and could override a newer status-line hook reading). Invalid shared payloads are ignored. Failures other than success back off; expired tokens are detected; the sidebar no longer waits on the network before updating; macOS Keychain lookups time out.

## 0.12.2

- Plan usage (5-hour and weekly) polls Anthropic’s usage API with the local Claude Code login, the same numbers as `/usage`, without requiring Connect. Routes are tried in order: memory, shared temp cache, OAuth API, then stale cache; the status-line hook remains another writer into the same store. Setting `claudeReport.planUsage.enabled` turns the poll off.

## 0.12.1

- Adds Antigravity and Cursor as activity sources next to Claude Code and Codex. Antigravity is read from `~/.gemini/antigravity/conversation_summaries.db` and Cursor from its `globalStorage` `state.vscdb`, both read-only. Antigravity gives sessions, the latest prompt per conversation, agent steps (counted as turns) and projects from the workspace folder. Cursor gives sessions (chats and agent runs), prompts, turns (assistant replies) and projects from the chat's workspace.
- Antigravity shows no token counts, because it stores them in an undocumented format that is not decoded. Cursor token counts are summed when Cursor records them, but recent Cursor versions record none, so Cursor shows prompts and turns, not tokens. Subagent conversations (Antigravity) and sub-agent and best-of-N runs (Cursor) add turns but not sessions or prompts.
- Both new sources need SQLite support: Node's built-in `node:sqlite` in the editor's runtime, or else the system `node` (22.13 or later, or 24) on PATH. Without it, their tabs do not appear. `ANTIGRAVITY_HOME` and `CURSOR_STATE_DB` override the default locations.
- Devin and Windsurf are not supported. Devin runs its agent sessions in the cloud, so there are no local transcripts. Windsurf's Cascade history is encrypted on disk.
- Metrics gets a tab for each source that has data (Claude, Codex, Antigravity, Cursor, All). Projects are merged across sources, and reports can cite prompts from all four.
- Metrics opens on the right tab first. Until you pick a tab, it opens on the editor's own agent (Antigravity in Antigravity, Cursor in Cursor), otherwise on Claude, including in Devin and Windsurf. Your last pick is remembered.
- The five-hour and weekly plan gauges now appear only on the Claude and All tabs. Before, they showed on every tab except Codex.
- Adds a Model section to the Report tab with a Cloud or Local switch. With Local on, it shows the chosen model (or "Auto: best model that fits") and a "Choose model..." link that opens the full model picker in the Connect tab.
- Never starts a local server on its own. When LM Studio or Ollama is not running, a local report asks you to open it (Open, Recheck or Cancel), and the Connect tab shows an Open button. Open runs `lms server start` for LM Studio (opening the app if its service does not wake) or `ollama serve` for Ollama, only after you click it.
- Picks a local model when you have not chosen one: the loaded model, else the largest model that fits in free GPU memory with at least 16k context, else the smallest.
- Before loading a model whose file is larger than the free GPU memory, shows one short note ("<model> is larger than your free GPU memory, so it may run slower.") with Continue or Use <a smaller model that fits>. Models that fit load without asking.
- Removes the hard refusal "This model would exceed the 90% GPU memory budget". A load that really runs out of memory now says so and names models that fit.
- Gives each project card its session titles as context: the titles Claude Code, Codex, Antigravity and Cursor already keep for each session (one line each, newest first, at most 30, redacted). They take at most 15% of the prompt budget and are never quoted as evidence.
- Removes hook copies older than the one in use from `~/.claude-report/runtime/` on startup, along with the unversioned copy from before 0.11.2.
- Antigravity reads prompt text only for conversations in the report window.
- Claude Code subagent transcripts no longer count as sessions or prompts (their tokens and turns still count), so session totals drop to the sessions you started. Streamed replies count their final output tokens and every tool call.
- Redacts more secrets before Cloud mode: quoted or prefixed keys and passwords, Google API keys, GitLab tokens, AWS temporary keys, Basic auth headers, and PowerShell and cmd environment lines.
- Settings and hook files are never written in place: a locked file now fails cleanly instead of risking a half-written settings.json, and the original status line is saved atomically. The hook finds its own data folder, retries locked writes, and leaves no temp files. Chained status lines with quotes, ~ or VAR=value run through the shell.
- Antigravity and Cursor tabs show turns instead of empty token charts, and cache efficiency counts only sources that report cache use. Report active days count days with turns.
- Deep reviews use the configured project and final models, fit a context split within the request budget, and keep only verified batch summaries. Git evidence skips repositories with no known author instead of crediting every commit. Cloud Deep review runs Claude Code installed through npm on Windows.
- Cursor reads bubbles with numeric timestamps, SQLite reads wait up to 5 seconds on a busy database, and a scan that hangs is stopped after 2 minutes.
- The sidebar keeps its tab after Refresh, rescans local servers when Connect opens, shows progress for local changes, and its project switches work from the keyboard.
- Release jobs run read-only except publishing, with exact vsce and ovsx versions.
- The overview and its prompting advice survive replies that put them in two JSON objects or leave out an advice topic, which smaller local models often do. Before, the overview or the advice was silently dropped.
- Picks the name on a report automatically: the Claude profile name, else git user.name, else the Claude email name, else the computer's user name. A report with three or fewer projects is named after them.
- Calmer, shorter messages: confirmations are one line, notices that are not failures are shown as information, and technical detail goes to the Claude Report output log.

## 0.11.2

- Runs in several editors at once. The status-line hook is copied to a folder per version (`~/.claude-report/runtime/<version>/`), so editors on different builds never overwrite each other's copy or a file Claude Code is running. The newest build moves the status line forward; an older build in another editor never moves it back.
- Repairs itself: on startup, a connected editor rewrites a missing hook and repoints the status line if the file it named is gone. The panel counts as connected only when that file exists, and Connect refreshes the files even when the setting is already in place.
- Plan usage no longer depends on the hook alone. When the hook is silent, the five-hour and weekly gauges read the shared usage cache under the system temp folder, newest reading first, ignored once it is older than six hours.

## 0.11.1

- Rewrites the README, which is also the Marketplace page, as a short product page: a cover, a GIF of a report, and four images for plan usage, what you shipped, prompting advice and evidence. The full manual moves to `docs/guide.md`.

## 0.11.0

- Adds an Advice section to Quick and Deep reports, apart from the achievement overview: one strength, one thing to watch and one habit to try, each with where it was seen. Project cards now write a short note on how prompts were phrased, and the advice is built from those notes or from the Deep reviews. Under ten prompts it is labelled a first look, and it never gives scores.
- Adds Learn more links under the advice. They come from a fixed list of official Claude documentation pages, never from the model, and the page shows only those addresses.
- Redesigns the collapsed project rows: an icon, the name, a one-line summary, tokens and prompts, a share bar and the outcome counts. Icons are built-in inline shapes assigned from the project name.
- Adds the `browser-ai-report` skill in `skills/` for people who use Claude in the browser without an IDE. The extension does not use it.

## 0.10.5

- Runs Deep at the selected evidence depth. Haiku reviews cloud projects independently, three at a time, and Sonnet synthesizes their findings in one final report request.
- Reuses identical project reviews from the cache and splits input only when the project evidence exceeds the reviewer context.
- Caps model requests. Deep lists its planned requests before it starts, runs at one depth only, and refuses any request for another depth, an unplanned kind, or past the planned count. A run can no longer repeat every project at every effort.
- Stops Claude Code from respawning without end when its executable cannot be started.
- Rebuilds the report page: a section nav, a totals row, a ranked project list, a usage chart that groups small projects with a data table, a prompting section and an evidence section. It opens in standards mode with UTF-8 and a phone viewport, keeps System, Light and Dark, opens fully for PDF, and meets AA text contrast.
- Labels each example Requested, Recorded or Verified, and counts saved time only for examples with a recorded result. Older reports stay readable.
- Shows the checked excerpt of the user's own words with each prompting finding, with UTC references. Labels the rewrite and project context as model-written.
- Counts only your own messages as prompts: Codex subagent briefs no longer inflate prompt counts or project eligibility, while their tokens still count.
- Lists only commits by the configured Git author. Lists commit dates apart from prompt dates, so a one-day activity summary no longer hides commits on other days.
- Keeps a split project's review summary across batches, ends over-length overview cards at a whole sentence, and keeps prompt IDs out of the synthesis.
- Existing Deep review caches are not reused once, so reviews regain their excerpts.

## 0.10.4

- Adds current Claude plan usage and reset countdowns above the 24-hour and seven-day trends.
- Reads existing local Claude Control usage history when available. Burn-rate estimates require at least 15 minutes of readings in the active quota window.

## 0.10.3

- Expands project cards with editable example details and more room for distinct work, evidence, friction and next steps. An evidence-rich project can get one expansion pass when its draft is short.
- Charts Claude's five-hour plan usage over 24 hours and weekly usage over seven days. Shows reset timestamps and preserves gaps in recorded readings.

## 0.10.2

- Plans Deep reviews from the model context, preserving user wording and splitting by session only when needed.
- Runs Deep through the chosen evidence level and reuses earlier findings when their source fingerprints match.
- Excludes known injected browser and editor context from the writing review and checks evidence excerpts against the cited prompt.

## 0.10.1

- Fixes Report depth and AI time estimates switches. Adds optional custom report dates and opens reports only when selected.

## 0.10.0

- Adds Quick and Deep report depth. Deep runs a separate per-project writing and prompting review with a local preflight, three evidence levels, and automatic batching.
- Adds subtle gradient fills to the three overview cards and moves manual time entry to editing a saved report example.

## 0.9.8

- Restores optional AI estimates for example times and savings, with labels that distinguish them from user-supplied time.

## 0.9.7

- Reads user prompts from newer Codex transcript records so projects with Codex activity appear in the Report tab.

## 0.9.6

- Adds List and Flow views to live report progress, with completion time, Open report, and a retry action for partial runs.

## 0.9.5

- Sizes the context for new local model loads using current VRAM and a 90% GPU memory target. Larger contexts can carry more report evidence.

## 0.9.4

- Adds a saved report menu for exporting, revealing or removing exported copies, hiding and restoring runs, and moving saved reports to Trash.
- Lets you edit project cards, retry failed projects, enhance selected projects or the whole report, and compare a revision with its parent. Enhancement has per-run cloud and local model controls.
- Saves a private redacted evidence sample for each run and tracks its original date cutoff. Adds cancellation and a runtime log with stage and model timings and context size when available.
- Gives expanded project cards more room for examples and evidence. The monthly overview now prioritizes sustained work across days. Report generation saves project drafts directly after validation.

## 0.9.3

- Exports reports in month folders as `Report_MM-DD-YYYY_HH-mm-ss_name.html`.
- Adds a System, Light and Dark theme selector in the report header.
- Adds dated Git evidence from available local refs and tighter evidence-review instructions for local models.

## 0.9.2

- Keeps projects visible during refresh and discovers local models in a background worker.
- Local generates the full report on the selected server, with one project at a time and model-specific thinking controls.
- Saves each run with its own timestamp, shows project failures, and uses time supplied in the Report tab.
- Adds Claude, Codex, and All filters to the Metrics header. Codex local activity can also contribute to reports.

## 0.9.1

- Fixed New session doing nothing. It used the Claude Code command that only tells an open panel to start over. It now opens a fresh conversation in the Claude Code extension, whether or not a panel was open, and never falls back to the command line while that extension is installed.

## 0.9.0

- Connect tab: a Report model block with a Cloud | Local switch. Cloud shows Haiku and Sonnet. Local reveals the LM Studio | Ollama swap, your GPU and the models with their context limits. The separate "Use for project summaries" switch is gone, the mode is the switch.
- A label such as "too big" no longer wraps onto two lines.
- Documentation: a rewritten README with screenshots, and guides for how it works, reports, local models, privacy, troubleshooting and releasing. Contributing guide, code of conduct, issue and pull request templates, and a CI workflow.

## 0.8.3

- Fixed `EPERM: operation not permitted, rename ... settings.json`: on Windows another program can hold settings.json open. The write is retried briefly and then done in place, and the temp file is always removed.
- Local model requests always ask for thinking off. A server that rejects those flags is asked again without them before the schema is dropped.

## 0.8.2

- Local model: the token budget starts at 4,000 and a reply cut off by the limit is retried once with double, since one rambling run in eight hit the old 1,800 limit.

## 0.8.1

- Fixed the local model switches and engine picker doing nothing: the editor refuses to save a setting its manifest cache does not know yet, which happens right after installing a new version. Choices now live in `~/.claude-report/prefs.json`.
- The Local model block is collapsed when the sidebar loads and only looks for servers when opened.
- The loading screen stays up for under a second on a cold start so it can be seen.

## 0.8.0

- Local model: Connect detects LM Studio and Ollama, lists their models with the largest context each fits on your GPU, and can write the per-project summaries locally. If the server is down you are told, nothing falls back to Claude silently.
- The 5h and 7d readings now survive a restart. Claude Code only sends them after a session's first response, so the last good values are kept until the window resets, and the tooltip says how old they are.
- Project cards written by the local model are marked "local draft".
- The report prompts no longer contain example values a small model can copy (project name, time estimates).

## 0.7.0

- Connect tab redesigned: a Connection block with a state badge and plain buttons, and a Bottom bar block that lists where each number comes from and how old the last reading is.
- Refresh now reloads the extension: caches dropped, status bar and sidebar page rebuilt, data read again. New Reload and Restart Extension commands.
- A loading screen with the Claude Report logo while the sidebar reads your sessions. Sessions and the connection now appear before the slower scans finish.
- New logo (media/logo.svg).
- Corrected the docs: Claude Code in VS Code does run the status line command.

## 0.6.1

- The Report tab is redesigned as one clear flow: Projects, Output (format, preview, save, email) as switches, a full-width Create button that says how many projects, then a progress bar with a status per project, and saved reports with an export link.

## 0.6.0

- Resuming a session from another folder or editor now works: it opens a terminal in that session's own folder and runs `claude --resume`. Only sessions from the open folder use the Claude Code panel, which cannot find the others.
- The status line Claude Code shows in the terminal is now a coloured line of its own (project, model, context, 5h, 7d) when no other status line is chained.
- Connect shows Remove old status line when the program a previous status line ran has been uninstalled.
- The output panel records what the bottom bar shows, to help diagnose a missing bar.

## 0.5.0

- New Sessions tab, first and always the one the sidebar opens on: your Claude Code sessions with a one-click resume, like the Claude Code panel.
- The sidebar follows the editor theme, light and dark.
- The plan usage API is removed completely. The extension makes no network calls. 5h and 7d come only from the status line hook.
- A status line still pointing at the old Companio hook can be moved with one click (Update the hook). Test the hook now checks both folders and hides colour codes.

## 0.4.0

- Every project with prompts can be reported: the 4-prompt minimum is gone.
- After creating, the Report tab can save a copy (Downloads or a folder you pick), preview, and open an Outlook draft with the report attached. HTML or PDF. Saved reports have an export link.
- Status bar moved to the left by default, with explicit item ids. New Diagnose Status Bar command and a Claude Report output panel.
- Print layout and a #print mode so the PDF shows every project card open.

## 0.3.0

First public version, named Claude Report.

- Status bar with ring gauges for 5h and 7d usage, plus model and context.
- Model and context now come from session transcripts, so they work in every IDE. The status line hook is optional.
- Optional plan usage API for 5h and 7d, off by default, behind a confirmation.
- Sidebar with Metrics, Report and Connect tabs. Metrics follows Claude Control's layout.
- Report: choose projects up front, live per-project progress, Haiku workers, Sonnet overview, skills as the instructions, HTML output with a hover-highlight chart.
- Connect: test the hook with the exact saved command.
- Prompts that mention `.env` files or paste env lines are never sent or shown.
- Renamed from the working name Companio. A config from earlier builds is carried over on first start.
