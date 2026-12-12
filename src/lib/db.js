// Camada de dados — Supabase (Postgres + login Google + tempo real).
// As telas usam apenas useDB()/setDB(): cada alteração é comparada com o último estado
// conhecido do servidor e só as linhas alteradas são gravadas. As regras de acesso (RLS)
// ficam no banco: o aluno só recebe os próprios dados, o professor os da filial, o admin tudo.
import { useSyncExternalStore } from 'react';
import { supabase } from './supabase';
import { seed, FAIXAS_PADRAO, IDX_PRIMEIRA_PRETA, TAXAS_EXAME_2026, GRAD_MODALIDADES_PADRAO } from './seed';
import { valorPlano, resumoPlano, temPlanos, modalidadesDoPlano, temBolsa, valorPlanoBruto } from './planos';
import { uid, todayISO, monthISO, addDays, addMonths, diffDays, brl, maskRG, maskCPF, maskTelefone } from './utils';

// professores antes de filiais: ao tirar um professor de uma filial adicional, o cadastro dele é gravado primeiro
const COLECOES = ['professores', 'filiais', 'alunos', 'pagamentos', 'presencas', 'materiais', 'eventos', 'comunicados', 'notificacoes'];
const UNICOS = ['config', 'termos', 'institucional', 'modelos', 'diretoria', 'precos'];

const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => (listeners.add(l), () => listeners.delete(l));
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let state = seed(); // valores padrão até o carregamento
let servidor = null; // último estado confirmado no servidor (base do diff)
let session = null; // { role, id } — painel atual
let auth = { status: 'carregando' }; // carregando | anon | novo | pronto | recusado | erro
let sessaoSupabase = null;
const recentes = new Map(); // gravações locais recentes (ignora o eco do tempo real)

/** Documentos e telefones sempre no formato com máscara (inclusive cadastros antigos) */
function formatarPessoa(p) {
  if (!p) return p;
  if (p.rg) p.rg = maskRG(p.rg);
  if (p.cpf) p.cpf = maskCPF(p.cpf);
  if (p.telefone) p.telefone = maskTelefone(p.telefone);
  if (p.saude?.emergenciaTel) p.saude.emergenciaTel = maskTelefone(p.saude.emergenciaTel);
  return p;
}

/** Completa o que vier do banco com os padrões do app */
function normalizar(data) {
  const base = seed();
  for (const k of [...UNICOS, ...COLECOES]) if (data[k] === undefined || data[k] === null) data[k] = base[k];
  data.config = { ...base.config, ...data.config };
  if (!data.config.faixas?.[0]?.nivel) data.config.faixas = FAIXAS_PADRAO;
  if (!data.modelos?.aluno?.oficial) data.modelos = base.modelos;
  data.notificacoes.sort((a, b) => (b.data || '').localeCompare(a.data || ''));
  data.alunos.forEach(formatarPessoa);
  data.professores.forEach(formatarPessoa);
  data.filiais.forEach((f) => f.telefone && (f.telefone = maskTelefone(f.telefone)));
  return data;
}

// ---------- Retomada após atualização do app ----------
// Antes de recarregar para aplicar uma versão nova, guarda sessão e dados na aba;
// ao reabrir, a tela volta na hora (sem "Conectando…") e o servidor é conferido por trás.
const CHAVE_RETOMADA = 'mq-retomar';
let retomando = null; // id do usuário Supabase da sessão guardada
try {
  const snap = JSON.parse(sessionStorage.getItem(CHAVE_RETOMADA) || 'null');
  sessionStorage.removeItem(CHAVE_RETOMADA);
  if (snap && Date.now() - snap.t < 10 * 60 * 1000 && snap.auth?.status === 'pronto' && snap.state) {
    state = normalizar(snap.state);
    servidor = structuredClone(state);
    session = snap.session;
    auth = snap.auth;
    retomando = snap.usuario;
  }
} catch {}

/** Guarda o estado atual para a próxima carga da aba (usado pela atualização automática) */
export function salvarRetomada() {
  if (auth.status !== 'pronto' || !sessaoSupabase) return false;
  try {
    sessionStorage.setItem(CHAVE_RETOMADA, JSON.stringify({ t: Date.now(), usuario: sessaoSupabase.user.id, session, auth, state }));
    return true;
  } catch {
    return false; // sem espaço: a próxima carga segue o caminho normal
  }
}

export function getDB() {
  return state;
}

/** Atualiza alterando o rascunho: setDB(db => { db.alunos.push(...) }). O retorno da função é ignorado. */
export function setDB(fn) {
  const draft = structuredClone(state);
  fn(draft);
  replaceDB(draft);
}

/** Substitui o estado inteiro (rotinas automáticas, restauração de backup) */
export function replaceDB(data) {
  state = data;
  emit();
  agendarSync();
}

export function resetDB() {
  replaceDB(seed());
}

export const useDB = () => useSyncExternalStore(subscribe, () => state);
export const useSession = () => useSyncExternalStore(subscribe, () => session);
export const useAuth = () => useSyncExternalStore(subscribe, () => auth);

/**
 * Somente em desenvolvimento (não vai para o app publicado): abre um painel com dados fictícios,
 * sem login e sem gravar nada no servidor — usado para gravar os vídeos tutoriais.
 */
export function entrarModoTutorial(role, id, dados) {
  if (!import.meta.env.DEV) return;
  sessaoSupabase = null; // sem sessão real: nada é sincronizado
  servidor = null;
  clearInterval(rotinaTimer);
  state = normalizar(dados);
  // 'novo': conta Google ainda sem cadastro (tela de primeiro acesso)
  session = role === 'novo' ? null : { role, id };
  auth = role === 'novo' ? { status: 'novo', email: 'ana@exemplo.com', nome: 'Ana Exemplo', foto: null } : { status: 'pronto', email: 'tutorial@exemplo.com' };
  emit();
}

// ---------- Filial ativa do professor (quem responde por mais de uma filial) ----------
const CHAVE_FILIAL = 'mq-filial-ativa';
let filialAtiva = null;
try {
  filialAtiva = localStorage.getItem(CHAVE_FILIAL);
} catch {}
const ouvintesFilial = new Set();
export function setFilialAtiva(id) {
  filialAtiva = id;
  try {
    localStorage.setItem(CHAVE_FILIAL, id);
  } catch {}
  ouvintesFilial.forEach((l) => l());
}
export const useFilialAtiva = () => useSyncExternalStore((l) => (ouvintesFilial.add(l), () => ouvintesFilial.delete(l)), () => filialAtiva);
/** Filial principal + adicionais do professor */
export const filiaisDoProfessor = (p) => [...new Set([p?.filialId, ...(p?.filiaisExtras || [])].filter(Boolean))];

/** Aluno que treina em mais de uma filial (dias alternados): principal + filiaisExtras. Mensalidade e cadastro ficam na principal. */
export const filiaisDoAluno = (a) => [...new Set([a?.filialId, ...(a?.filiaisExtras || [])].filter(Boolean))];
export const alunoNaFilial = (a, filialId) => !!filialId && filiaisDoAluno(a).includes(filialId);
export const filialExtraDoAluno = (a, filialId) => !!filialId && a?.filialId !== filialId && alunoNaFilial(a, filialId);

/** Horários (turnos) de treino. aluno.turnos / professor.turnos = ['manha', 'tarde', 'noite'] */
export const TURNOS = [
  ['manha', 'Manhã', '🌅'],
  ['tarde', 'Tarde', '☀️'],
  ['noite', 'Noite', '🌙'],
];
export const nomeTurno = (t) => TURNOS.find(([k]) => k === t)?.[1] || '';
export const turnoAgora = (d = new Date()) => (d.getHours() < 12 ? 'manha' : d.getHours() < 18 ? 'tarde' : 'noite');
/** Aluno sem horário definido aparece em todas as chamadas até escolher */
export const alunoNoTurno = (a, turno) => !turno || !a?.turnos?.length || a.turnos.includes(turno);
/** Presença vale para a chamada deste turno (registros antigos, sem turno, valem para qualquer um) */
export const presencaNoTurno = (p, turno) => !turno || !p?.turno || p.turno === turno;

/**
 * Grade da filial: vários horários no mesmo período.
 * filial.horarios = [{ id, turno: 'noite', inicio: '18:00', fim: '19:30' }]; aluno.horarios = [ids] (implica o turno)
 */
