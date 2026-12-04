# Plan: Claude Report progress visibility + stale handoff cleanup + unslop

## Scope

- Repo: `G:\Haitham\VsCode\ide-companio` (`claude-report`, current **0.12.10** enhanced release candidate; pushed source baseline **0.12.9**; no Marketplace upload completed).
- Problem: **Metrics → 5-hour limit · what used it** had no visible progress bar in the initial pasted state, especially Claude `Current session · 68% → 68%`, `HHAV... ≈61–131%`, `Projects ≈2.8–6.1%`, `This week · 3% → 3%`, and Codex `Current session · 0% → 100%`, `HHAV... 100%`.
- Minimal progress fix has been applied locally: empty `pw-bar` now renders `pw-empty` + `No measured change`; no fake progress; `estimated` stays label-only.
- **New task `unslop`:** lower UI sloppiness; reduce verbose logs/texts; fix color semantics; keep all truthfulness requirements. `unslop` implemented in `0.12.10`.
- No commits or secrets. `0.12.10` VSIX built locally; Marketplace upload **not completed** because no `VSCE_PAT`, no local `vsce` login, and no pushed `v0.12.10` tag on a committed `origin` release. No real transcript data or `.env` reads.

## Stale plan / handoff cleanup

Remove stale handoffs/plans only; keep source docs and tests.

- `HANDOFF.md` was **stale** and git-ignored. It said old `0.12.6` / `0.12.8` installed copies, old `feat/report-editor-and-usage`, "uncommitted", old `381/381` / `402/402` test counts, and old phase work. It has been removed. Current local build is `0.12.10-local.1`; pushed source baseline is `origin/main` = `v0.12.9`; tests are `430/430`. `CLAUDE.md` says to read `HANDOFF.md` "when the file exists", so no `CLAUDE.md` change is needed.
- `audit-prompt.md` is an audit prompt, not a stale plan/handoff. Keep.
- `docs/`, `CHANGELOG.md`, `README.md`, `CLAUDE.md` are current docs. Keep.
- `src/plan-usage.js`, `src/plan-history.js`, `test/plan-usage.test.js`, `test/plan-history.test.js` are code/tests. Keep.
- No other stale `Plan/` / handoff file exists in this repo. `HANDOFF.md` is ignored by `.gitignore:17`, so removing it does not alter Git history. `PLAN.md` is the current plan.

## Build provenance / local install check

Verified before writing this plan:

- Source repo `G:\Haitham\VsCode\ide-companio`: branch `main`, working tree clean.
- `origin` = `https://github.com/haitham72/claude-report.git`.
- `origin/main` = `00d845b1c6cccbed3370ab4f568ef66e5b97cf77`.
- `v0.12.9` tag peels to `00d845b1c6cccbed3370ab4f568ef66e5b97cf77`.
- Source `package.json` `version` = `0.12.9`.
- Installed local copy found: `C:\Users\h.ibrahim\.devin\extensions\haitham72.claude-report-0.12.9-local.2`, `package.json` `version` = `0.12.9-local.2`.
- `v0.12.9-local.2` corresponds to previous commit `439b385` `Local build 0.12.9-local.2`.
- `git diff 439b385 v0.12.9` changes only `CHANGELOG.md` and `package.json`.
- Checked installed files match current source: `src/session-usage.js`, `src/panel.js`, `template/panel/shell.html`, `template/panel/metrics.js`, `template/panel/metrics.css`.
- Release rule: local builds use upcoming version + `-local.N`; suffixed versions count as older than plain `0.12.9`; don't use plain number for unpublished builds. See `docs/releasing.md:21`.
- `node --test` in `G:\Haitham\VsCode\ide-companio`: **429 passed, 0 failed**.

Conclusion: user's **Claude Report v0.12.9-local.2 is not the current pushed `v0.12.9`**. Functional checked files match; release metadata is stale. Rebuild/reinstall locally if testing current source.

### Current local build

