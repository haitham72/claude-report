/* Metrics tab. Ported in structure from claude-control (MIT, lucasdonordeste). */
(function (window) {
  'use strict';
  var SLOTS = 12;
  function hash(s){var h=2166136261;s=s.toLowerCase();for(var i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;}

  var ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ENT[c]; });
  }
  function num(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function kfmt(n) {
    n = num(n);
    var u = [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']];
    for (var i = 0; i < u.length; i++) {
      if (n >= u[i][0]) return (n / u[i][0]).toFixed(1).replace(/\.0$/, '') + u[i][1];
    }
    return String(Math.round(n));
  }
  function minutesLabel(m) {
    m = Math.max(1, Math.ceil(m));
    if (m >= 1440) return Math.floor(m / 1440) + 'd ' + Math.floor(m % 1440 / 60) + 'h';
    return m >= 60 ? Math.floor(m / 60) + 'h ' + m % 60 + 'm' : m + 'm';
  }

  // "Resets in 1h 30m · 2:10 AM"; a reset after today also names the weekday, as Claude Code's panel does.
  // The day and time are held together with no-break spaces, so a narrow sidebar wraps after the dot.
  function resetText(resetMs, now) {
    var at = new Date(resetMs);
    var day = at.toDateString() === new Date(now).toDateString() ? '' : at.toLocaleDateString([], { weekday: 'short' }) + ' ';
    var when = (day + at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })).replace(/\s/g, ' ');
    return 'Resets in ' + minutesLabel((resetMs - now) / 60000) + ' · ' + when;
  }

  function progressColor(pct) {
    var p = Math.max(0, Math.min(100, num(pct)));
    return 'hsl(' + (120 - p * 1.2).toFixed(1) + ', 55%, 46%)';
  }

  function usageColor(pct) {
    return progressColor(pct);
  }

  // Trend chart color coding: low usage green, middle yellow, high red.
  function trendColor(pct) {
    return progressColor(pct);
  }

  function scope(label, tag) {
    return '<div class="scope"><span class="dot"></span>' + esc(label) +
      (tag ? '<span class="path">' + esc(tag) + '</span>' : '') + '</div>';
  }
  function stat(v, l) {
    return '<div class="stat"><div class="stat-v">' + esc(v) + '</div><div class="stat-l">' + esc(l) + '</div></div>';
  }
  function donut(pct, label, c) {
    var p = Math.max(0, Math.min(100, num(pct))), R = 26, C = 2 * Math.PI * R;
    return '<div class="donut"><svg viewBox="0 0 64 64" aria-hidden="true">' +
      '<circle cx="32" cy="32" r="' + R + '" fill="none" stroke="var(--hair)" stroke-width="7"/>' +
      '<circle cx="32" cy="32" r="' + R + '" fill="none" stroke="' + c + '" stroke-width="7" stroke-linecap="round" ' +
      'stroke-dasharray="' + (p / 100 * C).toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 32 32)"/></svg>' +
      '<div class="donut-c"><b>' + Math.round(p) + '%</b><span>' + esc(label) + '</span></div></div>';
  }
  // A window that falls by REFILL points or more between two readings while its scheduled reset
  // has not passed was refilled early (a plan change, a grant, a provider-side reset). The chart
  // marks it like a reset instead of reading the climb after it as ordinary usage.
  var REFILL = 8;
  function refillTimes(points, key, from) {
    var resetKey = key + 'r', out = [], prev = null;
    points.forEach(function (p) {
      if (prev && p.t >= from && prev[key] - p[key] >= REFILL) {
        var r = prev[resetKey] * 1000;
        var scheduled = r > 0 && (p.t >= r || (p[resetKey] && p[resetKey] !== prev[resetKey]));
        if (!scheduled) out.push(p.t);
      }
      prev = p;
    });
    return out;
  }
  function sparkline(points, key, from, now, maxGap) {
    var W = 252, H = 42, pad = 4, resetKey = key + 'r';
    var x = function (t) { return (pad + (t - from) / (now - from) * (W - 2 * pad)).toFixed(1); };
    var y = function (pct) { return (H - pad - Math.max(0, Math.min(100, pct)) / 100 * (H - 2 * pad)).toFixed(1); };
    var latest = null, segments = [];
    var resets = new Set();
    var refills = refillTimes(points, key, from);
    points.forEach(function (point) {
      var reset = point[resetKey] * 1000;
      if (reset >= from && reset <= now) resets.add(reset);
      if (point.t < from) return;
      var previousReset = latest && latest[resetKey] * 1000;
      var continuous = latest && point.t - latest.t <= maxGap && point[key] >= latest[key] &&
        (!previousReset || point.t < previousReset) && (!previousReset || !reset || previousReset === reset);
      if (!continuous) segments.push([]);
      segments[segments.length - 1].push([x(point.t), y(point[key]), point[key]]);
      latest = point;
    });
    var markers = Array.from(resets).map(function (reset) {
      var pos = x(reset);
      return '<path d="M' + pos + ' 2V40" class="spark-reset"><title>Reset ' + esc(new Date(reset).toLocaleString()) + '</title></path>';
    }).join('') + refills.map(function (t) {
      return '<path d="M' + x(t) + ' 2V40" class="spark-reset spark-refill"><title>Refilled without a scheduled reset ' +
        esc(new Date(t).toLocaleString()) + '</title></path>';
    }).join('');
    if (!latest && !markers) return '';
    var line = '', areas = '', dots = '';
    segments.forEach(function (segment) {
      var trace = segment.map(function (p) { return p[0] + ' ' + p[1]; }).join('L');
      line += 'M' + trace;
      var c = trendColor(Math.max.apply(null, segment.map(function (p) { return p[2]; })));
      if (segment.length > 1) {
        areas += '<path class="spark-area" d="M' + segment[0][0] + ' 38L' + trace + 'L' + segment[segment.length - 1][0] + ' 38Z" fill="' + c + '"/>';
      } else {
        dots += '<circle cx="' + segment[0][0] + '" cy="' + segment[0][1] + '" r="1.6" fill="' + c + '"/>';
      }
    });
    // The solid line is colored by height, not by time: a vertical gradient in chart units, so
    // the stretch under 50% is green, 50-80% yellow and 80% and above red, wherever it sits.
    var grad = '<defs><linearGradient id="spark-g-' + key + '" gradientUnits="userSpaceOnUse" x1="0" y1="' + y(0) + '" x2="0" y2="' + y(100) + '">' +
      '<stop offset="0" stop-color="var(--progress-green)"/><stop offset=".45" stop-color="var(--progress-green)"/>' +
      '<stop offset=".55" stop-color="var(--progress-yellow)"/><stop offset=".75" stop-color="var(--progress-yellow)"/>' +
      '<stop offset=".85" stop-color="var(--progress-red)"/><stop offset="1" stop-color="var(--progress-red)"/></linearGradient></defs>';
    var end = latest ? '<circle cx="' + x(latest.t) + '" cy="' + y(latest[key]) + '" r="2.3" fill="' + trendColor(latest[key]) + '"/>' : '';
    return '<svg class="spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<path class="spark-grid" d="M4 21H248M4 38H248"/>' + grad + areas + markers +
      '<path d="' + line + '" fill="none" stroke="url(#spark-g-' + key + ')" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>' +
      dots + end + '</svg>';
  }
  function columns(vals, titleOf) {
    if (!vals.length) return '';
    var max = Math.max.apply(null, vals.concat([1]));
    return '<div class="cols">' + vals.map(function (v, i) {
      var h = v ? Math.max(3, Math.round(v / max * 100)) : 0;
      return '<div class="col' + (v ? '' : ' zero') + '" title="' + esc(titleOf(i)) + '"><span class="col-b" style="height:' + h + '%"></span></div>';
    }).join('') + '</div>';
  }
  // The big item lists fold at a cap: Tools shows at most 10 rows, By model and By
  // project at most 5; the rest fold behind a tiny arrow that expands them in a
  // scrollable area.
  // One folded list: the first rows, the rest hidden in .hmore-body, and the arrow below the list.
  // Open, the whole .hrows-list scrolls as one area (CSS), and the arrow stays outside the scroll.
  function foldList(head, rest, count, key, open) {
    var more = count + ' more';
    return '<div class="hrows' + (open ? ' hrows-expanded' : '') + '"' + (key ? ' data-list="' + esc(key) + '"' : '') + '><div class="hrows-list">' + head +
      '<div class="hmore-body">' + rest + '</div></div>' +
      '<div class="hmore"><button type="button" class="hmore-t" data-hmore="' + esc(more) + '"' + (key ? ' data-key="' + esc(key) + '"' : '') +
      ' aria-expanded="' + open + '"><span class="hmore-arrow">' + (open ? '▴' : '▾') + '</span> <span class="hmore-n">' +
      (open ? 'Show less' : esc(more)) + '</span></button></div></div>';
  }
  // `key` names the list in `more` (the caller's remembered open lists), so a redraw keeps it open.
  function rows(items, limit, key, more) {
    var max = limit == null ? 5 : limit;
    var top = Math.max.apply(null, items.map(function (i) { return i.value; }).concat([1]));
    var row = function (i) {
      return '<div class="hrow"><div class="hhead"><span class="hlbl" title="' + esc(i.name) + '">' +
        (i.color ? '<i style="display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:5px;background:' + i.color + '"></i>' : '') + esc(i.name) + '</span>' +
        '<span class="hval">' + esc(i.display) + '</span>' +
        (i.err ? '<span class="herr' + (i.bad ? ' bad' : '') + '">' + esc(i.err) + '</span>' : '') + '</div>' +
        '<span class="hbar"><span class="hfill" style="width:' + Math.max(2, i.value / top * 100) + '%' +
        (i.color ? ';background:' + i.color + ';opacity:1' : '') + '"></span></span></div>';
    };
    var out = items.slice(0, max).map(function (i) { return row(i); }).join('');
    if (items.length <= max) return '<div class="hrows">' + out + '</div>';
    // Expanded, the whole list scrolls as one area; the arrow stays below it, outside the scroll.
    return foldList(out, items.slice(max).map(function (i) { return row(i); }).join(''), items.length - max, key, !!(more && key && more[key]));
  }

  var HOUR = 3600000;
  var PLAN = [
    { key: 's', window: 'fiveHour', label: '5-hour session', trend: '5-hour limit · last 24 hours', days: 1, rotation: 5, gap: 1.5, start: '24h ago' },
    { key: 'w', window: 'sevenDay', label: 'Weekly', trend: 'Weekly limit · last 7 days', days: 7, rotation: 168, gap: 12, start: '7 days ago' }
  ];

  // Measure the recent rise inside one active quota window. Rounded percentages
  // sampled seconds apart are too coarse for a useful projection.
  function burn(hist, spec, current, now) {
    if (!current || !Number.isFinite(current.seenAt) || current.seenAt < now - HOUR / 2 || !(current.resetsAt * 1000 > now)) return null;
    var key = spec.key, resetKey = key + 'r';
    var from = Math.max(current.seenAt - HOUR, current.resetsAt * 1000 - spec.rotation * HOUR);
    var oldest = { t: current.seenAt, pct: current.pct };
    for (var i = hist.length - 1; i >= 0; i--) {
      var point = hist[i];
      if (point.t < from) break;
      if (point.t >= current.seenAt || !Number.isFinite(point[key])) continue;
      if ((point[resetKey] && point[resetKey] !== current.resetsAt) || point[key] > oldest.pct) break;
      oldest = { t: point.t, pct: point[key] };
    }
    var hours = (current.seenAt - oldest.t) / HOUR;
    if (hours < 0.25) return null;
    var rate = (current.pct - oldest.pct) / hours;
    var left = rate > 0.05 ? (100 - current.pct) / rate * 60 : null;
    return { rate: rate, left: left, resetsFirst: left != null && (current.resetsAt * 1000 - now) / 60000 <= left };
  }
  function burnLine(label, b) {
    if (!b) return '';
    var txt = b.resetsFirst ? 'Resets before full' : b.left == null ? 'Stable' : b.left <= 0 ? 'Limit reached' : 'Full in ~' + minutesLabel(b.left);
    return '<div class="burn' + (!b.resetsFirst && b.left != null && b.left < 60 ? ' burn-danger' : '') + '"><div class="plan-head"><span class="burn-l">' + esc(label) +
      '</span><span class="burn-r">' + esc((b.rate > 0.05 ? '+' : '') + b.rate.toFixed(1)) + '%/h</span></div><div class="burn-e" title="' + esc(txt) + '">' + esc(txt) + '</div></div>';
  }

  function planUsage(live, history, now) {
    var gauges = '', forecast = '';
    PLAN.forEach(function (spec) {
      var reading = live[spec.window];
      var resetMs = reading && reading.resetsAt * 1000;
      // Stacked like Claude Code's own panel: label and percentage, the full-width bar, then the reset.
      if (!reading || !Number.isFinite(reading.pct) || (resetMs && resetMs <= now)) {
        gauges += '<div class="plan-window"><div class="plan-head"><span>' + spec.label + '</span></div><div class="plan-sub">Waiting for reading</div></div>';
        return;
      }
      var pct = Math.max(0, Math.min(100, reading.pct));
      var reset = resetMs ? '<div class="plan-sub" title="' + esc('Resets ' + new Date(resetMs).toLocaleString()) + '">' + esc(resetText(resetMs, now)) + '</div>' : '';
      var time = Number.isFinite(reading.seenAt) ? ' title="' + esc('Measured ' + new Date(reading.seenAt).toLocaleString()) + '"' : '';
      gauges += '<div class="plan-window"' + time + '><div class="plan-head"><span>' + spec.label + '</span><strong style="color:' + usageColor(pct) + '">' + Math.round(pct) + '%</strong></div>' +
        '<span class="plan-track" aria-hidden="true"><span style="width:' + pct + '%;background:' + usageColor(pct) + '"></span></span>' + reset + '</div>';
      forecast += burnLine(spec.label, burn(history, spec, reading, now));
    });
    return scope('Plan usage', 'Claude plan') + '<div class="plan-panel">' + gauges + '</div>' + scope('Burn rate', 'Estimate') +
      '<div class="plan-panel">' + (forecast || '<div class="spark-empty">Available after a short period of activity.</div>') + '</div>';
  }

  function colors(names) {
    var used = {}, color = {};
    names.slice().sort().forEach(function (n) {
      var k = hash(n) % SLOTS, t = 0;
      while (used[k] && t++ < SLOTS) k = (k + 1) % SLOTS;
      used[k] = 1; color[n] = 'var(--c' + k + ')';
    });
    return color;
  }

  var USAGE_CAVEAT = 'Plan % counts all use of your account, including claude.ai and other devices. Readings are whole percents and refresh when the status line or usage poll runs. Model weights are approximate.';

  function toMs(ts) {
    var v = Number(ts);
    if (!isFinite(v) || v <= 0) return 0;
    return v >= 1e12 ? v : v * 1000;
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtTime(ms) {
    var d = new Date(ms);
    return isFinite(d.getTime()) ? pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : '';
  }
  function fmtDayTime(ms) {
    var d = new Date(ms);
    if (!isFinite(d.getTime())) return '';
    return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + fmtTime(ms);
  }
  function sameLocalDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }
  function fmtWindowSpan(w, now) {
    var endMs = toMs(w && w.resetsAt);
    var startMs = toMs(w && w.start) || (endMs ? endMs - 5 * HOUR : 0);
    if (!endMs && startMs) endMs = startMs + 5 * HOUR;
    if (!startMs) return 'Earlier window';
    var startDate = new Date(startMs);
    var ref = new Date(Number.isFinite(now) ? now : Date.now());
    var today = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    var yesterday = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - 1);
    var dayLabel;
    if (sameLocalDay(startDate, today)) dayLabel = 'Today';
    else if (sameLocalDay(startDate, yesterday)) dayLabel = 'Yesterday';
    else dayLabel = startDate.toLocaleDateString([], { weekday: 'short' }) + ' ' + startDate.getDate() + ' ' + startDate.toLocaleDateString([], { month: 'short' });
    return dayLabel + ' ' + fmtTime(startMs) + '–' + fmtTime(endMs);
  }
  function fmtEstimated(est) {
    if (Array.isArray(est) && est.length >= 2) {
      var lo = Number(est[0]), hi = Number(est[1]);
      if (!isFinite(lo) || !isFinite(hi)) return '';
      if (hi < 0.1) return '<0.1%';
      var step = hi < 10 ? 10 : 1;
      var a = Math.floor(lo * step) / step;
      var b = Math.ceil(hi * step) / step;
      return '≈' + (a === b ? a : a + '–' + b) + '%';
    }
    if (est != null && isFinite(Number(est))) return '≈' + Number(est) + '%';
    return '';
  }

  function renderSessionProgress(w) {
    var pct = Math.max(0, Math.min(100, num(w && w.endPct)));
    return '<div class="pw-session" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '" aria-label="Current session usage ' + Math.round(pct) + '%"><span style="width:' + pct + '%"></span></div>';
  }

  function renderWindow(w) {
    var titleText = arguments[1];
    var projects = Array.isArray(w && w.projects) ? w.projects : [];
    var rep = w && w.reportRuns > 0 ? num(w.reportRuns) : 0;
    var unexp = w && w.notSeen > 0 ? num(w.notSeen) : 0;
    var projSum = projects.reduce(function (s, x) { return s + (x && x.attributed > 0 ? num(x.attributed) : 0); }, 0);
    var denom = Math.max(num(w && w.deltaPct) || 0, projSum + rep + unexp, 1);
    var move = Math.round(num(w && w.startPct)) + '% → ' + Math.round(num(w && w.endPct)) + '%';
    var sessionColor = progressColor(w && w.endPct);
    var segs = '';
    var legend = [];

    projects.forEach(function (proj, idx) {
      if (!proj) return;
      var projName = proj.name || 'Other';
      var isOther = projName === 'Other';
      var color = isOther ? 'var(--other)' : 'var(--c' + (idx % SLOTS) + ')';
      var attr = proj.attributed != null ? num(proj.attributed) : 0;
      if (attr > 0) {
        var width = Math.max(0, Math.min(100, attr / denom * 100)).toFixed(1);
        segs += '<span class="pw-seg" style="width:' + width + '%;background:' + sessionColor + '" title="' + esc(projName + ': ' + attr + '%') + '"></span>';
      }
      var pctLabel = proj.attributed != null && proj.attributed !== 0
        ? num(proj.attributed) + '%'
        : (fmtEstimated(proj.estimated) || '0%');
      var chats = proj.chats != null && isFinite(Number(proj.chats)) ? Math.max(0, Math.round(Number(proj.chats))) : 0;
      var chatText = chats > 0 ? ' (' + chats + (chats === 1 ? ' chat' : ' chats') + ')' : '';
      legend.push('<span class="pw-item"><i class="pw-dot" style="background:' + color + '"></i>' + esc(projName) + ' ' + esc(pctLabel) + esc(chatText) + '</span>');
    });

    if (rep > 0) {
      var repWidth = Math.max(0, Math.min(100, rep / denom * 100)).toFixed(1);
      segs += '<span class="pw-seg pw-report" style="width:' + repWidth + '%" title="' + esc('Report runs: ' + rep + '%') + '"></span>';
      legend.push('<span class="pw-item"><i class="pw-dot pw-report"></i>Report runs ' + esc(rep) + '%</span>');
    }

    if (unexp > 0) {
      var unexpWidth = Math.max(0, Math.min(100, unexp / denom * 100)).toFixed(1);
      segs += '<span class="pw-seg pw-unexplained" style="width:' + unexpWidth + '%" title="' + esc('Not seen on this computer: ' + unexp + '%') + '"></span>';
      legend.push('<span class="pw-item"><i class="pw-dot pw-unexplained"></i>Not seen on this computer ' + esc(unexp) + '%</span>');
    }

    return '<div class="pw-row">' +
      '<div class="plan-head"><span>' + esc(titleText) + '</span><strong>' + esc(move) + '</strong></div>' +
      renderSessionProgress(w) +
      '<div class="pw-bar' + (segs ? '' : ' pw-empty') + '" aria-hidden="true">' + segs + (segs ? '' : '<span class="pw-empty-label">No measured change</span>') + '</div>' +
      (legend.length ? '<div class="pw-legend">' + legend.join('') + '</div>' : '') +
      '</div>';
  }

  function planUsageCard(planUsage, now) {
    if (!planUsage || !Array.isArray(planUsage.providers) || !planUsage.providers.length) return '';
    var providers = planUsage.providers.filter(function (p) {
      return p && (p.current || (Array.isArray(p.earlier) && p.earlier.length) || p.week);
    });
    if (!providers.length) return '';
    var multi = providers.length > 1;

    var body = providers.map(function (p) {
      var out = '';
      if (multi) out += '<div class="pw-provider">' + esc(p.label || p.provider) + '</div>';
      if (p.current) {
        var curResetMs = toMs(p.current.resetsAt);
        var curTitle = curResetMs ? 'Current session · resets ' + fmtTime(curResetMs) : 'Current session';
        out += renderWindow(p.current, curTitle, now);
      }
      if (Array.isArray(p.earlier) && p.earlier.length) {
        out += '<details class="pw-earlier"><summary>Earlier (' + p.earlier.length + ')</summary>' +
          p.earlier.map(function (w) { return renderWindow(w, fmtWindowSpan(w, now), now); }).join('') +
          '</details>';
      }
      if (p.week) {
        var wkResetMs = p.week.resetsAt ? toMs(p.week.resetsAt) : 0;
        var wkReset = wkResetMs ? ' · resets ' + fmtDayTime(wkResetMs) : '';
        out += '<div class="pw-week">This week · ' + Math.round(num(p.week.startPct)) + '% → ' + Math.round(num(p.week.endPct)) + '%' + esc(wkReset) + '</div>';
      }
      return '<div class="pw-group">' + out + '</div>';
    }).join('');

    return '<div class="scope" title="Claude and Codex limit usage in 5-hour windows (claude.ai calls this your current session). Chats are listed in the Sessions tab."><span class="dot"></span>5-hour limit · what used it</div>' +
      '<div class="plan-panel plan-usage">' + body + '<div class="usenote">' + esc(USAGE_CAVEAT) + '</div></div>';
  }

  // Plan gauges, burn rate and trend. They need only the live reading and its history, so the sidebar
  // draws them before the transcript scan behind the rest of the page has finished.
  function renderPlan(D) {
    D = D || {};
    var now = Number.isFinite(D.now) ? D.now : Date.now();
    var hist = Array.isArray(D.history) ? D.history.filter(function (p) { return p && Number.isFinite(p.t) && p.t <= now; }) : [];
    hist.sort(function (a, b) { return a.t - b.t; });
    var block = function (spec) {
      var key = spec.key, from = now - spec.days * 24 * HOUR;
      var points = hist.filter(function (p) { return Number.isFinite(p[key]); });
      var latest = points[points.length - 1];
      var pct = latest && latest.t >= from ? latest[key] : null;
      var c = pct == null ? 'var(--mute)' : trendColor(pct);
      var svg = sparkline(points, key, from, now, spec.gap * HOUR);
      var reading = pct == null ? '' : '<span style="color:' + c + '" title="' +
        esc((latest[key + 'Source'] === 'control' ? 'Claude Control reading ' : 'Last reading ') + new Date(latest.t).toLocaleString()) + '">' + Math.round(pct) + '%</span>';
      return '<div class="sparkrow"><div class="sparklbl"><span>' + esc(spec.trend) + '</span>' + reading + '</div>' +
        (svg ? svg + '<div class="spark-axis"><span>' + esc(spec.start) + '</span><span>Now</span></div>' : '<div class="spark-empty">No readings in this period</div>') + '</div>';
    };
    var control = hist.some(function (p) { return p.t >= now - 7 * 24 * HOUR && (p.sSource === 'control' || p.wSource === 'control'); });
    return planUsage(D.live || {}, hist, now) + scope('Trend', control ? 'Includes Claude Control' : 'Claude plan') + PLAN.map(block).join('') +
      refreshNote(hist, now) + planUsageCard(D.planUsage, now);
  }

  // Both windows refilled early within the last day: the weekly was most likely refreshed.
  function refreshNote(hist, now) {
    var day = now - 24 * HOUR;
    var both = ['s', 'w'].every(function (key) {
      return refillTimes(hist.filter(function (p) { return Number.isFinite(p[key]); }), key, day).length > 0;
    });
    return both ? '<div class="usenote">Both the session and the weekly dropped sharply without a reset: the weekly was probably refreshed.</div>' : '';
  }

  function render(D, state) {
    D = D || {}; state = state || {};
    var all = Array.isArray(D.projects) ? D.projects.filter(Boolean).map(function (p) {
      return { name: String(p.name == null ? '' : p.name), t: p.t || {}, daily: p.daily || {}, dailyTurns: p.dailyTurns || {},
        tools: p.tools || {}, models: p.models || {}, hours: p.hours || [], cache: p.cache || {} };
    }) : [];
    var color = colors(all.map(function (p) { return p.name; }));
    var open = D.openProject != null && D.openProject !== '' ? D.openProject : null;
    var openOnly = !!state.openOnly && open != null;
    var ps = openOnly ? all.filter(function (p) { return p.name === open; }) : all;
    var days = Array.isArray(D.days) ? D.days : [];
    var h = D.showUsageTrend !== false ? renderPlan(D) : '';
    var i;

    // Tokens header and switch
    h += scope('Tokens', 'last ' + (num(D.windowDays) || days.length || 30) + ' days');
    h += '<div class="row' + (openOnly ? ' on' : '') + '"><span class="led' + (openOnly ? ' on' : '') + '"></span>' +
      '<div class="body"><div class="l">Only the open project</div></div>' +
      '<div class="sw' + (openOnly ? ' on' : '') + '" role="switch" tabindex="0" data-mx="open" aria-checked="' + openOnly + '" aria-label="Only the open project"' +
      (open == null ? ' data-off="1" style="opacity:.4;pointer-events:none"' : '') + '></div><span class="state">' + (openOnly ? 'ON' : 'OFF') + '</span></div>';
    if (openOnly && all.length > ps.length) {
      h += '<div class="usenote">' + (all.length - ps.length) + (all.length - ps.length === 1 ? ' other project' : ' other projects') + ' hidden</div>';
    }

    var T = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, turns: 0 }, cold = 0, rebuilt = 0, idle = 0, cIn = 0, cRead = 0, cWrite = 0;
    ps.forEach(function (p) {
      for (var k in T) T[k] += num(p.t[k]);
      if (num(p.t.cacheRead) + num(p.t.cacheCreate) > 0) { cIn += num(p.t.input); cRead += num(p.t.cacheRead); cWrite += num(p.t.cacheCreate); }
      cold += num(p.cache.cold); rebuilt += num(p.cache.rebuilt); idle += num(p.cache.afterIdle);
    });
    var total = T.input + T.output + T.cacheRead + T.cacheCreate;
    if (!T.turns && !total) {
      return h + '<div class="empty">No usage found for this window yet.</div>';
    }
    // Sources like Antigravity and Cursor report turns but no tokens: show turns instead of zeros.
    var turnsOnly = !total && T.turns > 0;
    h += '<div class="stats">' + (turnsOnly ? stat(kfmt(T.turns), 'turns') : stat(kfmt(total), 'tokens') + stat(kfmt(T.turns), 'turns') + stat(kfmt(T.output), 'generated')) + '</div>';

    // Cache ratio only counts projects that report cache reads or writes.
    var denom = cIn + cRead + cWrite;
    var chr = denom ? Math.round(cRead / denom * 100) : 0;
    if (!turnsOnly) h += '<div class="cachebox">' + donut(chr, 'cache', chr >= 80 ? 'var(--led-on)' : chr >= 50 ? 'var(--warn)' : 'var(--danger)') +
      '<div class="cache-t"><div class="cache-h">Cache efficiency</div>' +
      '<div class="cache-d">Cache share replayed instead of re-sent. Higher means cheaper sessions.</div>' +
      '<div class="cache-n">' + esc(kfmt(cRead)) + ' read · ' + esc(kfmt(cWrite)) + ' written</div></div></div>' +
      (cold > 0 ? '<div class="usenote">' + esc(kfmt(cold) + (cold === 1 ? ' cache reset' : ' cache resets') + (idle > 0 ? ', ' + kfmt(idle) + ' after idle pauses.' : '.')) + '</div>' : '');

    // Daily columns
    if (days.length) {
      var dv = days.map(function (d) { return ps.reduce(function (n, p) { return n + num(p.daily[d]); }, 0); });
      var dt = days.map(function (d) { return ps.reduce(function (n, p) { return n + num(p.dailyTurns[d]); }, 0); });
      var dp = turnsOnly ? dt : dv;
      h += scope('Daily', days.length + ' days' + (turnsOnly ? ' · turns' : '')) +
        columns(dp, function (x) { return days[x] + ' · ' + (turnsOnly ? '' : kfmt(dv[x]) + ' · ') + dt[x] + ' turns'; }) +
        '<div class="colsx"><span>' + esc(String(days[0]).slice(5)) + '</span><span>' + esc(String(days[days.length - 1]).slice(5)) + '</span></div>';
    }

    // Tools
    var tools = {};
    ps.forEach(function (p) {
      Object.keys(p.tools).forEach(function (n) {
        var t = p.tools[n] || {}, key = n.indexOf('mcp__') === 0 ? (n.slice(n.lastIndexOf('__') + 2) || n) : n;
        var o = tools[key] || (tools[key] = { calls: 0, fails: 0 });
        o.calls += num(t.calls); o.fails += num(t.fails);
      });
    });
    var tl = Object.keys(tools).map(function (n) { return { name: n, calls: tools[n].calls, fails: tools[n].fails }; })
      .sort(function (a, b) { return b.calls - a.calls; });
    if (tl.length) {
      var calls = tl.reduce(function (n, t) { return n + t.calls; }, 0);
      h += scope('Tools', kfmt(calls) + ' calls') + rows(tl.map(function (t) {
        var pct = t.calls ? Math.round(t.fails / t.calls * 100) : 0;
        return { name: t.name, value: t.calls, display: kfmt(t.calls), err: t.fails ? pct + '% failed' : '', bad: pct >= 10 };
      }), 10, 'm-tools', state.more);
    }

    // Hours
    var hrs = [];
    for (i = 0; i < 24; i++) hrs.push(ps.reduce(function (n, p) { return n + num(p.hours[i]); }, 0));
    var hmax = Math.max.apply(null, hrs);
    if (hmax > 0) {
      h += scope('When you work', 'busiest at ' + hrs.indexOf(hmax) + 'h') +
        columns(hrs, function (x) { return ('0' + x).slice(-2) + ':00 — ' + kfmt(hrs[x]); }) +
        '<div class="colsx"><span>00h</span><span>12h</span><span>23h</span></div>';
    }

    // By model
    var models = {};
    ps.forEach(function (p) { Object.keys(p.models).forEach(function (m) { models[m] = (models[m] || 0) + num(p.models[m]); }); });
    var ml = Object.keys(models).map(function (m) { return { name: m.replace(/^claude-/, ''), value: models[m], display: kfmt(models[m]) }; })
      .sort(function (a, b) { return b.value - a.value; });
    if (ml.length && !turnsOnly) h += scope('By model') + rows(ml, 5, 'm-models', state.more);

    // By project
    var pl = ps.map(function (p) {
      var v = turnsOnly ? num(p.t.turns) : num(p.t.input) + num(p.t.output) + num(p.t.cacheRead) + num(p.t.cacheCreate);
      return { name: p.name, value: v, display: kfmt(v), color: color[p.name] };
    }).sort(function (a, b) { return b.value - a.value; });
    if (pl.length) h += scope('By project') + rows(pl, 5, 'm-projects', state.more);

    h += '<div class="usenote">Counted locally; Antigravity/Cursor may not report tokens.</div>';
    return h;
  }

  function bind(root, state, onChange) {
    if (!root || !root.addEventListener) return;
    var toggle = function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-mx="open"]') : null;
      if (!el || (el.getAttribute && el.getAttribute('data-off'))) return false;
      if (onChange) onChange({ openOnly: !(state && state.openOnly) });
      return true;
    };
    root.addEventListener('click', toggle);
    root.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-hmore]') : null;
      // A keyed list belongs to the sidebar, which remembers it and redraws it open or closed.
      if (!t || !t.closest || (t.getAttribute && t.getAttribute('data-key'))) return;
      var sec = t.closest('.hrows');
      if (sec) {
        sec.classList.toggle('hrows-expanded');
        var arrow = t.querySelector('.hmore-arrow');
        var open = sec.classList.contains('hrows-expanded');
        if (arrow) arrow.textContent = open ? '▴' : '▾';
        var label = t.querySelector('.hmore-n');
        if (label) label.textContent = open ? 'Show less' : t.getAttribute('data-hmore');
        if (t.setAttribute) t.setAttribute('aria-expanded', String(open));
      }
    });
    root.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && toggle(e) && e.preventDefault) e.preventDefault();
    });
  }

  window.ClaudeReportMetrics = { render: render, renderPlan: renderPlan, bind: bind, foldList: foldList };
})(window);
