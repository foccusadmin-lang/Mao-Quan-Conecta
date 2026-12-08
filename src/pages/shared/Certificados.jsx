import { useEffect, useMemo, useState } from 'react';
import { useDB, setDB, situacaoAluno, filialNome, professorVeAluno, aplicarDoServidor } from '../../lib/db';
import { supabase } from '../../lib/supabase';
import { fmtDate, todayISO } from '../../lib/utils';
import { PageHead, Card, Avatar, Faixa, Empty, Search, Modal, Field, toast } from '../../components/ui';
import { certificadosDoAluno, CertificadoComAcoes, certificadosEmLote, graduacoesSemCertificado } from '../../components/Certificado';

/** O aluno não lê o cadastro de professores: busca só nome/título para a assinatura */
function useDbComAssinaturas(filialId) {
  const db = useDB();
  const [extra, setExtra] = useState([]);
  useEffect(() => {
    if (!filialId || db.professores.length) return;
    supabase.rpc('mq_assinaturas_professores', { p_filial: filialId }).then(({ data }) => setExtra(Array.isArray(data) ? data : []));
  }, [filialId, db.professores.length]);
  return useMemo(() => (extra.length ? { ...db, professores: [...db.professores, ...extra.filter((p) => !db.professores.some((x) => x.id === p.id))] } : db), [db, extra]);
}

/** Professores que podem assinar pela filial do aluno (principal, responsáveis e vinculados) */
function useProfessoresDaFilial(filialId, ativo) {
  const [lista, setLista] = useState([]);
  useEffect(() => {
    if (!ativo || !filialId) return;
    supabase.rpc('mq_assinaturas_professores', { p_filial: filialId }).then(({ data }) => setLista(Array.isArray(data) ? data : []));
  }, [filialId, ativo]);
  return lista;
}

function ListaCertificados({ db: db0, aluno, liberado = true, motivo, podeAjustar = false, user }) {
  const profsFilial = useProfessoresDaFilial(aluno.filialId, podeAjustar);
  const db = useMemo(() => (profsFilial.length ? { ...db0, professores: [...db0.professores, ...profsFilial.filter((p) => !db0.professores.some((x) => x.id === p.id))] } : db0), [db0, profsFilial]);
  const lista = certificadosDoAluno(db, aluno);
  const [sel, setSel] = useState(null);
  const atual = lista.find((c) => c.id === sel) || lista.at(-1);
  const anterior = <CertificadoAnterior db={db} aluno={aluno} onPronto={(idx) => setSel(`${aluno.id}-${idx}`)} />;
  if (!lista.length)
    return (
      <div className="col">
        <Empty icon="📜">O certificado é da <b>faixa concluída</b>: o primeiro sai quando o aluno conclui a faixa Branca (ao ser aprovado para a próxima). Faixa atual: {db.config.faixas[aluno.faixaIdx]?.nome || '—'}.</Empty>
        {anterior}
      </div>
    );
  return (
    <div className="col">
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {lista.map((c) => (
          <button key={c.id} type="button" className={`btn sm ${c.id === atual.id ? '' : 'ghost'}`} onClick={() => setSel(c.id)} title={`Emitido em ${fmtDate(c.data)}`}>
            {c.ordem}ª · {c.faixa}{c.atual ? ' (mais recente)' : ''}
          </button>
        ))}
      </div>
      {anterior}
      {atual.anterior && <RemoverAnterior aluno={aluno} c={atual} souAluno={!podeAjustar} onRemovido={() => setSel(null)} />}
      {podeAjustar && <AjusteCertificado key={atual.id} aluno={aluno} c={atual} professores={profsFilial} user={user} />}
      <CertificadoComAcoes key={atual.id + (atual.ajustado ? 'a' : '')} c={atual} liberado={liberado} motivo={motivo} />
    </div>
  );
}

/**
 * ➕ Certificado anterior: para quem entrou no app já graduado. Escolhe a graduação (faixas abaixo da atual,
 * a partir da Branca, que ainda não têm certificado) e a data — o certificado é gerado com essa data.
 * Aluno, professor da filial e Central podem registrar (o servidor confere).
 */