export const turnoDoHorario = (inicio = '') => {
  const h = +String(inicio).slice(0, 2);
  return h < 12 ? 'manha' : h < 18 ? 'tarde' : 'noite';
};
/** Dias da semana (0 = domingo, como Date.getDay). horario.dias vazio = todos os dias */
export const DIAS_SEMANA = [[1, 'Seg'], [2, 'Ter'], [3, 'Qua'], [4, 'Qui'], [5, 'Sex'], [6, 'Sáb'], [0, 'Dom']];
export const diaDaData = (iso) => new Date(iso + 'T12:00').getDay();
export const horarioNoDia = (h, dia) => dia === undefined || dia === null || !h.dias?.length || h.dias.includes(dia);
export const textoDias = (h) => (!h?.dias?.length || h.dias.length === 7 ? 'Todos os dias' : DIAS_SEMANA.filter(([d]) => h.dias.includes(d)).map(([, n]) => n).join('/'));
export const horariosFilial = (f, turno, dia) => (f?.horarios || []).filter((h) => (!turno || h.turno === turno) && horarioNoDia(h, dia)).sort((a, b) => a.inicio.localeCompare(b.inicio));
/** "Ter/Qui 16:00–17:00 · Treino de força" (horario.aula = nome da aula, opcional) */
export const rotuloHorario = (h, comDias) => (h ? `${comDias && h.dias?.length && h.dias.length < 7 ? textoDias(h) + ' ' : ''}${h.inicio}–${h.fim}${h.aula ? ` · ${h.aula}` : ''}` : '');
/** Aluno está na chamada deste horário? Quem treina no período mas ainda não escolheu o horário aparece em todos os horários dele */
export function alunoNoHorario(a, h, filial) {
  if (!h) return true;
  if (a?.horarios?.includes(h.id)) return true;
  if (!alunoNoTurno(a, h.turno)) return false;
  const doPeriodo = horariosFilial(filial, h.turno).map((x) => x.id);
  return !(a?.horarios || []).some((id) => doPeriodo.includes(id));
}
export const presencaNoHorario = (p, h) => !h || p?.horario === h.id || (!p?.horario && presencaNoTurno(p, h.turno));
/** Horário em andamento (ou o próximo do período) para abrir a chamada já nele */
export function horarioAgora(f, turno, d = new Date()) {
  const lista = horariosFilial(f, turno, d.getDay());
  const agora = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return lista.find((h) => h.inicio <= agora && agora < h.fim) || lista.find((h) => agora < h.inicio) || lista.at(-1) || null;
}

// ---------- Sincronização com o Supabase ----------
let timer = null;
let fila = Promise.resolve();

function agendarSync() {
  if (!sessaoSupabase || !servidor) return;
  clearTimeout(timer);
  timer = setTimeout(() => sincronizar(), 250);
}

/** Grava imediatamente o que estiver pendente */
export function flush() {
  clearTimeout(timer);
  return sincronizar();
}

function sincronizar() {
  fila = fila.then(gravarDiferencas).catch(() => {});
  return fila;
}

async function gravarDiferencas() {
  if (!sessaoSupabase || !servidor) return;
  const alvo = state;
  const base = servidor;
  let falhou = null;
  let recarregar = false;
  const agora = Date.now();

  for (const col of COLECOES) {
    const antes = new Map((base[col] || []).map((r) => [r.id, r]));
    const depois = new Map((alvo[col] || []).map((r) => [r.id, r]));
    // Registros novos são INSERIDOS e os existentes ATUALIZADOS. (Upsert exigiria permissão de
    // criação mesmo para uma simples alteração — ex.: aluno confirmando presença num evento.)
    const novos = [];
    const alterados = [];
    for (const [id, row] of depois) {
      if (!antes.has(id)) novos.push({ id, data: row });
      else if (!igual(antes.get(id), row)) alterados.push({ id, data: row });
    }
    const apagar = [...antes.keys()].filter((id) => !depois.has(id));
    [...novos, ...alterados].forEach((r) => recentes.set(col + ':' + r.id, agora));
    for (let i = 0; i < novos.length; i += 200) {
      const lote = novos.slice(i, i + 200);
      const { error } = await supabase.from(col).insert(lote);
      // Já existia no servidor (criado em outro aparelho): vira atualização.
      // Pagamentos não: uma cobrança que já existe (ex.: mensalidade do mês gerada em outro aparelho, que pode até já
      // estar paga) nunca é sobrescrita pela cópia local — os dados são recarregados do servidor.
      if (error?.code === '23505' && col === 'pagamentos') recarregar = true;
      else if (error?.code === '23505') alterados.push(...lote);
      else if (error) falhou = error;
    }
    for (let i = 0; i < alterados.length; i += 8) {
      const resultados = await Promise.all(
        alterados.slice(i, i + 8).map((r) => supabase.from(col).update({ data: r.data }).eq('id', r.id))
      );
      resultados.forEach(({ error }) => error && (falhou = error));
    }
    if (apagar.length) {
      apagar.forEach((id) => recentes.set(col + ':' + id, agora));
      const { error } = await supabase.from(col).delete().in('id', apagar);
      if (error) falhou = error;
    }
  }
  for (const k of UNICOS) {
    if (!igual(base[k], alvo[k])) {
      recentes.set('app_config:' + k, agora);
      const existe = base[k] !== null && base[k] !== undefined;
      // .select(): sem permissão o Supabase não acusa erro no update (só não grava nada) — aqui isso vira falha visível
      const { data: gravados, error } = existe
        ? await supabase.from('app_config').update({ data: alvo[k] }).eq('id', k).select('id')
        : await supabase.from('app_config').insert({ id: k, data: alvo[k] }).select('id');
      if (error) falhou = error;
      else if (!gravados?.length) falhou = { message: `Configuração "${k}" não foi gravada (sem permissão de administrador)` };
    }
  }
  servidor = structuredClone(alvo);
  if (recarregar && !falhou) await carregarTudo();
  if (falhou) {
    console.error('Falha ao gravar no Supabase:', falhou);
    window.dispatchEvent(new CustomEvent('mqc-erro', { detail: 'Não foi possível salvar uma alteração (sem permissão ou sem conexão). Os dados foram recarregados.' }));
    await carregarTudo();
  }
}

async function buscar(tabela) {
  const out = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await supabase.from(tabela).select('id,data').range(de, de + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

async function carregarTudo() {
  const logado = !!sessaoSupabase;
  const [cfg, ...cols] = await Promise.all([buscar('app_config'), ...(logado ? COLECOES.map(buscar) : [])]);
  const novo = {};
  cfg.forEach((r) => UNICOS.includes(r.id) && (novo[r.id] = r.data));
  COLECOES.forEach((c, i) => (novo[c] = (cols[i] || []).map((r) => ({ ...r.data, id: r.id }))));
  const vazio = !cfg.some((r) => r.id === 'config');
  state = normalizar(novo);
  servidor = structuredClone(state);
  emit();
  return { vazio };
}

// ---------- Tempo real ----------
let canal = null;
function ligarTempoReal() {
  desligarTempoReal();
  canal = supabase.channel('mqc-dados');
  for (const t of [...COLECOES, 'app_config'])
    canal.on('postgres_changes', { event: '*', schema: 'public', table: t }, (p) => aplicarRemoto(t, p.eventType, p.new, p.old));
  canal.subscribe();
}
function desligarTempoReal() {
  if (canal) supabase.removeChannel(canal);
  canal = null;
}

function aplicarRemoto(tabela, evento, novo, velho) {
  const id = novo?.id || velho?.id;
  if (!id || Date.now() - (recentes.get(tabela + ':' + id) || 0) < 2500) return;
  if (tabela === 'app_config') {
    if (!UNICOS.includes(id) || evento === 'DELETE') return;
    state = normalizar({ ...state, [id]: novo.data });
    servidor = { ...servidor, [id]: structuredClone(state[id]) };
    return emit();
  }
  // Aluno promovido a professor enquanto está com o app aberto: recarrega com o novo perfil
  if (tabela === 'professores' && session?.role === 'aluno' && novo?.data?.email?.toLowerCase() === auth.email) return recarregar();
  const aplicar = (lista = []) => {
    if (evento === 'DELETE') return lista.filter((r) => r.id !== id);
    const row = { ...novo.data, id };
    if (tabela === 'alunos' || tabela === 'professores') formatarPessoa(row);
    const i = lista.findIndex((r) => r.id === id);
    if (i >= 0) return lista.map((r) => (r.id === id ? row : r));
    return tabela === 'notificacoes' ? [row, ...lista] : [...lista, row];
  };
  state = { ...state, [tabela]: aplicar(state[tabela]) };
  if (servidor) servidor = { ...servidor, [tabela]: aplicar(servidor[tabela]) };
  emit();
}

/** Aplica localmente uma linha já gravada pelo servidor (ex.: retorno de RPC), sem reenviar */
export function aplicarDoServidor(tabela, id, data) {
  recentes.delete(tabela + ':' + id);
  aplicarRemoto(tabela, 'UPDATE', { id, data }, null);
}

// ---------- Autenticação (Google via Supabase) ----------
export async function entrarComGoogle() {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin + window.location.pathname, queryParams: { prompt: 'select_account' } },
  });
  if (error) throw error;
}

