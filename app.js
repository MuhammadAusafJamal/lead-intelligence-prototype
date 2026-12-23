'use strict';
const COLS = ['first', 'last', 'title', 'company', 'domain', 'industry', 'employees', 'region', 'email'];
const ALIASES = {
  first: ['first', 'firstname'], last: ['last', 'lastname'], title: ['title', 'jobtitle'],
  company: ['company', 'companyname', 'account'], domain: ['domain', 'companydomain', 'website'],
  industry: ['industry'], employees: ['employees', 'headcount', 'employeecount'],
  region: ['region', 'country'], email: ['email', 'emailaddress', 'workemail']
};
const KEY = 'leaddesk-v1';

// ---------- data ----------
function parseCSV(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell);
  return rows.filter(r => r.some(v => v.trim()));
}

function toContacts(text) {
  const [head, ...body] = parseCSV(text.replace(/^\uFEFF/, ''));
  const names = (head || []).map(h => h.toLowerCase().replace(/[^a-z]/g, ''));
  const at = COLS.map(c => names.findIndex(n => ALIASES[c].includes(n)));
  const missing = ['first', 'last', 'company'].filter(c => at[COLS.indexOf(c)] < 0);
  if (missing.length) throw new Error(`The file needs a header row with these columns: ${missing.join(', ')}.`);
  if (!body.length) throw new Error('The file has a header row but no contacts.');
  const contacts = body.map((row, id) => {
    const p = { id };
    COLS.forEach((c, i) => p[c] = (row[at[i]] || '').trim());
    p.email = p.email.toLowerCase();
    p.domain = (p.domain || p.email.split('@')[1] || '').toLowerCase().replace(/^https?:\/\/(www\.)?|^www\.|\/.*$/g, '');
    return p;
  });
  // A missing domain is taken from another contact at the same company.
  const known = new Map(contacts.filter(p => p.domain).map(p => [p.company.toLowerCase(), p.domain]));
  contacts.forEach(p => p.domain ||= known.get(p.company.toLowerCase()) || '');
  return contacts;
}

function sample() {
  const companies = [['Northbeam Logistics', 'northbeam.example', 'Logistics', 420, 'US'], ['Calder Health', 'calder.example', 'Healthcare', 1300, 'US'], ['Ferrow Systems', 'ferrow.example', 'Software', 210, 'US'], ['Bluepine Software', 'bluepine.example', 'Software', 95, 'Canada'], ['Quillon Freight', 'quillon.example', 'Logistics', 2600, 'US'], ['Vantor Cloud', 'vantor.example', 'Software', 640, 'US']];
  const firsts = ['Dana', 'Marcus', 'Priya', 'Elena', 'Tomas', 'Aisha', 'Jordan', 'Wei', 'Sofia', 'Liam', 'Noor'];
  const lasts = ['Whitfield', 'Okafor', 'Raman', 'Vasquez', 'Lindqvist', 'Haddad', 'Brooks', 'Zhang', 'Moretti'];
  const titles = ['VP of Operations', 'Director of IT', 'Chief Technology Officer', 'Marketing Coordinator', 'Head of Procurement', 'VP of Sales', 'Operations Analyst'];
  const rows = Array.from({ length: 34 }, (_, i) => {
    const [company, domain, industry, size, region] = companies[i % 6];
    const first = firsts[i % 11], last = lasts[(i * 4) % 9];
    const email = i % 4 === 3 ? '' : `${first}.${last}@${domain}`;
    return [first, last, titles[(i * 3) % 7], company, domain, industry, size, region, email];
  });
  rows.push(rows[0], rows[8]); // duplicates, as real exports have
  return toContacts([COLS, ...rows].map(r => r.join(',')).join('\n'));
}