function CertificadoAnterior({ db, aluno, onPronto }) {
  const faltam = graduacoesSemCertificado(db, aluno);
  const [aberto, setAberto] = useState(false);
  const [faixa, setFaixa] = useState('');
  const [data, setData] = useState('');
  const [salvando, setSalvando] = useState(false);
  if (!faltam.length) return null;
  const salvar = async () => {
    if (faixa === '') return toast('Escolha a graduação.');
    if (!data) return toast('Informe a data do certificado.');
    setSalvando(true);
    const { data: novo, error } = await supabase.rpc('mq_certificado_anterior', { p_aluno: aluno.id, p_faixa: +faixa, p_data: data, p_remover: false });
    setSalvando(false);
    if (error) return toast('Não foi possível registrar: ' + error.message);
    aplicarDoServidor('alunos', aluno.id, novo);
    toast(`Certificado da faixa ${db.config.faixas[+faixa]?.nome} gerado.`);
    onPronto?.(+faixa);
    setFaixa('');
    setData('');
    setAberto(false);
  };
  if (!aberto)
    return (
      <div className="row between" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span className="xs muted">Faltam certificados de graduações anteriores? ({faltam.length} sem certificado)</span>
        <button type="button" className="btn sm ghost" onClick={() => setAberto(true)}>➕ Adicionar certificado anterior</button>
      </div>
    );
  return (
    <div className="card" style={{ background: '#faf8f6', padding: 12 }}>
      <b className="small">➕ Adicionar certificado de uma graduação anterior</b>
      <p className="xs muted" style={{ margin: '4px 0 8px' }}>Para quem já era graduado antes de usar o app. O certificado sai com a graduação e a data escolhidas.</p>
      <div className="form-grid">
        <Field label="Graduação concluída">
          <select value={faixa} onChange={(e) => setFaixa(e.target.value)}>
            <option value="">Escolha…</option>
            {faltam.map((i) => <option key={i} value={i}>{i - 1}ª graduação · {db.config.faixas[i]?.nome}</option>)}
          </select>
        </Field>
        <Field label="Data do certificado"><input type="date" value={data} max={todayISO()} onChange={(e) => setData(e.target.value)} /></Field>
      </div>
      <div className="row mt">
        <button type="button" className="btn" disabled={salvando} onClick={salvar}>{salvando ? 'Gerando…' : 'Gerar certificado'}</button>
        <button type="button" className="btn ghost" onClick={() => setAberto(false)}>Cancelar</button>
      </div>
    </div>
  );
}

/** Remove um certificado anterior registrado à mão (o aluno só remove os que ele mesmo registrou) */
function RemoverAnterior({ aluno, c, souAluno, onRemovido }) {
  const [ocupado, setOcupado] = useState(false);
  const r = c.anterior;
  const pode = !souAluno || r.papel === 'aluno';
  const remover = async () => {
    if (!window.confirm(`Remover o certificado anterior da faixa ${c.faixa}?`)) return;
    setOcupado(true);
    const { data: novo, error } = await supabase.rpc('mq_certificado_anterior', { p_aluno: aluno.id, p_faixa: c.faixaIdx, p_data: null, p_remover: true });
    setOcupado(false);
    if (error) return toast('Não foi possível remover: ' + error.message);
    aplicarDoServidor('alunos', aluno.id, novo);
    toast('Certificado anterior removido.');
    onRemovido?.();
  };
  return (
    <div className="row between" style={{ flexWrap: 'wrap', gap: 6 }}>
      <span className="xs muted">📎 Certificado anterior registrado por {r.por || '—'}{r.em ? ` em ${fmtDate(r.em)}` : ''}.</span>
      {pode && <button type="button" className="btn sm ghost" disabled={ocupado} onClick={remover}>Remover</button>}
    </div>
  );
}

