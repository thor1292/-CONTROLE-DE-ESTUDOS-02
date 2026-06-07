const STORAGE_KEY = 'controle-estudos-concursos-v2';
const LEGACY_KEY = 'controle-estudos-concursos-v1';
const SUBJECT_COLORS = ['#5aa5ff', '#8a55ff', '#52e89d', '#ff9666', '#ffe445', '#ff4f88', '#64d8ff', '#b46dff'];
const ERROR_TYPES = {
  conteudo: 'Conteúdo',
  atencao: 'Atenção',
  interpretacao: 'Interpretação',
  memoria: 'Memorização',
  pressa: 'Pressa',
};
const STATUS_LABELS = {
  not_started: 'Não iniciado',
  studying: 'Estudando',
  studied: 'Estudado',
  reviewed: 'Revisado',
  mastered: 'Dominado',
  weak: 'Precisa reforço',
};


// =========================
// SUPABASE / NUVEM
// =========================
const SUPABASE_CONFIG_KEY = 'controle-estudos-concursos-supabase-config';
const SUPABASE_TABLE = 'app_states';
const SUPABASE_SCHEMA_SQL = `-- Controle de Estudos Concursos Pro + Supabase
-- Rode este SQL no Supabase em: SQL Editor > New query > Run

create table if not exists public.app_states (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null default '{}'::jsonb,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now()
);

alter table public.app_states enable row level security;

drop policy if exists "app_states_select_own" on public.app_states;
drop policy if exists "app_states_insert_own" on public.app_states;
drop policy if exists "app_states_update_own" on public.app_states;
drop policy if exists "app_states_delete_own" on public.app_states;

create policy "app_states_select_own"
on public.app_states
for select
to authenticated
using (auth.uid() = user_id);

create policy "app_states_insert_own"
on public.app_states
for insert
to authenticated
with check (auth.uid() = user_id);

create policy "app_states_update_own"
on public.app_states
for update
to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create policy "app_states_delete_own"
on public.app_states
for delete
to authenticated
using (auth.uid() = user_id);
`;

const cloud = {
  client: null,
  user: null,
  session: null,
  configured: false,
  loading: true,
  hydrating: false,
  syncStatus: 'local',
  syncError: '',
  lastSync: '',
  saveTimer: null,
};

