const API_BASE = '/api/v1';

let TOKEN = localStorage.getItem('aqzs_pub_token') || '';
let USER = null;
let VIEW = 'overview';
let DATA = {
  catalogue: [],
  questions: [],
  mockTests: [],
  announcements: [],
  plans: [],
  reports: null,
  auditLogs: [],
};

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, 3500);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') {
      logout();
    }
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return body;
}

function logout() {
  TOKEN = '';
  USER = null;
  localStorage.removeItem('aqzs_pub_token');
  render();
}

async function initSession() {
  if (!TOKEN) {
    render();
    return;
  }
  try {
    const me = await api('/auth/me');
    USER = me.user;
    await refreshAll();
  } catch {
    logout();
  }
}

async function refreshAll() {
  const [catRes, qRes, mtRes, annRes, planRes] = await Promise.all([
    api('/catalogue?includeInactive=true'),
    api('/questions?limit=50'),
    api('/mock-tests'),
    api('/announcements'),
    api('/billing/plans'),
  ]);
  DATA.catalogue = catRes.categories || [];
  DATA.questions = qRes.questions || [];
  DATA.mockTests = mtRes.mockTests || [];
  DATA.announcements = annRes.announcements || [];
  DATA.plans = planRes.plans || [];

  try { DATA.reports = await api('/admin/reports/overview'); } catch { DATA.reports = null; }
  try { DATA.auditLogs = (await api('/admin/audit-logs')).logs || []; } catch { DATA.auditLogs = []; }
  render();
}

async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPass').value;
  const errBox = document.getElementById('loginErr');
  errBox.style.display = 'none';
  try {
    const res = await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (res.user.role === 'STUDENT') {
      throw new Error('Publisher or Admin role required to access this portal.');
    }
    TOKEN = res.token;
    USER = res.user;
    localStorage.setItem('aqzs_pub_token', TOKEN);
    await refreshAll();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.style.display = 'block';
  }
}

function allExams() {
  const list = [];
  DATA.catalogue.forEach((c) => (c.exams || []).forEach((e) => list.push({ ...e, categoryName: c.name })));
  return list;
}

function renderLogin() {
  return `
    <div class="login-wrap">
      <form class="login-card" id="loginForm">
        <h1>AQZS Publisher Portal</h1>
        <p>Sign in with your authorized Publisher / Admin account (Netlify + PostgreSQL).</p>
        <div id="loginErr" class="error-box" style="display:none;"></div>
        <label>Email</label>
        <input id="loginEmail" type="email" required placeholder="publisher@aqzseducation.in" />
        <label>Password</label>
        <input id="loginPass" type="password" required placeholder="••••••••" />
        <button class="btn btn-primary" style="width:100%;margin-top:16px;justify-content:center;" type="submit">Sign In →</button>
      </form>
    </div>
  `;
}

