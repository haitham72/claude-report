# Privacy

Claude Report is built to work on your computer. This page lists exactly what it reads, writes and sends, so you can decide whether to use it, and what to check before you share a report.

## What it reads

| File or place | Why |
| --- | --- |
| `~/.claude/projects/**/*.jsonl` (Claude Code transcripts) | Token counts, tool calls, working hours, models, the model and context for the status bar, session titles, and the prompts you typed (for the report). For **Sessions** usage chips and **Metrics → Plan windows**, only token counts (`input`, `output`, `cacheRead`, `cacheCreate`), model IDs, and timestamps are read |
| `~/.codex/sessions/**/rollout-*.jsonl` (Codex activity, or `CODEX_HOME` if set) | Token counts, models, and prompts for reports and metrics. For **Sessions** usage chips and **Metrics → Plan windows**, only token counts, model IDs, timestamps, and rate-limit percentages/resets are read |
| Available local Git refs for report projects | Repository names, commit IDs, dates and redacted subjects within the reporting period, limited to your configured Git author email when one is set |
| Selected project Git diffs and root README.md or CLAUDE.md | Deep Medium adds relevant filenames and context excerpts. High adds selected changed lines |
| `~/.claude/sessions/*.json` | Which sessions are running |
| `~/.claude/settings.json` | Whether the hook is connected, and its previous status line |
| `~/.claude/cursor-claude-control/usage-history.json` when present | Reads timestamps and plan usage percentages for Metrics. The source file is read-only |
| `~/.claude/.credentials.json` or the macOS Keychain entry `Claude Code-credentials` | Local Claude Code login token, used only to call Anthropic’s plan-usage API (same as `/usage`). Never logged or copied elsewhere. Off via `claudeReport.planUsage.enabled` |
| `%TEMP%/claude_oauth_usage.json` (or `$TMPDIR`) when present | Shared plan-usage cache written by Claude Code status tools, Claude Control, or this extension |
| `~/.claude.json` | Only the part of your account email before the `@`, to show a username on a report. The address itself is never stored or sent |
| Native CLI status, model lists, and local sign-in files for the supported cloud hooks | Read-only checks verify the login mode, available models, and quota readings where the CLI provides them. Local auth metadata may be stored in credential files. The extension records the sign-in status and omits credential values from logs, preferences, and reports |
| Local Claude Code and Codex token usage and quota history | Matches token totals with recent changes in quota utilization for the report impact estimate. The calculation uses token counts, models, timestamps and quota readings |
| `nvidia-smi` output | GPU name and memory, to estimate local model limits |
| `localhost:1234` and `localhost:11434` | Only when you choose Local: the model list from LM Studio or Ollama |
| The process list (`ps`, or PowerShell on Windows) and `~/.gemini/<app>/daemon/hub_*.json` | Only to find Antigravity's local language server: the command line is redacted before any log, and the CSRF token is kept in memory, never written, logged, or posted |
| POST to `127.0.0.1` on the language server's own port | Current Antigravity quota pools, credits, and plan tier. Localhost only, HTTPS first with HTTP fallback. Off via `claudeReport.antigravityQuota.enabled` |
| `~/.gemini/antigravity/{brain,conversations}/` (then `antigravity-ide`, then `antigravity-cli`) | Directory sizes only, for the cache line. Symlinks are not followed. Nothing is changed or deleted |

Report evidence comes from prompts, activity counts, Git commit metadata and time you supply.
During a report scan, the extension also samples preceding assistant replies from Claude Code, Codex and Cursor. It strips code fences, diff lines and long paths, applies the same secret redaction, discards environment leaks and clips the reply. Those excerpts may go through the selected model hook and be saved locally in `report-evidence.json` for enhancement and project-level Ask. Report data, HTML and PDF carry paraphrased interaction findings.

## What it writes

Claude Report keeps its working files under `~/.claude-report/`.

- `live/`, `windows.json`, `usage-history.json`: model, context, plan usage and working folder from the status line and/or the plan-usage poll. The trend history stores timestamps, plan percentages and reset times for up to eight days. No prompts.
- `antigravity-history.json`: at most one used-percentage reading per quota pool every 5 minutes, kept for eight days. No prompts, no account email, no tokens.
- `%TEMP%/claude_oauth_usage.json` (or `$TMPDIR`): last plan-usage payload shared with other local status tools. Only the five-hour and weekly utilization (and reset times) are written.
- `scan-cache.json`: the last Metrics and project list, so the sidebar shows them at once after a restart while a new scan runs. Project names, folders, counts and token totals; no prompts. Ignored once it is two days old.
- `config.json`: your previous status line command, kept so it can be restored.
- `prefs.json` keeps your Cloud or Local choice, selected cloud hook and models, local engine, model, any previously entered time evidence, and remembered project aliases and kept project comments (`note`, up to 600 characters) under `project.profiles` (keyed by stable project ID). User-entered alias strings and project comments are passed through `scrubDeep` before saving, and `project.profiles` itself is never exported into HTML or JSON report data beyond the project's displayed `name` in that report. New time entries are saved with the report example.
- `runtime/`: a copy of the hook script.
- `reports/<month>/runs/<timestamp>/` holds `report.html`, `report.json` and `reports.json` for each run. Legacy reports may be stored directly under the month.
- A saved run can also keep a private redacted sample of up to 60 prompts per project, and `report-metadata.json` stores the original date cutoff, cloud hook, workload estimate, model and runtime details, parent revision, a snapshot of project comments (`projectNotes`), any applied **Ask** revision metadata (`revisions`, whose `usage` stores only the model ID and token counts), and actual run token/quota accounting (`actualUsage`, storing only provider, model IDs, token counts, timestamps, and quota comparison numbers). Archive status and successfully exported copy paths are stored alongside the run. These records are separate from the HTML, PDF and report data you share; `projectNotes`, `revisions`, `actualUsage`, **Sessions** usage, and **Plan windows** data are never placed in report `data` or exported in `report.html` or `report.json` files.