/** Sair (mantido com este nome porque as telas chamam setSession(null)) */
export function setSession(s) {
  if (s === null) supabase.auth.signOut();
}

let rotinaTimer = null;

async function identificar() {
  const { data: quem, error } = await supabase.rpc('mq_whoami');
  if (error) throw error;
  const meta = sessaoSupabase.user.user_metadata || {};
  const foto = meta.avatar_url || meta.picture || null;
  const email = (quem.email || '').toLowerCase();
  const agora = new Date().toISOString();
  clearInterval(rotinaTimer);

  if (quem.admin) {
    session = { role: 'admin', id: 'admin' };
  } else if (quem.professor_id) {
    session = { role: 'professor', id: quem.professor_id };
    setDB((d) => {
      const p = d.professores.find((x) => x.id === quem.professor_id);
      if (p) {
        if (!p.foto && foto && !p.fotoDefinida) p.foto = foto; // foto escolhida pelo usuário/Central nunca é trocada pela do Google
        p.ultimoAcesso = agora;
      }
    });
  } else if (quem.aluno_id) {
    const a = state.alunos.find((x) => x.id === quem.aluno_id);
    if (a?.status === 'recusado') {
      session = null;
      auth = { status: 'recusado', email };
      return emit();
    }
    session = { role: 'aluno', id: quem.aluno_id };
    setDB((d) => {
      const x = d.alunos.find((y) => y.id === quem.aluno_id);
      if (x) {
        if (!x.foto && foto && !x.fotoDefinida) x.foto = foto;
        x.ultimoAcesso = agora;
      }
    });
  } else {
    // Primeiro acesso: abre o formulário de cadastro
    session = null;
    auth = { status: 'novo', email, nome: meta.full_name || meta.name || '', foto };
    return emit();
  }
  auth = { status: 'pronto', email };
  emit();
  if (session.role !== 'aluno') {
    rotinaFinanceira(); // logo depois de carregar tudo: dados frescos
    ultimaRotina = Date.now();
    rotinaTimer = setInterval(rotinaComDadosFrescos, 60 * 60 * 1000);
  }
}

/**
 * Rotina financeira só com o app na tela e com os dados recém-buscados do servidor.
 * Um aparelho esquecido aberto (aba em segundo plano, computador que dormiu) pode perder o tempo real;
 * rodar a rotina com dados velhos regravava cobranças antigas por cima — ex.: um pagamento já
 * confirmado voltava a "pendente".
 */
let ultimaRotina = 0;
async function rotinaComDadosFrescos() {
  if (document.visibilityState !== 'visible' || !sessaoSupabase || !session || session.role === 'aluno') return;
  try {
    await flush();
    await carregarTudo();
    rotinaFinanceira();
    ultimaRotina = Date.now();
  } catch {}
}

async function processarSessao(s) {
  sessaoSupabase = s;
  try {
    if (!s) {
      clearInterval(rotinaTimer);
      desligarTempoReal();
      session = null;
      auth = { status: 'anon' };
      state = seed();
      servidor = null;
      emit();
      await carregarTudo().catch(() => {});
      return;
    }
    // Retomada após atualização: a tela já está montada com os dados guardados; confere em silêncio
    const silencioso = retomando && retomando === s.user.id;
    retomando = null;
    if (!silencioso) {
      auth = { status: 'carregando', email: s.user.email };
      emit();
    }
    const { vazio } = await carregarTudo();
    const { data: quem } = await supabase.rpc('mq_whoami');
    // Primeiro acesso do administrador num banco vazio: grava a configuração inicial
    if (vazio && quem?.admin) {
      const base = seed();
      const inicial = structuredClone(state);
      for (const c of ['filiais', 'materiais', 'eventos', 'comunicados']) if (!inicial[c].length) inicial[c] = base[c];
      servidor = { ...servidor, ...Object.fromEntries(UNICOS.map((k) => [k, null])) };
      state = inicial;
      emit();
      await flush();
    }
    ligarTempoReal();
    await identificar();
  } catch (e) {
    console.error(e);
    auth = { status: 'erro', mensagem: e.message || String(e) };
    emit();
  }
}

/** Recarrega dados e perfil (após cadastro, promoção ou aprovação) */
export async function recarregar() {
  if (!sessaoSupabase) return;
  await flush();
  await carregarTudo();
  await identificar();
}

let ultimoUsuario = null;
supabase.auth.onAuthStateChange((evento, s) => {
  // Renovação de token não recarrega nada
  const id = s?.user?.id || null;
  if (evento === 'TOKEN_REFRESHED' && id === ultimoUsuario) return (sessaoSupabase = s);
  if (evento !== 'INITIAL_SESSION' && evento !== 'SIGNED_IN' && evento !== 'SIGNED_OUT') return;
  if (evento === 'SIGNED_IN' && id === ultimoUsuario && auth.status === 'pronto') return;
  ultimoUsuario = id;
  if (location.search.includes('code=')) history.replaceState(null, '', location.pathname + location.hash);
  setTimeout(() => processarSessao(s), 0);
});

// Ao voltar para o app (aba/tela reaberta), busca o que mudou enquanto estava fora
// (e, se a rotina financeira ficou mais de 1 h sem rodar enquanto estava fora, roda agora — já com os dados novos)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !sessaoSupabase || auth.status !== 'pronto') return;
  if (session && session.role !== 'aluno' && Date.now() - ultimaRotina > 60 * 60 * 1000) rotinaComDadosFrescos();
  else flush().then(carregarTudo).catch(() => {});
});

// ---------- Notificações ----------
/** para: 'admin' | userId | 'filial:<id>' | 'todos' */
export function notify(db, para, titulo, texto = '') {
  db.notificacoes.unshift({ id: uid('n'), para, titulo, texto, data: new Date().toISOString(), lida: [] });
}

export function notificacoesDe(db, user) {
  if (!user) return [];
  const alvos = new Set(['todos', user.id]);
  if (user.role === 'admin') alvos.add('admin');
  for (const fid of user.filiais?.length ? user.filiais : [user.filialId]) if (fid) alvos.add('filial:' + fid);
  if (user.role === 'professor') alvos.add('professores');
  return db.notificacoes.filter((n) => alvos.has(n.para));
}

// ---------- Recursos do Painel do Professor (definidos pelo Administrador) ----------
export const RECURSOS_PROF = [
  ['alunos', 'Alunos da filial & prontuários'],
  ['presenca', 'Presença, chamada e trava mínima'],
  ['graduacao', 'Pré-exame e proposta de graduação'],
  ['financeiro', 'Mensalidades da filial'],
  ['materiais', 'Gestão de material didático'],
  ['estudo', 'Estudo próprio (acervo)'],
  ['sede', 'Comunicação da Sede'],
  ['eventos', 'Eventos'],
  ['carteira', 'Carteirinha de professor'],
  ['filiacao', 'Filiação / pagamento'],
];
export const recursosPadrao = () => Object.fromEntries(RECURSOS_PROF.map(([k]) => [k, true]));
export const temRecurso = (prof, key) => prof?.recursos?.[key] !== false;

/** Promove um aluno a Professor (Laoshi): a mesma conta Google passa a abrir o Painel do Professor */
export function promoverAProfessor(db, alunoId, { titulo = 'Laoshi', filialId, recursos } = {}) {
  const a = db.alunos.find((x) => x.id === alunoId);
  if (!a) return null;
  if (db.professores.some((p) => p.email.toLowerCase() === a.email.toLowerCase())) return null;
  const prof = {
    id: uid('pr'), nome: a.nome, email: a.email.toLowerCase(), telefone: a.telefone || '', foto: a.foto || null, rg: a.rg || '', cpf: a.cpf || '', nascimento: a.nascimento || '',
    titulo, faixaIdx: Math.max(IDX_PRIMEIRA_PRETA, a.faixaIdx), filialId: filialId || a.filialId || null, ativo: true,
    filiacaoValidaAte: '', recursos: recursos || recursosPadrao(), alunoOrigemId: a.id,
    criadoEm: new Date().toISOString(), obs: '',
  };
  db.professores.push(prof);
  a.promovidoProfessor = { professorId: prof.id, data: todayISO() };
  const fil = db.filiais.find((f) => f.id === prof.filialId);
  adicionarResponsavel(fil, prof.id);
  notify(db, prof.id, `Você foi promovido(a) a ${titulo}! 🎖️`, 'No próximo acesso com sua conta Google, o Painel do Professor será aberto automaticamente.');
  notify(db, a.id, `Você foi promovido(a) a ${titulo}! 🎖️`, 'Saia e entre novamente com sua conta Google para acessar o Painel do Professor.');
  return prof;
}