/** Professor/Central: data, local e professor que assina este certificado */
function AjusteCertificado({ aluno, c, professores, user }) {
  const [aberto, setAberto] = useState(false);
  const [data, setData] = useState((c.data || '').slice(0, 10));
  const [cidade, setCidade] = useState(c.cidade || '');
  const [professorId, setProfessorId] = useState(c.professorId || '');
  const opcoes = professores.some((p) => p.id === c.professorId) || !c.professorId ? professores : [{ id: c.professorId, nome: c.professor?.nome, titulo: c.professor?.titulo }, ...professores];

  const salvar = (limpar = false) => {
    setDB((d) => {
      const x = d.alunos.find((a) => a.id === aluno.id);
      if (!x) return;
      const todos = { ...(x.certificados || {}) };
      const k = c.chave ?? c.faixaIdx; // ajustes ficam guardados pela graduação conquistada
      if (limpar) delete todos[k];
      else todos[k] = { data, cidade: cidade.trim(), professorId: professorId || null, por: user.nome, em: new Date().toISOString() };
      x.certificados = todos;
      if (!Object.keys(todos).length) delete x.certificados;
    });
    toast(limpar ? 'Certificado voltou ao preenchimento automático.' : 'Certificado ajustado.');
    setAberto(false);
  };

  if (!aberto)
    return (
      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <span className="xs muted">{c.ajustado ? '✏️ Este certificado tem ajustes manuais (data, local ou professor).' : 'Data, local e professor preenchidos automaticamente.'}</span>
        <button type="button" className="btn sm ghost" onClick={() => setAberto(true)}>✏️ Ajustar certificado</button>
      </div>
    );
  return (
    <div className="card" style={{ background: '#faf8f6', padding: 12 }}>
      <b className="small">✏️ Ajustar certificado — {c.ordem}ª graduação · {c.faixa}</b>
      <div className="form-grid" style={{ marginTop: 8 }}>
        <Field label="Data"><input type="date" value={data} onChange={(e) => setData(e.target.value)} /></Field>
        <Field label="Local (cidade)"><input value={cidade} onChange={(e) => setCidade(e.target.value)} placeholder="Barueri" /></Field>
        <Field label="Professor que assina" style={{ gridColumn: '1/-1' }} hint="Professores da filial do aluno">
          <select value={professorId} onChange={(e) => setProfessorId(e.target.value)}>
            <option value="">(automático: quem aprovou ou o responsável da filial)</option>
            {opcoes.map((p) => <option key={p.id} value={p.id}>{p.titulo ? `${p.titulo} ` : ''}{p.nome}</option>)}
          </select>
        </Field>
      </div>
      <div className="row mt">
        <button type="button" className="btn" onClick={() => salvar(false)}>Salvar ajuste</button>
        {c.ajustado && <button type="button" className="btn ghost" onClick={() => salvar(true)}>Voltar ao automático</button>}
        <button type="button" className="btn ghost" onClick={() => setAberto(false)}>Cancelar</button>
      </div>
    </div>
  );
}