And, only when you press **Connect**, one change to `~/.claude/settings.json`: the `statusLine` entry. A backup `settings.json.claude-report.bak` is written once, and **Disconnect** puts your previous entry back. A saved copy or PDF goes to the folder you chose, and an email draft is only opened, never sent.

## What it sends

Model requests are made when you confirm **Create report**, **Enhance report**, **Retry failed projects**, **Run Deep prompting review**, or **Ask** in the report editor, using evidence for the projects selected for that run.

**Ask in the report editor** runs only through a connected cloud hook (never in Local mode). Report-level **Ask** sends only the period, overview, and project cards (plus any project comments as `userContext`) along with your one-off instruction (up to 300 characters, scrubbed with `scrubDeep`)—never prompt text. Per-project **Ask** sends that project card, its comment (`note`, max 600 chars, scrubbed with `scrubDeep`), and up to 60 saved redacted prompts when available.

**Deep prompting review** asks for separate confirmation after counting and planning locally. Low sends redacted user messages. Medium includes relevant filenames and project context in the same project review. High also includes selected inline diff excerpts. The final synthesis receives the project cards and validated review findings. The exported revision includes findings, timestamp references, filenames and available line ranges. The private `~/.claude-report/deep-review-cache/` stores source fingerprints, check times and project findings for reuse. Raw Deep messages, inline diffs and documentation excerpts are excluded from the cache, synthesis input, and exported report.

- **Cloud mode** sends redacted prompts, activity totals and summaries of available Git evidence through the selected CLI using its existing subscription sign-in. Each run uses a dedicated temporary workspace with ephemeral or no-session flags where supported.
- **Local mode** sends the project and overview inputs to the model server on this computer.

When an overview is generated, its input contains the project summaries and activity coverage across the period. Remembered project aliases are used as the project's name in prompt context when generating or enhancing reports, and saved project comments (`note`, max 600 chars, scrubbed with `scrubDeep`) are sent as `userContext` / instruction text to the selected cloud hook only when using **Ask**, **Create report**, **Enhance report**, or **Run Deep prompting review** (or to the local model server for Create, Enhance, or Deep in Local mode). Enhancement uses the saved sample where available. For an older run, it can rebuild evidence from activity still available for the original report period.

**Plan usage** (Metrics gauges and status-bar 5h/7d), when `claudeReport.planUsage.enabled` is on (the default), sends your existing Claude Code login token to `api.anthropic.com/api/oauth/usage` over HTTPS — the same endpoint `/usage` uses. The token is read locally and never stored by Claude Report. Turn the setting off to stop those requests; gauges then rely only on the status-line hook and any shared cache already on disk. API-key-only logins have no OAuth token, so this path stays empty.

**Cloud hook discovery** can run native CLI commands for account status, available models or quota. The provider may receive a signed-in account request from its CLI. Discovery uses zero model turns and does not send report evidence. There is no Claude Report telemetry, analytics or account.

## What is removed before sending

- Prompts that mention a `.env` file, or paste two or more `KEY=value` lines, are dropped completely.
- Text that looks like an API key, bearer token, JWT, private key, password, a password inside a URL, or an email address is replaced with `[redacted]`.
- Model report text is scrubbed again with the same rules before it is saved or shown.

Redaction is pattern based. Review the text, project names and commit subjects before sharing a report.

## Reports are estimates

Report examples display any time you supply for a task. The **AI time estimates** option can add model estimates for other examples.

## Removing everything

To remove an individual run, use **Delete saved report** in the Report tab. It moves the saved report and its private evidence to Trash. Exported copies stay in their destination folders and can be managed separately from the saved report menu while the run is still available.

To remove all extension data, press **Disconnect** on the Connect tab, uninstall the extension, and delete `~/.claude-report/`. Remove any copies kept in your export folders or Trash separately. To report a security problem, see [SECURITY.md](../SECURITY.md).