// ---------- email discovery ----------
const slug = s => s.normalize('NFD').toLowerCase().replace(/[^a-z]/g, '');
const PATTERNS = {
  'first.last': (f, l) => `${f}.${l}`, flast: (f, l) => f[0] + l,
  firstlast: (f, l) => f + l, first: f => f, 'first_last': (f, l) => `${f}_${l}`
};
function patternOf(p) {
  const f = slug(p.first), l = slug(p.last), local = p.email.split('@')[0];
  return f && l ? Object.keys(PATTERNS).find(k => PATTERNS[k](f, l) === local) : undefined;
}
function learn(contacts) {
  const seen = {};
  for (const p of contacts) {
    const k = p.email && p.email.endsWith('@' + p.domain) && patternOf(p);
    if (k) { seen[p.domain] ??= {}; seen[p.domain][k] = (seen[p.domain][k] || 0) + 1; }
  }
  return seen;
}
function findEmail(p, seen) {
  if (p.email) return { email: p.email, score: 80, how: 'Provided in the import' };
  const f = slug(p.first), l = slug(p.last);
  if (!f || !l || !p.domain) return { email: '', score: 0, how: 'No name or domain to build from' };
  const [k, n] = Object.entries(seen[p.domain] || {}).sort((a, b) => b[1] - a[1])[0] || ['first.last', 0];
  return {
    email: `${PATTERNS[k](f, l)}@${p.domain}`, score: n > 1 ? 75 : n ? 65 : 45,
    how: n ? `Built from the ${k} pattern, seen ${n} time${n > 1 ? 's' : ''} at ${p.domain}` : 'Guessed as first.last, no examples at this domain'
  };
}

// ---------- QA ----------
const list = s => s.toLowerCase().split(/[,\n]/).map(x => x.trim()).filter(Boolean);
const DEFAULTS = { name: 'Q1 operations and IT leaders', industry: '', region: 'US', titles: 'vp, director, chief, head', min: 100, max: 2000, score: 78, suppress: '' };

function evaluate(S) {
  const seen = learn(S.contacts), used = new Set(), c = S.rules;
  const industries = list(c.industry), regions = list(c.region), titles = list(c.titles), blocked = list(c.suppress);
  return S.contacts.map(raw => {
    const d = S.decisions[raw.id] || {};
    const p = { ...raw };
    const found = findEmail(p, seen);
    const email = d.email || found.email;
    const domain = email.split('@')[1] || p.domain;
    const mx = S.mx[domain];
    let score = d.email ? 80 : found.score;
    const role = /^(info|sales|admin|hello|contact|support|office)@/.test(email);
    if (role) score -= 30;
    if (mx === true) score = Math.min(score + 15, 95);
    const valid = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email);
    if (!valid || mx === false) score = 0;
    const id = email || `${slug(p.first + p.last)}|${slug(p.company)}`;
    const duplicate = used.has(id);
    used.add(id);
    const num = Number(String(p.employees).replace(/[,+]/g, ''));
    const known = p.employees !== '' && Number.isFinite(num);
    const has = (set, v) => !set.length || set.includes(v.toLowerCase());
    // [label, outcome] where outcome is p(ass), w(arn: a person decides) or f(ail)
    const checks = [
      ['Industry', !industries.length || has(industries, p.industry) ? 'p' : p.industry ? 'f' : 'w'],
      ['Region', !regions.length || has(regions, p.region) ? 'p' : p.region ? 'f' : 'w'],
      ['Job title', !titles.length || titles.some(t => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(p.title)) ? 'p' : p.title ? 'f' : 'w'],
      ['Company size', !known ? 'w' : num >= c.min && num <= c.max ? 'p' : 'f'],
      ['Not a duplicate', duplicate ? 'f' : 'p'],
      ['Not suppressed', blocked.some(b => b === email || b === domain) ? 'f' : 'p'],
      ['Mail server', mx === false ? 'f' : 'p'],
      [`Email score ${score}, needs ${c.score}`, !valid || mx === false ? 'f' : score >= c.score ? 'p' : 'w']
    ];
    let status = checks.some(x => x[1] === 'f') ? 'Rejected' : checks.some(x => x[1] === 'w') ? 'Review' : 'Qualified';
    const auto = status;
    if (status === 'Review' && d.verdict) status = d.verdict;
    return { ...p, email, domain, score, checks, status, auto, mx, note: d.note || '', how: d.email ? 'Corrected by reviewer' : found.how };
  });
}

