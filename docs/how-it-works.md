# How it works

Claude Report is plain Node with no runtime dependencies and no bundler. This page explains where its numbers come from and how the pieces fit, for people who want to trust it, debug it or change it.

## Data sources

| What you see | Where it comes from |
| --- | --- |
| Sessions list | `~/.claude/projects/*/*.jsonl` (the title is the latest `ai-title` record, else the first prompt) and `~/.claude/sessions/*.json` (a session is running when its process is alive) |
| Metrics, daily chart | Claude Code JSONL transcripts and Codex rollouts. Supported token counts, user prompts, models and tool data come from timestamped records |
| Model and context in the status bar | The newest transcript for the open folder: the last assistant turn's model and its prompt size over a 200k window (1M once a turn exceeds it). This is a heuristic |
| 5h and 7d usage | Several routes, newest wins: OAuth plan-usage poll (`src/plan-usage.js`, same as `/usage`), shared temp cache, and the status-line hook (`bin/hook.js`). `src/live.js` keeps timestamped samples and resets for the Metrics charts |
| Report text | The selected CLI subscription or local model |

Scanning and rendering use local files. Cloud generation delegates to the selected, signed-in CLI. Local generation sends requests to the selected localhost model server.

## Plan usage routes

```mermaid
flowchart LR
  tick[Status bar / Metrics refresh] --> PU[plan-usage.getUsage]
  PU --> mem[Memory TTL]
  PU --> shared[Shared temp cache]
  PU --> api[Anthropic OAuth usage API]
  PU --> stale[Stale shared / last good]
  api --> shared
  mem --> L["~/.claude-report windows + history"]
  shared --> L
  api --> L
  stale --> L
  CC[Claude Code status line] --> H[hook.js]
  H --> L
  L --> SB[Status bar and Metrics gauges]
```

- **Default on.** Setting `claudeReport.planUsage.enabled` controls the OAuth poll. No prompt: it reuses the Claude Code login already on the machine, like Claude Control.
- Routes are tried in order: fresh memory → fresh shared cache → OAuth API (if a token exists) → stale shared/last good. The status-line hook remains a parallel writer into the same store.
- API-key-only Claude Code logins have no OAuth token; gauges then need the hook or another tool writing the shared cache.

## The status line hook

```mermaid
flowchart LR
  CC[Claude Code] -- "status line JSON on stdin" --> H[hook.js]
  H -- "writes" --> L["~/.claude-report/live/*.json\nwindows.json, usage-history.json"]
  H -- "passes the same input to" --> C[your previous status line]
  C -- "its output is shown" --> CC
  L --> SB[status bar and Connect tab]
```

- **Connect** copies `bin/hook.js` and `src/live.js` to `~/.claude-report/runtime/` and points `statusLine` in `~/.claude/settings.json` at that copy, using the absolute path of your Node. The copy is outside the extension folder so an extension update cannot orphan it. A backup `settings.json.claude-report.bak` is written once.
- If you already had a status line, its command is saved in `~/.claude-report/config.json` and the hook runs it with the same input and prints its output, so your display does not change. If that program has been uninstalled, the hook prints its own coloured line instead and Connect offers to remove the dead entry.
- The hook never fails: bad input or a missing folder produces an empty line, never an error.
- The 5h and 7d windows belong to the account. Claude Code sometimes sends a reading without them (for example right after a restart), so the last good values are kept in `windows.json` until the window resets.
- **Test** runs the exact saved command with a sample reading and tells you whether it ran, what it printed and whether it saved a reading.

## The report pipeline

```mermaid
flowchart TD
  A[scan the selected dates] --> B[you pick projects]
  B --> C["per project: skill + that project's redacted prompts"]
  C -->|Cloud| D["Selected signed-in CLI and project model"]
  C -->|Local| E["LM Studio or Ollama, JSON schema"]
  D --> F[project cards]
  E --> F
  F -->|Quick| G[write the period overview]
  F -->|Deep| J["review each project at its selected evidence depth"]
  J --> K["synthesize overview and prompting findings"]
  G --> H[render and save the report]
  K --> H
  H --> I[open or export HTML or PDF]
```