function readSupabaseConfig() {
  try {
    const raw = localStorage.getItem(SUPABASE_CONFIG_KEY);
    const cfg = raw ? JSON.parse(raw) : null;
    if (!cfg?.url || !cfg?.anonKey) return null;
    return cfg;
  } catch (e) {
    return null;
  }
}
function writeSupabaseConfig(url, anonKey) {
  localStorage.setItem(SUPABASE_CONFIG_KEY, JSON.stringify({ url: String(url || '').trim(), anonKey: String(anonKey || '').trim() }));
}
function removeSupabaseConfig() { localStorage.removeItem(SUPABASE_CONFIG_KEY); }
function hasSupabaseSDK() { return Boolean(window.supabase?.createClient); }
function buildSupabaseClient() {
  const cfg = readSupabaseConfig();
  cloud.configured = Boolean(cfg);
  if (!cfg || !hasSupabaseSDK()) return null;
  cloud.client = window.supabase.createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  return cloud.client;
}
function cloudStatusLabel() {
  if (!cloud.configured) return 'Supabase não configurado';
  if (cloud.loading) return 'Carregando nuvem...';
  if (!cloud.user) return 'Aguardando login';
  if (cloud.syncStatus === 'saving') return 'Salvando na nuvem...';
  if (cloud.syncStatus === 'error') return 'Erro na sincronização';
  if (cloud.lastSync) return `Sincronizado ${new Date(cloud.lastSync).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  return 'Conectado ao Supabase';
}
function safeStateForCloud() {
  return JSON.parse(JSON.stringify({ ...state, page: state.page === 'supabase' ? 'contests' : state.page }));
}
async function initCloud() {
  const cfg = readSupabaseConfig();
  cloud.configured = Boolean(cfg);
  if (!cloud.configured) { cloud.loading = false; cloud.syncStatus = 'local'; render(); return; }
  if (!hasSupabaseSDK()) {
    cloud.loading = false;
    cloud.syncStatus = 'error';
    cloud.syncError = 'Biblioteca do Supabase não carregou. Verifique internet/CDN.';
    render();
    return;
  }
  const client = buildSupabaseClient();
  if (!client) { cloud.loading = false; render(); return; }
  try {
    const { data: { session }, error } = await client.auth.getSession();
    if (error) throw error;
    cloud.session = session;
    cloud.user = session?.user || null;
    if (cloud.user) await loadStateFromCloud();
    cloud.loading = false;
    cloud.syncStatus = cloud.user ? 'synced' : 'auth';
  } catch (err) {
    cloud.loading = false;
    cloud.syncStatus = 'error';
    cloud.syncError = err.message || String(err);
  }
  client.auth.onAuthStateChange(async (event, session) => {
    cloud.session = session;
    cloud.user = session?.user || null;
    if (event === 'SIGNED_IN' && cloud.user) await loadStateFromCloud();
    if (event === 'SIGNED_OUT') { cloud.user = null; cloud.syncStatus = 'auth'; }
    render();
  });
  render();
}
async function loadStateFromCloud() {
  if (!cloud.client || !cloud.user) return;
  cloud.hydrating = true;
  cloud.syncStatus = 'loading';
  cloud.syncError = '';
  try {
    const { data, error } = await cloud.client
      .from(SUPABASE_TABLE)
      .select('state, updated_at')
      .eq('user_id', cloud.user.id)
      .maybeSingle();
    if (error) throw error;
    if (data?.state?.contests) {
      const remote = data.state;
      remote.version = 2;
      remote.filters = remote.filters || { errorStatus: 'all', errorType: 'all' };
      remote.contests = (remote.contests || []).map(migrateContest);
      state = remote;
      if (!state.activeContestId && state.contests[0]) state.activeContestId = state.contests[0].id;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      cloud.lastSync = data.updated_at || new Date().toISOString();
      cloud.syncStatus = 'synced';
    } else {
      await pushStateToCloud(true);
    }
  } catch (err) {
    cloud.syncStatus = 'error';
    cloud.syncError = err.message || String(err);
  } finally {
    cloud.hydrating = false;
  }
}
function scheduleCloudSave() {
  if (!cloud.client || !cloud.user || cloud.hydrating) return;
  cloud.syncStatus = 'saving';
  clearTimeout(cloud.saveTimer);
  cloud.saveTimer = setTimeout(() => pushStateToCloud(false), 700);
}
async function pushStateToCloud(force = false) {
  if (!cloud.client || !cloud.user) return;
  if (cloud.hydrating && !force) return;
  cloud.syncStatus = 'saving';
  cloud.syncError = '';
  try {
    const payload = {
      user_id: cloud.user.id,
      state: safeStateForCloud(),
      updated_at: new Date().toISOString(),
    };
    const { error } = await cloud.client
      .from(SUPABASE_TABLE)
      .upsert(payload, { onConflict: 'user_id' });
    if (error) throw error;
    cloud.lastSync = payload.updated_at;
    cloud.syncStatus = 'synced';
    renderSyncOnly();
  } catch (err) {
    cloud.syncStatus = 'error';
    cloud.syncError = err.message || String(err);
    renderSyncOnly();
  }
}
function renderSyncOnly() {
  const el = document.querySelector('[data-sync-status]');
  if (el) el.textContent = cloudStatusLabel();
}

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const now = () => new Date();
const todayISO = () => now().toISOString().slice(0, 10);
const addDaysISO = (days, base = new Date()) => { const d = new Date(base); d.setDate(d.getDate() + Number(days || 0)); return d.toISOString().slice(0, 10); };
const toBR = (iso) => iso ? iso.split('-').reverse().join('/') : '—';
const clamp = (n, min, max) => Math.max(min, Math.min(max, Number(n || 0)));
const pct = (part, total) => total ? Math.round(Number(part || 0) / total * 100) : 0;
const minutesToLabel = (minutes) => {
  minutes = Number(minutes || 0);
  if (!minutes) return '0min';
  if (minutes < 60) return `${minutes}min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}min` : `${h}h`;
};
const escapeHtml = (str = '') => String(str).replace(/[&<>'"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
const normalize = (str = '') => String(str).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function createTopic(name, extra = {}) {
  return {
    id: uid(),
    name,
    status: extra.status || 'not_started',
    studied: Boolean(extra.studied),
    reviewDate: extra.reviewDate || '',
    lastStudied: extra.lastStudied || '',
    reviewStage: Number(extra.reviewStage || 0),
    priority: extra.priority || 'normal',
    weight: Number(extra.weight || 1),
    subtopics: extra.subtopics || [],
    materials: extra.materials || [],
    notes: extra.notes || '',
    questions: extra.questions || { right: 0, wrong: 0 },
    open: extra.open !== false,
  };
}
function createSubtopic(name, extra = {}) {
  return { id: uid(), name, status: extra.status || 'not_started', studied: Boolean(extra.studied), questions: extra.questions || { right: 0, wrong: 0 } };
}
function createContestSeed() {
  return {
    id: uid(),
    title: 'Tecnologia da Informação',
    banca: 'Banca não definida',
    mode: 'Pré-edital',
    status: 'em andamento',
    rank: 'Faixa Branca',
    date: '',
    cutScore: 70,
    targetHoursDay: 120,
    createdAt: todayISO(),
    cycle: [],
    subjects: [
      { id: uid(), name: 'PORTUGUÊS', color: '#5aa5ff', weight: 1, materials: [], topics: [createTopic('Ortografia e acentuação', { status: 'studying' }), createTopic('Interpretação de textos')] },
      { id: uid(), name: 'INFORMÁTICA', color: '#8a55ff', weight: 1, materials: [], topics: [createTopic('Redes de computadores'), createTopic('Linux básico')] },
      { id: uid(), name: 'DIREITO CONSTITUCIONAL', color: '#52e89d', weight: 1, materials: [], topics: [createTopic('Direitos políticos'), createTopic('Direitos fundamentais')] },
      { id: uid(), name: 'DIREITO ADMINISTRATIVO', color: '#ff9666', weight: 1, materials: [], topics: [createTopic('Atos administrativos'), createTopic('Licitações')] },
    ],
    sessions: [],
    simulations: [],
    errors: [],
    goals: {},
    questionSessions: [],
    examMode: { minutes: 240, questions: 80 },
  };
}
const defaultState = () => ({
  version: 2,
  theme: 'dark',
  page: 'contests',
  activeContestId: null,
  selectedSubjectId: null,
  filters: { errorStatus: 'all', errorType: 'all' },
  contests: [createContestSeed()],
});

function migrateContest(c) {
  c.subjects = (c.subjects || []).map((s, i) => ({
    id: s.id || uid(),
    name: s.name || 'MATÉRIA',
    color: s.color || SUBJECT_COLORS[i % SUBJECT_COLORS.length],
    weight: Number(s.weight || 1),
    materials: s.materials || [],
    topics: (s.topics || []).map(t => createTopic(t.name || 'Tópico', {
      status: t.status || (t.studied ? 'studied' : 'not_started'),
      studied: t.studied,
      reviewDate: t.reviewDate,
      lastStudied: t.lastStudied || '',
      reviewStage: t.reviewStage || 0,
      priority: t.priority || 'normal',
      weight: t.weight || 1,
      subtopics: (t.subtopics || []).map(st => createSubtopic(st.name || 'Subtópico', st)),
      materials: t.materials || [],
      notes: t.notes || '',
      questions: t.questions || { right: 0, wrong: 0 },
      open: t.open,
    })),
  }));
  c.sessions = c.sessions || [];
  c.simulations = c.simulations || [];
  c.errors = c.errors || [];
  c.goals = c.goals || {};
  c.questionSessions = c.questionSessions || [];
  c.cycle = c.cycle || [];
  c.cutScore = Number(c.cutScore || 70);
  c.targetHoursDay = Number(c.targetHoursDay || 120);
  c.examMode = c.examMode || { minutes: 240, questions: 80 };
  return c;
}
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    if (!parsed.contests?.length) return defaultState();
    parsed.version = 2;
    parsed.filters = parsed.filters || { errorStatus: 'all', errorType: 'all' };
    parsed.contests = parsed.contests.map(migrateContest);
    return parsed;
  } catch (e) {
    return defaultState();
  }
}
let state = loadState();
if (!state.activeContestId && state.contests[0]) state.activeContestId = state.contests[0].id;
function saveState() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); scheduleCloudSave(); }
function contest() { return state.contests.find(c => c.id === state.activeContestId) || state.contests[0]; }
function subjectById(id) { return contest()?.subjects.find(s => s.id === id); }
function topicById(tid) {
  for (const s of contest()?.subjects || []) {
    const t = s.topics.find(x => x.id === tid);
    if (t) return { subject: s, topic: t };
  }
  return null;
}
function allTopics(c = contest()) {
  return (c?.subjects || []).flatMap(s => (s.topics || []).map(t => ({ ...t, subjectId: s.id, subjectName: s.name, color: s.color, subjectWeight: s.weight || 1 })));
}
function allErrors(c = contest()) { return c?.errors || []; }
function accuracyOf(right, wrong) { const total = Number(right || 0) + Number(wrong || 0); return total ? Math.round(Number(right || 0) / total * 100) : null; }
function topicAccuracy(t) { return accuracyOf(t.questions?.right, t.questions?.wrong); }
function topicStatus(t) {
  if (t.status) return t.status;
  if (t.studied) return 'studied';
  return 'not_started';
}
function topicScore(t) {
  const acc = topicAccuracy(t);
  const statusScore = { not_started: 0, studying: 25, weak: 35, studied: 60, reviewed: 78, mastered: 100 }[topicStatus(t)] || 0;
  const qScore = acc === null ? statusScore : acc;
  const reviewPenalty = t.reviewDate && t.reviewDate < todayISO() ? 18 : 0;
  return clamp(Math.round(statusScore * 0.55 + qScore * 0.45 - reviewPenalty), 0, 100);
}
function subjectStats(s, c = contest()) {
  const total = s.topics.length;
  const done = s.topics.filter(t => ['studied', 'reviewed', 'mastered'].includes(topicStatus(t)) || t.studied).length;
  const mastered = s.topics.filter(t => topicStatus(t) === 'mastered').length;
  const weak = s.topics.filter(t => topicStatus(t) === 'weak' || ((topicAccuracy(t) ?? 100) < 60 && (Number(t.questions?.right || 0) + Number(t.questions?.wrong || 0)) > 0)).length;
  const right = s.topics.reduce((a, t) => a + Number(t.questions?.right || 0), 0);
  const wrong = s.topics.reduce((a, t) => a + Number(t.questions?.wrong || 0), 0);
  const minutes = (c.sessions || []).filter(x => x.subjectId === s.id).reduce((a, b) => a + Number(b.minutes || 0), 0);
  const score = total ? Math.round(s.topics.reduce((a, t) => a + topicScore(t), 0) / total) : 0;
  return { total, done, mastered, weak, right, wrong, minutes, progress: pct(done, total), accuracy: accuracyOf(right, wrong), score };
}
function totals(c = contest()) {
  const topics = allTopics(c);
  const completed = topics.filter(t => ['studied', 'reviewed', 'mastered'].includes(topicStatus(t)) || t.studied).length;
  const mastered = topics.filter(t => topicStatus(t) === 'mastered').length;
  const weak = topics.filter(t => topicStatus(t) === 'weak' || ((topicAccuracy(t) ?? 100) < 60 && (Number(t.questions?.right || 0) + Number(t.questions?.wrong || 0)) > 0)).length;
  const minutes = (c.sessions || []).reduce((a, b) => a + Number(b.minutes || 0), 0);
  const topicRight = topics.reduce((a, b) => a + Number(b.questions?.right || 0), 0);
  const topicWrong = topics.reduce((a, b) => a + Number(b.questions?.wrong || 0), 0);
  const simRight = (c.simulations || []).reduce((a, sim) => a + (sim.subjects || []).reduce((x, y) => x + Number(y.right || 0), 0), 0);
  const simWrong = (c.simulations || []).reduce((a, sim) => a + (sim.subjects || []).reduce((x, y) => x + Number(y.wrong || 0), 0), 0);
  const right = topicRight + simRight;
  const wrong = topicWrong + simWrong;
  const questions = right + wrong;
  const readiness = topics.length ? Math.round(topics.reduce((a, t) => a + topicScore(t), 0) / topics.length) : 0;
  const overdue = topics.filter(t => t.reviewDate && t.reviewDate < todayISO()).length;
  const dueToday = topics.filter(t => t.reviewDate === todayISO()).length;
  const lastSim = [...(c.simulations || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
  return { topics: topics.length, completed, mastered, weak, minutes, right, wrong, questions, acc: accuracyOf(right, wrong), readiness, overdue, dueToday, lastSim };
}
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}
function setPage(page, extra = {}) {
  state.page = page;
  if (extra.subjectId) state.selectedSubjectId = extra.subjectId;
  saveState();
  render();
}
function daysUntil(iso) {
  if (!iso) return null;
  const start = new Date(todayISO());
  const end = new Date(iso);
  return Math.round((end - start) / 86400000);
}
function recommendReviewDays({ right = 0, wrong = 0, stage = 0, quality = '' } = {}) {
  const total = Number(right || 0) + Number(wrong || 0);
  const acc = total ? right / total : 0.65;
  if (quality === 'errei' || acc < 0.5) return 1;
  if (quality === 'dificil' || acc < 0.65) return 3;
  if (quality === 'medio' || acc < 0.78) return 7;
  if (quality === 'facil' || acc < 0.9) return stage >= 2 ? 21 : 15;
  return stage >= 3 ? 60 : 30;
}
function statusClass(status) { return ({ not_started: 'neutral', studying: 'info', studied: 'ok', reviewed: 'purple', mastered: 'success', weak: 'danger' }[status] || 'neutral'); }
function statusBadge(status) { return `<span class="status-badge ${statusClass(status)}">${STATUS_LABELS[status] || status}</span>`; }
function getSubjectName(subjectId) { return contest()?.subjects.find(s => s.id === subjectId)?.name || 'Matéria'; }
function getTopicName(topicId) { return topicById(topicId)?.topic?.name || 'Tópico'; }
function filteredErrors(c = contest()) {
  const f = state.filters || {};
  return (c.errors || []).filter(e => (f.errorStatus === 'all' || !f.errorStatus || e.status === f.errorStatus) && (f.errorType === 'all' || !f.errorType || e.type === f.errorType));
}
function criticalTopics(c = contest(), limit = 5) {
  return allTopics(c)
    .map(t => ({ ...t, score: topicScore(t), acc: topicAccuracy(t), overdue: t.reviewDate && t.reviewDate < todayISO() }))
    .sort((a, b) => (a.score - b.score) || Number(b.overdue) - Number(a.overdue))
    .slice(0, limit);
}
function nextActions(c = contest()) {
  const actions = [];
  const overdue = allTopics(c).filter(t => t.reviewDate && t.reviewDate <= todayISO()).sort((a, b) => a.reviewDate.localeCompare(b.reviewDate)).slice(0, 3);
  overdue.forEach(t => actions.push({ icon: '🔁', label: `Revisar ${t.name}`, detail: `${t.subjectName} · ${toBR(t.reviewDate)}`, action: `setPage('reviews')` }));
  criticalTopics(c, 3).forEach(t => actions.push({ icon: '🔥', label: `Atacar ponto fraco: ${t.name}`, detail: `${t.subjectName} · domínio ${t.score}%`, action: `setPage('subject',{subjectId:'${t.subjectId}'})` }));
  const err = (c.errors || []).filter(e => e.status !== 'dominado').sort((a, b) => String(a.nextReview || a.createdAt).localeCompare(String(b.nextReview || b.createdAt)))[0];
  if (err) actions.push({ icon: '📒', label: 'Revisar caderno de erros', detail: `${ERROR_TYPES[err.type] || 'Erro'} · ${getSubjectName(err.subjectId)}`, action: `setPage('errors')` });
  return actions.slice(0, 6);
}
function ensureTodayGoals(c = contest()) {
  const key = todayISO();
  c.goals = c.goals || {};
  if (!c.goals[key]) c.goals[key] = generateGoals(c);
  return c.goals[key];
}
function generateGoals(c = contest()) {
  const generatedAt = new Date().toISOString();
  const topics = allTopics(c);
  const overdue = topics.filter(t => t.reviewDate && t.reviewDate <= todayISO()).slice(0, 3);
  const weak = criticalTopics(c, 3);
  const notStarted = topics.filter(t => topicStatus(t) === 'not_started').slice(0, 2);
  const goals = [];
  overdue.forEach(t => goals.push({ id: uid(), type: 'review', title: `Revisar: ${t.name}`, detail: t.subjectName, subjectId: t.subjectId, topicId: t.id, done: false }));
  weak.forEach(t => goals.push({ id: uid(), type: 'questions', title: `Fazer 15 questões: ${t.name}`, detail: `${t.subjectName} · domínio ${t.score}%`, subjectId: t.subjectId, topicId: t.id, target: 15, done: false }));
  notStarted.forEach(t => goals.push({ id: uid(), type: 'study', title: `Estudar tópico novo: ${t.name}`, detail: t.subjectName, subjectId: t.subjectId, topicId: t.id, minutes: 45, done: false }));
  if (!goals.length) goals.push({ id: uid(), type: 'study', title: 'Registrar 1 bloco de estudo', detail: 'Escolha uma matéria do ciclo', minutes: 45, done: false });
  return { generatedAt, items: goals.slice(0, 7), notes: '' };
}
function updateTopicByPerformance(topic, right, wrong) {
  topic.questions = topic.questions || { right: 0, wrong: 0 };
  topic.questions.right += Number(right || 0);
  topic.questions.wrong += Number(wrong || 0);
  topic.lastStudied = todayISO();
  const acc = topicAccuracy(topic);
  if (acc === null) topic.status = topic.status || 'studying';
  else if (acc < 55) topic.status = 'weak';
  else if (acc < 75) topic.status = 'studying';
  else if (acc < 90) topic.status = 'reviewed';
  else topic.status = 'mastered';
  topic.studied = true;
  const days = recommendReviewDays({ right, wrong, stage: topic.reviewStage || 0 });
  topic.reviewDate = addDaysISO(days);
  topic.reviewStage = Number(topic.reviewStage || 0) + 1;
}

function render() {
  document.documentElement.dataset.theme = state.theme;
  const app = $('#app');
  if (!app) return;
  if (cloud.loading) {
    app.innerHTML = renderCloudLoading();
    return;
  }
  if (!cloud.configured) {
    app.innerHTML = renderSupabaseSetupShell();
    return;
  }
  if (cloud.configured && !cloud.user) {
    app.innerHTML = renderSupabaseAuthShell();
    return;
  }
  app.innerHTML = `<div class="app-shell">${renderSidebar()}<main class="main"><div class="mobile-top"><button class="btn btn-sm" onclick="toggleSidebar()">☰ Menu</button><strong class="grad">Controle Concursos Pro</strong></div>${renderPage()}</main><button class="timer-fab" title="Registrar estudo" onclick="openStudyModal()">⏱️</button></div>`;
  bindFileInputs();
}
window.toggleSidebar = () => $('.sidebar')?.classList.toggle('open');
function renderSidebar() {
  const c = contest();
  const items = [
    ['contests', '📁', 'Meus Concursos'],
    ['dashboard', '🏠', 'Dashboard'],
    ['planner', '🧠', 'Metas do Dia'],
    ['reviews', '🔁', 'Revisões'],
    ['errors', '📒', 'Caderno de Erros'],
    ['metrics', '📈', 'Métricas'],
    ['simulations', '🏆', 'Simulados'],
    ['exam', '⏳', 'Modo Prova'],
    ['supabase', '☁️', 'Nuvem Supabase'],
    ['help', '❓', 'Ajuda'],
  ];
  const t = totals(c);
  return `<aside class="sidebar"><div class="brand"><div class="logo">Controle concursos</div></div><div class="menu-label">Menu avançado</div><nav class="nav">${items.map(([key, icon, label]) => `<button class="${state.page === key ? 'active' : ''}" onclick="setPage('${key}')"><span class="icon">${icon}</span>${label}</button>`).join('')}</nav><div class="sidebar-footer"><div class="dev-card"><strong>Versão Supabase</strong><br>Login, banco online, sincronização e backup local.<br><span data-sync-status>${cloudStatusLabel()}</span></div><div class="active-contest-card"><div class="small-card-title"><span class="contest-icon" style="width:42px;height:42px;font-size:24px">🏛️</span><span>${escapeHtml(c?.title || 'Nenhum concurso')}</span></div><div class="rank-pill">🎯 prontidão ${t.readiness}% · ${t.completed}/${t.topics} tópicos</div></div></div></aside>`;
}
function renderPage() {
  if (state.page === 'contests') return renderContestsPage();
  if (!contest()) return `<div class="page"><h1>Cadastre um concurso para começar.</h1><button class="btn btn-primary" onclick="openContestModal()">+ Cadastrar concurso</button></div>`;
  const pages = { dashboard: renderDashboardPage, planner: renderPlannerPage, reviews: renderReviewsPage, errors: renderErrorsPage, metrics: renderMetricsPage, simulations: renderSimulationsPage, exam: renderExamModePage, supabase: renderSupabasePage, help: renderHelpPage, subject: renderSubjectPage };
  return (pages[state.page] || renderContestsPage)();
}
function statCard(icon, value, label, accent, small = '') {
  return `<div class="stat-card" style="--accent:${accent}"><div class="stat-icon">${icon}</div><div class="stat-value">${value}</div><div class="stat-label">${label}</div>${small ? `<div class="stat-small">${small}</div>` : ''}</div>`;
}


function renderCloudCard(inner) {
  return `<main class="cloud-gate"><section class="cloud-card"><div class="brand" style="height:auto;border:0;padding:0;margin:0 0 14px"><div class="logo" style="font-size:42px">Controle concursos Pro</div></div>${inner}</section></main>`;
}
function renderCloudLoading() {
  return renderCloudCard(`<span class="eyebrow">Conectando</span><h1 class="title-xl">Carregando <span class="grad">Supabase</span></h1><p class="subtitle">Verificando sessão, banco de dados e sincronização.</p><div class="cloud-spinner"></div>`);
}
function renderSupabaseSetupShell() {
  const cfg = readSupabaseConfig() || {};
  return renderCloudCard(`<span class="eyebrow">Configuração obrigatória</span><h1 class="title-xl">Conectar ao <span class="grad">Supabase</span></h1><p class="subtitle">Cole a URL e a anon public key do seu projeto. Essas chaves ficam salvas somente neste navegador.</p><div class="grid grid-2" style="align-items:start"><div class="panel pad"><h2 class="panel-title">1. Dados do projeto</h2><form id="supabaseConfigForm" class="cloud-form"><div class="field"><label>Project URL</label><input name="url" value="${escapeHtml(cfg.url || '')}" placeholder="https://xxxxx.supabase.co" required></div><div class="field"><label>Anon public key</label><textarea name="anonKey" placeholder="eyJhbGciOi..." required>${escapeHtml(cfg.anonKey || '')}</textarea></div><button class="btn btn-primary" style="width:100%">Salvar e conectar</button></form>${cloud.syncError ? `<p class="cloud-error">${escapeHtml(cloud.syncError)}</p>` : ''}</div><div class="panel pad"><h2 class="panel-title">2. Criar tabela no Supabase</h2><p class="panel-subtitle">No Supabase: SQL Editor → New query → cole o SQL abaixo → Run.</p><pre class="sql-box">${escapeHtml(SUPABASE_SCHEMA_SQL)}</pre><button class="btn" onclick="copySupabaseSql()">📋 Copiar SQL</button></div></div>`);
}
function renderSupabaseAuthShell() {
  return renderCloudCard(`<span class="eyebrow">Login obrigatório</span><h1 class="title-xl">Entrar no <span class="grad">sistema online</span></h1><p class="subtitle">Use e-mail e senha. Depois do login, seus dados serão buscados e salvos no Supabase.</p><div class="grid grid-2" style="align-items:start"><div class="panel pad"><h2 class="panel-title">Acessar conta</h2><form id="supabaseAuthForm" class="cloud-form"><div class="field"><label>E-mail</label><input type="email" name="email" autocomplete="email" required></div><div class="field"><label>Senha</label><input type="password" name="password" autocomplete="current-password" minlength="6" required></div><div class="auth-actions"><button class="btn btn-primary" name="authAction" value="signin">Entrar</button><button class="btn" name="authAction" value="signup">Criar conta</button></div></form>${cloud.syncError ? `<p class="cloud-error">${escapeHtml(cloud.syncError)}</p>` : ''}</div><div class="panel pad"><h2 class="panel-title">Status</h2><p class="subtitle"><strong data-sync-status>${cloudStatusLabel()}</strong></p><p class="panel-subtitle">Se a criação de conta pedir confirmação por e-mail, confirme no seu e-mail ou desative temporariamente a confirmação no painel do Supabase enquanto testa.</p><button class="btn" onclick="openResetSupabaseConfig()">Alterar configuração do Supabase</button></div></div>`);
}
function renderSupabasePage() {
  const cfg = readSupabaseConfig() || {};
  return `<section class="page"><div class="page-title-row"><div><span class="eyebrow">Banco online</span><h1 class="title-xl">Nuvem <span class="grad">Supabase</span></h1><p class="subtitle">Gerencie login, sincronização, SQL e backup do sistema.</p></div><div class="dashboard-date"><strong data-sync-status>${cloudStatusLabel()}</strong><span>${cloud.user?.email ? escapeHtml(cloud.user.email) : 'Usuário não identificado'}</span></div></div><div class="grid grid-3"><div class="stat-card" style="--accent:#52e89d"><div class="stat-icon">☁️</div><div class="stat-value">${cloud.syncStatus === 'synced' ? 'Online' : cloud.syncStatus === 'error' ? 'Erro' : 'Ativo'}</div><div class="stat-label">Status da nuvem</div><div class="stat-small">${escapeHtml(cloudStatusLabel())}</div></div><div class="stat-card" style="--accent:#5aa5ff"><div class="stat-icon">👤</div><div class="stat-value">${cloud.user ? 'Logado' : 'Sem login'}</div><div class="stat-label">Autenticação</div><div class="stat-small">${escapeHtml(cloud.user?.email || '—')}</div></div><div class="stat-card" style="--accent:#8a55ff"><div class="stat-icon">💾</div><div class="stat-value">JSONB</div><div class="stat-label">Banco PostgreSQL</div><div class="stat-small">Tabela ${SUPABASE_TABLE}</div></div></div><div class="grid grid-2" style="margin-top:24px;align-items:start"><div class="panel pad"><h2 class="panel-title">Ações rápidas</h2><div class="action-list"><button class="smart-action" onclick="forceCloudSync()"><span>⬆️</span><div><strong>Enviar dados atuais para a nuvem</strong><small>Força o salvamento do estado local no Supabase.</small></div></button><button class="smart-action" onclick="reloadFromCloud()"><span>⬇️</span><div><strong>Baixar dados da nuvem</strong><small>Substitui a tela atual pelo que está no Supabase.</small></div></button><button class="smart-action" onclick="downloadBackup()"><span>📦</span><div><strong>Baixar backup JSON</strong><small>Backup manual de segurança.</small></div></button><button class="smart-action danger-soft" onclick="logoutSupabase()"><span>🚪</span><div><strong>Sair da conta</strong><small>Remove a sessão deste navegador.</small></div></button></div>${cloud.syncError ? `<p class="cloud-error">${escapeHtml(cloud.syncError)}</p>` : ''}</div><div class="panel pad"><h2 class="panel-title">Configuração</h2><p class="panel-subtitle">URL configurada:</p><pre class="sql-box">${escapeHtml(cfg.url || 'Não configurada')}</pre><p class="panel-subtitle">Anon key configurada: <strong>${cfg.anonKey ? 'sim' : 'não'}</strong></p><div class="auth-actions"><button class="btn" onclick="openResetSupabaseConfig()">Alterar Supabase</button><button class="btn" onclick="copySupabaseSql()">Copiar SQL</button></div><hr style="border:0;border-top:1px solid var(--line-soft);margin:18px 0"><h3>SQL da tabela</h3><pre class="sql-box">${escapeHtml(SUPABASE_SCHEMA_SQL)}</pre></div></div></section>`;
}

function renderContestsPage() {
  const totalAll = state.contests.reduce((acc, c) => {
    const t = totals(c); acc.minutes += t.minutes; acc.questions += t.questions; acc.completed += t.completed; acc.topics += t.topics; acc.readiness += t.readiness; return acc;
  }, { minutes: 0, questions: 0, completed: 0, topics: 0, readiness: 0 });
  const avgReadiness = state.contests.length ? Math.round(totalAll.readiness / state.contests.length) : 0;
  return `<section class="page"><div class="brand" style="height:auto;border:0;padding:0;margin:0 0 16px"><div class="logo" style="font-size:48px">Controle concursos Pro</div></div><div class="top-actions"><button class="btn" onclick="toggleTheme()">🌗 Tema <strong>${state.theme === 'dark' ? 'Escuro' : 'Claro'}</strong></button><button class="btn" onclick="downloadBackup()">💾 Baixar backup</button><label class="btn" for="restoreInput">📁 Restaurar backup</label><input id="restoreInput" class="visually-hidden" type="file" accept="application/json"><button class="btn" onclick="openImportEditalModal()">📦 Importar edital em texto</button></div><span class="eyebrow">Mural de concursos</span><h1 class="title-xl">Meus <span class="grad">Concursos</span></h1><p class="subtitle">Agora com diagnóstico automático, revisões inteligentes, caderno de erros e metas diárias.</p><div class="panel contest-summary"><h3 style="margin:0 0 18px;text-transform:uppercase;letter-spacing:3px;color:var(--muted);font-size:14px">Estatísticas gerais</h3><div class="summary-row"><div class="summary-item"><div class="summary-value">${minutesToLabel(totalAll.minutes)}</div><div class="summary-label">Tempo total</div></div><div class="summary-item"><div class="summary-value" style="color:var(--yellow)">${totalAll.questions}</div><div class="summary-label">Questões</div></div><div class="summary-item"><div class="summary-value" style="color:var(--green)">${avgReadiness}%</div><div class="summary-label">Prontidão média</div></div><div class="summary-item"><div class="summary-value" style="color:var(--purple)">${totalAll.completed}/${totalAll.topics}</div><div class="summary-label">Edital coberto</div></div><div class="summary-item"><div class="summary-value">${state.contests.length}</div><div class="summary-label">Concursos</div></div></div></div><div class="section-line"><h2>Em andamento <span class="badge">${state.contests.length} concurso(s)</span></h2><button class="btn btn-primary" onclick="openContestModal()">+ Cadastrar Novo Concurso</button></div><div class="contest-grid">${state.contests.map(c => renderContestCard(c)).join('')}<button class="empty-card" onclick="openContestModal()"><span style="font-size:26px">+</span><strong>Novo concurso</strong><span>Monte manualmente ou importe por texto</span></button></div></section>`;
}
function renderContestCard(c) {
  const t = totals(c);
  const d = daysUntil(c.date);
  const deadline = d === null ? 'Sem data de prova' : d >= 0 ? `${d} dia(s) até a prova` : `prova há ${Math.abs(d)} dia(s)`;
  return `<article class="contest-card" onclick="selectContest('${c.id}')"><div class="contest-card-head"><div class="contest-icon">🏛️</div><div><h3 title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</h3><div class="card-meta">${escapeHtml(c.banca || 'Banca não definida')}</div><div class="card-meta">${escapeHtml(deadline)}</div></div></div><div style="color:var(--purple);font-weight:950;text-transform:uppercase;margin-bottom:4px">✨ ${escapeHtml(c.mode || 'Pré-edital')}</div><div class="rank-pill" style="margin-bottom:10px">🎯 prontidão ${t.readiness}% · ${t.overdue} revisão(ões) vencida(s)</div><div class="card-stats"><div class="card-stat"><strong>${minutesToLabel(t.minutes)}</strong>Horas</div><div class="card-stat"><strong>${t.questions}</strong>Questões</div><div class="card-stat"><strong>${t.acc ?? '—'}%</strong>Acertos</div></div></article>`;
}
window.selectContest = (id) => { state.activeContestId = id; state.page = 'dashboard'; saveState(); render(); };
window.toggleTheme = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; saveState(); render(); };

function renderDashboardPage() {
  const c = contest(); const t = totals(c); const goals = ensureTodayGoals(c); saveState();
  const actions = nextActions(c);
  const weakSubject = [...c.subjects].map(s => ({ s, stats: subjectStats(s, c) })).sort((a, b) => a.stats.score - b.stats.score)[0];
  const d = daysUntil(c.date);
  const eta = estimateFinish(c);
  return `<section class="page"><div class="page-title-row"><div><span class="eyebrow">Painel de aprovação</span><h1 class="title-xl" style="font-size:34px">${escapeHtml(c.title).toUpperCase()}</h1><p class="subtitle">${escapeHtml(c.banca || 'Banca não definida')} · ${escapeHtml(c.mode || 'Pré-edital')}</p></div><div class="dashboard-date"><strong>${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</strong><span>${d === null ? 'Data da prova não cadastrada' : d >= 0 ? `${d} dia(s) restantes` : 'Prova já passou'}</span></div></div><div class="grid grid-5">${statCard('🎯', `${t.readiness}%`, 'Prontidão geral', '#52e89d', readinessMessage(t.readiness))}${statCard('✅', `${t.completed}/${t.topics}`, 'Edital coberto', '#5aa5ff', `${pct(t.completed, t.topics)}% concluído`)}${statCard('🔁', `${t.overdue}/${t.dueToday}`, 'Vencidas/hoje', '#ff9666', 'Revisões inteligentes')}${statCard('🔥', weakSubject ? `${weakSubject.stats.score}%` : '—', 'Matéria crítica', '#ef4962', weakSubject ? weakSubject.s.name : 'Sem dados')}${statCard('📅', eta, 'Previsão de conclusão', '#8a55ff', 'Baseada no ritmo atual')}</div><div class="grid grid-2 dashboard-pro" style="margin-top:26px"><div class="panel pad"><div class="approval-ring" style="--p:${t.readiness}"><span>${t.readiness}%</span></div><h2 class="panel-title">Radar da aprovação</h2><p class="panel-subtitle">O sistema combina cobertura do edital, acertos, revisões vencidas, tópicos fracos e simulados para estimar sua prontidão.</p><div class="radar-grid">${renderRadarItems(c)}</div></div><div class="panel pad"><div class="panel-header inline"><h2 class="panel-title">🧠 O que estudar agora</h2><button class="btn btn-sm" onclick="regenerateGoals()">Gerar metas</button></div><div class="action-list">${actions.map(a => `<button class="smart-action" onclick="${a.action}"><span>${a.icon}</span><div><strong>${escapeHtml(a.label)}</strong><small>${escapeHtml(a.detail)}</small></div></button>`).join('') || '<div class="empty-state">Cadastre tópicos e questões para liberar recomendações.</div>'}</div><hr style="border:0;border-top:1px solid var(--line-soft);margin:18px 0"><h3>Metas de hoje</h3>${renderGoalList(goals, true)}</div></div><div class="layout-dashboard"><div><div class="panel"><div class="panel-header"><div><h2 class="panel-title">Edital verticalizado</h2><p class="panel-subtitle">Clique na matéria para abrir tópicos, status, acertos e revisões.</p></div><button class="btn" onclick="openSubjectModal()">+ Adicionar matéria</button></div><table class="table"><thead><tr><th>Matéria</th><th>Status</th><th>Revisão</th><th>Questões</th><th>Prontidão</th><th></th></tr></thead><tbody>${c.subjects.map(s => renderSubjectRow(s)).join('')}</tbody></table></div><div class="panel" style="margin-top:24px"><div class="panel-header"><h2 class="panel-title">📊 Estudo semanal</h2><button class="btn btn-sm" onclick="openStudyModal()">Registrar estudo</button></div><div class="chart-box">${renderWeeklyBars(c)}</div></div></div><div class="grid"><div class="panel"><div class="panel-header"><h2 class="panel-title">🔁 Ciclo de estudos</h2><button class="btn btn-sm" onclick="openCycleModal()">Editar</button></div><div class="panel pad">${renderCycleList(c)}</div></div><div class="panel"><div class="panel-header"><h2 class="panel-title">🧭 Painel da prova</h2><button class="btn btn-sm" onclick="openExamModal()">Configurar</button></div><div class="panel pad"><p class="subtitle" style="font-size:16px">Nota de corte: <strong>${c.cutScore || 0}</strong> · Meta diária: <strong>${minutesToLabel(c.targetHoursDay || 0)}</strong></p><p class="subtitle" style="font-size:16px">Último simulado: <strong>${t.lastSim ? `${t.lastSim.score}/${t.lastSim.max}` : '—'}</strong></p></div></div></div></div></section>`;
}
function readinessMessage(v) { if (v >= 85) return 'nível competitivo'; if (v >= 70) return 'bom caminho'; if (v >= 50) return 'precisa consolidar'; return 'fase de construção'; }
function estimateFinish(c) {
  const topicsLeft = allTopics(c).filter(t => !['studied', 'reviewed', 'mastered'].includes(topicStatus(t))).length;
  if (!topicsLeft) return 'Concluído';
  const active = Math.max(1, activeDays(c));
  const donePerDay = Math.max(0.25, totals(c).completed / active);
  return `${Math.ceil(topicsLeft / donePerDay)} dia(s)`;
}
function renderRadarItems(c) {
  const t = totals(c); const sims = c.simulations || [];
  const simAvg = sims.length ? Math.round(sims.reduce((a, s) => a + Number(s.score || 0) / Math.max(1, Number(s.max || 1)) * 100, 0) / sims.length) : 0;
  const items = [
    ['Cobertura', pct(t.completed, t.topics), 'Tópicos estudados'],
    ['Questões', Math.min(100, Math.round(t.questions / 10)), `${t.questions} resolvidas`],
    ['Acertos', t.acc || 0, 'Taxa global'],
    ['Revisões', Math.max(0, 100 - t.overdue * 12), `${t.overdue} vencidas`],
    ['Simulados', simAvg, sims.length ? `${sims.length} registrado(s)` : 'Sem simulados'],
  ];
  return items.map(([name, value, detail]) => `<div class="radar-item"><span>${name}</span><div class="progress"><span style="width:${clamp(value,0,100)}%"></span></div><strong>${clamp(value,0,100)}%</strong><small>${detail}</small></div>`).join('');
}
function renderSubjectRow(s) {
  const c = contest(); const st = subjectStats(s, c); const nextReview = nextReviewForSubject(s); const accuracy = st.accuracy === null ? '—' : st.accuracy + '%';
  return `<tr onclick="setPage('subject',{subjectId:'${s.id}'})"><td><span class="color-square" style="background:${s.color}"></span><strong>${escapeHtml(s.name)}</strong><br><small>${st.done}/${st.total} tópicos · ${st.weak} crítico(s)</small></td><td>${subjectStatusBadge(st)}</td><td>${nextReview ? toBR(nextReview) : '—'}</td><td>${st.right + st.wrong ? `${st.right}/${st.right + st.wrong} · ${accuracy}` : '—'}</td><td><div class="progress-line"><div class="progress"><span style="width:${st.score}%"></span></div>${st.score}%</div></td><td><button class="btn btn-sm" onclick="event.stopPropagation();openSubjectSettings('${s.id}')">⋮</button></td></tr>`;
}
function subjectStatusBadge(st) { if (!st.total) return statusBadge('not_started'); if (st.score >= 88) return statusBadge('mastered'); if (st.weak) return statusBadge('weak'); if (st.progress >= 70) return statusBadge('reviewed'); if (st.progress > 0) return statusBadge('studying'); return statusBadge('not_started'); }
function nextReviewForSubject(s) { return s.topics.map(t => t.reviewDate).filter(Boolean).sort()[0]; }
function renderWeeklyBars(c) {
  const days = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); return d; });
  const data = days.map(d => { const iso = d.toISOString().slice(0, 10); const minutes = (c.sessions || []).filter(s => s.date === iso).reduce((a, b) => a + Number(b.minutes || 0), 0); const questions = (c.questionSessions || []).filter(q => q.date === iso).reduce((a, b) => a + Number(b.right || 0) + Number(b.wrong || 0), 0); return { label: d.toLocaleDateString('pt-BR', { weekday: 'short' }).slice(0, 3), minutes, questions }; });
  const max = Math.max(60, ...data.map(d => d.minutes));
  return `<div class="bars">${data.map(d => `<div class="bar" data-label="${d.label}" title="${minutesToLabel(d.minutes)} · ${d.questions} questões" style="height:${Math.max(2, d.minutes / max * 180)}px"></div>`).join('')}</div><div class="legend"><span><i class="dot"></i>Tempo de estudo</span><span><i class="dot" style="background:var(--yellow)"></i>Questões aparecem no tooltip</span></div>`;
}
function renderCycleList(c) {
  if (!c.cycle?.length) return `<p class="subtitle" style="font-size:15px">Nenhuma matéria no ciclo.</p><button class="btn btn-primary" onclick="openCycleModal()">Montar ciclo agora</button>`;
  const total = c.cycle.reduce((a, b) => a + Number(b.minutes || 0), 0) || 1;
  return c.cycle.map(item => { const s = c.subjects.find(x => x.id === item.subjectId); const p = pct(item.minutes, total); return `<div class="dist-row"><span><span class="color-square" style="background:${s?.color || '#5aa5ff'}"></span>${escapeHtml(s?.name || 'Matéria')}</span><span>${item.minutes}min</span><strong>${p}%</strong></div>`; }).join('');
}

function renderSubjectPage() {
  const c = contest(); const s = subjectById(state.selectedSubjectId) || c.subjects[0];
  if (!s) return `<section class="page"><button class="btn" onclick="setPage('dashboard')">← Voltar</button><h1>Nenhuma matéria cadastrada.</h1></section>`;
  state.selectedSubjectId = s.id;
  const st = subjectStats(s, c);
  return `<section class="page"><div class="page-title-row"><div class="back-title"><button class="btn" onclick="setPage('dashboard')">← Voltar</button><div class="divider-v"></div><span style="color:${s.color};font-size:26px">▉</span><span class="subject-title">${escapeHtml(s.name)}</span><button class="btn btn-icon" onclick="openSubjectSettings('${s.id}')">⋮</button></div><div class="subtitle">Prontidão ${st.score}% · ${st.done}/${st.total} tópicos · ${st.weak} crítico(s)</div></div><div class="top-actions" style="margin:0"><button class="btn" onclick="openQuestionSessionModal('${s.id}')">📝 Registrar questões</button><button class="btn btn-primary" onclick="addTopicPrompt('${s.id}')">+ Novo tópico</button></div></div><div class="subject-overview"><div class="subject-percent"><span>${st.score}%</span><div><div class="progress" style="width:220px"><span style="width:${st.score}%"></span></div><p class="subtitle" style="font-size:15px;margin-top:8px">${STATUS_LABELS[subjectStatusFromScore(st)]}</p></div></div><div class="subject-mini-stats"><div><strong>${minutesToLabel(st.minutes)}</strong><span>Tempo</span></div><div><strong>${st.right + st.wrong || '—'}</strong><span>Questões</span></div><div><strong>${st.accuracy === null ? '—' : st.accuracy + '%'}</strong><span>Acertos</span></div></div></div><div class="material-strip"><div><h3>📚 Material geral da matéria</h3><p>${s.materials?.length ? s.materials.map(escapeHtml).join(' · ') : 'Playlists, cursos, PDFs, flashcards e observações.'}</p></div><button class="btn btn-icon" onclick="openMaterialsModal('${s.id}')">+</button></div><div class="section-line"><h2>Tópicos do edital</h2><button class="btn" onclick="openImportEditalModal('${s.id}')">Importar tópicos</button></div><div class="topic-list">${s.topics.map(t => renderTopicCard(s, t)).join('') || `<div class="empty-card"><span>📭</span><strong>Nenhum tópico ainda</strong><button class="btn btn-primary" onclick="addTopicPrompt('${s.id}')">Criar primeiro tópico</button></div>`}</div></section>`;
}
function subjectStatusFromScore(st) { if (st.score >= 88) return 'mastered'; if (st.weak) return 'weak'; if (st.progress >= 70) return 'reviewed'; if (st.progress > 0) return 'studying'; return 'not_started'; }
function renderTopicCard(s, t) {
  const acc = topicAccuracy(t); const totalQ = Number(t.questions?.right || 0) + Number(t.questions?.wrong || 0); const score = topicScore(t); const overdue = t.reviewDate && t.reviewDate < todayISO();
  return `<article class="topic-card ${overdue ? 'urgent' : ''}"><div class="topic-main"><button class="topic-toggle" onclick="toggleTopic('${t.id}')">${t.open ? '▾' : '▸'}</button><div class="topic-title"><strong>${escapeHtml(t.name)}</strong><div class="topic-tags">${statusBadge(topicStatus(t))}<span class="badge">peso ${t.weight || 1}</span>${overdue ? '<span class="status-badge danger">revisão vencida</span>' : ''}</div></div><div class="topic-metrics"><div class="progress"><span style="width:${score}%"></span></div><small>Domínio ${score}% · ${totalQ ? `${acc}% acertos` : 'sem questões'}</small></div><div class="topic-actions"><button class="btn btn-sm" onclick="quickSession('${s.id}','${t.id}')">⏱️</button><button class="btn btn-sm" onclick="openQuestionSessionModal('${s.id}','${t.id}')">📝</button><button class="btn btn-sm" onclick="markStudied('${t.id}')">✓</button><button class="btn btn-sm" onclick="openTopicSettings('${t.id}')">⋮</button></div></div>${t.open ? `<div class="topic-body"><div class="topic-info-grid"><div><span>Próxima revisão</span><strong>${t.reviewDate ? toBR(t.reviewDate) : '—'}</strong></div><div><span>Último estudo</span><strong>${t.lastStudied ? toBR(t.lastStudied) : '—'}</strong></div><div><span>Questões</span><strong>${t.questions?.right || 0} certas · ${t.questions?.wrong || 0} erradas</strong></div><div><span>Prioridade</span><strong>${escapeHtml(t.priority || 'normal')}</strong></div></div>${t.notes ? `<div class="quote" style="font-style:normal">${escapeHtml(t.notes)}</div>` : ''}<div class="subtopic-list">${(t.subtopics || []).map(st => `<div class="subtopic"><span>${escapeHtml(st.name)}</span>${statusBadge(st.status || (st.studied ? 'studied' : 'not_started'))}<button class="btn btn-sm" onclick="deleteSubtopic('${t.id}','${st.id}')">×</button></div>`).join('') || '<p class="subtitle" style="font-size:14px">Nenhum subtópico cadastrado.</p>'}</div><button class="btn btn-sm" onclick="addSubtopicInline('${t.id}')">+ Subtópico</button></div>` : ''}</article>`;
}
window.toggleTopic = (tid) => { const res = topicById(tid); if (res) { res.topic.open = !res.topic.open; saveState(); render(); } };
window.addTopicPrompt = (sid) => { const name = prompt('Nome do tópico:'); const s = subjectById(sid); if (name && s) { s.topics.push(createTopic(name.trim(), { status: 'not_started' })); saveState(); render(); toast('Tópico criado.'); } };
window.addSubtopicInline = (tid) => { const name = prompt('Nome do subtópico:'); const res = topicById(tid); if (name && res) { res.topic.subtopics.push(createSubtopic(name.trim())); saveState(); render(); toast('Subtópico criado.'); } };
window.deleteSubtopic = (tid, stid) => { const res = topicById(tid); if (res && confirm('Excluir subtópico?')) { res.topic.subtopics = res.topic.subtopics.filter(x => x.id !== stid); saveState(); render(); } };
window.markStudied = (tid) => { const res = topicById(tid); if (!res) return; res.topic.studied = true; res.topic.status = 'studied'; res.topic.lastStudied = todayISO(); saveState(); openReviewModal(tid); };
window.quickSession = (sid, tid) => openStudyModal(sid, tid);

function renderPlannerPage() {
  const c = contest(); const goals = ensureTodayGoals(c); const done = goals.items.filter(g => g.done).length;
  return `<section class="page"><div class="page-title-row"><div><span class="eyebrow">Plano adaptativo</span><h1 class="title-xl" style="font-size:38px">🧠 Metas do Dia</h1><p class="subtitle">Geradas automaticamente com base em revisões vencidas, pontos fracos e tópicos ainda não iniciados.</p></div><div class="top-actions" style="margin:0"><button class="btn" onclick="regenerateGoals()">🔄 Regerar</button><button class="btn btn-primary" onclick="openStudyModal()">Registrar estudo</button></div></div><div class="grid grid-4">${statCard('✅', `${done}/${goals.items.length}`, 'Metas feitas', '#52e89d')}${statCard('🔁', totals(c).overdue, 'Revisões vencidas', '#ff9666')}${statCard('🔥', totals(c).weak, 'Tópicos críticos', '#ef4962')}${statCard('⏱️', minutesToLabel(c.targetHoursDay || 0), 'Meta diária de tempo', '#5aa5ff')}</div><div class="grid grid-2" style="margin-top:28px"><div class="panel pad"><h2 class="panel-title">Checklist de hoje</h2>${renderGoalList(goals)}</div><div class="panel pad"><h2 class="panel-title">Fila inteligente</h2><div class="critical-list">${criticalTopics(c, 8).map(t => `<button class="critical-item" onclick="setPage('subject',{subjectId:'${t.subjectId}'})"><span class="color-square" style="background:${t.color}"></span><div><strong>${escapeHtml(t.name)}</strong><small>${escapeHtml(t.subjectName)} · domínio ${t.score}% · ${t.acc === null ? 'sem questões' : t.acc + '% acertos'}</small></div></button>`).join('')}</div></div></div></section>`;
}
function renderGoalList(goals, compact = false) {
  if (!goals?.items?.length) return '<div class="empty-state">Nenhuma meta para hoje.</div>';
  return `<div class="goal-list ${compact ? 'compact' : ''}">${goals.items.map(g => `<label class="goal-item ${g.done ? 'done' : ''}"><input type="checkbox" ${g.done ? 'checked' : ''} onchange="toggleGoal('${g.id}',this.checked)"><span class="goal-icon">${g.type === 'review' ? '🔁' : g.type === 'questions' ? '📝' : '📚'}</span><div><strong>${escapeHtml(g.title)}</strong><small>${escapeHtml(g.detail || '')}</small></div>${g.topicId ? `<button type="button" class="btn btn-sm" onclick="event.preventDefault();setPage('subject',{subjectId:'${g.subjectId}'})">Abrir</button>` : ''}</label>`).join('')}</div>`;
}
window.toggleGoal = (goalId, checked) => { const goals = ensureTodayGoals(); const g = goals.items.find(x => x.id === goalId); if (g) { g.done = checked; saveState(); render(); } };
window.regenerateGoals = () => { const c = contest(); c.goals[todayISO()] = generateGoals(c); saveState(); render(); toast('Metas recalculadas.'); };

function renderReviewsPage() {
  const c = contest(); const topics = allTopics(c).filter(t => t.reviewDate).sort((a, b) => a.reviewDate.localeCompare(b.reviewDate));
  const due = topics.filter(t => t.reviewDate <= todayISO()); const future = topics.filter(t => t.reviewDate > todayISO());
  return `<section class="page"><div class="page-title-row"><div><h1 class="title-xl" style="font-size:38px">🔁 Revisões Inteligentes</h1><p class="subtitle">A próxima revisão é recalculada conforme seu desempenho.</p></div><button class="btn btn-primary" onclick="openReviewQueueModal()">Modo revisão rápida</button></div><div class="grid grid-4">${statCard('🚨', due.length, 'Para revisar agora', '#ef4962')}${statCard('📅', future.length, 'Agendadas', '#5aa5ff')}${statCard('🧠', totals(c).mastered, 'Dominados', '#52e89d')}${statCard('🔥', totals(c).weak, 'Precisam reforço', '#ff9666')}</div><div class="grid grid-2" style="margin-top:26px"><div class="panel pad"><h2 class="panel-title">Vencidas ou hoje</h2>${renderReviewList(due, true)}</div><div class="panel pad"><h2 class="panel-title">Próximas revisões</h2>${renderReviewList(future, false)}</div></div></section>`;
}
function renderReviewList(list, due) {
  if (!list.length) return `<div class="empty-state">${due ? 'Nada vencido. Excelente!' : 'Nenhuma revisão futura agendada.'}</div>`;
  return `<div class="review-list">${list.map(t => `<div class="review-item ${t.reviewDate < todayISO() ? 'late' : ''}"><div><strong>${escapeHtml(t.name)}</strong><p>${escapeHtml(t.subjectName)} · ${toBR(t.reviewDate)} · domínio ${topicScore(t)}%</p></div><div class="review-actions"><button class="btn btn-sm" onclick="openQuestionSessionModal('${t.subjectId}','${t.id}')">Questões</button><button class="btn btn-green btn-sm" onclick="completeReview('${t.id}','facil')">Fácil</button><button class="btn btn-sm" onclick="completeReview('${t.id}','medio')">Médio</button><button class="btn btn-danger btn-sm" onclick="completeReview('${t.id}','dificil')">Difícil</button></div></div>`).join('')}</div>`;
}
window.completeReview = (tid, quality = 'medio') => { const res = topicById(tid); if (res) { const days = recommendReviewDays({ stage: res.topic.reviewStage || 0, quality }); res.topic.reviewDate = addDaysISO(days); res.topic.reviewStage = Number(res.topic.reviewStage || 0) + 1; res.topic.status = quality === 'dificil' ? 'weak' : quality === 'facil' ? 'mastered' : 'reviewed'; res.topic.lastStudied = todayISO(); saveState(); render(); toast(`Revisão reagendada para ${days} dia(s).`); } };
window.openReviewQueueModal = () => { const due = allTopics().filter(t => t.reviewDate && t.reviewDate <= todayISO()).slice(0, 10); openModal(`<div class="modal-head"><h2 class="modal-title">Modo revisão rápida</h2><button class="close-x" onclick="closeModal()">×</button></div><div class="modal-body">${due.length ? due.map(t => `<div class="review-item"><div><strong>${escapeHtml(t.name)}</strong><p>${escapeHtml(t.subjectName)} · ${toBR(t.reviewDate)}</p></div><button class="btn btn-green" onclick="completeReview('${t.id}','medio');closeModal()">Concluir</button></div>`).join('') : '<div class="empty-state">Nenhuma revisão vencida.</div>'}</div>`, 'large'); };

function renderErrorsPage() {
  const c = contest(); const list = filteredErrors(c); const all = c.errors || [];
  const typeCount = Object.keys(ERROR_TYPES).map(k => [k, all.filter(e => e.type === k).length]).sort((a, b) => b[1] - a[1]);
  return `<section class="page"><div class="page-title-row"><div><span class="eyebrow">Caderno de erros inteligente</span><h1 class="title-xl" style="font-size:38px">📒 Caderno de Erros</h1><p class="subtitle">Não registre só que errou. Registre por que errou.</p></div><button class="btn btn-primary" onclick="openErrorModal()">+ Adicionar erro</button></div><div class="grid grid-4">${statCard('📌', all.length, 'Erros registrados', '#5aa5ff')}${statCard('🔥', all.filter(e => e.status === 'nao_entendi').length, 'Não entendi', '#ef4962')}${statCard('🧠', all.filter(e => e.status === 'entendi').length, 'Entendi', '#ff9666')}${statCard('🏁', all.filter(e => e.status === 'dominado').length, 'Dominados', '#52e89d')}</div><div class="grid grid-3" style="margin-top:26px"><div class="panel pad"><h2 class="panel-title">Diagnóstico dos erros</h2>${typeCount.map(([k, n]) => `<div class="dist-row"><span>${ERROR_TYPES[k]}</span><strong>${n}</strong></div>`).join('')}</div><div class="panel pad" style="grid-column:span 2"><div class="filters"><select onchange="setErrorFilter('errorStatus',this.value)"><option value="all">Todos os status</option><option value="nao_entendi" ${state.filters.errorStatus === 'nao_entendi' ? 'selected' : ''}>Não entendi</option><option value="entendi" ${state.filters.errorStatus === 'entendi' ? 'selected' : ''}>Entendi</option><option value="dominado" ${state.filters.errorStatus === 'dominado' ? 'selected' : ''}>Dominado</option></select><select onchange="setErrorFilter('errorType',this.value)"><option value="all">Todos os tipos</option>${Object.entries(ERROR_TYPES).map(([k, v]) => `<option value="${k}" ${state.filters.errorType === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="error-list">${list.map(renderErrorCard).join('') || '<div class="empty-state">Nenhum erro encontrado com esse filtro.</div>'}</div></div></div></section>`;
}
function renderErrorCard(e) {
  return `<article class="error-card"><div class="error-head"><div><strong>${escapeHtml(e.title || 'Questão errada')}</strong><p>${escapeHtml(getSubjectName(e.subjectId))} · ${escapeHtml(getTopicName(e.topicId))} · ${ERROR_TYPES[e.type] || 'Erro'}</p></div><span class="status-badge ${e.status === 'dominado' ? 'success' : e.status === 'entendi' ? 'ok' : 'danger'}">${e.status === 'dominado' ? 'Dominado' : e.status === 'entendi' ? 'Entendi' : 'Não entendi'}</span></div>${e.question ? `<p class="error-question">${escapeHtml(e.question)}</p>` : ''}<div class="error-meta"><span>Marcada: <strong>${escapeHtml(e.marked || '—')}</strong></span><span>Correta: <strong>${escapeHtml(e.correct || '—')}</strong></span><span>Banca: <strong>${escapeHtml(e.banca || '—')}</strong></span><span>Revisão: <strong>${toBR(e.nextReview)}</strong></span></div>${e.explanation ? `<div class="quote" style="font-style:normal">${escapeHtml(e.explanation)}</div>` : ''}${e.law ? `<div class="law-box">⚖️ ${escapeHtml(e.law)}</div>` : ''}<div class="error-actions"><button class="btn btn-sm" onclick="openErrorModal('${e.id}')">Editar</button><button class="btn btn-sm" onclick="updateErrorStatus('${e.id}','entendi')">Entendi</button><button class="btn btn-green btn-sm" onclick="updateErrorStatus('${e.id}','dominado')">Dominei</button><button class="btn btn-danger btn-sm" onclick="deleteError('${e.id}')">Excluir</button></div></article>`;
}
window.setErrorFilter = (name, value) => { state.filters[name] = value; saveState(); render(); };
window.updateErrorStatus = (id, status) => { const e = contest().errors.find(x => x.id === id); if (e) { e.status = status; e.nextReview = status === 'dominado' ? '' : addDaysISO(status === 'entendi' ? 7 : 2); saveState(); render(); toast('Erro atualizado.'); } };
window.deleteError = (id) => { if (confirm('Excluir este erro?')) { const c = contest(); c.errors = c.errors.filter(e => e.id !== id); saveState(); render(); } };

function renderMetricsPage() {
  const c = contest(); const t = totals(c);
  return `<section class="page"><h1 class="title-xl" style="font-size:38px">📈 Métricas Avançadas</h1><p class="subtitle">Aqui o sistema mostra onde você está ganhando e onde está sangrando pontos.</p><div class="grid grid-5" style="margin-top:22px">${statCard('⏱️', minutesToLabel(t.minutes), 'Tempo acumulado', '#5aa5ff')}${statCard('📝', t.questions, 'Questões totais', '#8a55ff')}${statCard('🎯', t.acc === null ? '—' : t.acc + '%', 'Acertos globais', '#52e89d')}${statCard('📆', activeDays(c), 'Dias ativos', '#ff9666')}${statCard('🔥', t.weak, 'Pontos críticos', '#ef4962')}</div><div class="grid grid-2" style="margin-top:28px"><div class="panel pad"><h2 class="panel-title">Calendário de estudo</h2>${renderCalendarHeat(c)}</div><div class="panel pad"><h2 class="panel-title">Distribuição por matéria</h2>${renderDistribution(c)}</div><div class="panel pad"><h2 class="panel-title">Ranking de assuntos críticos</h2>${renderCriticalRanking(c)}</div><div class="panel pad"><h2 class="panel-title">Atividade recente</h2>${renderRecent(c)}</div></div></section>`;
}
function renderCalendarHeat(c) {
  const n = new Date(); const year = n.getFullYear(); const month = n.getMonth(); const first = new Date(year, month, 1); const last = new Date(year, month + 1, 0); const pad = (first.getDay() + 6) % 7;
  let cells = Array(pad).fill(null).concat([...Array(last.getDate())].map((_, i) => new Date(year, month, i + 1))); while (cells.length % 7) cells.push(null);
  const labels = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM'];
  return `<div style="margin-top:22px"><strong>${n.toLocaleDateString('pt-BR', { month: 'long' }).toUpperCase()} <span style="float:right;color:var(--muted)">${year}</span></strong><div class="calendar">${labels.map(x => `<div class="day-label">${x}</div>`).join('')}${cells.map(d => { if (!d) return '<div></div>'; const iso = d.toISOString().slice(0, 10); const mins = (c.sessions || []).filter(s => s.date === iso).reduce((a, b) => a + Number(b.minutes || 0), 0); const level = mins >= 180 ? 'l4' : mins >= 120 ? 'l3' : mins >= 60 ? 'l2' : mins > 0 ? 'l1' : ''; return `<div class="cal-day ${mins ? 'has-study ' + level : ''}" title="${minutesToLabel(mins)}">${d.getDate()}</div>`; }).join('')}</div></div>`;
}
function activeDays(c) { return new Set((c.sessions || []).filter(s => Number(s.minutes) > 0).map(s => s.date)).size; }
function renderDistribution(c) {
  const total = (c.sessions || []).reduce((a, b) => a + Number(b.minutes || 0), 0) || 1;
  return c.subjects.map(s => { const mins = (c.sessions || []).filter(x => x.subjectId === s.id).reduce((a, b) => a + Number(b.minutes || 0), 0); return `<div class="dist-row"><span><span class="color-square" style="background:${s.color}"></span>${escapeHtml(s.name)}</span><span>${minutesToLabel(mins)}</span><strong>${pct(mins, total)}%</strong></div>`; }).join('');
}
function renderCriticalRanking(c) { return criticalTopics(c, 10).map((t, i) => `<div class="critical-row"><strong>${i + 1}</strong><span><b>${escapeHtml(t.name)}</b><small>${escapeHtml(t.subjectName)} · ${t.acc === null ? 'sem questões' : t.acc + '% acertos'}</small></span><em>${t.score}%</em></div>`).join(''); }
function renderRecent(c) {
  const list = [...(c.sessions || [])].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 8);
  if (!list.length) return '<div class="empty-state">Nenhuma sessão registrada ainda.</div>';
  return `<div class="recent-list">${list.map(x => { const s = c.subjects.find(s => s.id === x.subjectId); const topic = topicById(x.topicId)?.topic; return `<div class="recent-item"><strong>${toBR(x.date)}</strong> · ${escapeHtml(s?.name || 'Matéria')} ${topic ? '· ' + escapeHtml(topic.name) : ''} · ${minutesToLabel(x.minutes)} · ${x.questions || 0} questão(ões)</div>`; }).join('')}</div>`;
}

function renderSimulationsPage() {
  const c = contest(); const sims = c.simulations || [];
  const best = sims.length ? Math.max(...sims.map(s => Number(s.score || 0) / Math.max(1, Number(s.max || 1)) * 100)) : null;
  const last = sims.length ? [...sims].sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] : null;
  const avg = sims.length ? Math.round(sims.reduce((a, b) => a + Number(b.score || 0) / Math.max(1, Number(b.max || 1)) * 100, 0) / sims.length) : null;
  return `<section class="page"><div class="page-title-row"><div><h1 class="title-xl" style="font-size:38px">🏆 Simulados</h1><p class="subtitle">Análise por nota, tempo, matéria e evolução.</p></div><button class="btn btn-primary" onclick="openSimulationModal()">+ Registrar simulado</button></div><div class="grid grid-4">${statCard('🏆', best === null ? '—' : Math.round(best) + '%', 'Melhor desempenho', '#ff9666')}${statCard('📊', last ? Math.round(last.score / Math.max(1, last.max) * 100) + '%' : '—', 'Último simulado', '#5aa5ff')}${statCard('📈', avg === null ? '—' : avg + '%', 'Média geral', '#8a55ff')}${statCard('🎯', c.cutScore ? c.cutScore + '%' : '—', 'Nota de corte', '#ffe445')}</div><div class="grid grid-2" style="margin-top:30px"><div class="panel"><div class="panel-header"><h2 class="panel-title">📈 Evolução</h2></div><div class="chart-box">${renderSimulationBars(c)}</div></div><div class="panel"><div class="panel-header"><h2 class="panel-title">Simulados registrados</h2></div><div class="panel pad">${sims.length ? `<div class="sim-list">${sims.map(s => `<div class="sim-item"><div><strong>${escapeHtml(s.name)}</strong><p class="panel-subtitle">${toBR(s.date)} · ${s.score}/${s.max} · ${s.minutes || 0}min</p></div><div class="sim-score">${Math.round(s.score / Math.max(1, s.max) * 100)}%</div><button class="btn btn-sm" onclick="deleteSimulation('${s.id}')">×</button></div>`).join('')}</div>` : '<div class="empty-state"><div class="big">📋</div><strong>Nenhum simulado registrado</strong><p>Clique em “+ Registrar simulado” para começar.</p></div>'}</div></div><div class="panel pad"><h2 class="panel-title">🔎 Raio-x por matéria</h2>${renderSimulationXray(c)}</div><div class="panel pad"><h2 class="panel-title">Diagnóstico automático</h2>${renderSimulationDiagnosis(c)}</div></div></section>`;
}
function renderSimulationBars(c) { const sims = (c.simulations || []).slice(-10); if (!sims.length) return '<div class="empty-state">Registre seu primeiro simulado para visualizar a evolução.</div>'; return `<div class="bars">${sims.map((s, i) => { const val = Number(s.score || 0) / Math.max(1, Number(s.max || 1)) * 100; return `<div class="bar" data-label="S${i + 1}" style="height:${Math.max(4, val / 100 * 180)}px" title="${escapeHtml(s.name)}: ${Math.round(val)}%"></div>`; }).join('')}</div>`; }
function renderSimulationXray(c) {
  const aggregate = new Map(); c.subjects.forEach(s => aggregate.set(s.id, { s, right: 0, wrong: 0 }));
  (c.simulations || []).forEach(sim => (sim.subjects || []).forEach(x => { const a = aggregate.get(x.subjectId); if (a) { a.right += Number(x.right || 0); a.wrong += Number(x.wrong || 0); } }));
  return [...aggregate.values()].map(a => { const total = a.right + a.wrong; const p = total ? Math.round(a.right / total * 100) : 0; return `<div class="dist-row"><span><span class="color-square" style="background:${a.s.color}"></span>${escapeHtml(a.s.name)}</span><span>${a.right}/${total}</span><strong>${total ? p + '%' : '—'}</strong></div>`; }).join('');
}
function renderSimulationDiagnosis(c) {
  const agg = c.subjects.map(s => ({ s, stats: subjectStats(s, c) })).filter(x => x.stats.right + x.stats.wrong > 0).sort((a, b) => (a.stats.accuracy || 0) - (b.stats.accuracy || 0));
  if (!agg.length) return '<div class="empty-state">Registre acertos por matéria para liberar o diagnóstico.</div>';
  const worst = agg[0], best = agg[agg.length - 1];
  return `<div class="quote" style="font-style:normal">Seu ponto mais fraco atual é <strong>${escapeHtml(worst.s.name)}</strong> (${worst.stats.accuracy}%). O melhor desempenho está em <strong>${escapeHtml(best.s.name)}</strong> (${best.stats.accuracy}%).</div><p>Próxima ação recomendada: fazer questões do ranking crítico e revisar o caderno de erros dessa matéria.</p>`;
}
window.deleteSimulation = (id) => { if (confirm('Excluir simulado?')) { const c = contest(); c.simulations = c.simulations.filter(s => s.id !== id); saveState(); render(); } };