/** Anterior / próximo: percorre os alunos da lista atual (filial, busca e filtros) que têm certificado */
function NavegaCertificados({ lista, atual, onIr }) {
  const i = lista.findIndex((x) => x.a.id === atual);
  const ant = i > 0 ? lista[i - 1] : null;
  const prox = i >= 0 && i < lista.length - 1 ? lista[i + 1] : null;
  // Setas do teclado (← →), fora de campos de texto
  useEffect(() => {
    const k = (e) => {
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'ArrowLeft' && ant) onIr(ant.a.id);
      if (e.key === 'ArrowRight' && prox) onIr(prox.a.id);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [ant?.a.id, prox?.a.id]);
  if (i < 0 || lista.length < 2) return null;
  return (
    <div className="row between mb" style={{ gap: 8, flexWrap: 'nowrap' }}>
      <button type="button" className="btn sm ghost" disabled={!ant} onClick={() => onIr(ant.a.id)} title={ant ? `Anterior: ${ant.a.nome}` : ''} style={{ maxWidth: '40%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        ‹ Anterior{ant ? ` · ${ant.a.nome.split(' ')[0]}` : ''}
      </button>
      <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{i + 1} de {lista.length}</span>
      <button type="button" className="btn sm" disabled={!prox} onClick={() => onIr(prox.a.id)} title={prox ? `Próximo: ${prox.a.nome}` : ''} style={{ maxWidth: '40%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        Próximo{prox ? ` · ${prox.a.nome.split(' ')[0]}` : ''} ›
      </button>
    </div>
  );
}

export default function Certificados({ user }) {
  const isAluno = user.role === 'aluno';
  const db = useDbComAssinaturas(isAluno ? user.filialId : null);
  const [q, setQ] = useState('');
  const [filial, setFilial] = useState(user.role === 'admin' ? '' : user.filialId);
  const [aberto, setAberto] = useState(null);
  const [marcados, setMarcados] = useState(null); // null = todos (dentro do filtro de data)
  const [graduadosDesde, setGraduadosDesde] = useState('');
  const [gerando, setGerando] = useState('');
  const [dataImpressa, setDataImpressa] = useState(''); // data do exame impressa nos certificados do lote
  const [gravarData, setGravarData] = useState(false);
  const [profAssina, setProfAssina] = useState(''); // professor que assina todos os certificados do lote (filial escolhida)
  const profsDaFilial = useProfessoresDaFilial(isAluno ? null : filial, !isAluno && !!filial);

  // ---------- Aluno: os próprios certificados ----------
  if (isAluno) {
    const eu = db.alunos.find((a) => a.id === user.id) || user;
    const fin = situacaoAluno(db, eu);
    return (
      <>
        <PageHead title="Meus Certificados" sub="Um certificado para cada graduação conquistada" />
        {fin.bloqueado && <div className="alert red mb">⛔ Existem mensalidades vencidas. O download dos certificados fica bloqueado até a confirmação do pagamento.</div>}
        <Card>
          <ListaCertificados db={db} aluno={eu} liberado={!fin.bloqueado} motivo="Regularize as mensalidades para baixar o certificado." />
        </Card>
      </>
    );
  }

  // ---------- Professor (suas filiais) e Central (todas) ----------
  const alunos = db.alunos
    .filter((a) => a.status === 'aprovado' && (!filial || a.filialId === filial) && professorVeAluno(db, user, a))
    .filter((a) => (a.nome + ' ' + (a.matricula || '')).toLowerCase().includes(q.toLowerCase()))
    .map((a) => {
      const certs = certificadosDoAluno(db, a);
      return { a, n: certs.length, ultimo: certs.at(-1) || null };
    })
    .sort((x, y) => x.a.nome.localeCompare(y.a.nome));
  const aluno = aberto && db.alunos.find((a) => a.id === aberto);
  // Impressão em lote: certificado da graduação atual de cada aluno marcado
  const comCert = alunos.filter((x) => x.ultimo);
  const desde = (x) => !graduadosDesde || (x.ultimo.data || '').slice(0, 10) >= graduadosDesde;
  const marcado = (x) => (marcados ? marcados.has(x.a.id) : desde(x));
  const selecionados = comCert.filter(marcado);
  const alterna = (x) => {
    const s = new Set(marcados || comCert.filter(desde).map((y) => y.a.id));
    s.has(x.a.id) ? s.delete(x.a.id) : s.add(x.a.id);
    setMarcados(s);
  };
  const lote = async (formato) => {
    if (!selecionados.length) return toast('Marque pelo menos um aluno.');
    // Data do exame escolhida: sai impressa em todos os selecionados (e, se pedido, fica gravada em cada certificado)
    const prof = profsDaFilial.find((p) => p.id === profAssina);
    const lista = selecionados.map((x) => ({
      ...x.ultimo,
      ...(dataImpressa ? { data: dataImpressa } : {}),
      ...(prof ? { professorId: prof.id, professor: { nome: prof.nome?.trim(), titulo: prof.titulo || 'Laoshi' } } : {}),
    }));
    if ((dataImpressa || prof) && gravarData) {
      const agora = new Date().toISOString();
      setDB((d) => {
        for (const x of selecionados) {
          const al = d.alunos.find((y) => y.id === x.a.id);
          if (!al) continue;
          const k = x.ultimo.chave ?? x.ultimo.faixaIdx;
          const atual = al.certificados?.[k] || {};
          al.certificados = { ...(al.certificados || {}), [k]: { ...atual, ...(dataImpressa ? { data: dataImpressa } : {}), ...(prof ? { professorId: prof.id } : {}), por: user.nome, em: agora } };
        }
      });
    }
    setGerando('Preparando…');
    try {
      await certificadosEmLote(lista, formato, (i, n) => setGerando(`Gerando ${i} de ${n}…`));
    } catch (e) {
      toast('Falha ao gerar: ' + e.message);
    } finally {
      setGerando('');
    }
  };

  return (
    <>
      <PageHead title="Certificados" sub={user.role === 'admin' ? 'Certificados de graduação de todas as filiais' : `Alunos de ${filialNome(db, user.filialId)}`}>
        <Search value={q} onChange={setQ} placeholder="Nome ou matrícula" />
        {user.role === 'admin' && (
          <select value={filial} onChange={(e) => (setFilial(e.target.value), setProfAssina(''))} style={{ maxWidth: 220 }}>
            <option value="">Todas as filiais</option>
            {db.filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        )}
      </PageHead>
      <Card>
        {comCert.length > 0 && (
          <div className="row between mb" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <label className="check small">
                <input type="checkbox" checked={selecionados.length === comCert.length} onChange={(e) => setMarcados(e.target.checked ? new Set(comCert.map((x) => x.a.id)) : new Set())} /> Selecionar todos ({selecionados.length}/{comCert.length})
              </label>
              <label className="small row" style={{ gap: 6 }} title="Marca só quem conquistou a graduação atual a partir desta data (ex.: data do último exame)">
                Graduados desde
                <input type="date" value={graduadosDesde} onChange={(e) => (setGraduadosDesde(e.target.value), setMarcados(null))} style={{ maxWidth: 160 }} />
                {graduadosDesde && <button type="button" className="btn link sm" onClick={() => (setGraduadosDesde(''), setMarcados(null))}>limpar</button>}
              </label>
            </div>
            <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="small row" style={{ gap: 6 }} title="Data que sai escrita no certificado (ex.: data do exame). Vazio = a data de cada certificado">
                Data impressa
                <input type="date" value={dataImpressa} onChange={(e) => setDataImpressa(e.target.value)} style={{ maxWidth: 160 }} />
              </label>
              <label className="small row" style={{ gap: 6 }} title={filial ? 'Professor que assina todos os certificados impressos desta filial' : 'Escolha uma filial para definir o professor que assina'}>
                Professor que assina
                <select value={profAssina} disabled={!filial} onChange={(e) => setProfAssina(e.target.value)} style={{ maxWidth: 220 }}>
                  <option value="">{filial ? 'Automático (de cada certificado)' : 'Escolha uma filial'}</option>
                  {profsDaFilial.map((p) => <option key={p.id} value={p.id}>{p.titulo ? `${p.titulo} ` : ''}{p.nome}</option>)}
                </select>
              </label>
              {(dataImpressa || profAssina) && (
                <label className="check xs" title="Os certificados selecionados passam a ter essa data e/ou esse professor também ao abrir individualmente">
                  <input type="checkbox" checked={gravarData} onChange={(e) => setGravarData(e.target.checked)} /> Gravar também nos certificados
                </label>
              )}
              {gerando ? (
                <span className="small muted">⏳ {gerando}</span>
              ) : (
                <>
                  <button className="btn sm" disabled={!selecionados.length} onClick={() => lote('print')}>🖨 Imprimir selecionados ({selecionados.length})</button>
                  <button className="btn sm ghost" disabled={!selecionados.length} onClick={() => lote('pdf')}>⬇ PDF dos selecionados</button>
                </>
              )}
            </div>
          </div>
        )}
        {alunos.length === 0 ? <Empty icon="📜">Nenhum aluno encontrado.</Empty> : alunos.map((x) => { const { a, n, ultimo } = x; return (
          <div key={a.id} className="list-item" style={{ flexWrap: 'wrap' }}>
            <input type="checkbox" disabled={!ultimo} checked={!!ultimo && marcado(x)} onChange={() => alterna(x)} aria-label={`Selecionar ${a.nome} para impressão`} title={ultimo ? 'Incluir na impressão em lote' : 'Sem certificado'} />
            <Avatar src={a.foto} name={a.nome} />
            <div className="grow" style={{ minWidth: 160 }}>
              <div style={{ fontWeight: 600 }}>{a.nome}</div>
              <div className="xs muted">{filialNome(db, a.filialId)} · <Faixa idx={a.faixaIdx} />{ultimo && ` · certificado de ${fmtDate(ultimo.data)}`}</div>
            </div>
            <span className={`badge ${n ? 'ok' : ''}`}>{n ? `📜 ${n} certificado(s)` : 'Sem certificado ainda'}</span>
            {n ? (
              <button className="btn sm" onClick={() => setAberto(a.id)}>Ver certificados</button>
            ) : graduacoesSemCertificado(db, a).length ? (
              <button className="btn sm ghost" title="Registrar certificados de graduações anteriores" onClick={() => setAberto(a.id)}>➕ Certificado anterior</button>
            ) : (
              <button className="btn sm" disabled>Ver certificados</button>
            )}
          </div>
        ); })}
      </Card>
      <Modal open={!!aluno} onClose={() => setAberto(null)} title={`📜 Certificados — ${aluno?.nome || ''}`} wide>
        {aluno && (
          <>
            <NavegaCertificados lista={comCert} atual={aluno.id} onIr={setAberto} />
            <ListaCertificados key={aluno.id} db={db} aluno={aluno} podeAjustar user={user} />
          </>
        )}
      </Modal>
    </>
  );
}