- `package.json` `version` = `0.12.10`.
- `npm run package` produced `G:\Haitham\VsCode\ide-companio\dist\claude-report-0.12.10.vsix`; `dist/` is git-ignored; 77 files; 269.87 KB.
- `node --test`: **430 passed, 0 failed**; `npm run package` passed; `npx @vscode/vsce@4.1.1 ls --no-dependencies` passed; `git diff --check` clean.
- Applied production changes: `template/panel/metrics.js`, `template/panel/metrics.css`, `test/metrics-tab.test.js`, `package.json`. `PLAN.md` added. `HANDOFF.md` removed. No `src/session-usage.js` change; no `.env`, `data/`, transcript, report, secret, or `.vsix` commit. No commit.
- The pasted `Claude Report v0.12.10-local.1` Metrics output is from this local build.

## Root cause

### 1. The `pw-bar` is measured attribution, not `estimated`

`renderWindow` in `template/panel/metrics.js:277-323` builds `.pw-bar`. A `.pw-seg` is emitted only when:

- `proj.attributed > 0` (`template/panel/metrics.js:293-297`), or
- `reportRuns > 0` (`w.reportRuns`, `template/panel/metrics.js:306-310`), or
- `notSeen > 0` (`w.notSeen`, `template/panel/metrics.js:312-316`).

`projSum` counts only `proj.attributed`; `denom = max(deltaPct, projSum + rep + unexp, 1)`. `estimated` is **not** used for bar width. It is used only for the legend label (`template/panel/metrics.js:298-303`): `≈lo–hi%`. Do not render `≈61–131%`, `≈2.8–6.1%`, or similar estimated ranges as measured progress.

### 2. `buildFiveHourUsageWindow` emits zero attribution when nothing measured moved

`src/session-usage.js:534-583`:

- `startPct`, `endPct` from `groupByReset` (`src/session-usage.js:431-457`).
- `deltaPct = max(0, roundTenth(endPct - startPct))` (`src/session-usage.js:540`; `startPct=endPct` ⇒ `0`).
- `estimatedLocal` from token units + calibration (`src/session-usage.js:560`).
- `notSeen` only if `deltaPct > 0` (`src/session-usage.js:561-565`).
- `attributableDelta = notSeen != null ? max(0, deltaPct - notSeen) : deltaPct` (`src/session-usage.js:566`).
- `attributed = totalLocalUnits > 0 && attributableDelta > 0 ? roundTenth(attributableDelta * units / totalLocalUnits) : 0` (`src/session-usage.js:505-515`).
- `reportRuns` only if report units + attributable delta (`src/session-usage.js:567-569`).
- `startPct/endPct/deltaPct/projects/reportRuns/notSeen` returned (`src/session-usage.js:571-582`).

### 3. Pasted Claude state ⇒ empty `pw-bar`; applied `pw-empty`

Initial Claude current session `startPct=endPct=68`, `startPct→endPct` = `68% → 68%`, `deltaPct=0`, `attributableDelta=0`, `notSeen=null`, `reportRuns=null`, project `attributed=0`, but `estimated` may still be `[61,131]` / `[2.8,6.1]`. Original `renderWindow` output: `<div class="pw-bar" aria-hidden="true"></div>`. The `≈...` text remains in `pw-legend`. This was "no measured change", not a data failure.

Applied fix: `<div class="pw-bar pw-empty" aria-hidden="true"><span class="pw-empty-label">No measured change</span></div>`. CSS `.pw-bar.pw-empty` + `.pw-empty-label`. No `.pw-seg` invented. No `estimated` width inference.

### 4. Pasted Codex state should emit a `pw-seg`

Codex current session `startPct=0`, `endPct=100`, `deltaPct=100`, `attributableDelta=100`, `notSeen=null`, `reportRuns=null`, project `attributed=100`. `renderWindow` emits `<span class="pw-seg" style="width:100.0%;background:var(--c0)" ...>`. CSS `.pw-bar { display:flex; height:7px; overflow:hidden; border-radius:4px; background:var(--hair); gap:1px; }` + `.pw-seg { display:block; height:100%; min-width:2px; flex:0 0 auto; }` (`template/panel/metrics.css:85-88`). If Codex still looks empty, inspect computed styles and whether `metrics.css` is inlined (`src/panel.js:11-15` replaces `/*__METRICS_CSS__*/`) and `--c0` is defined (`template/panel/shell.html:22-29`). Pasted rendered text alone cannot prove CSS visibility.