// ---------- Regras de negócio ----------
export const faixaNome = (db, idx) => db.config.faixas[idx]?.nome || '—';
export const faixaNivel = (db, idx) => db.config.faixas[idx]?.nivel || '—';

/** Trilhas de graduação por modalidade (ex.: TCQ e Sanda) */
export const gradModalidades = (db) => (db.config.gradModalidades?.length ? db.config.gradModalidades : GRAD_MODALIDADES_PADRAO);
/** Níveis do aluno nas modalidades: [{ modalidade, icone, nivel, nome }] */
export function nivelsModalidade(db, aluno) {
  const g = aluno?.gradModalidades || {};
  return gradModalidades(db)
    .filter((t) => g[t.modalidade] != null && t.niveis[g[t.modalidade]])
    .map((t) => ({ modalidade: t.modalidade, icone: t.icone || '🎖️', nivel: g[t.modalidade], nome: t.niveis[g[t.modalidade]] }));
}
/**
 * Faixa seguinte no exame de graduação. Neutra e Branca Ponta Vermelha valem o mesmo:
 * da Neutra, quem é aprovado vai direto para a Branca (a Ponta Vermelha é para quem não passa).
 */
export const proximaFaixa = (idx) => (idx === 0 ? 2 : idx + 1);
/**
 * Taxa do exame de CONCLUSÃO da faixa atual `idxAtual` (quem está na Azul Ponta Vermelha paga o valor da
 * Azul Ponta Vermelha e vai para a Vermelha). Sem valor na tabela, usa a taxa padrão.
 */
export const taxasExame = (db) => db.config.taxasExame || TAXAS_EXAME_2026;
export function taxaExameFaixa(db, idxAtual) {
  const v = taxasExame(db)[db.config.faixas[idxAtual ?? 0]?.nome];
  return v != null && v !== '' ? +v : +db.config.taxaExame || 0;
}
/**
 * A cobrança `p` é a taxa do exame de quem está na faixa `idxDe` (indo para proximaFaixa(idxDe))? Cobranças novas guardam `faixaPara`;
 * as antigas são reconhecidas pela descrição exata ("Taxa de exame — <faixa>"), sem confundir
 * "Vermelha" com "Azul Ponta Vermelha". Da Neutra, vale também a antiga "Branca Ponta Vermelha".
 */
export function ehTaxaDoExame(db, p, idxDe) {
  const de = idxDe ?? 0;
  const idxPara = proximaFaixa(de);
  if (p.tipo !== 'exame' || p.status === 'cancelado') return false;
  if (p.faixaPara != null) return +p.faixaPara === idxPara && (p.faixaDe == null || +p.faixaDe === de);
  const nomes = [db.config.faixas[idxPara]?.nome];
  if (de === 0) nomes.push(db.config.faixas[1]?.nome);
  return nomes.some((n) => n && (p.descricao || '').trim() === `Taxa de exame — ${n}`);
}
export const filialNome = (db, id) => db.filiais.find((f) => f.id === id)?.nome || '—';

// ---------- Professores responsáveis pela filial ----------
export const DEPARTAMENTOS_PADRAO = ['Geral', 'Tradicional', 'Esportivo', 'Sanda', 'Tai Chi Chuan'];
export const departamentos = (db) => (db.config.departamentos || DEPARTAMENTOS_PADRAO).map((x) => x.trim()).filter(Boolean);

/**
 * Equipe de responsáveis da filial: [{ professorId, departamentos: [] }].
 * `filial.professorId` continua sendo o responsável principal (recebe as mensalidades via PIX).
 */
export function responsaveisFilial(f) {
  const lista = (f?.equipe || []).filter((r) => r.professorId);
  if (f?.professorId && !lista.some((r) => r.professorId === f.professorId)) lista.unshift({ professorId: f.professorId, departamentos: [] });
  return lista;
}

/** Inclui o professor como responsável (e principal, se a filial ainda não tiver) */
export function adicionarResponsavel(f, professorId) {
  if (!f || !professorId) return;
  f.equipe = responsaveisFilial(f);
  if (!f.equipe.some((r) => r.professorId === professorId)) f.equipe.push({ professorId, departamentos: [] });
  if (!f.professorId) f.professorId = professorId;
}

/** Retira o professor da equipe; se era o principal, o próximo da lista assume */
export function removerResponsavel(f, professorId) {
  if (!ehResponsavel(f, professorId)) return;
  f.equipe = responsaveisFilial(f).filter((r) => r.professorId !== professorId);
  if (f.professorId === professorId) f.professorId = f.equipe[0]?.professorId || null;
}

export const ehResponsavel = (f, professorId) => responsaveisFilial(f).some((r) => r.professorId === professorId);

// ---------- Modalidades: o que cada professor enxerga ----------
/** Modalidades sob responsabilidade do professor (cadastro dele; senão, as marcadas na equipe da filial) */
export function modalidadesProfessor(db, prof) {
  // Na filial em que está trabalhando valem as modalidades marcadas na equipe dela; senão, as do cadastro
  const f = db.filiais.find((x) => x.id === prof?.filialId);
  const daEquipe = responsaveisFilial(f).find((r) => r.professorId === prof?.id)?.departamentos || [];
  if (daEquipe.length) return daEquipe;
  // O cadastro guarda as modalidades da filial principal; em outra filial sem marcação, não herda
  const naPrincipal = !prof?.filialPrincipal || prof.filialPrincipal === prof.filialId;
  return naPrincipal ? prof?.modalidades || [] : [];
}

/** Modalidades que o aluno pratica: as do plano escolhido + as que têm graduação (TCQ, Sanda…) */
export function modalidadesAluno(db, a) {
  const f = db.filiais.find((x) => x.id === a?.filialId);
  const lista = new Set(a?.plano && temPlanos(f) ? modalidadesDoPlano(f, a.plano) : []);
  for (const [m, nivel] of Object.entries(a?.gradModalidades || {})) if (nivel != null) lista.add(m);
  return [...lista];
}

/** "Geral" = responsável por todas as modalidades da filial */
export const MODALIDADE_GERAL = 'Geral';
export const ehResponsavelGeral = (mods = []) => mods.includes(MODALIDADE_GERAL);

/** A filial (onde o professor está trabalhando) tem um responsável "Geral"? */
export const filialTemGeral = (db, filialId) => responsaveisFilial(db.filiais.find((x) => x.id === filialId)).some((r) => ehResponsavelGeral(r.departamentos || []));

/**
 * O professor só vê os alunos das modalidades pelas quais responde (vale também para aluno de outra filial que treina aqui).
 * Professor sem modalidade definida ou com "Geral" vê a filial inteira.
 * Aluno sem modalidade registrada fica com o professor "Geral" da filial; se a filial não tiver "Geral", aparece para todos
 * (ninguém some da chamada por falta de cadastro).
 */
/** Ficha de praticante de quem também é professor (mesmo e-mail, promovido ou matriculado como praticante) */
export const ehProfessorPraticante = (db, a) =>
  !!a && (!!a.praticanteProfessor || !!a.promovidoProfessor || (db.professores || []).some((p) => p.ativo !== false && (p.email || '').toLowerCase() === (a.email || '').toLowerCase()));
const ehShifu = (p) => /^shifu$/i.test((p?.titulo || '').trim());
/** Quem faz a chamada dos professores graduados: o Shifu da filial (sem Shifu na equipe, o professor "Geral") */
function chamadaDosProfessores(db, user) {
  if (ehShifu(user)) return true;
  const temShifu = responsaveisFilial(db.filiais.find((x) => x.id === user.filialId)).some((r) => ehShifu(db.professores.find((p) => p.id === r.professorId)));
  return !temShifu && ehResponsavelGeral(modalidadesProfessor(db, user));
}