function renderExamModePage() {
  const c = contest(); const cfg = c.examMode || { minutes: 240, questions: 80 };
  return `<section class="page"><div class="page-title-row"><div><span class="eyebrow">Simulação real</span><h1 class="title-xl" style="font-size:38px">⏳ Modo Prova</h1><p class="subtitle">Treine como se estivesse na prova: tempo, quantidade de questões e relatório final.</p></div><button class="btn" onclick="openExamModeConfig()">Configurar</button></div><div class="panel pad exam-panel"><div class="exam-clock" id="examClock">${minutesToLabel(cfg.minutes)}</div><p class="subtitle">${cfg.questions} questões · ${cfg.minutes} minutos</p><div class="top-actions" style="justify-content:center"><button class="btn btn-primary" onclick="startExamTimer(${cfg.minutes})">Iniciar timer</button><button class="btn" onclick="pauseExamTimer()">Pausar</button><button class="btn btn-danger" onclick="resetExamTimer(${cfg.minutes})">Resetar</button></div><div class="grid grid-3" style="margin-top:24px"><button class="panel pad exam-shortcut" onclick="openSimulationModal()"><strong>Registrar resultado</strong><span>Ao terminar, salve o simulado.</span></button><button class="panel pad exam-shortcut" onclick="setPage('errors')"><strong>Lançar erros</strong><span>Transforme erro em revisão.</span></button><button class="panel pad exam-shortcut" onclick="setPage('metrics')"><strong>Ver evolução</strong><span>Compare com simulados anteriores.</span></button></div></div></section>`;
}
let examTimer = null, examRemaining = null;
window.startExamTimer = (minutes) => { if (examRemaining === null) examRemaining = Number(minutes || 0) * 60; clearInterval(examTimer); examTimer = setInterval(() => { examRemaining = Math.max(0, examRemaining - 1); updateExamClock(); if (examRemaining === 0) { clearInterval(examTimer); toast('Tempo encerrado.'); } }, 1000); updateExamClock(); };
window.pauseExamTimer = () => { clearInterval(examTimer); toast('Timer pausado.'); };
window.resetExamTimer = (minutes) => { clearInterval(examTimer); examRemaining = Number(minutes || 0) * 60; updateExamClock(); };
function updateExamClock() { const el = $('#examClock'); if (!el || examRemaining === null) return; const m = Math.floor(examRemaining / 60); const s = examRemaining % 60; el.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; }