## Semantics decision

Keep existing `pw-bar` semantics honest:

- `pw-bar` = **measured attribution**: what local sessions / report runs / not-seen account usage moved the measured `deltaPct`.
- `pw-seg` = measured attributed share (`attributed`, `reportRuns`, `notSeen`).
- `estimated` = calibrated token estimate label only; not measured movement.
- `startPct`/`endPct` = whole-percent provider readings; `endPct - startPct` is not guaranteed local attribution.
- No fake progress. No `68%` fill inferred from `endPct` inside `pw-bar`. No `estimated` width inference.

## Implementation plan

### Step 0 — stale cleanup

Remove `HANDOFF.md`. Verify no other stale `HANDOFF*` / `PLAN*` / `Plan/` handoff in `G:\Haitham\VsCode\ide-companio`. Keep `CLAUDE.md`, `docs/`, `CHANGELOG.md`, `README.md`, `audit-prompt.md`, and all tests.

### Step 1 — local build hygiene

Do not confuse installed `0.12.9-local.2`, pushed `0.12.9`, previous local `0.12.10-local.1`, and `unslop` `0.12.10`.

1. `git status --short`; ensure no accidental changes after cleanup.
2. `npm test` / `node --test`; currently **430/430**.
3. `npm run package`; produces `dist/claude-report-0.12.10.vsix` for current `unslop` release candidate.
4. Install `dist\claude-report-0.12.10.vsix` in the editor **Install from VSIX...**; reload window.
5. Verify extension version **0.12.10**, not `0.12.9-local.2` / `0.12.10-local.1`.
6. `docs/releasing.md`: local builds use upcoming release + `-local.N`; suffixed versions count as older than plain; don't publish/tag/release unless separately asked.

### Step 2 — make progress explicit without inventing data

Minimal truthful UI fix in `template/panel/metrics.js` + `template/panel/metrics.css`:

1. `renderWindow` builds `segs` first, then:
   - `pw-bar` class `pw-empty` when `segs` is empty.
   - visible `.pw-empty-label` `No measured change`.
   - Keep `estimated` legend as-is.
   - `pw-bar` remains `aria-hidden="true"`; no `aria-valuenow` on hidden attribution bar.
2. If product wants **session progress**, add a **separate** `pw-session` track; do not overload `pw-bar`:
   - `renderSessionProgress(w)` uses `endPct` clamped `[0,100]`.
   - `startPct→endPct` text remains.
   - `.pw-session-track` + `.pw-session-fill` `width:endPct%`.
   - `role="progressbar"`, `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-valuenow="endPct"`, `aria-label="Current session"`.
   - CSS uses existing tokens `var(--hair)`, `var(--accent)` / `usageColor`.
   - Keep `pw-bar` measured attribution separate.
3. If minimal explicit-empty-state only is chosen, **do not** add `estimated` widths. If separate session track is chosen, still keep `pw-bar` measured-only.
4. Accessibility for existing `pw-bar`: currently `aria-hidden="true"`. Keep hidden if decorative; do not add `aria-valuenow` to hidden bar. Session track, if added, carries `progressbar`.
5. Escape all values (`esc`). Keep no inline `on*=`. CSP allows inline styles; `style-src 'unsafe-inline'`; no script changes needed.
6. Keep 15s re-render safe: no new event handlers; no persisted state; generated HTML only.

### Step 3 — CSS

In `template/panel/metrics.css`, adjust `.pw-bar`, `.pw-seg`, `.pw-empty`, and if adding session track `.pw-session*`. Ensure `.pw-seg` keeps `display:block; height:100%; min-width:2px; flex:0 0 auto;`. Keep `.pw-report`, `.pw-unexplained`. No external CSS; `src/panel.js` inlines `metrics.css`. `style-src 'unsafe-inline'`. No CSP changes.

### Step 4 — tests