export function professorVeAluno(db, user, a) {
  if (!a || user?.role !== 'professor') return true;
  // O próprio professor nunca aparece na chamada dele
  if ((a.email || '').toLowerCase() && (a.email || '').toLowerCase() === (user.email || '').toLowerCase()) return false;
  // Professor com graduação de professor (faixa preta em diante) só treina com o Shifu: aparece só na chamada dele.
  // Professor que ainda tem graduação de estudante segue a regra das modalidades, como os demais alunos.
  if (ehProfessorPraticante(db, a) && (+a.faixaIdx || 0) >= IDX_PRIMEIRA_PRETA) return chamadaDosProfessores(db, user);
  const pm = modalidadesProfessor(db, user);
  if (!pm.length || ehResponsavelGeral(pm)) return true;
  const am = modalidadesAluno(db, a);
  if (!am.length) return !filialTemGeral(db, user.filialId);
  return am.some((m) => pm.includes(m));
}

/**
 * Valor da mensalidade do aluno: o padrão (calculado pelo plano/filial) ou um valor personalizado
 * definido pelo professor ou pela Central (desconto, benefício…).
 */
export function mensalidadeDoAluno(db, a) {
  const f = db.filiais.find((x) => x.id === a?.filialId);
  // "Treino em outra filial" (+ R$ 50) é marcado manualmente no plano pelo professor ou pela Central e já entra no valorPlano
  const padrao = valorPlano(f, a?.plano);
  const p = a?.mensalidadePersonalizada;
  if (p && p.valor != null && p.valor !== '' && +p.valor >= 0) return { valor: +p.valor, padrao, personalizada: true, motivo: p.motivo || '', por: p.por };
  return { valor: padrao, padrao, personalizada: false };
}

/** Situação financeira do aluno: inadimplente se tiver mensalidade vencida além da tolerância */
export function situacaoAluno(db, aluno) {
  if (!aluno) return { bloqueado: true, emAberto: [], vencidas: [] };
  const hoje = todayISO();
  const emAberto = db.pagamentos.filter((p) => p.pessoaId === aluno.id && p.status === 'pendente');
  const vencidas = emAberto.filter((p) => diffDays(hoje, p.vencimento) > (db.config.diasTolerancia || 0));
  const bloqueado = !aluno.isento && vencidas.length > 0;
  return { bloqueado, emAberto, vencidas };
}

/** Professor em dia com a filiação / tarifa de manutenção */
export function professorEmDia(prof) {
  return !!prof?.filiacaoValidaAte && prof.filiacaoValidaAte >= todayISO();
}

/**
 * Feriados nacionais do ano (fixos + móveis pela Páscoa). Carnaval (segunda e terça) entra como dia sem aula.
 * Retorna [{ data: 'AAAA-MM-DD', nome }].
 */
export function feriadosNacionais(ano) {
  // Páscoa (algoritmo de Meeus/Jones/Butcher)
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  const pascoa = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  const fixo = (md, nome) => ({ data: `${ano}-${md}`, nome });
  return [
    fixo('01-01', 'Confraternização Universal'),
    { data: addDays(pascoa, -48), nome: 'Carnaval' },
    { data: addDays(pascoa, -47), nome: 'Carnaval' },
    { data: addDays(pascoa, -2), nome: 'Sexta-feira Santa' },
    fixo('04-21', 'Tiradentes'),
    fixo('05-01', 'Dia do Trabalho'),
    { data: addDays(pascoa, 60), nome: 'Corpus Christi' },
    fixo('09-07', 'Independência do Brasil'),
    fixo('10-12', 'Nossa Senhora Aparecida'),
    fixo('11-02', 'Finados'),
    fixo('11-15', 'Proclamação da República'),
    fixo('11-20', 'Dia da Consciência Negra'),
    fixo('12-25', 'Natal'),
  ].sort((x, y) => x.data.localeCompare(y.data));
}
/**
 * Dia sem aula nesta filial? Feriado nacional (a não ser que a Central marque que tem aula)
 * ou dia cadastrado em Configurações → Feriados e dias sem aula (todas as filiais ou uma).
 * Retorna { nome } ou null.
 */
export const TIPOS_SEM_AULA = [
  ['feriado', '🎌', 'Feriado'],
  ['facultativo', '🏖️', 'Ponto facultativo'],
  ['ferias', '🌴', 'Férias'],
  ['sem_aula', '🚫', 'Sem aula'],
];
export const rotuloSemAula = (tipo) => TIPOS_SEM_AULA.find((t) => t[0] === tipo) || TIPOS_SEM_AULA[3];
/** O período cadastrado (um dia ou de `data` até `ate`, para férias e recessos) inclui `data`? */
export const noPeriodoSemAula = (x, data) => data >= x.data && data <= (x.ate || x.data);
export function diaSemAula(db, data, filialId) {
  const cfg = db.config || {};
  // Da Central (todas as filiais ou uma) e os definidos pelo professor da filial
  const daFilial = filialId ? db.filiais?.find((f) => f.id === filialId)?.diasSemAula || [] : [];
  const extra = [...(cfg.diasSemAula || []), ...daFilial].find((x) => noPeriodoSemAula(x, data) && (!x.filialId || x.filialId === filialId));
  if (extra) return { nome: extra.nome || rotuloSemAula(extra.tipo)[2], tipo: extra.tipo || 'sem_aula', icone: rotuloSemAula(extra.tipo)[1] };
  if ((cfg.feriadosComAula || []).includes(data)) return null;
  const nac = feriadosNacionais(+data.slice(0, 4)).find((x) => x.data === data);
  return nac ? { nome: nac.nome, tipo: 'feriado', icone: '🎌' } : null;
}

/**
 * Sexo do aluno ('f' | 'm'): o da ficha; sem ele, um palpite pelo primeiro nome
 * (nomes terminados em "a" e alguns femininos comuns → feminino). Nome sem palpite seguro → '' (neutro).
 */
const FEMININOS = new Set(['alice', 'beatriz', 'raquel', 'isabel', 'isabelle', 'rachel', 'ester', 'esther', 'ruth', 'rute', 'miriam', 'carmen', 'ingrid', 'lis', 'liz', 'rose', 'simone', 'denise', 'daniele', 'danielle', 'gabrielle', 'michele', 'michelle', 'jaqueline', 'nicole', 'yasmin', 'yasmim', 'lilian', 'liliane', 'mary', 'katherine', 'kathleen', 'jeane', 'jane', 'rayanne', 'rejane', 'sarah', 'raissa', 'lays', 'thais', 'tais', 'naiane', 'nauhany', 'vitoria', 'victoria', 'heloise', 'louise', 'monique', 'iris', 'agnes', 'mirian', 'suelen', 'ellen', 'helen', 'karen', 'caren', 'kelly', 'evelyn', 'sophie', 'chloe']);
const MASCULINOS_EM_A = new Set(['luca', 'joshua', 'nicola', 'juca', 'garcia', 'costa']);
export function generoDoAluno(a) {
  if (a?.genero === 'f' || a?.genero === 'm') return a.genero;
  const primeiro = (a?.nome || '').trim().split(/\s+/)[0]?.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') || '';
  if (!primeiro) return '';
  if (FEMININOS.has(primeiro)) return 'f';
  if (MASCULINOS_EM_A.has(primeiro)) return 'm';
  return primeiro.endsWith('a') ? 'f' : 'm';
}

/** Registro de falta lançado pelo professor / ADM na chamada (não é presença) */
export const ehFalta = (p) => !!p?.falta;

/**
 * Frequência dos últimos N dias.
 * Com horários escolhidos: cada aula da grade do aluno (em todas as filiais dele) desde o início é uma aula prevista,
 * e só conta como presente a aula que tem presença confirmada. Várias aulas no mesmo dia contam separadas,
 * e treino fora dos horários dele aparece como extra (não passa de 100% nem esconde faltas).
 * Sem horários escolhidos: estimativa pela carga horária da filial (aulas por semana).
 * Faltas lançadas na chamada entram como faltas, menos em feriado, ponto facultativo, férias ou dia sem aula.
 * Falta com justificativa aceita (abonada) sai da conta: não é falta nem aula prevista.
 * ausencias: cada aula perdida (mais recente primeiro), para o aluno justificar.
 */