function renderHelpPage() {
  return `<section class="page"><h1 class="title-xl" style="font-size:38px">❓ Ajuda</h1><p class="subtitle">Sistema avançado para concurso: não é só controle, é diagnóstico.</p><div class="panel pad help-card"><h2>Como usar do jeito certo</h2><h3>1. Cadastre o edital verticalizado</h3><p>Crie matérias e tópicos. Use o botão de importar edital em texto para colar blocos do edital.</p><h3>2. Registre questões por tópico</h3><p>O sistema atualiza domínio, status e agenda a próxima revisão automaticamente.</p><h3>3. Use o caderno de erros</h3><p>Classifique o erro: conteúdo, atenção, interpretação, memória ou pressa. Isso mostra o motivo real da perda de pontos.</p><h3>4. Faça simulados</h3><p>Registre nota, tempo e desempenho por matéria. O diagnóstico indicará pontos críticos.</p><h3>5. Faça backup</h3><p>Use Baixar backup para salvar tudo em JSON e Restaurar backup para recuperar.</p></div></section>`;
}

function openModal(html, cls = '') { const wrap = document.createElement('div'); wrap.className = 'modal-backdrop'; wrap.innerHTML = `<div class="modal ${cls}">${html}</div>`; wrap.addEventListener('mousedown', e => { if (e.target === wrap) closeModal(); }); document.body.appendChild(wrap); }
function closeModal() { $('.modal-backdrop')?.remove(); }
window.closeModal = closeModal;