Extend `test/metrics-tab.test.js`, `test/session-usage.test.js`, `test/shell.test.js` as appropriate; use synthetic names `Alpha`, `Beta`, `2026-folder`. No real projects/transcripts.

`renderWindow` / `planUsageCard` tests:

- `startPct=endPct=68`, `deltaPct=0`, `projects=[{ name:'Alpha', attributed:0, estimated:[61,131], chats:1 }]`, `reportRuns=null`, `notSeen=null`:
  - output `68% → 68%`;
  - no `.pw-seg`;
  - `.pw-bar.pw-empty` or explicit `No measured change`;
  - `≈61–131%` still label-only;
  - no invented `pw-seg` width from `estimated`.
- `startPct=0`, `endPct=100`, `deltaPct=100`, `projects=[{ name:'Alpha', attributed:100, chats:3 }]`:
  - `.pw-seg` `width:100.0%`;
  - `0% → 100%`.
- `attributed=0` + `notSeen>0`: `.pw-seg pw-unexplained`.
- `reportRuns>0`: `.pw-seg pw-report`.
- `estimated` present + `attributed=0` + `deltaPct=0`: no measured `.pw-seg`.
- `endPct` clamped for session track if added.
- Escaping: `<Beta>` escaped.
- Existing `Plan usage card renders 2 providers...` test remains green.

`src/session-usage.js` tests:

- `buildPlanUsage` no movement (`startPct=endPct`) + local tokens but no rising span ⇒ `deltaPct=0`, `attributed=0`, no `notSeen`, `estimated` still present.
- no local units + `deltaPct>0` ⇒ `notSeen=deltaPct`, `attributed=0`, `notSeen` segment.
- `deltaPct>0` + local units ⇒ `attributableDelta` split across `attributed` + `notSeen`.
- report runs isolated.
- `estimated` never becomes `attributed`.

### Step 5 — verification

1. `node --test` (`npm test`); current baseline **430**, no failures.
2. `npm run package`.
3. Reinstall `dist/claude-report-0.12.10.vsix`; reload; confirm `0.12.10`.
4. Manual Metrics check:
   - Claude `68% → 68%`: no fake attributed `pw-seg`; explicit no-measured state; `≈` estimates remain label-only.
   - Claude `3% → 3%` weekly unchanged.
   - Codex `0% → 100%`: `.pw-seg width:100.0%` visible; `100%` label.
   - `Not seen on this computer`, `Report runs`, `Other`, `Earlier`, `This week` unchanged.
   - no real data introduced.
5. Optional computed-style check in webview if Codex case still invisible: `.pw-bar` dimensions, `.pw-seg` `display`, `width`, `background`, `--c0`, `--hair`, inlined CSS, CSP.

## Files likely touched

- Remove: `HANDOFF.md`.
- Create this plan: `PLAN.md`.
- `template/panel/metrics.js` (`renderWindow`, optional `renderSessionProgress`).
- `template/panel/metrics.css`.
- `test/metrics-tab.test.js`.
- `test/session-usage.test.js`.
- `test/shell.test.js` only if shell wiring changes.
- No changes to `src/session-usage.js` unless tests reveal attribution bug; root cause found in rendering.
- No `.env`, no `data/`, no transcripts, no reports, no secrets. `dist/claude-report-0.12.10-local.1.vsix` is generated and git-ignored, not source.

## New task `unslop`

### Goal

Lower UI sloppiness. Reduce verbose logs/texts. Keep UI readable, honest, calm, not denser. User wording: “maybe lower the verbose logs and texts righ?” `unslop` is a new separate task, not proof that `pw-empty` is enough. No fake data, no hidden warnings, no removal of no-data/no-measured states, no hiding `notSeen`, `estimated`, `unknown`, `failed`, `stale`, `reset`, `not reported`, source limits, or plan caveats. **Unslop = remove noise, not truth.**

### New findings from `Claude Report v0.12.10-local.1` Metrics output

**Layout / UI sloppiness**

