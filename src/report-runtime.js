'use strict';

const { performance } = require('node:perf_hooks');
const { scrubDeep } = require('./scan');
const { createUsageTally } = require('./usage-ledger');

function reportRuntime(panel, signal, log, operation) {
  let started;
  const events = [];
  const tally = createUsageTally();
  const elapsed = () => started === undefined ? 0 : Math.round(performance.now() - started);
  const event = (message, durationMs) => {
    if (started === undefined) return;
    const text = scrubDeep(message);
    events.push({ atMs: elapsed(), text, ...(durationMs === undefined ? {} : { durationMs }) });
    log(`report [${operation}] +${formatDuration(elapsed())} ${text}${durationMs === undefined ? '' : ' (' + formatDuration(durationMs) + ')'}`);
  };
  const stage = (name, text, details) => {
    event(text);
    panel.post({ type: 'stage', stage: name, text, durationMs: started === undefined ? undefined : elapsed(), ...details });
  };
  return {
    signal,
    start() {
      signal.throwIfAborted();
      started = performance.now();
      panel.post({ type: 'runStart' });
      event('Started');
    },
    get started() { return started !== undefined; },
    stage,
    event,
    progress(update) {
      const { project, status, detail, error } = update;
      if (!project) return;
      event([project, status, detail, error].filter(Boolean).join(' · '));
      panel.post({ type: 'progress', project, status, detail, error });
    },
    model(run, { provider = '' } = {}) {
      return async (request) => {
        const start = performance.now();
        const label = request.label || request.kind;
        let captured = null;
        const callerOnUsage = request.onTokenUsage;
        const onTokenUsage = (totalInput, usage) => {
          if (usage && typeof usage === 'object') captured = usage;
          else if (Number.isFinite(totalInput) && totalInput > 0) captured = { input: totalInput, output: 0, cacheRead: 0, cacheCreate: 0 };
          if (typeof callerOnUsage === 'function') callerOnUsage(totalInput, usage);
        };
        try {
          const result = await run({ ...request, signal, onTokenUsage });
          tally.add({ provider, model: request.model, effort: request.effort, kind: request.kind, usage: captured, failed: false });
          event(label + ' model request completed', Math.round(performance.now() - start));
          return result;
        } catch (error) {
          tally.add({ provider, model: request.model, effort: request.effort, kind: request.kind, usage: captured, failed: true });
          event(label + (signal.aborted ? ' model request cancelled' : ' model request failed'),
            Math.round(performance.now() - start));
          throw error;
        }
      };
    },
    usage() {
      return tally.summary();
    },
    metadata() {
      return { durationMs: elapsed(), events: [...events] };
    }
  };
}

function formatDuration(ms) {
  if (ms < 1000) return ms + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + ' min ' + (seconds % 60) + ' s';
}

module.exports = { reportRuntime, formatDuration };
