'use strict';

const os = require('node:os');
const path = require('node:path');
const { parentPort, workerData } = require('worker_threads');
const { scanPeriod, lastDaysRange, claudeDir } = require('./scan');
const { scanCodex, mergeProjects } = require('./codex-activity');
const { scanAntigravity } = require('./antigravity-activity');
const { scanCursor } = require('./cursor-activity');
const { reportBounds } = require('./report-window');
const { readClaudeSessionUsage, readCodexSessionUsage, planWindows, buildPlanUsage, sessionUsageRows } = require('./session-usage');
const { readPlanHistory } = require('./plan-history');

function scanActivity({ month, days, cutoff, deep, dateRange }) {
  const { from, to } = days ? lastDaysRange(days) : reportBounds(month, dateRange, cutoff);
  const options = { identifyProjects: Boolean(month), deep };
  const claude = scanPeriod(from, to, options);
  // Each extra source is optional: a missing store or runtime yields [] and no tab.
  const extra = {
    codex: scanCodex(from, to, undefined, options),
    antigravity: scanAntigravity(from, to, undefined, options),
    cursor: scanCursor(from, to, undefined, options)
  };
  const present = Object.fromEntries(Object.entries(extra).filter(([, projects]) => projects.length));
  const others = Object.values(present);
  return {
    month, days, projects: others.length ? mergeProjects(claude, ...others) : claude,
    sources: { claude, ...present }
  };
}

function scanSessionUsage(data) {
  const to = data.to || Date.now();
  const from = data.from || to - 8 * 24 * 3600 * 1000;
  const claudeProjects = path.join(data.claudeDir || claudeDir(), 'projects');
  const codexSessions = data.codexDir || path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
  const claudeSessions = readClaudeSessionUsage(claudeProjects, { from, to });
  const codexSessionsList = readCodexSessionUsage(codexSessions, { from, to });
  const history = readPlanHistory({ dir: data.homeDir, controlFile: data.controlFile, now: to });
  const cal = data.calibrations || {};
  const claudeWindows = planWindows({ history, sessions: claudeSessions, calibration: cal.claude, provider: 'claude' });
  const codexWindows = planWindows({ sessions: codexSessionsList, calibration: cal.codex, provider: 'codex' });
  const sessionUsage = { ...sessionUsageRows(claudeSessions, claudeWindows, cal.claude), ...sessionUsageRows(codexSessionsList, codexWindows, cal.codex) };
  const planUsage = buildPlanUsage({ history, claudeSessions, codexSessions: codexSessionsList, calibrations: cal, now: to });
  return { sessionUsage, planUsage };
}

const result = workerData.git
  ? require('./git-evidence').collectGit(workerData.git, workerData.month, workerData.cutoff, undefined, workerData.dateRange)
  : workerData.deepGit ? require('./deep-git').collectDeepGit(workerData.deepGit, workerData.month, workerData.cutoff, workerData.effort, workerData.dateRange)
    : workerData.sessionUsage ? scanSessionUsage(workerData)
      : scanActivity(workerData);
parentPort.postMessage(result);