- Extension header `Claude Report` + `v0.12.10-local.1`; source tabs `Claude`, `Codex`, `Antigravity`, `Cursor`, `All`; `Metrics`; Report and Connect sections also visible. 
- `Metrics` output is dense: `Plan usage`, `Burn rate`, `Trend`, `5-hour limit · what used it`, `Tokens`, `Cache efficiency`, `Daily`, `Tools`, `When you work`, `By model`, `By project`, Report, Connect. `49 more`, `33 more`, `17 more`, `11 more`, `754`, `290`, `191`, etc. `unslop` should reduce visual noise, not data accuracy.
- `Plan usage` currently repeats similar info across `5-hour session`, `Weekly`, `Burn rate`, `Trend`, and `5-hour limit · what used it`. `5-hour session 100%`, `Weekly 41%`, `5-hour 100% used`, `Weekly 41% used`, `5-hour limit ... 68→100`, `This week 3→3`. Need consolidate or clearly label **session vs weekly vs attribution**.
- `5-hour session 100%` + `5-hour limit ... Claude 68→100` + Connect `5-hour 100% used` can look contradictory. Claude `5-hour session` uses latest reading `100%`; `5-hour limit what used it` uses `startPct→endPct=68→100`, `deltaPct=32`. Connect uses `5-hour 100% used`. `notSeen` not shown. Explain labels, not change data.
- `Burn rate 0.0%/h Stable` and `Trend ... 100%/41%` are estimates; `notSeen`. Keep estimate label `Estimate`. 
- `No measured change` `4→4` case from follow-up output is honest; not sloppy. Keep concise.
- `Counted locally; Antigravity and recent Cursor logs do not record tokens.` is truthful source limitation. Keep or move to tooltip, don’t remove.
- `Tokens last 30 days`, `3.2B`, `36.7k`, `16.7M`, `98%`, `16 cache resets, 16 after idle pauses`, `Share of the prompt replayed...`, `Cache reads weigh 0.1×...`, `notSeen`. 
- `Tools 11.3k calls`, `2% failed`, etc. `Report sources...`, `Plan usage appears...`, `This run could bring usage close...`, `rough local estimate`, `Claude Code · haiku · medium per project · sonnet · high overview`, `<0.1%...rough local estimate`. 
- Pasted truncation `0-local.1`, `.1` in Reports/Connect menus might be screenshot truncation; not confirmed code bug. Need DOM/computed layout check before `unslop` CSS. No code change without repro. 
- **Report menu**: `0-local.1`, `Report`, `December 2026`, `Projects`, `4 of 4`, `HHAV...`, `Projects`, `mirsal-motion`, `Temp`, `Model Cloud`, `Output quick · HTML`, `Report depth`, `AI time estimates`, `Date range`, `Format`, `Save a copy`, `Create report · 4 projects`, `Saved reports 16`, `11 more`. 
- **Connect menu**: `.1`, `Connection ~/.claude/settings.json`, `Status line hook Connected`, `Test Disconnect`, `Bottom bar`, `Last reading 42 min ago`, `Report model`, `Cloud/Local`, `Claude Code Team`, `Codex ChatGPT Plus`, `Antigravity`, `Other installed hooks`, `Muse`, `OpenCode`, `Rescan`, `Plan usage appears...`. 

**Color / gradient finding**

- User says current bar is **only blue/green**, should be **green-yellow-red gradient with proper gradient color and moderate saturation**.
- Current `pw-seg` uses `var(--c0)`, `var(--c1)`, etc. project colors; `HHAV` `var(--c0)`, `Projects` `var(--c1)`. `pw-report` uses `var(--accent)`; `pw-unexplained` uses `var(--mute2)`. No `linear-gradient`. 
- `usageColor(pct)` on `.plan-track` is **discrete**: `pct >=90 var(--danger)`, `pct >=70 var(--warn)`, else `var(--accent)`; **not green/yellow/red** for `.plan-track`, **not gradient**. `usageColor` uses `var(--accent)` blue for normal. `trendColor(pct)` on sparklines is discrete `var(--danger)`, `var(--warn)`, `var(--led-on)`, plus `sparkline` `linearGradient` stops, not `pw-bar`. `pw-seg` is not severity-colored. 
- `Plan usage` `.plan-track` uses `usageColor(endPct)`; `5-hour session 100%` red; `Weekly 41%` blue. `pw-bar` uses project `var(--c0/c1)`. 
- `pw-bar.pw-empty` has no segment; `No measured change`. `notSeen`, `reportRuns`, `Other`, `notSeen` etc unaffected. 