export function frequencia(db, aluno, dias = 90) {
  const filial = db.filiais.find((f) => f.id === aluno.filialId);
  const hoje = todayISO();
  const inicio = [addDays(hoje, -dias), aluno.aprovadoEm || aluno.criadoEm?.slice(0, 10) || hoje].sort()[1];
  const min = filial?.minFrequencia ?? 75;
  const maxFaltas = filial?.maxFaltas ?? 99;
  const registros = db.presencas.filter((p) => p.alunoId === aluno.id && p.data >= inicio && p.data <= hoje);
  const confirmadas = registros.filter((p) => p.confirmada && !ehFalta(p));
  // Falta lançada em feriado, ponto facultativo, férias ou dia sem aula não conta
  const emDiaSemAula = (p) => ehFalta(p) && !!diaSemAula(db, p.data, p.filialId || aluno.filialId);
  const lancadas = registros.filter((p) => ehFalta(p) && !emDiaSemAula(p));
  const justificativas = new Map((aluno.justificativas || []).map((j) => [j.chave, j]));
  const abonada = (k) => justificativas.get(k)?.status === 'aceita';

  const grade = filiaisDoAluno(aluno).flatMap((fid) => (db.filiais.find((f) => f.id === fid)?.horarios || []).map((h) => ({ ...h, filialId: fid })));
  const meus = grade.filter((h) => aluno.horarios?.includes(h.id));

  if (!meus.length) {
    const periodo = Math.max(1, diffDays(hoje, inicio));
    const estimadas = Math.max(1, Math.round((periodo / 7) * (filial?.aulasSemana || 2)));
    const presentes = confirmadas.length;
    const ausencias = lancadas
      .map((p) => ({ chave: `${p.data}|${p.horario || p.turno || 'dia'}`, data: p.data, horario: p.horario || null, turno: p.turno || null, filialId: p.filialId, lancada: true }))
      .map((x) => ({ ...x, justificativa: justificativas.get(x.chave) || null }))
      .sort((a, b) => b.data.localeCompare(a.data));
    const abonadas = ausencias.filter((x) => abonada(x.chave)).length;
    const previstas = Math.max(1, Math.max(estimadas, presentes + lancadas.length) - abonadas);
    const faltas = Math.max(0, previstas - presentes);
    const pct = Math.min(100, Math.round((presentes / previstas) * 100));
    // Sem grade: o detalhe é a lista dos próprios registros (presenças, faltas e marcações do app)
    const detalhe = registros
      .filter((p) => !emDiaSemAula(p))
      .map((p) => {
        const k = `${p.data}|${p.horario || p.turno || 'dia'}`;
        const falta = ehFalta(p);
        return {
          chave: k, data: p.data, horario: p.horario || null, turno: p.turno || null, filialId: p.filialId,
          presencaId: !falta && p.confirmada ? p.id : null, pendenteId: !falta && !p.confirmada ? p.id : null, faltaIds: falta ? [p.id] : [],
          justificativa: justificativas.get(k) || null,
          status: falta ? (abonada(k) ? 'abonada' : 'falta') : p.confirmada ? 'presente' : 'pendente',
        };
      })
      .sort((a, b) => b.data.localeCompare(a.data));
    return { previstas, presentes, faltas, faltasLancadas: lancadas.length, abonadas, extras: 0, pct, ok: pct >= min && faltas <= maxFaltas, min, maxFaltas, porGrade: false, ausencias, detalhe, extrasLista: [] };
  }

  // Aulas previstas: cada dia × cada horário dele naquele dia da semana (as de hoje só depois que terminam)
  const agora = new Date();
  const horaAgora = `${String(agora.getHours()).padStart(2, '0')}:${String(agora.getMinutes()).padStart(2, '0')}`;
  const sessoes = [];
  for (let d = inicio; d <= hoje; d = addDays(d, 1)) {
    const dow = diaDaData(d);
    // Feriado / dia sem aula na filial da aula: não é aula prevista (ninguém fica com falta)
    for (const h of meus) if (horarioNoDia(h, dow) && (d < hoje || h.fim <= horaAgora) && !diaSemAula(db, d, h.filialId)) sessoes.push({ data: d, h });
  }
  const chave = (data, hid) => data + '|' + hid;
  const previstasSet = new Set(sessoes.map((s) => chave(s.data, s.h.id)));
  // Falta lançada num horário que não é da grade dele também é uma aula que ele deveria ter feito
  for (const p of lancadas) if (p.horario && !previstasSet.has(chave(p.data, p.horario))) (previstasSet.add(chave(p.data, p.horario)), sessoes.push({ data: p.data, h: { id: p.horario } }));

  // Presenças confirmadas: a do próprio horário preenche aquela aula; registros antigos (sem horário) preenchem
  // uma aula do mesmo dia, filial e período que ainda estiver vazia
  const feitas = new Set();
  const usadas = new Set();
  const presencaDe = new Map(); // aula → presença que a preencheu
  const preenche = (k, p) => (feitas.add(k), usadas.add(p.id), presencaDe.set(k, p.id));
  for (const p of confirmadas) if (p.horario && previstasSet.has(chave(p.data, p.horario))) preenche(chave(p.data, p.horario), p);
  for (const p of confirmadas) {
    if (usadas.has(p.id)) continue;
    if (p.horario) continue; // treino num horário que não é o dele: extra
    const vaga = sessoes.find((s) => s.data === p.data && !feitas.has(chave(s.data, s.h.id)) && (!s.h.filialId || s.h.filialId === p.filialId) && presencaNoTurno(p, s.h.turno));
    if (vaga) preenche(chave(vaga.data, vaga.h.id), p);
  }
  const lancadaEm = new Set(lancadas.map((p) => chave(p.data, p.horario)));
  const ausencias = sessoes
    .filter((s) => !feitas.has(chave(s.data, s.h.id)))
    .map((s) => ({ chave: chave(s.data, s.h.id), data: s.data, horario: s.h.id, turno: s.h.turno || null, inicio: s.h.inicio, fim: s.h.fim, aula: s.h.aula, filialId: s.h.filialId || lancadas.find((p) => p.data === s.data && p.horario === s.h.id)?.filialId, lancada: lancadaEm.has(chave(s.data, s.h.id)) }))
    .map((x) => ({ ...x, justificativa: justificativas.get(x.chave) || null }))
    .sort((a, b) => b.data.localeCompare(a.data) || (b.inicio || '').localeCompare(a.inicio || ''));
  const abonadas = ausencias.filter((x) => abonada(x.chave)).length;
  const previstas = previstasSet.size - abonadas;
  const presentes = feitas.size;
  const extras = confirmadas.filter((p) => !usadas.has(p.id)).length;
  const faltas = previstas - presentes;
  const pct = previstas ? Math.round((presentes / previstas) * 100) : 100;
  // Detalhe aula a aula (para a equipe ver e corrigir): situação e os registros ligados a cada aula
  const pendentes = registros.filter((p) => !p.confirmada && !ehFalta(p));
  const detalhe = sessoes
    .map((s) => {
      const k = chave(s.data, s.h.id);
      const presencaId = presencaDe.get(k) || null;
      const faltaIds = lancadas.filter((p) => chave(p.data, p.horario) === k).map((p) => p.id);
      const pendenteId = presencaId ? null : pendentes.find((p) => p.data === s.data && (p.horario ? p.horario === s.h.id : (!s.h.filialId || s.h.filialId === p.filialId) && presencaNoTurno(p, s.h.turno)))?.id || null;
      return {
        chave: k, data: s.data, horario: s.h.id, turno: s.h.turno || null, inicio: s.h.inicio, fim: s.h.fim, aula: s.h.aula,
        filialId: s.h.filialId || lancadas.find((p) => p.data === s.data && p.horario === s.h.id)?.filialId || aluno.filialId,
        presencaId, pendenteId, faltaIds, justificativa: justificativas.get(k) || null,
        status: presencaId ? 'presente' : abonada(k) ? 'abonada' : faltaIds.length ? 'falta' : 'ausente',
      };
    })
    .sort((a, b) => b.data.localeCompare(a.data) || (b.inicio || '').localeCompare(a.inicio || ''));
  const extrasLista = confirmadas.filter((p) => !usadas.has(p.id)).map((p) => ({ id: p.id, data: p.data, turno: p.turno || null, horario: p.horario || null, filialId: p.filialId })).sort((a, b) => b.data.localeCompare(a.data));
  return { previstas, presentes, faltas, faltasLancadas: lancadas.length, abonadas, extras, pct, ok: pct >= min && faltas <= maxFaltas, min, maxFaltas, porGrade: true, ausencias, detalhe, extrasLista };
}

/**
 * Rotina automática (roda ao abrir o app): gera mensalidades do mês,
 * dispara lembretes antes/depois do vencimento e notifica bloqueios.
 */