window.openContestModal = () => openModal(`<div class="modal-head"><h2 class="modal-title">Cadastrar novo concurso</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="contestForm"><div class="modal-body form-grid"><div class="field form-full"><label>Nome do concurso</label><input name="title" required placeholder="Ex.: Polícia Civil RO"></div><div class="field"><label>Banca</label><input name="banca" placeholder="Ex.: FGV, Cebraspe, IBFC"></div><div class="field"><label>Modo</label><select name="mode"><option>Pré-edital</option><option>Pós-edital</option><option>Concurso realizado</option></select></div><div class="field"><label>Faixa</label><select name="rank"><option>Faixa Branca</option><option>Faixa Azul</option><option>Faixa Roxa</option><option>Faixa Marrom</option><option>Faixa Preta</option></select></div><div class="field"><label>Data da prova</label><input name="date" type="date"></div><div class="field"><label>Meta diária em minutos</label><input name="targetHoursDay" type="number" value="120"></div><div class="field form-full"><label>Matérias iniciais</label><textarea name="subjects" placeholder="Uma matéria por linha">PORTUGUÊS\nINFORMÁTICA\nDIREITO CONSTITUCIONAL\nDIREITO ADMINISTRATIVO</textarea></div></div><div class="modal-foot"><button type="button" class="btn" onclick="closeModal()">Cancelar</button><button class="btn btn-primary">Criar concurso</button></div></form>`, 'large');
window.openSubjectModal = () => openModal(`<div class="modal-head"><h2 class="modal-title">Adicionar matéria</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="subjectForm"><div class="modal-body form-grid"><div class="field form-full"><label>Nome da matéria</label><input name="name" required placeholder="Ex.: Direito Penal"></div><div class="field"><label>Cor</label><input name="color" type="color" value="#5aa5ff"></div><div class="field"><label>Peso</label><input name="weight" type="number" min="1" value="1"></div></div><div class="modal-foot"><button type="button" class="btn" onclick="closeModal()">Cancelar</button><button class="btn btn-primary">Salvar</button></div></form>`);
window.deleteSubject = (sid) => { if (confirm('Excluir esta matéria e todos os tópicos?')) { const c = contest(); c.subjects = c.subjects.filter(s => s.id !== sid); c.sessions = c.sessions.filter(s => s.subjectId !== sid); c.errors = c.errors.filter(e => e.subjectId !== sid); saveState(); render(); } };
window.openReviewModal = (tid) => { const res = topicById(tid); if (!res) return; const q = res.topic.questions || { right: 0, wrong: 0 }; const days = recommendReviewDays({ right: q.right, wrong: q.wrong, stage: res.topic.reviewStage || 0 }); openModal(`<div class="modal-head"><h2 class="modal-title">✅ Tópico estudado</h2><button class="close-x" onclick="closeModal()">×</button></div><div class="modal-body"><div class="badge" style="width:100%;justify-content:center;margin-bottom:14px">${escapeHtml(res.topic.name)}</div><div class="quote" style="font-style:normal">Sugestão automática: revisar em <strong>${days} dia(s)</strong>, com base no desempenho registrado.</div><div class="quick-days">${[1, 3, 7, 15, 30, 60].map(d => `<button class="day-option" onclick="scheduleReview('${tid}',${d})"><strong>${d}</strong><span>dias</span></button>`).join('')}</div><div class="field"><label>Data personalizada</label><input id="customReview" type="date" value="${addDaysISO(days)}"></div></div><div class="modal-foot"><button class="btn" onclick="noReview('${tid}')">Não revisar</button><button class="btn btn-primary" onclick="scheduleReviewCustom('${tid}')">Agendar revisão</button></div>`); };
window.scheduleReview = (tid, days) => { const res = topicById(tid); if (res) { res.topic.reviewDate = addDaysISO(days); res.topic.reviewStage = Number(res.topic.reviewStage || 0) + 1; saveState(); closeModal(); render(); toast('Revisão agendada.'); } };
window.scheduleReviewCustom = (tid) => { const v = $('#customReview')?.value; const res = topicById(tid); if (res) { res.topic.reviewDate = v || ''; res.topic.reviewStage = Number(res.topic.reviewStage || 0) + 1; saveState(); closeModal(); render(); toast(v ? 'Revisão agendada.' : 'Tópico concluído.'); } };
window.noReview = (tid) => { const res = topicById(tid); if (res) { res.topic.reviewDate = ''; saveState(); closeModal(); render(); toast('Tópico concluído sem revisão.'); } };
window.openTopicSettings = (tid) => { const res = topicById(tid); if (!res) return; const t = res.topic; openModal(`<div class="modal-head"><h2 class="modal-title">Configurações do tópico</h2><button class="close-x" onclick="closeModal()">×</button></div><div class="modal-body form-grid"><div class="field form-full"><label>Nome</label><input id="renameTopic" value="${escapeHtml(t.name)}"></div><div class="field"><label>Status</label><select id="topicStatus">${Object.entries(STATUS_LABELS).map(([k, v]) => `<option value="${k}" ${topicStatus(t) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="field"><label>Peso</label><input id="topicWeight" type="number" min="1" value="${t.weight || 1}"></div><div class="field"><label>Prioridade</label><select id="topicPriority"><option ${t.priority === 'normal' ? 'selected' : ''}>normal</option><option ${t.priority === 'alta' ? 'selected' : ''}>alta</option><option ${t.priority === 'baixa' ? 'selected' : ''}>baixa</option></select></div><div class="field"><label>Próxima revisão</label><input id="topicReview" type="date" value="${t.reviewDate || ''}"></div><div class="field form-full"><label>Anotações</label><textarea id="topicNotes">${escapeHtml(t.notes || '')}</textarea></div></div><div class="modal-foot"><button class="btn btn-danger" onclick="deleteTopic('${tid}')">Excluir</button><button class="btn btn-primary" onclick="saveTopicSettings('${tid}')">Salvar</button></div>`, 'large'); };
window.saveTopicSettings = (tid) => { const res = topicById(tid); if (res) { res.topic.name = $('#renameTopic').value.trim() || res.topic.name; res.topic.status = $('#topicStatus').value; res.topic.studied = ['studied', 'reviewed', 'mastered'].includes(res.topic.status); res.topic.weight = Number($('#topicWeight').value || 1); res.topic.priority = $('#topicPriority').value; res.topic.reviewDate = $('#topicReview').value || ''; res.topic.notes = $('#topicNotes').value || ''; saveState(); closeModal(); render(); toast('Tópico atualizado.'); } };
window.deleteTopic = (tid) => { const res = topicById(tid); if (res && confirm('Excluir tópico, subtópicos e registros?')) { res.subject.topics = res.subject.topics.filter(t => t.id !== tid); contest().errors = contest().errors.filter(e => e.topicId !== tid); saveState(); closeModal(); render(); } };
window.openSubjectSettings = (sid) => { const s = subjectById(sid); if (!s) return; openModal(`<div class="modal-head"><h2 class="modal-title">Configurações da matéria</h2><button class="close-x" onclick="closeModal()">×</button></div><div class="modal-body form-grid"><div class="field"><label>Nome</label><input id="subName" value="${escapeHtml(s.name)}"></div><div class="field"><label>Cor</label><input id="subColor" type="color" value="${s.color}"></div><div class="field"><label>Peso</label><input id="subWeight" type="number" min="1" value="${s.weight || 1}"></div></div><div class="modal-foot"><button class="btn btn-danger" onclick="deleteSubject('${sid}');closeModal()">Excluir</button><button class="btn btn-primary" onclick="saveSubjectSettings('${sid}')">Salvar</button></div>`); };
window.saveSubjectSettings = (sid) => { const s = subjectById(sid); if (s) { s.name = $('#subName').value.toUpperCase(); s.color = $('#subColor').value; s.weight = Number($('#subWeight').value || 1); saveState(); closeModal(); render(); toast('Matéria atualizada.'); } };
window.openMaterialsModal = (sid) => { const s = subjectById(sid); if (!s) return; openModal(`<div class="modal-head"><h2 class="modal-title">Materiais da matéria</h2><button class="close-x" onclick="closeModal()">×</button></div><div class="modal-body"><p class="subtitle">Cole links, livros, PDFs, aulas e observações. Um por linha.</p><div class="field"><label>Materiais gerais</label><textarea id="materialsText">${escapeHtml(s.materials?.join('\n') || '')}</textarea></div></div><div class="modal-foot"><button class="btn btn-primary" onclick="saveMaterials('${sid}')">Salvar</button></div>`); };
window.saveMaterials = (sid) => { const s = subjectById(sid); if (s) { s.materials = $('#materialsText').value.split('\n').map(x => x.trim()).filter(Boolean); saveState(); closeModal(); render(); toast('Materiais salvos.'); } };
window.openStudyModal = (sid = '', tid = '') => { const c = contest(); openModal(`<div class="modal-head"><h2 class="modal-title">⏱️ Registrar estudo</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="studyForm"><div class="modal-body form-grid"><div class="field"><label>Data</label><input name="date" type="date" value="${todayISO()}"></div><div class="field"><label>Matéria</label><select name="subjectId">${c.subjects.map(s => `<option value="${s.id}" ${s.id === sid ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}</select></div><div class="field"><label>Minutos</label><input name="minutes" type="number" min="1" value="45"></div><div class="field"><label>Questões feitas</label><input name="questions" type="number" min="0" value="0"></div><input type="hidden" name="topicId" value="${tid}"><div class="field form-full"><label>Observações</label><textarea name="notes" placeholder="O que estudou? Quais dificuldades apareceram?"></textarea></div></div><div class="modal-foot"><button type="button" class="btn" onclick="closeModal()">Cancelar</button><button class="btn btn-primary">Registrar</button></div></form>`); };
window.openQuestionSessionModal = (sid = '', tid = '') => { const c = contest(); const s = subjectById(sid) || c.subjects[0]; const topics = s?.topics || []; openModal(`<div class="modal-head"><h2 class="modal-title">📝 Registrar questões</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="questionSessionForm"><div class="modal-body form-grid"><div class="field"><label>Data</label><input name="date" type="date" value="${todayISO()}"></div><div class="field"><label>Matéria</label><select name="subjectId" onchange="closeModal();openQuestionSessionModal(this.value)">${c.subjects.map(x => `<option value="${x.id}" ${x.id === s?.id ? 'selected' : ''}>${escapeHtml(x.name)}</option>`).join('')}</select></div><div class="field form-full"><label>Tópico</label><select name="topicId">${topics.map(t => `<option value="${t.id}" ${t.id === tid ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('')}</select></div><div class="field"><label>Acertos</label><input name="right" type="number" min="0" value="0"></div><div class="field"><label>Erros</label><input name="wrong" type="number" min="0" value="0"></div><div class="field"><label>Banca</label><input name="banca" value="${escapeHtml(c.banca || '')}"></div><div class="field form-full"><label>Observações</label><textarea name="notes" placeholder="Ex.: errei por confundir prazo, exceção, competência..."></textarea></div><label class="check-line form-full"><input type="checkbox" name="createError" checked> Criar item no caderno de erros se houver erro</label></div><div class="modal-foot"><button type="button" class="btn" onclick="closeModal()">Cancelar</button><button class="btn btn-primary">Salvar desempenho</button></div></form>`, 'large'); };
window.openCycleModal = () => { const c = contest(); const map = new Map((c.cycle || []).map(x => [x.subjectId, x.minutes])); openModal(`<div class="modal-head"><h2 class="modal-title">Editar ciclo de estudos</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="cycleForm"><div class="modal-body">${c.subjects.map(s => `<div class="dist-row"><span><span class="color-square" style="background:${s.color}"></span>${escapeHtml(s.name)}</span><div class="field" style="width:140px"><input name="min_${s.id}" type="number" min="0" value="${map.get(s.id) || 0}" placeholder="min"></div></div>`).join('')}</div><div class="modal-foot"><button class="btn btn-primary">Salvar ciclo</button></div></form>`); };
window.openExamModal = () => openModal(`<div class="modal-head"><h2 class="modal-title">Painel da prova</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="examForm"><div class="modal-body form-grid"><div class="field"><label>Nota de corte (%)</label><input name="cutScore" type="number" min="0" max="100" value="${contest().cutScore || 0}"></div><div class="field"><label>Meta diária de estudo (min)</label><input name="targetHoursDay" type="number" min="0" value="${contest().targetHoursDay || 120}"></div><div class="field"><label>Data da prova</label><input name="date" type="date" value="${contest().date || ''}"></div></div><div class="modal-foot"><button class="btn btn-primary">Salvar</button></div></form>`);
window.openExamModeConfig = () => { const cfg = contest().examMode || { minutes: 240, questions: 80 }; openModal(`<div class="modal-head"><h2 class="modal-title">Configurar modo prova</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="examModeForm"><div class="modal-body form-grid"><div class="field"><label>Minutos de prova</label><input name="minutes" type="number" min="1" value="${cfg.minutes}"></div><div class="field"><label>Número de questões</label><input name="questions" type="number" min="1" value="${cfg.questions}"></div></div><div class="modal-foot"><button class="btn btn-primary">Salvar</button></div></form>`); };
window.openSimulationModal = () => { const c = contest(); openModal(`<div class="modal-head"><h2 class="modal-title">Registrar simulado</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="simulationForm"><div class="modal-body form-grid"><div class="field"><label>Nome</label><input name="name" required value="Simulado ${c.simulations.length + 1}"></div><div class="field"><label>Data</label><input name="date" type="date" value="${todayISO()}"></div><div class="field"><label>Nota obtida</label><input name="score" type="number" min="0" value="0"></div><div class="field"><label>Nota máxima</label><input name="max" type="number" min="1" value="100"></div><div class="field"><label>Tempo gasto em minutos</label><input name="minutes" type="number" min="0" value="0"></div><div class="field"><label>Banca</label><input name="banca" value="${escapeHtml(c.banca || '')}"></div><div class="form-full"><h3>Acertos e erros por matéria</h3>${c.subjects.map(s => `<div class="dist-row"><span><span class="color-square" style="background:${s.color}"></span>${escapeHtml(s.name)}</span><div style="display:flex;gap:8px"><input name="right_${s.id}" type="number" min="0" value="0" style="width:90px" placeholder="Acertos"><input name="wrong_${s.id}" type="number" min="0" value="0" style="width:90px" placeholder="Erros"></div></div>`).join('')}</div><div class="field form-full"><label>Diagnóstico do simulado</label><textarea name="notes" placeholder="O que derrubou sua nota?"></textarea></div></div><div class="modal-foot"><button type="button" class="btn" onclick="closeModal()">Cancelar</button><button class="btn btn-primary">Registrar</button></div></form>`, 'large'); };
window.openErrorModal = (id = '') => { const c = contest(); const existing = id ? c.errors.find(e => e.id === id) : null; const sid = existing?.subjectId || c.subjects[0]?.id || ''; const s = subjectById(sid); openModal(`<div class="modal-head"><h2 class="modal-title">${existing ? 'Editar erro' : 'Adicionar erro'}</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="errorForm"><input type="hidden" name="id" value="${existing?.id || ''}"><div class="modal-body form-grid"><div class="field form-full"><label>Título curto</label><input name="title" value="${escapeHtml(existing?.title || '')}" placeholder="Ex.: Errei inelegibilidade por condenação"></div><div class="field"><label>Matéria</label><select name="subjectId">${c.subjects.map(x => `<option value="${x.id}" ${x.id === sid ? 'selected' : ''}>${escapeHtml(x.name)}</option>`).join('')}</select></div><div class="field"><label>Tópico</label><select name="topicId">${(s?.topics || []).map(t => `<option value="${t.id}" ${existing?.topicId === t.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('')}</select></div><div class="field"><label>Banca</label><input name="banca" value="${escapeHtml(existing?.banca || c.banca || '')}"></div><div class="field"><label>Tipo de erro</label><select name="type">${Object.entries(ERROR_TYPES).map(([k, v]) => `<option value="${k}" ${existing?.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="field"><label>Status</label><select name="status"><option value="nao_entendi" ${existing?.status === 'nao_entendi' ? 'selected' : ''}>Não entendi</option><option value="entendi" ${existing?.status === 'entendi' ? 'selected' : ''}>Entendi</option><option value="dominado" ${existing?.status === 'dominado' ? 'selected' : ''}>Dominado</option></select></div><div class="field"><label>Alternativa marcada</label><input name="marked" value="${escapeHtml(existing?.marked || '')}"></div><div class="field"><label>Alternativa correta</label><input name="correct" value="${escapeHtml(existing?.correct || '')}"></div><div class="field form-full"><label>Enunciado / resumo da questão</label><textarea name="question">${escapeHtml(existing?.question || '')}</textarea></div><div class="field form-full"><label>Explicação</label><textarea name="explanation">${escapeHtml(existing?.explanation || '')}</textarea></div><div class="field form-full"><label>Artigo de lei / fundamento / macete</label><textarea name="law">${escapeHtml(existing?.law || '')}</textarea></div></div><div class="modal-foot"><button type="button" class="btn" onclick="closeModal()">Cancelar</button><button class="btn btn-primary">Salvar erro</button></div></form>`, 'large'); };
window.openImportEditalModal = (sid = '') => { const c = contest(); openModal(`<div class="modal-head"><h2 class="modal-title">Importar edital em texto</h2><button class="close-x" onclick="closeModal()">×</button></div><form id="importEditalForm"><div class="modal-body"><p class="subtitle">Cole linhas do edital. Linhas sem recuo viram matérias; linhas com hífen, número, tabulação ou espaço inicial viram tópicos da matéria anterior.</p><div class="field"><label>Destino</label><select name="subjectId"><option value="">Criar matérias automaticamente</option>${c.subjects.map(s => `<option value="${s.id}" ${s.id === sid ? 'selected' : ''}>Adicionar tópicos em ${escapeHtml(s.name)}</option>`).join('')}</select></div><div class="field"><label>Texto do edital</label><textarea name="text" style="min-height:280px" placeholder="Direito Constitucional\n- Direitos políticos\n- Direitos fundamentais\nDireito Administrativo\n- Atos administrativos\n- Licitações"></textarea></div></div><div class="modal-foot"><button class="btn btn-primary">Importar</button></div></form>`, 'large'); };

function bindFileInputs() { ['restoreInput'].forEach(id => { const input = document.getElementById(id); if (!input) return; input.addEventListener('change', async e => { const file = e.target.files[0]; if (!file) return; try { const txt = await file.text(); const data = JSON.parse(txt); if (data.contests) { state = data; state.contests = state.contests.map(migrateContest); if (!state.activeContestId) state.activeContestId = state.contests[0]?.id; saveState(); closeModal(); render(); toast('Backup restaurado.'); } else toast('Arquivo inválido.'); } catch (err) { toast('Não foi possível restaurar o arquivo.'); } }); }); }
window.downloadBackup = () => { saveState(); const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `backup-controle-concursos-pro-${todayISO()}.json`; a.click(); URL.revokeObjectURL(a.href); toast('Backup baixado.'); };

window.copySupabaseSql = async () => {
  try {
    await navigator.clipboard.writeText(SUPABASE_SCHEMA_SQL);
    toast('SQL copiado.');
  } catch (e) {
    openModal(`<div class="modal-head"><h2 class="modal-title">SQL do Supabase</h2><button class="close-x" onclick="closeModal()">×</button></div><div class="modal-body"><pre class="sql-box">${escapeHtml(SUPABASE_SCHEMA_SQL)}</pre></div>`, 'large');
  }
};
window.openResetSupabaseConfig = () => {
  openModal(`<div class="modal-head"><h2 class="modal-title">Alterar Supabase</h2><button class="close-x" onclick="closeModal()">×</button></div><div class="modal-body"><p class="subtitle">Isso remove a configuração local deste navegador. Seus dados no banco não serão apagados.</p></div><div class="modal-foot"><button class="btn" onclick="closeModal()">Cancelar</button><button class="btn btn-danger" onclick="resetSupabaseConfigNow()">Remover configuração</button></div>`);
};
window.resetSupabaseConfigNow = async () => {
  try { await cloud.client?.auth?.signOut(); } catch (e) {}
  removeSupabaseConfig();
  cloud.client = null; cloud.user = null; cloud.session = null; cloud.configured = false; cloud.syncStatus = 'local'; cloud.syncError = '';
  closeModal(); render();
};
window.logoutSupabase = async () => {
  if (!cloud.client) return;
  const { error } = await cloud.client.auth.signOut();
  if (error) { cloud.syncError = error.message; toast('Erro ao sair.'); }
  else { cloud.user = null; cloud.syncStatus = 'auth'; toast('Você saiu da conta.'); }
  render();
};
window.forceCloudSync = async () => { await pushStateToCloud(true); toast(cloud.syncStatus === 'error' ? 'Erro ao sincronizar.' : 'Dados enviados para a nuvem.'); };
window.reloadFromCloud = async () => { await loadStateFromCloud(); render(); toast(cloud.syncStatus === 'error' ? 'Erro ao baixar dados.' : 'Dados carregados da nuvem.'); };

function parseEdital(text, subjectId = '') {
  const c = contest(); let current = subjectId ? subjectById(subjectId) : null; let createdSubjects = 0, createdTopics = 0;
  String(text || '').split('\n').map(l => l.trimEnd()).filter(l => l.trim()).forEach((line, i) => {
    const raw = line.trim(); const isTopic = Boolean(subjectId) || /^([-•*]|\d+[\).]|[a-z]\)|\s)/i.test(line) || raw.includes(';');
    const clean = raw.replace(/^([-•*]|\d+[\).]|[a-z]\))\s*/i, '').replace(/;+$/,'').trim();
    if (!clean) return;
    if (!isTopic) { current = { id: uid(), name: clean.toUpperCase(), color: SUBJECT_COLORS[(c.subjects.length + createdSubjects) % SUBJECT_COLORS.length], weight: 1, materials: [], topics: [] }; c.subjects.push(current); createdSubjects++; }
    else { if (!current) { current = { id: uid(), name: 'MATÉRIA IMPORTADA', color: SUBJECT_COLORS[c.subjects.length % SUBJECT_COLORS.length], weight: 1, materials: [], topics: [] }; c.subjects.push(current); createdSubjects++; } current.topics.push(createTopic(clean)); createdTopics++; }
  });
  return { createdSubjects, createdTopics };
}

document.addEventListener('submit', async (e) => {
  if (e.target.id === 'supabaseConfigForm') {
    e.preventDefault();
    const f = new FormData(e.target);
    writeSupabaseConfig(f.get('url'), f.get('anonKey'));
    cloud.loading = true;
    cloud.syncError = '';
    render();
    await initCloud();
    return;
  }
  if (e.target.id === 'supabaseAuthForm') {
    e.preventDefault();
    if (!cloud.client) buildSupabaseClient();
    if (!cloud.client) { cloud.syncError = 'Supabase não configurado.'; render(); return; }
    const f = new FormData(e.target);
    const email = String(f.get('email') || '').trim();
    const password = String(f.get('password') || '');
    const action = e.submitter?.value || 'signin';
    cloud.syncError = '';
    cloud.loading = true;
    render();
    try {
      if (action === 'signup') {
        const { data, error } = await cloud.client.auth.signUp({ email, password });
        if (error) throw error;
        cloud.session = data.session || null;
        cloud.user = data.user || data.session?.user || null;
        if (cloud.user && cloud.session) await loadStateFromCloud();
        cloud.loading = false;
        toast(cloud.session ? 'Conta criada e conectada.' : 'Conta criada. Verifique o e-mail se a confirmação estiver ativada.');
      } else {
        const { data, error } = await cloud.client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        cloud.session = data.session;
        cloud.user = data.user || data.session?.user || null;
        if (cloud.user) await loadStateFromCloud();
        cloud.loading = false;
        toast('Login realizado.');
      }
    } catch (err) {
      cloud.loading = false;
      cloud.syncStatus = 'error';
      cloud.syncError = err.message || String(err);
    }
    render();
    return;
  }
  if (e.target.id === 'contestForm') { e.preventDefault(); const f = new FormData(e.target); const subjects = String(f.get('subjects') || '').split('\n').map(x => x.trim()).filter(Boolean).map((name, i) => ({ id: uid(), name: name.toUpperCase(), color: SUBJECT_COLORS[i % SUBJECT_COLORS.length], weight: 1, materials: [], topics: [] })); const c = { id: uid(), title: f.get('title'), banca: f.get('banca') || 'Banca não definida', mode: f.get('mode'), rank: f.get('rank'), date: f.get('date'), status: 'em andamento', createdAt: todayISO(), cutScore: 70, targetHoursDay: Number(f.get('targetHoursDay') || 120), cycle: [], subjects, sessions: [], simulations: [], errors: [], goals: {}, questionSessions: [], examMode: { minutes: 240, questions: 80 } }; state.contests.push(c); state.activeContestId = c.id; state.page = 'dashboard'; saveState(); closeModal(); render(); toast('Concurso criado.'); }
  if (e.target.id === 'subjectForm') { e.preventDefault(); const f = new FormData(e.target); const c = contest(); c.subjects.push({ id: uid(), name: String(f.get('name')).toUpperCase(), color: f.get('color'), weight: Number(f.get('weight') || 1), materials: [], topics: [] }); saveState(); closeModal(); render(); toast('Matéria adicionada.'); }
  if (e.target.id === 'studyForm') { e.preventDefault(); const f = new FormData(e.target); const c = contest(); const item = { id: uid(), date: f.get('date'), subjectId: f.get('subjectId'), topicId: f.get('topicId') || '', minutes: Number(f.get('minutes') || 0), questions: Number(f.get('questions') || 0), notes: f.get('notes') || '' }; c.sessions.push(item); const res = item.topicId ? topicById(item.topicId) : null; if (res) { res.topic.lastStudied = item.date; if (topicStatus(res.topic) === 'not_started') res.topic.status = 'studying'; } saveState(); closeModal(); render(); toast('Sessão registrada.'); }
  if (e.target.id === 'questionSessionForm') { e.preventDefault(); const f = new FormData(e.target); const c = contest(); const right = Number(f.get('right') || 0), wrong = Number(f.get('wrong') || 0); const record = { id: uid(), date: f.get('date'), subjectId: f.get('subjectId'), topicId: f.get('topicId'), right, wrong, banca: f.get('banca') || '', notes: f.get('notes') || '' }; c.questionSessions.push(record); const res = topicById(record.topicId); if (res) updateTopicByPerformance(res.topic, right, wrong); if (wrong > 0 && f.get('createError')) { c.errors.push({ id: uid(), title: `Erro em ${res?.topic?.name || 'tópico'}`, subjectId: record.subjectId, topicId: record.topicId, banca: record.banca, type: 'conteudo', status: 'nao_entendi', marked: '', correct: '', question: record.notes || `Sessão com ${wrong} erro(s).`, explanation: '', law: '', createdAt: todayISO(), nextReview: addDaysISO(2) }); } saveState(); closeModal(); render(); toast('Desempenho registrado e revisão recalculada.'); }
  if (e.target.id === 'simulationForm') { e.preventDefault(); const f = new FormData(e.target); const c = contest(); const rightTotal = c.subjects.reduce((a, s) => a + Number(f.get('right_' + s.id) || 0), 0); const wrongTotal = c.subjects.reduce((a, s) => a + Number(f.get('wrong_' + s.id) || 0), 0); const max = Number(f.get('max') || rightTotal + wrongTotal || 100); const score = Number(f.get('score') || rightTotal); c.simulations.push({ id: uid(), name: f.get('name'), date: f.get('date'), score, max, minutes: Number(f.get('minutes') || 0), banca: f.get('banca') || '', notes: f.get('notes') || '', subjects: c.subjects.map(s => ({ subjectId: s.id, right: Number(f.get('right_' + s.id) || 0), wrong: Number(f.get('wrong_' + s.id) || 0) })) }); saveState(); closeModal(); render(); toast('Simulado registrado.'); }
  if (e.target.id === 'cycleForm') { e.preventDefault(); const f = new FormData(e.target); const c = contest(); c.cycle = c.subjects.map(s => ({ subjectId: s.id, minutes: Number(f.get('min_' + s.id) || 0) })).filter(x => x.minutes > 0); saveState(); closeModal(); render(); toast('Ciclo atualizado.'); }
  if (e.target.id === 'examForm') { e.preventDefault(); const f = new FormData(e.target); const c = contest(); c.cutScore = Number(f.get('cutScore') || 0); c.targetHoursDay = Number(f.get('targetHoursDay') || 0); c.date = f.get('date') || ''; saveState(); closeModal(); render(); toast('Painel da prova atualizado.'); }
  if (e.target.id === 'examModeForm') { e.preventDefault(); const f = new FormData(e.target); contest().examMode = { minutes: Number(f.get('minutes') || 240), questions: Number(f.get('questions') || 80) }; examRemaining = null; saveState(); closeModal(); render(); toast('Modo prova configurado.'); }
  if (e.target.id === 'errorForm') { e.preventDefault(); const f = new FormData(e.target); const c = contest(); const id = f.get('id') || uid(); const payload = { id, title: f.get('title') || 'Questão errada', subjectId: f.get('subjectId'), topicId: f.get('topicId'), banca: f.get('banca') || '', type: f.get('type'), status: f.get('status'), marked: f.get('marked') || '', correct: f.get('correct') || '', question: f.get('question') || '', explanation: f.get('explanation') || '', law: f.get('law') || '', createdAt: todayISO(), nextReview: f.get('status') === 'dominado' ? '' : addDaysISO(f.get('status') === 'entendi' ? 7 : 2) }; const idx = c.errors.findIndex(e => e.id === id); if (idx >= 0) c.errors[idx] = { ...c.errors[idx], ...payload }; else c.errors.push(payload); saveState(); closeModal(); render(); toast('Erro salvo.'); }
  if (e.target.id === 'importEditalForm') { e.preventDefault(); const f = new FormData(e.target); const result = parseEdital(f.get('text'), f.get('subjectId')); saveState(); closeModal(); render(); toast(`Importado: ${result.createdSubjects} matéria(s), ${result.createdTopics} tópico(s).`); }
});

window.setPage = setPage;
saveState();
initCloud();
