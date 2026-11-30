'use strict';

// This function also runs in the standalone report, so it has no Node dependencies.
function onePage(data, statusOf) {
  const projects = data.projects || [];
  const categories = [
    ['Features', /\b(?:features?|build|implement|add|integrat|rebuild|develop)/i],
    ['Bug fixes', /\b(?:bugs?|fix|debug|regression|troubleshoot|correct)/i],
    ['Code review', /\b(?:review|audit|inspect|refactor)/i],
    ['Tests', /\b(?:test|fixture|coverage|validat|verif)/i],
    ['Documentation', /\b(?:doc|guide|readme|changelog|release notes|explain)/i],
    ['Research', /\b(?:research|compar|explor|investigat|evaluat|profil)/i],
    ['Other', /./]
  ];
  const usedFor = categories.map(([category]) => ({ category, count: 0, projects: [] }));
  const indexFor = (text) => {
    // Match specific work before broad verbs such as "add".
    for (const i of [1, 3, 4, 2, 5, 0]) if (categories[i][1].test(text)) return i;
    return 6;
  };
  const timed = [], untimed = [];
  const timedCounts = { verified: 0, recorded: 0, estimated: 0 };
  for (const project of projects) {
    const key = project.id || project.name;
    for (const item of project.report?.usedFor || []) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const category = usedFor[indexFor(item)];
      category.count++;
      if (!category.projects.includes(key)) category.projects.push(key);
    }
    for (const [exampleIndex, example] of (project.report?.examples || []).entries()) {
      const status = statusOf(example);
      if (status === 'requested') continue;
      const entry = { projectKey: key, exampleIndex, example, name: project.name, status };
      if (Number.isFinite(example.a) && Number.isFinite(example.b) && example.a >= 0 && example.b >= 0) {
        entry.saved = example.a - example.b;
        const group = example.timeSource === 'estimated' ? 'estimated' : status === 'verified' ? 'verified' : 'recorded';
        timedCounts[group]++;
        timed.push(entry);
      } else {
        untimed.push(entry);
      }
    }
  }
  const rank = (entry) => entry.status === 'verified' ? 0 : entry.status === 'recorded' ? 1 : 2;
  timed.sort((a, b) => rank(a) - rank(b) || b.saved - a.saved || String(a.projectKey).localeCompare(String(b.projectKey), 'en') || a.exampleIndex - b.exampleIndex);
  const usedProjects = new Set();
  const topExamples = [];
  for (const priority of [0, 1, 2]) {
    const group = timed.filter((entry) => rank(entry) === priority);
    const repeat = [];
    for (const entry of group) {
      if (usedProjects.has(entry.projectKey)) repeat.push(entry);
      else {
        topExamples.push(entry);
        usedProjects.add(entry.projectKey);
      }
      if (topExamples.length === 3) break;
    }
    topExamples.push(...repeat.slice(0, 3 - topExamples.length));
    if (topExamples.length === 3) break;
  }
  const fallback = (field) => [...new Set(projects.flatMap((p) => p.report?.[field] || []))].filter(Boolean).slice(0, 3);
  const overview = data.overview || {};
  const notes = (field) => (Array.isArray(overview[field]) ? overview[field] : fallback(field)).slice(0, 3);
  return {
    usedFor,
    topExamples,
    missingTimes: untimed.slice(0, 3 - topExamples.length),
    timedCounts,
    timedTotal: timed.length,
    saved: timed.reduce((total, entry) => total + Math.max(0, entry.saved), 0),
    didntWork: notes('didntWork'),
    nextMonth: notes('nextMonth'),
    interaction: overview.interaction || ''
  };
}

function evidenceStatus(example) {
  if (['requested', 'recorded', 'verified'].includes(example.status)) return example.status;
  if (/\b(?:no|not|without)\b[^.]*\b(?:recorded|result|fix|completion|confirmation)\b/i.test((example.detail || '') + ' ' + (example.basis || ''))) return 'requested';
  return null;
}

module.exports = { onePage, evidenceStatus };