/**
 * Id fixo da mensalidade do mês (o mesmo em qualquer aparelho): se dois aparelhos gerarem a cobrança
 * ao mesmo tempo, é o MESMO registro — não duplica. O banco também recusa uma 2ª mensalidade do mesmo mês.
 */
export const idMensalidade = (alunoId, competencia) => `mens-${alunoId}-${competencia}`;

export function rotinaFinanceira() {
  const db0 = getDB();
  const comp = monthISO();
  const hoje = todayISO();
  const diaPadrao = db0.config.diaVencimento || 10;
  // Dia escolhido pelo aluno (1 a 28) ou o padrão da Associação
  const diaDe = (a) => String(a.diaVencimento >= 1 && a.diaVencimento <= 28 ? a.diaVencimento : diaPadrao).padStart(2, "0");
  let mudou = false;
  const draft = structuredClone(db0);
  // Professor só gera cobranças dos alunos das filiais dele (ele também enxerga alunos de outras filiais que treinam na dele)
  const prof = session?.role === 'professor' ? draft.professores.find((p) => p.id === session.id) : null;
  const minhas = prof ? new Set(filiaisDoProfessor(prof)) : null;

  for (const a of draft.alunos) {
    if (a.status !== 'aprovado') continue;
    if (minhas && !minhas.has(a.filialId) && a.email !== prof.email) continue;
    if (a.somenteAtleta && !a.plano) continue; // professor com ficha só de atleta: sem plano de treino, sem mensalidade
    const existe = draft.pagamentos.some((p) => p.pessoaId === a.id && p.tipo === 'mensalidade' && p.competencia === comp);
    // Bolsa no plano que zera a mensalidade (ex.: titular bolsista 100%): registro já quitado, como a isenção
    const zeradaPorBolsa = !existe && !a.isento && a.plano && temBolsa(a.plano) && mensalidadeDoAluno(draft, a).valor === 0;
    if (zeradaPorBolsa) {
      const fil = draft.filiais.find((f) => f.id === a.filialId);
      const agora = new Date().toISOString();
      draft.pagamentos.push({
        id: idMensalidade(a.id, comp), tipo: 'mensalidade', pessoaId: a.id, filialId: a.filialId, competencia: comp,
        descricao: `Mensalidade ${comp} — ${resumoPlano(fil, a.plano)}`, valor: 0, valorOriginal: valorPlanoBruto(fil, a.plano), vencimento: `${comp}-${diaDe(a)}`,
        status: 'pago', pagoEm: agora, metodo: 'isencao', isencao: 'bolsa', confirmadoPor: 'Bolsa 100%',
        criadoEm: agora, lembretes: [], auditoria: [{ em: agora, por: 'Sistema', acao: 'isencao', motivo: 'Bolsista 100%' }],
      });
      mudou = true;
    } else if (!existe && a.isento) {
      // Bolsista / plano família: registro do mês já quitado, para o aluno também ter o histórico
      const fil = draft.filiais.find((f) => f.id === a.filialId);
      const agora = new Date().toISOString();
      const motivo = a.isentoPor ? a.isentoMotivo || 'Plano família' : 'Bolsista 100%';
      draft.pagamentos.push({
        id: idMensalidade(a.id, comp), tipo: 'mensalidade', pessoaId: a.id, filialId: a.filialId, competencia: comp,
        descricao: `Mensalidade ${comp} — ${motivo}`, valor: 0, valorOriginal: valorPlano(fil, a.plano), vencimento: `${comp}-${diaDe(a)}`,
        status: 'pago', pagoEm: agora, metodo: 'isencao', isencao: a.isentoPor ? 'familia' : 'bolsa', confirmadoPor: 'Isenção automática',
        criadoEm: agora, lembretes: [], auditoria: [{ em: agora, por: 'Sistema', acao: 'isencao', motivo }],
      });
      mudou = true;
    } else if (!existe) {
      const fil = draft.filiais.find((f) => f.id === a.filialId);
      draft.pagamentos.push({
        id: idMensalidade(a.id, comp), tipo: 'mensalidade', pessoaId: a.id, filialId: a.filialId, competencia: comp,
        descricao: `Mensalidade ${comp}${temPlanos(fil) && a.plano ? ` — ${resumoPlano(fil, a.plano)}` : ""}`, valor: mensalidadeDoAluno(draft, a).valor, ...(mensalidadeDoAluno(draft, a).personalizada ? { valorPadrao: mensalidadeDoAluno(draft, a).padrao, personalizada: true } : {}), vencimento: `${comp}-${diaDe(a)}`,
        status: 'pendente', criadoEm: new Date().toISOString(), lembretes: [],
      });
      mudou = true;
    }
  }
  for (const p of draft.pagamentos) {
    if (p.status !== 'pendente') continue;
    p.lembretes ||= [];
    const d = diffDays(p.vencimento, hoje);
    if (d >= 0 && d <= (draft.config.lembreteDiasAntes || 3) && !p.lembretes.includes('pre')) {
      notify(draft, p.pessoaId, 'Lembrete de vencimento', `${p.descricao} vence em ${new Date(p.vencimento + 'T12:00').toLocaleDateString('pt-BR')}.`);
      p.lembretes.push('pre');
      mudou = true;
    }
    if (d < 0 && !p.lembretes.includes('pos')) {
      notify(draft, p.pessoaId, 'Pagamento em atraso', `${p.descricao} está vencida. Regularize para evitar o bloqueio do conteúdo.`);
      p.lembretes.push('pos');
      mudou = true;
    }
    if (-d > (draft.config.diasTolerancia || 0) && !p.lembretes.includes('bloq')) {
      notify(draft, p.pessoaId, 'Acesso bloqueado por inadimplência', 'Material didático e inscrição em exames suspensos até a confirmação do pagamento.');
      p.lembretes.push('bloq');
      mudou = true;
    }
  }
  // Renovação automática da filiação anual dos professores
  for (const prof of draft.professores) {
    if (!prof.ativo || !prof.planoFiliacao || prof.renovacaoAutomatica === false || !prof.filiacaoValidaAte) continue;
    const temAberto = draft.pagamentos.some((p) => p.pessoaId === prof.id && p.tipo === 'filiacao' && p.status === 'pendente');
    if (temAberto || diffDays(prof.filiacaoValidaAte, hoje) > (draft.config.renovacaoDiasAntes ?? 30)) continue;
    const inicio = [todayISO(), addDays(prof.filiacaoValidaAte, -3)].sort()[1];
    if (gerarFiliacao(draft, prof.id, prof.planoFiliacao, inicio)) {
      notify(draft, prof.id, 'Renovação automática da filiação', 'Um novo ciclo anual foi gerado. Confira as parcelas em Filiação.');
      mudou = true;
    }
  }
  if (mudou) replaceDB(draft);
}

export const planoFiliacao = (db, id) => db.config.planosFiliacao?.find((p) => p.id === id);
export const descPlano = (pl) => (pl.parcelas === 1 ? `${pl.nome} — ${brl(pl.valorParcela)}` : `${pl.nome} — ${pl.parcelas}x de ${brl(pl.valorParcela)}`);

/** Gera todas as parcelas de um ciclo anual de filiação (vencimentos mensais) */
/**
 * Filiação dividida entre os professores responsáveis da mesma filial:
 * cada um paga total ÷ nº de responsáveis (ex.: R$ 300 → R$ 150 para 2, R$ 100 para 3).
 */
export function divisaoFiliacao(db, prof, pl) {
  const f = prof && db.filiais.find((x) => x.id === prof.filialId);
  const n = f && ehResponsavel(f, prof.id) ? Math.max(1, responsaveisFilial(f).length) : 1;
  const totalCentavos = Math.round(pl.parcelas * pl.valorParcela * 100);
  const minhaParte = Math.round(totalCentavos / n); // centavos
  const base = Math.floor(minhaParte / pl.parcelas);
  const parcelas = Array.from({ length: pl.parcelas }, (_, i) => (i === pl.parcelas - 1 ? minhaParte - base * (pl.parcelas - 1) : base) / 100);
  return { n, total: minhaParte / 100, totalPlano: totalCentavos / 100, parcelas, valorParcela: parcelas[0], filial: f?.nome };
}