function renderOverview() {
  const m = DATA.reports?.metrics || {
    totalStudents: 0,
    totalQuestions: DATA.questions.length,
    publishedTests: DATA.mockTests.filter((t) => t.status === 'PUBLISHED').length,
    totalAttempts: 0,
    activeSubscriptions: 0,
  };
  return `
    <div class="grid-4">
      <div class="card"><div class="stat-num">${m.totalStudents}</div><div class="stat-lbl">Active Students</div></div>
      <div class="card"><div class="stat-num">${m.totalQuestions}</div><div class="stat-lbl">Questions in PostgreSQL</div></div>
      <div class="card"><div class="stat-num">${m.publishedTests}</div><div class="stat-lbl">Published Mock Tests</div></div>
      <div class="card"><div class="stat-num">${m.totalAttempts}</div><div class="stat-lbl">Submitted Test Attempts</div></div>
    </div>
    <div class="card">
      <h2>Recent Bulk Import Batches</h2>
      <table>
        <thead><tr><th>Source</th><th>Format</th><th>Accepted / Total</th><th>Duplicates / Rejected</th><th>Status</th></tr></thead>
        <tbody>
          ${(DATA.reports?.recentBatches || []).map((b) => `
            <tr>
              <td><strong>${b.sourceName}</strong></td>
              <td>${b.sourceFormat}</td>
              <td>${b.acceptedRows} / ${b.totalRows}</td>
              <td>${b.duplicateRows} dupes · ${b.rejectedRows} rejected</td>
              <td><span class="pill">${b.status}</span></td>
            </tr>
          `).join('') || '<tr><td colspan="5" style="color:var(--muted);">No import batches yet.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
}

function renderMockTests() {
  const exams = allExams();
  return `
    <div class="grid-2">
      <div class="card">
        <h2>12-Step Mock Test Creator &amp; Publisher</h2>
        <label>1. Exam / Board</label>
        <select id="mtExam">${exams.map((e) => `<option value="${e.id}">${e.name}</option>`).join('')}</select>
        <div class="row">
          <div><label>2. Test Title</label><input id="mtTitle" placeholder="e.g. NEET Full Physics Test #1" /></div>
          <div><label>3. Duration (min)</label><input id="mtDur" type="number" value="60" /></div>
        </div>
        <label>4. Instructions</label>
        <textarea id="mtInstr" rows="2">Read each question carefully. Marking rules apply per section.</textarea>
        <div class="row">
          <div><label>5a. Marks Correct</label><input id="mtPlus" type="number" step="0.5" value="4" /></div>
          <div><label>5b. Marks Wrong</label><input id="mtMinus" type="number" step="0.5" value="-1" /></div>
        </div>
        <div class="row">
          <div><label>6. Access Tier</label><select id="mtTier"><option value="FREE">Free</option><option value="PLAN_INCLUDED">Included in Plan</option><option value="PAID_SINGLE">Paid Single</option></select></div>
          <div><label>7. Answer Release</label><select id="mtRelease"><option value="IMMEDIATE_AFTER_SUBMIT">Immediate After Submit</option><option value="AFTER_TEST_WINDOW_ENDS">After Window Ends</option><option value="MANUAL_PUBLISHER_RELEASE">Manual Release</option></select></div>
        </div>
        <div class="row">
          <div><label>8. Status</label><select id="mtStatus"><option value="PUBLISHED">Publish Immediately</option><option value="SCHEDULED">Scheduled</option><option value="DRAFT">Save Draft</option></select></div>
          <div><label>9. Randomize</label><select id="mtShuf"><option value="none">Fixed</option><option value="q">Shuffle Questions</option><option value="both">Shuffle Qs &amp; Options</option></select></div>
        </div>
        <label>10. Attach Questions (${DATA.questions.length} loaded)</label>
        <div style="max-height:180px;overflow-y:auto;border:1px solid var(--border);border-radius:10px;padding:8px;">
          ${DATA.questions.map((q) => `
            <label style="display:flex;gap:8px;align-items:flex-start;margin:4px 0;color:var(--ink);font-weight:500;">
              <input type="checkbox" class="mt-q" value="${q.id}" style="width:auto;margin-top:3px;" />
              <span>[${q.format}] ${q.stem.slice(0, 90)}</span>
            </label>
          `).join('') || '<div style="color:var(--muted);font-size:12px;">Upload or import questions first.</div>'}
        </div>
        <label style="display:flex;align-items:center;gap:8px;margin-top:10px;color:var(--ink);">
          <input type="checkbox" id="mtAnn" checked style="width:auto;" /> Publish "What's New" Card &amp; Targeted Push
        </label>
        <button class="btn btn-primary" style="margin-top:12px;" onclick="createMockTest()">Save / Publish Mock Test →</button>
      </div>

      <div class="card">
        <h2>Existing Mock Tests</h2>
        <table>
          <thead><tr><th>Test</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${DATA.mockTests.map((t) => `
              <tr>
                <td><strong>${t.title}</strong><br/><span style="font-size:11.5px;color:var(--muted);">${t.examOrBoard?.shortName || ''} · ${t.totalQuestions} Qs · ${t.durationMinutes} min · ${t.accessTier}</span></td>
                <td><span class="pill ${t.status}">${t.status}</span></td>
                <td style="display:flex;gap:5px;flex-wrap:wrap;">
                  ${t.status !== 'PUBLISHED' ? `<button class="btn btn-mint" style="padding:5px 9px;font-size:11px;" onclick="setTestStatus('${t.id}','PUBLISHED')">Publish</button>` : ''}
                  ${t.status === 'PUBLISHED' ? `<button class="btn btn-amber" style="padding:5px 9px;font-size:11px;" onclick="setTestStatus('${t.id}','PAUSED')">Pause</button>` : ''}
                  <button class="btn btn-outline" style="padding:5px 9px;font-size:11px;" onclick="setTestStatus('${t.id}','ARCHIVED')">Archive</button>
                </td>
              </tr>
            `).join('') || '<tr><td colspan="3" style="color:var(--muted);">No mock tests yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

async function createMockTest() {
  const qIds = Array.from(document.querySelectorAll('.mt-q:checked')).map((c) => c.value);
  if (!qIds.length) return toast('Select at least one question.');
  const shuf = document.getElementById('mtShuf').value;
  await api('/mock-tests', {
    method: 'POST',
    body: JSON.stringify({
      examOrBoardId: document.getElementById('mtExam').value,
      title: document.getElementById('mtTitle').value.trim(),
      instructions: document.getElementById('mtInstr').value,
      durationMinutes: Number(document.getElementById('mtDur').value),
      defaultMarksCorrect: Number(document.getElementById('mtPlus').value),
      defaultMarksWrong: Number(document.getElementById('mtMinus').value),
      accessTier: document.getElementById('mtTier').value,
      answerReleaseRule: document.getElementById('mtRelease').value,
      status: document.getElementById('mtStatus').value,
      shuffleQuestions: shuf === 'q' || shuf === 'both',
      shuffleOptions: shuf === 'both',
      questionIds: qIds,
      createAnnouncement: document.getElementById('mtAnn').checked,
      sendPush: document.getElementById('mtAnn').checked,
    }),
  });
  toast('Mock test saved!');
  await refreshAll();
}

async function setTestStatus(id, status) {
  await api(`/mock-tests/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
  toast(`Test status -> ${status}`);
  await refreshAll();
}

function renderCatalogue() {
  return `
    <div class="grid-2">
      <div class="card">
        <h2>Add Exam / State Board / Entrance Category</h2>
        <label>Parent Category</label>
        <select id="catId">${DATA.catalogue.map((c) => `<option value="${c.id}">${c.name}</option>`).join('')}</select>
        <div class="row">
          <div><label>Exam ID</label><input id="exId" placeholder="board-kerala" /></div>
          <div><label>Key</label><input id="exKey" placeholder="KERALA" /></div>
        </div>
        <div class="row">
          <div><label>Full Name</label><input id="exName" placeholder="Kerala State Board (SCERT)" /></div>
          <div><label>Short Name</label><input id="exShort" placeholder="KL Board" /></div>
        </div>
        <label>State Code (optional)</label><input id="exState" placeholder="KL" />
        <button class="btn btn-primary" style="margin-top:12px;" onclick="createExam()">Add Exam / Board →</button>
      </div>
      <div class="card">
        <h2>Live Configurable Catalogue</h2>
        ${DATA.catalogue.map((c) => `
          <div style="margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid var(--border);">
            <strong>${c.name}</strong> <span class="pill">${c.kind}</span>
            <div style="font-size:12px;color:var(--muted);margin-top:4px;">${(c.exams || []).map((e) => `${e.shortName} (${(e.classesOrGroups || []).length} groups)`).join(' · ')}</div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

async function createExam() {
  await api('/catalogue/exams', {
    method: 'POST',
    body: JSON.stringify({
      id: document.getElementById('exId').value.trim(),
      categoryId: document.getElementById('catId').value,
      key: document.getElementById('exKey').value.trim(),
      name: document.getElementById('exName').value.trim(),
      shortName: document.getElementById('exShort').value.trim(),
      stateCode: document.getElementById('exState').value.trim() || null,
    }),
  });
  toast('Exam/Board added to live catalogue!');
  await refreshAll();
}

function renderQuestions() {
  const exams = allExams();
  return `
    <div class="grid-2">
      <div class="card">
        <h2>Manual Question Uploader</h2>
        <label>Exam / Board</label>
        <select id="qExam">${exams.map((e) => `<option value="${e.id}">${e.name}</option>`).join('')}</select>
        <div class="row">
          <div><label>Format</label><select id="qFmt"><option value="SINGLE_CORRECT">Single Correct MCQ</option><option value="MULTIPLE_CORRECT">Multiple Correct</option><option value="NUMERICAL">Numerical</option><option value="ASSERTION_REASON">Assertion-Reason</option></select></div>
          <div><label>Difficulty</label><select id="qDiff"><option value="EASY">Easy</option><option value="MEDIUM" selected>Medium</option><option value="HARD">Hard</option></select></div>
        </div>
        <label>Question Stem (LaTeX supported)</label><textarea id="qStem" rows="2"></textarea>
        <label>Question Diagram URL (optional CDN URL)</label><input id="qImg" placeholder="https://..." />
        <div class="row">
          <div><label>Option A</label><input id="qA" /></div>
          <div><label>Option B</label><input id="qB" /></div>
          <div><label>Option C</label><input id="qC" /></div>
          <div><label>Option D</label><input id="qD" /></div>
        </div>
        <div class="row">
          <div><label>Correct Option</label><select id="qAns"><option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option></select></div>
          <div><label>Status</label><select id="qStatus"><option value="PUBLISHED">Publish</option><option value="DRAFT">Draft</option></select></div>
        </div>
        <label>Explanation</label><textarea id="qExpl" rows="2"></textarea>
        <button class="btn btn-primary" style="margin-top:12px;" onclick="createQuestion()">Save Question →</button>
      </div>

      <div class="card">
        <h2>Bulk JSON Import (With Validation &amp; Dedup)</h2>
        <p style="font-size:12px;color:var(--muted);margin-bottom:8px;">Paste JSON array of normalized questions (or output from <code>tools/migrate_aqzs_readonly.py</code>). No records are silently dropped.</p>
        <textarea id="bulkJson" rows="10" placeholder='[{"stem":"...","examOrBoardId":"exam-neet-ug","classOrGroupId":"neet-ug-2027","subjectId":"subject-physics","options":[{"label":"A","text":"1","isCorrect":true}]}]'></textarea>
        <button class="btn btn-mint" style="margin-top:10px;" onclick="runBulkImport()">Validate &amp; Import Batch →</button>
      </div>
    </div>
  `;
}

async function createQuestion() {
  const examId = document.getElementById('qExam').value;
  const exam = allExams().find((e) => e.id === examId);
  const classId = exam?.classesOrGroups?.[0]?.id || 'class-12';
  const ansIdx = Number(document.getElementById('qAns').value);
  await api('/questions', {
    method: 'POST',
    body: JSON.stringify({
      format: document.getElementById('qFmt').value,
      difficulty: document.getElementById('qDiff').value,
      status: document.getElementById('qStatus').value,
      stem: document.getElementById('qStem').value.trim(),
      stemImageUrl: document.getElementById('qImg').value.trim() || null,
      explanation: document.getElementById('qExpl').value.trim() || null,
      options: ['qA', 'qB', 'qC', 'qD'].map((id, i) => ({
        label: String.fromCharCode(65 + i),
        text: document.getElementById(id).value.trim(),
        isCorrect: i === ansIdx,
      })),
      taxonomies: [{ examOrBoardId: examId, classOrGroupId: classId, subjectId: 'subject-physics' }],
    }),
  });
  toast('Question saved!');
  await refreshAll();
}

async function runBulkImport() {
  const rows = JSON.parse(document.getElementById('bulkJson').value);
  const res = await api('/questions/bulk-import', {
    method: 'POST',
    body: JSON.stringify({ sourceName: 'Portal Bulk Paste', sourceFormat: 'JSON', rows }),
  });
  toast(`Imported ${res.report.acceptedCount}/${res.report.totalRows} (${res.report.duplicateCount} dupes)`);
  await refreshAll();
}

function renderAnnouncements() {
  const exams = allExams();
  return `
    <div class="grid-2">
      <div class="card">
        <h2>Compose "What's New" Card &amp; Targeted Push</h2>
        <label>Title</label><input id="annTitle" />
        <label>Short Description</label><input id="annDesc" />
        <label>Full Message</label><textarea id="annFull" rows="2"></textarea>
        <div class="row">
          <div><label>Target Exam (blank = All)</label><select id="annExam"><option value="">All Students</option>${exams.map((e) => `<option value="${e.id}">${e.name}</option>`).join('')}</select></div>
          <div><label>Action Label</label><input id="annCta" value="Explore" /></div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;margin-top:10px;color:var(--ink);">
          <input type="checkbox" id="annPush" checked style="width:auto;" /> Send deduplicated FCM push notification
        </label>
        <button class="btn btn-primary" style="margin-top:12px;" onclick="createAnnouncement()">Publish Announcement →</button>
      </div>
      <div class="card">
        <h2>Active Announcements</h2>
        <table>
          <thead><tr><th>Title</th><th>Status</th></tr></thead>
          <tbody>${DATA.announcements.map((a) => `<tr><td><strong>${a.title}</strong><br/><span style="font-size:11.5px;color:var(--muted);">${a.shortDescription}</span></td><td><span class="pill ${a.status}">${a.status}</span></td></tr>`).join('')}</tbody>
        </table>
      </div>
    </div>
  `;
}

async function createAnnouncement() {
  const examId = document.getElementById('annExam').value;
  await api('/announcements', {
    method: 'POST',
    body: JSON.stringify({
      title: document.getElementById('annTitle').value.trim(),
      shortDescription: document.getElementById('annDesc').value.trim(),
      fullMessage: document.getElementById('annFull').value.trim(),
      actionLabel: document.getElementById('annCta').value.trim(),
      targetAudienceJson: { allUsers: !examId, examIds: examId ? [examId] : [], planIds: [] },
      status: 'PUBLISHED',
      sendPush: document.getElementById('annPush').checked,
    }),
  });
  toast("What's New card published!");
  await refreshAll();
}

function renderAudit() {
  return `
    <div class="grid-2">
      <div class="card">
        <h2>Subscription Plans (Google Play Console Mapping)</h2>
        <table>
          <thead><tr><th>Plan</th><th>Price</th><th>Play Product ID</th></tr></thead>
          <tbody>${DATA.plans.map((p) => `<tr><td><strong>${p.name}</strong></td><td>₹${p.priceInr} / ${p.billingPeriodDays}d</td><td><code>${p.googlePlayProductId || 'FREE'}</code></td></tr>`).join('')}</tbody>
        </table>
      </div>
      <div class="card">
        <h2>Admin RBAC Audit Log</h2>
        <table>
          <thead><tr><th>Actor</th><th>Action</th><th>Summary</th></tr></thead>
          <tbody>${DATA.auditLogs.map((l) => `<tr><td><span class="pill">${l.actorRole}</span><br/><span style="font-size:11px;color:var(--muted);">${l.actor?.email || ''}</span></td><td><strong>${l.action}</strong></td><td>${l.summary}</td></tr>`).join('') || '<tr><td colspan="3">No logs yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('root');
  if (!USER) {
    root.innerHTML = renderLogin();
    document.getElementById('loginForm').addEventListener('submit', handleLogin);
    return;
  }

  let content = '';
  if (VIEW === 'overview') content = renderOverview();
  else if (VIEW === 'mocktests') content = renderMockTests();
  else if (VIEW === 'catalogue') content = renderCatalogue();
  else if (VIEW === 'questions') content = renderQuestions();
  else if (VIEW === 'announcements') content = renderAnnouncements();
  else if (VIEW === 'audit') content = renderAudit();

  root.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <div class="logo">AQZS Publisher Portal<span>Netlify + Free-Tier PostgreSQL</span></div>
        <button class="nav-btn ${VIEW==='overview'?'active':''}" onclick="window._nav('overview')">📊 Overview &amp; Reports</button>
        <button class="nav-btn ${VIEW==='mocktests'?'active':''}" onclick="window._nav('mocktests')">📝 Mock Test Creator</button>
        <button class="nav-btn ${VIEW==='questions'?'active':''}" onclick="window._nav('questions')">📦 Questions &amp; Bulk Import</button>
        <button class="nav-btn ${VIEW==='catalogue'?'active':''}" onclick="window._nav('catalogue')">🗂️ Exam &amp; Board Catalogue</button>
        <button class="nav-btn ${VIEW==='announcements'?'active':''}" onclick="window._nav('announcements')">📢 What's New &amp; Push</button>
        <button class="nav-btn ${VIEW==='audit'?'active':''}" onclick="window._nav('audit')">💎 Plans &amp; Audit Logs</button>
        <div class="sidebar-foot">
          <div style="margin-bottom:8px;color:#cbd5e1;">${USER.displayName}<br/><span class="pill">${USER.role}</span></div>
          <button class="btn btn-outline" style="width:100%;" onclick="window._logout()">Sign Out</button>
        </div>
      </aside>
      <main class="main">
        <div class="topbar">
          <h1>${VIEW.toUpperCase()}</h1>
          <button class="btn btn-outline" onclick="window._refresh()">🔄 Refresh</button>
        </div>
        ${content}
      </main>
    </div>
  `;
}

window._nav = (v) => { VIEW = v; render(); };
window._logout = logout;
window._refresh = refreshAll;
window.createMockTest = createMockTest;
window.setTestStatus = setTestStatus;
window.createExam = createExam;
window.createQuestion = createQuestion;
window.runBulkImport = runBulkImport;
window.createAnnouncement = createAnnouncement;

initSession();
