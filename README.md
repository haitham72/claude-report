<p align="center"><img src="media/marketplace/cover.png" alt="Claude Report tracks AI usage and creates one-page monthly reports from Claude Code, Codex, Antigravity and Cursor."></p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=haitham72.claude-report"><img src="https://img.shields.io/visual-studio-marketplace/v/haitham72.claude-report?label=VS%20Code%20Marketplace" alt="Marketplace version"></a>
  <a href="https://open-vsx.org/extension/haitham72/claude-report"><img src="https://img.shields.io/open-vsx/v/haitham72/claude-report?label=Open%20VSX" alt="Open VSX version"></a>
  <a href="https://github.com/haitham72/claude-report/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center"><img src="media/marketplace/dashboard.png" alt="The Claude Report Metrics tab opens with a card for your last 30 days: total tokens, cost at API prices, a day-by-day token chart with weekly resets, sessions, messages, file edits, active days, time spent, models and a Claude and Codex split, with source filters for Claude, Codex, Antigravity and Cursor."><br><em>See your last 30 days of AI coding at a glance, tracked locally in your editor.</em></p>

Claude Report shows your Claude Code, Codex, Antigravity and Cursor usage inside your editor and turns a month of sessions into a one-page report on what you shipped, time saved, what got in the way, and next steps. It works in VS Code, Cursor, Windsurf, Antigravity and other Open VSX editors.

<p align="center"><img src="media/marketplace/metrics.png" alt="The Claude Report sidebar Metrics tab shows five-hour and weekly plan usage with reset times, burn rate, 24-hour and 7-day trend charts, and usage bars in the status bar."><br><em>Check your Claude plan usage, burn rate and trend without leaving the editor.</em></p>

<p align="center"><img src="media/marketplace/report.gif" alt="A sample one-page report opens Details, then edits an item in What didn’t work and applies a comment to a Next month item with Sonnet."><br><em>Open Details, then edit and comment directly on the one-pager.</em></p>

<p align="center"><img src="media/marketplace/report.png" alt="One-page monthly report with a colour-coded project strip, three timed examples with sources and speed-up bars, next steps, and a comparison with the previous month."><br><em>Share one page with the work, timing, and next steps.</em></p>

<p align="center"><img src="media/marketplace/advice.png" alt="Coaching inside Details shows a strength, a point to watch, and a habit to try."><br><em>Open Details for coaching and project evidence.</em></p>

## Also included

- **Sessions:** browse your Claude Code history and resume any session in its own folder.
- **Digest:** a Last 7 days card with sessions, messages, tokens, edits, active days, and top projects.
- **Search and memory:** filter sessions, search prompt text, open timelines with copy-context, and optionally carry coaching forward.
- **Status bar:** model, context, and five-hour and weekly usage as small bars.
- **Tidy sidebar:** sections fold from their headings, and long lists show the first rows with the rest behind a scrollable "more".
- **Cloud or local:** choose a signed-in CLI and its models to write your report, or use LM Studio or Ollama on your machine. Cloud previews estimate the share of your subscription when local quota history supports it and show the expected workload otherwise.
- **Export:** save reports as HTML or PDF.
- **Private:** reads local transcripts, redacts common secrets, no telemetry.

## Supported agents

| Agent | What is read | Tokens |
| --- | --- | --- |
| Claude Code | Local transcripts | Yes |
| Codex | Local session rollouts | Yes |
| Antigravity | Conversation index (read-only) | No |
| Cursor | Chat state database (read-only) | Only when Cursor records them |

Antigravity and Cursor need SQLite support: the editor's built-in `node:sqlite`, or `node` 22.13+ or 24 on your PATH. Devin (cloud sessions, no local transcripts) and Windsurf (encrypted history) are not supported.

## Get started

1. Install **Claude Report** from the Extensions view.
2. Open **Claude Report** in the activity bar to see Sessions and Metrics.
3. Plan gauges use your Claude Code login automatically. Optional: open **Connect** to add the status-line hook as another source (needs Node.js).
4. In **Report**, choose a date range, select projects, and expand your cloud hook to choose models. Review the usage estimate before pressing **Create report**.

[Full guide](docs/guide.md) · [Privacy](docs/privacy.md) · [Troubleshooting](docs/troubleshooting.md) · [Changelog](CHANGELOG.md)

Independent project, not affiliated with Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic, PBC. Images use invented data. Metrics layout adapted from [Claude Control](https://github.com/lucasdonordeste/claude-control) by Lucas do Nordeste.