export function gerarFiliacao(db, profId, planoId, inicio = todayISO()) {
  const prof = db.professores.find((x) => x.id === profId);
  const pl = planoFiliacao(db, planoId);
  if (!prof || !pl) return false;
  const dv = divisaoFiliacao(db, prof, pl);
  const ciclo = uid('ci');
  const primeiro = addDays(inicio, 3);
  const sufixo = dv.n > 1 ? ` (dividida entre ${dv.n} professores)` : '';
  for (let i = 0; i < pl.parcelas; i++) {
    db.pagamentos.push({
      id: uid('pg'), tipo: 'filiacao', plano: pl.id, ciclo, parcela: i + 1, parcelas: pl.parcelas, meses: 12 / pl.parcelas,
      pessoaId: prof.id, filialId: prof.filialId, competencia: addMonths(primeiro, i).slice(0, 7),
      descricao: (pl.parcelas === 1 ? 'Filiação anual (à vista)' : `Filiação anual — parcela ${i + 1}/${pl.parcelas}`) + sufixo,
      valor: dv.parcelas[i], ...(dv.n > 1 ? { divisaoFiliacao: { professores: dv.n, totalPlano: dv.totalPlano } } : {}),
      vencimento: addMonths(primeiro, i), status: 'pendente', criadoEm: new Date().toISOString(), lembretes: [],
    });
  }
  prof.planoFiliacao = pl.id;
  if (prof.renovacaoAutomatica === undefined) prof.renovacaoAutomatica = true;
  const resumo = pl.parcelas === 1 ? `${pl.nome} — ${brl(dv.total)}` : `${pl.nome} — ${pl.parcelas}x de ${brl(dv.valorParcela)}`;
  notify(db, prof.id, 'Cobrança de filiação gerada', resumo + sufixo);
  notify(db, 'admin', 'Filiação de professor gerada', `${prof.nome}: ${resumo}${sufixo}`);
  return true;
}

/** Confirma pagamento e aplica os desbloqueios correspondentes */
export function confirmarPagamento(db, pagId, por, metodo = 'manual') {
  const p = db.pagamentos.find((x) => x.id === pagId);
  if (!p) return;
  p.status = 'pago';
  p.pagoEm = new Date().toISOString();
  p.confirmadoPor = por;
  p.metodo = metodo;
  if (p.comprovantes?.length) p.analise = 'aprovado';
  p.auditoria = [...(p.auditoria || []), { em: p.pagoEm, por, acao: 'confirmado', metodo, comprovantes: p.comprovantes?.length || 0 }];
  if (p.tipo === 'filiacao') {
    const prof = db.professores.find((x) => x.id === p.pessoaId);
    if (prof) {
      const base = professorEmDia(prof) ? prof.filiacaoValidaAte : todayISO();
      // Cada parcela paga estende a validade proporcionalmente (à vista = 12 meses, 3x = 4 meses, 6x = 2 meses)
      const meses = p.meses ?? (p.plano === 'anual' ? 12 : 1);
      prof.filiacaoValidaAte = addMonths(base, meses);
    }
  }
  if (p.tipo === 'exame') {
    const a = db.alunos.find((x) => x.id === p.pessoaId);
    if (a) a.inscritoExame = true;
  }
  notify(db, p.pessoaId, 'Pagamento confirmado ✅', `${p.descricao} — acesso a vídeos, certificados e carteirinha liberado.`);
}

/** Comprovante não confere: volta a aguardar pagamento, com o motivo registrado na auditoria */
export function recusarComprovante(db, pagId, por, motivo) {
  const p = db.pagamentos.find((x) => x.id === pagId);
  if (!p) return;
  p.analise = 'recusado';
  p.motivoRecusa = motivo;
  p.auditoria = [...(p.auditoria || []), { em: new Date().toISOString(), por, acao: 'comprovante_recusado', motivo }];
  notify(db, p.pessoaId, 'Comprovante não confirmado ⚠️', `${p.descricao}: ${motivo}. Confira e envie um novo comprovante.`);
}

export function novoAluno(db, dados) {
  const a = {
    id: uid('al'),
    // Matrícula única mesmo quando o próprio aluno se cadastra (ele não enxerga os demais)
    matricula: 'MQ' + Date.now().toString(36).toUpperCase().slice(-6),
    status: 'pendente',
    faixaIdx: 0,
    foto: null,
    telefone: '',
    nascimento: '',
    rg: '',
    cpf: '',
    responsavel: '',
    isento: false,
    saude: { tipoSanguineo: '', alergias: '', lesoes: '', restricoes: '', medicamentos: '', emergenciaNome: '', emergenciaTel: '' },
    tecnico: [],
    termos: null,
    atleta: { ativo: false, polo: '', termoAceito: null },
    preExame: null,
    inscritoExame: false,
    historicoGraduacao: [],
    qrToken: uid('q'),
    criadoEm: new Date().toISOString(),
    ...dados,
  };
  db.alunos.push(a);
  if (a.status === 'pendente') {
    notify(db, 'admin', 'Novo cadastro pendente', `${a.nome} solicitou filiação (${filialNome(db, a.filialId)}).`);
    if (a.filialId) notify(db, 'filial:' + a.filialId, 'Novo aluno aguardando aprovação', a.nome);
  }
  return a;
}

/** Qual perfil já usa este e-mail Google (o login é decidido por ele) */
export function perfilDoEmail(db, email) {
  const e = (email || '').trim().toLowerCase();
  if (!e) return null;
  if (e === db.config.adminEmail.toLowerCase()) return 'admin';
  if (db.professores.some((p) => p.email.toLowerCase() === e)) return 'professor';
  if (db.alunos.some((a) => a.email.toLowerCase() === e)) return 'aluno';
  return null;
}

/** Acesso liberado pela Central/Laoshi: o aluno já entra direto no painel no 1º login com essa conta Google */
export function liberarAluno(db, dados, por) {
  const a = novoAluno(db, { ...dados, email: dados.email.trim().toLowerCase(), status: 'aprovado', aprovadoEm: todayISO(), liberadoPor: por });
  notify(db, a.id, 'Bem-vindo(a) à Associação Mao Quan! 🥋', 'Seu acesso foi liberado. Complete seu perfil e assine os termos.');
  if (a.filialId) notify(db, 'filial:' + a.filialId, 'Aluno liberado', `${a.nome} (${a.email})`);
  return a;
}

/** Dados de demonstração para testar todos os fluxos */
export function carregarDemo() {
  setDB((db) => {
    const prof = {
      id: uid('pr'), nome: 'Professor Demonstração', email: 'professor.demo@gmail.com', filialId: 'fil2', foto: null,
      titulo: 'Laoshi', faixaIdx: IDX_PRIMEIRA_PRETA, telefone: '', ativo: true, filiacaoValidaAte: addDays(todayISO(), 200), demo: true,
      criadoEm: new Date().toISOString(),
    };
    db.professores.push(prof);
    db.filiais.find((f) => f.id === 'fil2').professorId = prof.id;
    const nomes = ['Ana Souza', 'Bruno Lima', 'Carla Mendes', 'Diego Rocha', 'Eduarda Alves'];
    nomes.forEach((nome, i) => {
      const a = novoAluno(db, {
        nome, email: nome.toLowerCase().replace(' ', '.') + '@gmail.com', filialId: i < 3 ? 'fil2' : 'fil1',
        status: i === 4 ? 'pendente' : 'aprovado', faixaIdx: i % 3, demo: true,
        aprovadoEm: addDays(todayISO(), -80),
      });
      if (a.status === 'aprovado') {
        for (let d = 0; d < 80; d += 3 + (i % 2)) db.presencas.push({ id: uid('pz'), alunoId: a.id, filialId: a.filialId, data: addDays(todayISO(), -d), origem: 'professor', confirmada: true });
      }
    });
  });
  rotinaFinanceira();
  // Parte dos alunos de demonstração já com a mensalidade paga
  setDB((db) => {
    const pagos = db.alunos.filter((a) => a.demo && a.status === 'aprovado').slice(0, 2).map((a) => a.id);
    db.pagamentos.filter((p) => pagos.includes(p.pessoaId) && p.status === 'pendente').forEach((p) => confirmarPagamento(db, p.id, 'Demonstração', 'pix'));
  });
}

export function limparDemo() {
  setDB((db) => {
    const ids = new Set([...db.alunos.filter((a) => a.demo), ...db.professores.filter((p) => p.demo)].map((x) => x.id));
    db.alunos = db.alunos.filter((a) => !a.demo);
    db.professores = db.professores.filter((p) => !p.demo);
    db.pagamentos = db.pagamentos.filter((p) => !ids.has(p.pessoaId));
    db.presencas = db.presencas.filter((p) => !ids.has(p.alunoId));
    db.filiais.forEach((f) => responsaveisFilial(f).forEach((r) => ids.has(r.professorId) && removerResponsavel(f, r.professorId)));
  });
}