- The scan runs in a worker thread so the editor stays responsive.
- Report scans pair eligible prompts with preceding assistant text from Claude Code, Codex and Cursor. Claude Code contributes the last assistant text or an away summary and recognises human queued messages. Codex uses final-answer messages with task completion as a fallback. Cursor uses the preceding assistant bubble and marks steering prompts. Antigravity contributes user activity from its index.
- Quick uses up to 12 redacted exchanges per project, clipped to 300 characters each and about 10% of the evidence budget. Deep uses up to 30, clipped to 600 characters and matched to the prompt batch. Model requests label replies as claims and ask for observations about the user’s response.
- Cloud project cards and reviews use up to three workers. The overview model receives the cards and, for Deep, the validated project findings. Local project requests run one at a time. Each project shows `queued`, `gathering`, `working` and `done` or `failed` in the sidebar.
- Cloud CLIs run in a dedicated temporary workspace with temporary or ephemeral session flags where provided. The activity scan skips report workspace sessions.
- The cloud discovery worker checks eligible CLI sign-ins, models and available quota readings. Subscription estimates use the report workload and, where supported, recent local measurements for the user's quota windows.
- Project names come from the Git root of the session's folder. A session started in your home folder is called `home`. If the folder has no Git root, its own name is used. A Git commit is supplementary evidence for an eligible project.

## Token usage and plan limits

Claude Report tracks actual token counts for both **report runs** (Create, Enhance, Deep, Retry, and editor Ask) and recent **coding sessions** (Claude Code and Codex), and compares them against 5-hour and weekly plan percentage changes.

### What is counted

- **Per-request and per-turn tokens:** Every supported reply records `input`, `output`, `cacheRead`, and `cacheCreate` token counts, grouped by provider, model, and effort (`src/usage-ledger.js`).
- **Report runs:** `src/report-runtime.js` collects real token counts emitted through `onTokenUsage` for every model request, including failed requests (if the CLI reported usage before failing) and cancelled runs. Requests that return no usage are counted under `unreported`; estimated tokens are never substituted. Local model runs record token totals only, with no plan usage.
- **Coding sessions:** `src/session-usage.js` scans the last eight days (matching plan-history retention) of Claude Code transcripts (`~/.claude/projects/**/*.jsonl`, deduplicating streaming assistant chunks by message/request ID like `src/scan.js`) and Codex rollouts (`~/.codex/sessions/**/rollout-*.jsonl`, reading cumulative `total_token_usage` deltas or `last_token_usage`).

### Model weights, effort multipliers, and cache weights

Raw token totals do not affect plan limits equally, so counts are converted to weighted units (`weightedUnits` in `src/quota-calibration.js`):

```text
units = modelWeight × (input + 0.1 × cacheRead + 0.25 × cacheCreate + 5 × effortMultiplier × output)
```

- **Model weights (`modelWeight`):** Claude Haiku `0.3×`, Sonnet `1×`, Opus `3.5×`; Codex mini `0.3×` (standard `1×`); Muse Spark `0.5×`, Wonder `2×` (standard `1×`); Antigravity Flash/Argon `0.2×`, Neon/Hydrogen `2×`, Opus `2.5×` (standard `1×`).
- **Effort multipliers (`effortMultiplier`):** Report runs apply the selected reasoning effort (`low` `1.0×`, `medium` `1.4×`, `high` `2.0×`, `xhigh` `2.5×`, `max` `2.8×`, unspecified `1.2×`). Transcript turns do not record effort and use `1×`.
- **Cache weights:** Cache reads weigh `0.1×` and cache writes weigh `0.25×`, while effort-scaled output weighs `5×`. A session or run with heavy cache reads can therefore show a large raw token count while moving the plan percentage by only a small amount.

### Calibration vs measured before/after readings

Each report run and session shows token-based estimates alongside measured plan movement when available:

- **Calibrated estimate (`estimatePct` / `estimateRange`):** Empirical calibration (`calibrateClaude` / `calibrateCodex`) computes `p25`–`p75` weighted units per `1%` from past rising quota spans. Units are divided by those bounds with an uncertainty factor (`1.25×` with 4 or more samples, `1.5×` with fewer) to produce a `[lo, hi]` percentage range. When no calibration samples exist, the estimate is omitted (`quota impact unavailable`).
- **Measured change (`measureWindow`):** Report runs snapshot the active 5-hour and weekly quota windows at start and refresh after completion (with up to a 5 s timeout). A measured delta is reported only when both readings belong to the **same window** (matching `resetsAt`), `after >= before`, and the post-run reading was observed at or after `endedAt`.
  - **`stale`:** The after-run reading is older than `endedAt` (for example, when a refresh timed out or no new reading arrived).
  - **`reset`:** `resetsAt` changed or `after < before` — reported as `window reset during run`, measuring only within a single window.
  - **`granularity`:** Plan readings are whole percents, so a `0–1%` change is shown as `<1%`.
  - **`missing`:** No before/after readings exist (for example, the status line is disconnected and `claudeReport.planUsage.enabled` is off — `measured unavailable — connect the status line`).

### Attribution and unexplained account usage

- **Report runs:** `readClaudeTurnEvents` scans non-report Claude Code turns between `startedAt` and `endedAt` (skipping the temporary `claude-report-work` / `ide-companio-work` workspace). Measured change is split by weighted units: `delta × ownUnits / (ownUnits + otherUnits)`, noting concurrent local activity when `otherUnits > 0`.
- **Plan windows and coding sessions:** `planWindows` groups each session's units into 15-minute slots and matches them against rising spans in Claude `readPlanHistory` (up to 8 days) or Codex rollout `rate_limits` (`primary` 5-hour / `secondary` weekly windows). Within each window, measured `deltaPct` (after subtracting any unexplained excess) is divided across active local sessions and report runs proportionally by units. Sessions older than the 8-day history keep token totals and calibrated estimates only.
- **Not seen on this computer:** When a window's measured `deltaPct` exceeds the high bound of the local token estimate (`estimatedLocal[1]`), or when no local units were recorded during that span, the difference is reported as **Not seen on this computer** (account usage from `claude.ai`, desktop apps, or other devices) and is never assigned to a local session.

### Caveat

All report usage details and **Metrics → Plan windows** display the shared caveat:

> Plan % counts all use of your account, including claude.ai and other devices. Readings are whole percents and refresh when the status line or usage poll runs. Model weights are approximate.

## Layout of the code

| Path | Role |
| --- | --- |
| `extension.js` | Activation, status bar, sidebar host, commands, report flow |
| `template/panel/` | The sidebar page: `shell.html` (tabs, Sessions, Report, Connect) and the Metrics tab port |
| `template/report.html` | The report page, filled from one JSON block |
| `skills/` | The instructions given to Claude for the report |
| `src/scan.js`, `src/codex-activity.js`, `src/scan-worker.js` | Transcript scan, project attribution, redaction and environment-file filtering |
| `src/sessions.js`, `resume.js` | Session list and where to resume one |
| `src/generate.js`, `src/overview.js`, `src/claude.js`, `src/local-report.js` | Writing the report |
| `src/cloud-providers.js`, `src/cloud-scan-worker.js`, `src/quota-estimate.js`, `src/quota-calibration.js` | Cloud sign-in discovery, model runners and subscription impact estimates |
| `src/deep-review.js`, `src/deep-stages.js`, `src/deep-git.js` | Prompt evidence, context budgeting, source fingerprints, and independent project reviews |
| `src/report-store.js`, `src/report-management.js` | Saved runs, revisions, evidence and export history |
| `src/local-models.js` | Detecting LM Studio and Ollama, GPU memory, context limits |
| `src/transcript-live.js`, `live.js`, `live-merge.js`, `plan-usage.js`, `statusbar.js` | Live numbers, plan-usage poll and the status bar items |
| `src/install.js`, `atomic.js`, `bin/hook.js` | Installing the hook, safe file writes, the hook itself |
| `src/export.js`, `mail.js` | PDF, saving, Outlook draft |
| `design/` | Preview builders and sample data for screenshots |

## Resuming a session

Claude Code stores a session under the folder it ran in and can only find it again from that folder. A session from the folder you have open resumes in the Claude Code panel (`claude-vscode.primaryEditor.open`). Any other session opens a terminal in its own folder and runs `claude --resume <id>`, which works whichever editor created it. If the Claude Code extension is not installed, New session and Resume use a terminal too; if it is installed, they never fall back to the command line.