### `unslop` implemented in `0.12.10`

- `template/panel/metrics.js`: `progressColor(pct)` returns `hsl(hue,55%,46%)`, `hue=120-1.2*clamped(pct)`. `usageColor` uses it; `trendColor` uses it; sparkline `linearGradient` uses `--progress-*`. `renderSessionProgress(w)` adds `pw-session`; `renderWindow` `pw-seg` uses `sessionColor=progressColor(endPct)`. `pw-report`, `pw-unexplained`, `pw-dot` unchanged. `pw-empty` unchanged.
- `template/panel/metrics.css`: `--progress-green`, `--progress-yellow`, `--progress-red`, `--progress-gradient`; `.plan-track` + `.pw-session` background `--hair`, fill `--progress-gradient`, `.pw-session > span width=endPct%`; `.pw-seg` unchanged sizing. `role="progressbar"`.
- `template/panel/metrics.js`: `Counted locally; Antigravity/Cursor may not report tokens.`; `Cache share replayed instead of re-sent. Higher means cheaper sessions.`
- `template/panel/shell.html`: `Sources: Claude Code, Codex, Antigravity, Cursor. Local on-device; cloud sends redacted prompts.`; `Connect status line or run Test.`
- `src/usage-ledger.js`: `formatUsageDetail` hides zero cache read/write fields; keeps in/out, requests, failed, units, `not reported`, 5h/Weekly, `notSeen`, heavy-cache, `USAGE_CAVEAT`.
- `CHANGELOG.md` `0.12.10`; `package.json` `0.12.10`; `PLAN.md` current; `dist/claude-report-0.12.10.vsix`.
- `node --test` **430/430**; `npm run package` **77 files**; `vsce ls --no-dependencies`; `git diff --check`.
- **Marketplace upload not completed**: `VSCE_PAT` absent; no local `vsce` login; GitHub trusted publishing `vsce publish --oidc` requires `release.yml` on pushed `v0.12.10` tag; no commit/push/tag performed. **Do not claim uploaded.**

### `unslop` recommended semantics

1. Keep **three concepts separate**, don’t merge/unslop away truth:
   - **Session progress**: `startPct→endPct`, `endPct` clamped `[0,100]`. 
   - **Measured attribution**: `pw-bar`, `deltaPct`, `attributed`, `reportRuns`, `notSeen`. 
   - **Calibrated estimate**: `estimated`, `≈`, `notSeen`, `quota impact unavailable`, `not reported`. 
2. **Do not** recolor `estimated` as measured; **do not** infer `endPct` width inside `pw-bar`; **do not** remove `notSeen`. 
3. **Color requirement**: add shared `progressColor` + `pw-session` gradient; do not replace project colors silently. Recommended:
   - `--progress-green: hsl(120 45% 45%);`
   - `--progress-yellow: hsl(48 75% 50%);`
   - `--progress-red: hsl(0 65% 50%);`
   - `--progress-gradient: linear-gradient(90deg, var(--progress-green) 0%, var(--progress-yellow) 55%, var(--progress-red) 100%);`
   - Moderate saturation ~45–75%, not neon `--led-on`/`--danger`. 
   - **Recommended `unslop`:** `pw-session` `role=progressbar`, `aria-valuemin=0`, `aria-valuemax=100`, `aria-valuenow=endPct`, `width=endPct%`, `background:var(--progress-gradient)`. Keep `pw-bar` measured attribution; keep project colors on `pw-dot` unless separately decided. 
   - **Alternative:** recolor `pw-seg` with `progressColor`, but then lose project coloring. Need explicit decision; not implement silently. 
   - `.plan-track` can share `--progress-gradient`, but keep `endPct` and discrete text. `usageColor` can be replaced with `progressColor` only if tests updated. 
   - If user means `pw-bar` only, implement `.pw-seg` recolor, not `pw-session`. Currently no change. 