// Spreadsheet apps run cells that start with these characters as formulas.
const cell = v => `"${String(v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
const toCSV = rows => [
  ['First name', 'Last name', 'Title', 'Company', 'Domain', 'Industry', 'Employees', 'Region', 'Email', 'Email score', 'Email source', 'Reviewer note'],
  ...rows.map(p => [p.first, p.last, p.title, p.company, p.domain, p.industry, p.employees, p.region, p.email, p.score, p.how, p.note])
].map(r => r.map(cell).join(',')).join('\r\n');

// ---------- UI ----------
if (typeof document !== 'undefined') {
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const fresh = () => ({ rules: { ...DEFAULTS }, contacts: sample(), decisions: {}, mx: {}, source: 'Sample data (fictional)' });
  let S = fresh(), filter = 'All', query = '', open = null, toastTimer;
  try { const saved = JSON.parse(localStorage.getItem(KEY)); if (saved?.contacts) S = saved; } catch {}

  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { toast('This browser blocked saving. Changes last until you close the tab.'); } };
  function toast(text) { $('#toast').textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').textContent = '', 4000); }
  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF' + text], { type: 'text/csv' }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const NAMES = { overview: 'Overview', data: 'Contacts in', rules: 'Campaign rules', leads: 'Leads', review: 'Review', delivery: 'Delivery', approach: 'Full build' };
  const route = () => NAMES[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
  const count = (L, s) => L.filter(p => p.status === s).length;
  const label = s => s === 'Review' ? 'Needs review' : s;
  const head = (title, sub, actions = '') => `<div class="head"><div><h1>${title}</h1><p class="mute">${sub}</p></div><div class="actions">${actions}</div></div>`;
  const strip = p => `<span class="strip" role="img" aria-label="${p.checks.filter(c => c[1] === 'p').length} of ${p.checks.length} checks passed">${p.checks.map(c => `<i class="${c[1]}" title="${esc(c[0])}"></i>`).join('')}</span>`;
  const reasons = p => p.checks.filter(c => c[1] !== 'p').map(c => c[0]).join(', ');
  const field = (id, text, hint = '', type = 'text') => `<label for="${id}">${text}<input id="${id}" data-rule="${id}" type="${type}" value="${esc(S.rules[id])}">${hint ? `<span>${hint}</span>` : ''}</label>`;

  const VIEWS = {
    overview(L) {
      const why = {};
      L.filter(p => p.status === 'Rejected').forEach(p => p.checks.filter(c => c[1] === 'f').forEach(c => { const k = c[0].startsWith('Email score') ? 'Email unusable' : c[0]; why[k] = (why[k] || 0) + 1; }));
      const top = Math.max(1, ...Object.values(why));
      return head(esc(S.rules.name), esc(S.source), `<a class="btn" href="#data">Import contacts</a><a class="btn primary" href="#review">Review ${count(L, 'Review')} exceptions</a>`)
        + `<div class="sheet"><div class="total">${count(L, 'Qualified')}</div><p>leads ready to deliver, from ${L.length} contacts</p>
        <div class="bar" aria-hidden="true">${['Qualified', 'Review', 'Rejected'].map(s => `<i class="${s}" style="flex-grow:${count(L, s)}"></i>`).join('')}</div>
        <div class="key">${['Qualified', 'Review', 'Rejected'].map(s => `<span class="${s}"><i></i>${label(s)}: <b>${count(L, s)}</b></span>`).join('')}</div></div>
        <h2>Why contacts were rejected</h2><ul class="reasons">${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li><span>${esc(k)}</span><span><i style="width:${n / top * 100}%"></i></span><b>${n}</b></li>`).join('') || '<li>Nothing rejected.</li>'}</ul>`;
    },
    data() {
      return head('Contacts in', `${S.contacts.length} contacts loaded. Importing replaces them and clears review decisions.`)
        + `<div class="sheet"><label for="file">CSV file from Apollo, ZoomInfo or a spreadsheet<input id="file" type="file" accept=".csv,text/csv"><span>Needs a header row with first name, last name and company. Also reads title, domain, industry, employees, region or country, and email.</span></label>
        <p></p><label for="paste">Or paste CSV text<textarea id="paste" rows="6" class="mono" placeholder="${COLS.join(',')}"></textarea></label><p></p>
        <div class="actions"><button class="primary" data-act="paste">Import pasted rows</button><button data-act="template">Download template</button><button class="quiet" data-act="reset">Reset to sample data</button></div></div>
        <h2>Check mail servers</h2><p>Looks up the MX record for each email domain. A domain without one cannot receive email. This does not confirm that an individual mailbox exists. Sample domains ending in .example are skipped.</p>
        <button data-act="mx">Check domains</button>`;
    },
    rules(L) {
      return head('Campaign rules', 'Changes apply as soon as you leave a field. Separate multiple values with commas. Leave a field empty to allow anything.')
        + `<div class="sheet"><div class="fields">${field('name', 'Campaign name')}${field('industry', 'Industries', 'For example: Software, Healthcare')}${field('region', 'Regions or countries', 'For example: US, Canada')}${field('titles', 'Title keywords', 'Whole words found in the job title')}${field('min', 'Fewest employees', '', 'number')}${field('max', 'Most employees', '', 'number')}${field('score', 'Lowest email score', 'Below this, a person reviews the contact', 'number')}</div>
        <p></p><label for="suppress">Suppression list<textarea id="suppress" data-rule="suppress" rows="3">${esc(S.rules.suppress)}</textarea><span>Email addresses or domains to exclude</span></label></div>
        <h2>Result with these rules</h2><p><b>${count(L, 'Qualified')}</b> qualified, <b>${count(L, 'Review')}</b> need review, <b>${count(L, 'Rejected')}</b> rejected.</p>`;
    },
    leads(L) {
      const shown = L.filter(p => (filter === 'All' || p.status === filter) && `${p.first} ${p.last} ${p.company} ${p.title} ${p.email}`.toLowerCase().includes(query));
      return head('Leads', 'Each mark in the strip is one check. Open a contact to read them.',
        `<input id="search" type="search" aria-label="Search leads" placeholder="Search name, company, title" value="${esc(query)}">`)
        + `<div class="actions" style="margin-bottom:12px">${['All', 'Qualified', 'Review', 'Rejected'].map(f => `<button data-filter="${f}" class="${filter === f ? 'primary' : ''}" aria-pressed="${filter === f}">${label(f)} ${f === 'All' ? L.length : count(L, f)}</button>`).join('')}</div>
        <div class="scroll"><table><thead><tr><th>Contact</th><th>Company</th><th>Email</th><th>Checks</th><th>Status</th></tr></thead><tbody>${shown.map(p => `
        <tr class="${open === p.id ? 'open' : ''}"><td><button class="quiet" data-open="${p.id}" aria-expanded="${open === p.id}">${esc(p.first + ' ' + p.last)}</button><br><span class="mute">${esc(p.title)}</span></td>
        <td>${esc(p.company)}<br><span class="mute">${esc([p.industry, p.employees && p.employees + ' staff', p.region].filter(Boolean).join(', '))}</span></td>
        <td class="mono">${esc(p.email || 'none')}</td><td>${strip(p)}</td><td><span class="status ${p.status}" style="color:var(--c)">${label(p.status)}</span></td></tr>
        ${open === p.id ? `<tr class="open"><td colspan="5"><ul class="checks">${p.checks.map(c => `<li class="${c[1]}">${esc(c[0])}</li>`).join('')}</ul><span class="mute">${esc(p.how)}.${p.note ? ' Note: ' + esc(p.note) : ''}</span></td></tr>` : ''}`).join('') || '<tr><td colspan="5">No contacts match.</td></tr>'}</tbody></table></div>`;
    },
    review(L) {
      const queue = L.filter(p => p.status === 'Review'), done = Object.values(S.decisions).filter(d => d.verdict).length;
      return head('Review', `${queue.length} waiting, ${done} decided. Only contacts the rules cannot settle appear here.`, done ? '<button data-act="undo">Undo all decisions</button>' : '')
        + (queue.slice(0, 20).map(p => `<article class="case"><header><div><b>${esc(p.first + ' ' + p.last)}</b>, ${esc(p.title || 'no title')} at ${esc(p.company)}</div>${strip(p)}</header>
        <p style="color:var(--warn);margin:8px 0 0"><b>Unsettled:</b> ${esc(reasons(p))}</p><p class="mute">${esc(p.how)}</p>
        <div class="fields"><label for="e${p.id}">Email<input id="e${p.id}" type="email" value="${esc(p.email)}"></label><label for="n${p.id}">Note<input id="n${p.id}" placeholder="Call outcome or source" value="${esc(p.note)}"></label></div>
        <div class="actions"><button class="primary" data-verdict="Qualified" data-id="${p.id}">Approve</button><button data-verdict="Rejected" data-id="${p.id}">Reject</button></div></article>`).join('')
          || '<div class="empty"><p>Nothing to review. Every contact is either qualified or rejected.</p><a class="btn primary" href="#delivery">Go to delivery</a></div>')
        + (queue.length > 20 ? `<p class="mute">${queue.length - 20} more will appear as you decide these.</p>` : '');
    },
    delivery(L) {
      const q = L.filter(p => p.status === 'Qualified');
      return head('Delivery', `${q.length} qualified leads. ${count(L, 'Review')} still waiting for review are left out.`,
        `<button class="primary" data-act="export" ${q.length ? '' : 'disabled'}>Download delivery CSV</button><button data-act="report">Download full QA report</button>`)
        + `<div class="scroll"><table><thead><tr><th>Name</th><th>Title</th><th>Company</th><th>Email</th><th>Score</th></tr></thead><tbody>${q.map(p => `<tr><td>${esc(p.first + ' ' + p.last)}</td><td>${esc(p.title)}</td><td>${esc(p.company)}</td><td class="mono">${esc(p.email)}</td><td class="mono">${p.score}</td></tr>`).join('') || '<tr><td colspan="5">No qualified leads yet. Loosen a rule or review the queue.</td></tr>'}</tbody></table></div>`;
    },
    approach() {
      const table = (h, rows) => `<div class="scroll"><table><thead><tr>${h.map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      return head('From prototype to full build', 'What works today, and what the project would add.')
        + table(['Area', 'In this prototype', 'In the full build'], [
          ['Sourcing', 'CSV import', 'Apollo and ZoomInfo APIs by campaign criteria'],
          ['Email', 'Pattern learning and mail server check', 'Mailbox verification through a verification provider'],
          ['Matching', 'Keyword and range rules', 'LLM matching of titles to buying roles, tested against your past QA decisions'],
          ['Team use', 'Saved in one browser', 'Shared database, user accounts, audit history'],
          ['Delivery', 'CSV download', 'Scheduled reports and CRM sync']])
        + `<h2>Proposed stack</h2><p>Next.js and TypeScript, Node.js workers with BullMQ and Redis, PostgreSQL, an LLM API with structured output, Docker on AWS.</p>
        <h2>Estimated timeline: 10 weeks</h2>` + table(['Weeks', 'Milestone'], [['1–2', 'Campaign setup and Apollo sourcing'], ['3–4', 'Enrichment and email verification'], ['5–6', 'QA rules and review queue'], ['7–8', 'Delivery files, reports, one CRM integration'], ['9–10', 'ZoomInfo, tuning, handover']])
        + `<h2>To confirm</h2><p>LinkedIn does not allow scraping, so data would come from licensed providers. API access and reuse rights depend on your Apollo and ZoomInfo plans.</p>`;
    }
  };

  function draw() {
    const L = evaluate(S), r = route();
    $('nav').innerHTML = Object.entries(NAMES).map(([k, n]) => `<a href="#${k}" ${k === r ? 'aria-current="page"' : ''}>${n}${k === 'review' ? `<b>${count(L, 'Review')}</b>` : k === 'delivery' ? `<b>${count(L, 'Qualified')}</b>` : ''}</a>`).join('');
    $('main').innerHTML = VIEWS[r](L);
  }

  function load(text, source) {
    try {
      const contacts = toContacts(text);
      S = { ...S, contacts, decisions: {}, mx: {}, source };
      save(); location.hash = 'overview'; draw();
      toast(`Imported ${contacts.length} contacts.`);
    } catch (e) { toast(e.message); }
  }

  async function checkDomains(button) {
    const domains = [...new Set(evaluate(S).map(p => p.domain))].filter(d => d && !d.endsWith('.example') && !(d in S.mx));
    if (!domains.length) return toast('No new domains to check. Sample domains are skipped.');
    button.disabled = true;
    let failed = 0;
    for (let i = 0; i < domains.length; i += 8) {
      toast(`Checking domains ${i + 1} of ${domains.length}…`);
      await Promise.all(domains.slice(i, i + 8).map(async d => {
        try {
          const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(d)}&type=MX`, { headers: { accept: 'application/dns-json' } });
          const json = await res.json();
          if (json.Status !== 0 && json.Status !== 3) throw new Error('lookup failed');
          // type 15 is MX; a lone "0 ." record means the domain refuses email
          S.mx[d] = (json.Answer || []).some(a => a.type === 15 && a.data !== '0 .');
        } catch { failed++; }
      }));
    }
    save(); draw();
    toast(`Checked ${domains.length - failed} domains.${failed ? ` ${failed} could not be reached; run the check again.` : ''}`);
  }

  const ACTIONS = {
    paste: () => load($('#paste').value, 'Pasted rows'),
    template: () => download('contacts-template.csv', COLS.join(',') + '\r\n'),
    reset: () => { S = fresh(); save(); draw(); toast('Sample data restored.'); },
    mx: checkDomains,
    undo: () => { S.decisions = {}; save(); draw(); },
    export: () => download('qualified-leads.csv', toCSV(evaluate(S).filter(p => p.status === 'Qualified'))),
    report: () => {
      const L = evaluate(S);
      download('qa-report.csv', ['Name,Company,Status,Unmet checks', ...L.map(p => [`${p.first} ${p.last}`, p.company, label(p.status), reasons(p)].map(cell).join(','))].join('\r\n'));
    }
  };

  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.act) ACTIONS[d.act](b);
    else if (d.filter) { filter = d.filter; open = null; draw(); }
    else if (d.open) { open = open === +d.open ? null : +d.open; draw(); $(`[data-open="${d.open}"]`)?.focus(); }
    else if (d.verdict) {
      const email = $('#e' + d.id), value = email.value.trim().toLowerCase();
      if (d.verdict === 'Qualified' && (!value || !email.checkValidity())) return toast('Enter a valid email before approving.');
      const before = evaluate(S)[d.id];
      S.decisions[d.id] = { verdict: d.verdict, note: $('#n' + d.id).value.trim(), ...(value !== before.email && { email: value }) };
      const after = evaluate(S)[d.id];
      save(); draw();
      toast(after.auto === 'Rejected' && d.verdict === 'Qualified' ? `Still rejected: ${reasons(after)}.` : `${after.first} ${after.last}: ${label(after.status).toLowerCase()}.`);
    }
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'file' && t.files[0]) t.files[0].text().then(x => load(x, t.files[0].name));
    else if (t.dataset.rule) {
      S.rules[t.dataset.rule] = t.type === 'number' ? Number(t.value) : t.value;
      save();
      setTimeout(() => { const next = document.activeElement?.id; draw(); if (next) document.getElementById(next)?.focus(); });
    }
  });
  document.addEventListener('input', e => {
    if (e.target.id !== 'search') return;
    query = e.target.value.toLowerCase();
    draw();
    const s = $('#search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length);
  });
  addEventListener('hashchange', () => { draw(); scrollTo(0, 0); });
  draw();
}

if (typeof module !== 'undefined') module.exports = { parseCSV, toContacts, sample, evaluate, toCSV, cell, DEFAULTS };