### `unslop` implementation plan

1. **Inventory strings** in `template/panel/metrics.js`, `template/panel/metrics.css`, `template/panel/shell.html`, `src/usage-ledger.js`, `extension.js`, `docs/how-it-works.md`, tests. Use synthetic render `buildPanelHtml`; don’t use real transcripts. 
2. **UI text pass**:
   - Keep `No measured change`, `Not seen on this computer`, `not reported`, `unknown`, `failed`, `stale`, `window reset`, `quota impact unavailable`, `Claude Code`/`Codex` source limits. 
   - Shorten labels; move long explanations to `title`, `<details>`, or `unslop` tooltip; don’t delete honesty. 
   - Keep `USAGE_CAVEAT` semantics; shorten only if no meaning lost: `Whole-percent readings; all account use; approximate model weights.` But current tests assert full text; update openly. 
   - `Counted locally; Antigravity and recent Cursor logs do not record tokens.` → `Counted locally; Antigravity/Cursor may not report tokens.` Keep `notSeen`. 
   - `Share of the prompt replayed from cache instead of re-sent...` → `Cache share replayed instead of re-sent.` `Cache reads weigh 0.1×...` keep if cache heavy. 
   - `Report sources can include...` → `Sources: Claude Code, Codex, Antigravity, Cursor. Cloud sends redacted prompts.` Keep local/cloud distinction. 
   - `Plan usage appears after...` → `Connect status line or run Test.` Keep troubleshooting. 
   - `This run could bring usage close...` keep. `rough local estimate` → `estimate`, not hide. 
   - `Report runs`, `Other`, `Earlier`, `This week`, `notSeen`, `5-hour`, `Weekly`. 
3. **Logs pass** (`src/usage-ledger.js`, `extension.js`):
   - `formatUsageLine` one-line stays. `formatUsageDetail` per-model rows currently `name effort: N requests (M failed) · in/out/cache read/cache write · units`. `unslop` can cap/fold per-model, hide zero cache fields, keep `failed`, `unreported`, `not reported`, `notSeen`. 
   - `formatWindowComparison` `detail` currently verbose `estimated`, `notSeen`, `other units`. Keep truth; shorten `our activity` / `other local activity`. 
   - `USAGE_CAVEAT` repeated in `formatUsageDetail` and UI; avoid duplicate. Keep once. 
   - `showRuntime` event list + `formatUsageDetail`; condense event log, not remove actual usage; keep `metadata.actualUsage`, `metadata.events`. 
   - Don’t strip `notSeen`, `measured`, `estimated`, `cancelled`, `local`, `not reported`. 
4. **CSS pass**: consistent `usenote`, `cp-note`, `pw-legend`, `plan-sub`, `mute`, `mute2`, `hair`; moderate saturation; no neon; no inline event handlers; `style-src unsafe-inline`; `metrics.css` inlined. 
5. **Tests**: update `test/metrics-tab.test.js`, `test/usage-ledger.test.js`, `test/shell.test.js`, `test/report-host.test.js`. Assert no hidden truth, no fake `.pw-seg`, no `estimated` as measured, gradient variables, `role=progressbar`, no `on*=`. 
6. **Build**: `node --test`; `npm run package`; next local `0.12.10-local.2`; reinstall; manual check. 

### `unslop` acceptance

- UI is shorter but no `notSeen`, `estimated`, `no data`, `no measured`, `not reported`, `unknown`, `failed`, `stale`, source limits, or caveats are silently removed. 
- `pw-bar` remains measured attribution. `pw-session`, if added, is session progress. `estimated` remains label-only. 
- `No measured change` remains for `startPct=endPct`, no `.pw-seg`. 
- Color requirement satisfied with green-yellow-red `linear-gradient`, moderate saturation; not only `var(--c0)`/`var(--c1)` blue/green. 
- Logs are shorter but `formatUsageDetail` truth fields remain; `USAGE_CAVEAT` once. 
- `node --test`, `npm run package`, `git diff --check`; no secrets/data; no real project names in tests.
