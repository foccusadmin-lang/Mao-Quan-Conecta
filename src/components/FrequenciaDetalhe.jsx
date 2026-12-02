// Frequência aula a aula (professor / ADM): ver e corrigir presença, falta, abono e justificativas de um aluno.
import { useState } from 'react';
import { useDB, setDB, aplicarDoServidor, frequencia, filialNome, DIAS_SEMANA, diaDaData, nomeTurno } from '../lib/db';
import { supabase } from '../lib/supabase';
import { uid, fmtDate } from '../lib/utils';
import { Empty, toast } from './ui';
import { AttendanceChart } from './shared';

const SITUACAO = {
  presente: ['ok', '✓ Presente'],
  falta: ['red', '✗ Falta'],
  ausente: ['red', 'Sem presença'],
  abonada: ['gold', '🩹 Abonada'],
  pendente: ['warn', '⏳ Marcou pelo app'],
};
const FILTROS = [
  ['todas', 'Todas'],
  ['faltas', 'Faltas'],
  ['presencas', 'Presenças'],
  ['justificativas', 'Justificativas / abonos'],
];
const diaSemana = (iso) => DIAS_SEMANA.find(([d]) => d === diaDaData(iso))?.[1] || '';

export function FrequenciaDetalhe({ alunoId, user }) {
  const db = useDB();
  const a = db.alunos.find((x) => x.id === alunoId);
  const [filtro, setFiltro] = useState('todas');
  const [limite, setLimite] = useState(40);
  const [ocupado, setOcupado] = useState('');
  if (!a) return <Empty>Aluno não encontrado.</Empty>;
  const fr = frequencia(db, a);
  const isAdmin = user.role === 'admin';
  // Professor corrige as aulas das filiais dele (a Central, todas)
  const minhas = new Set(user.filiais?.length ? user.filiais : [user.filialId]);
  const pode = (x) => isAdmin || minhas.has(x.filialId) || minhas.has(a.filialId);
  const variasFiliais = new Set((fr.detalhe || []).map((x) => x.filialId)).size > 1;

  const lista = (fr.detalhe || []).filter((x) =>
    filtro === 'faltas' ? ['falta', 'ausente'].includes(x.status) : filtro === 'presencas' ? ['presente', 'pendente'].includes(x.status) : filtro === 'justificativas' ? !!x.justificativa : true
  );

  // Troca o registro da aula: presente (confirmada), falta lançada ou nada
  const marcar = (x, tipo) => {
    setDB((d) => {
      const ids = new Set([x.presencaId, x.pendenteId, ...(x.faltaIds || [])].filter(Boolean));
      d.presencas = d.presencas.filter((p) => !ids.has(p.id));
      const base = { id: uid('pz'), alunoId: a.id, filialId: x.filialId, data: x.data, ...(x.turno ? { turno: x.turno } : {}), ...(x.horario ? { horario: x.horario } : {}), origem: 'professor' };
      if (tipo === 'presente') d.presencas.push({ ...base, confirmada: true, corrigidaPor: user.nome });
      if (tipo === 'falta') d.presencas.push({ ...base, confirmada: false, falta: true, lancadaPor: user.nome });
    });
    toast(tipo === 'presente' ? `Presença de ${fmtDate(x.data)} registrada.` : tipo === 'falta' ? `Falta de ${fmtDate(x.data)} lançada.` : 'Registro removido.');
  };
  const rpc = async (nome, params, msg) => {
    setOcupado(params.p_chave || params.p_id || 'x');
    const { data, error } = await supabase.rpc(nome, params);
    setOcupado('');
    if (error) return toast('Não foi possível salvar: ' + error.message);
    aplicarDoServidor('alunos', a.id, data);
    toast(msg);
  };
  const abonar = (x, sim) =>
    rpc('mq_abono_equipe', { p_aluno: a.id, p_chave: x.chave, p_data: x.data, p_horario: x.horario, p_filial: x.filialId, p_abonar: sim, p_texto: null }, sim ? `Falta de ${fmtDate(x.data)} abonada.` : 'Abono removido.');
  const avaliar = (x, status) =>
    rpc('mq_avaliar_justificativa', { p_aluno: a.id, p_id: x.justificativa.id, p_status: status, p_obs: null }, status === 'aceita' ? 'Justificativa aceita — falta abonada.' : 'Justificativa recusada.');

  return (
    <div className="col">
      <div className="row" style={{ gap: 16, alignItems: 'center' }}>
        <div style={{ fontSize: 28, fontWeight: 800, color: fr.ok ? 'var(--ok)' : 'var(--red)' }}>{fr.pct}%</div>
        <div className="grow small">
          <b>{fr.presentes}</b> de <b>{fr.previstas}</b> aulas · <b>{fr.faltas}</b> falta{fr.faltas === 1 ? '' : 's'}
          {fr.abonadas ? ` · ${fr.abonadas} abonada${fr.abonadas === 1 ? '' : 's'}` : ''}
          {fr.extras ? ` · +${fr.extras} treino${fr.extras === 1 ? '' : 's'} extra` : ''}
          <div className="xs muted">Últimos 90 dias · mínimo {fr.min}% e até {fr.maxFaltas} faltas{fr.porGrade ? ' · pelas aulas dos horários do aluno' : ' · aluno sem horários escolhidos: lista dos registros'}</div>
          <div className={`meter ${fr.ok ? '' : 'bad'}`} style={{ marginTop: 6 }}><i style={{ width: fr.pct + '%' }} /></div>
        </div>
      </div>

      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {FILTROS.map(([k, rot]) => (
          <button key={k} type="button" className={`btn sm ${filtro === k ? 'dark' : 'ghost'}`} onClick={() => (setFiltro(k), setLimite(40))}>{rot}</button>
        ))}
      </div>

      {lista.length === 0 && <Empty icon="📋">Nada neste filtro.</Empty>}
      {lista.slice(0, limite).map((x) => {
        const [tom, rot] = SITUACAO[x.pendenteId && x.status !== 'presente' ? 'pendente' : x.status] || SITUACAO.ausente;
        const j = x.justificativa;
        const ok = pode(x);
        const busy = ocupado === x.chave || (j && ocupado === j.id);
        return (
          <div key={x.chave} className="list-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 6 }}>
            <div className="row" style={{ width: '100%', flexWrap: 'nowrap', alignItems: 'flex-start' }}>
              <div className="grow">
                <div style={{ fontWeight: 600 }}>{fmtDate(x.data)} <span className="xs muted">· {diaSemana(x.data)}</span></div>
                <div className="xs muted">
                  {[x.inicio && x.fim ? `${x.inicio}–${x.fim}` : x.turno ? nomeTurno(x.turno) : '', x.aula, variasFiliais || !isAdmin ? filialNome(db, x.filialId) : ''].filter(Boolean).join(' · ')}
                </div>
              </div>
              <span className={`badge ${tom}`}>{rot}</span>
            </div>
            {j && (
              <div className="small" style={{ width: '100%' }}>
                📝 <i>“{j.texto}”</i>{' '}
                <span className="xs muted">— {j.status === 'pendente' ? 'aguardando análise' : j.status === 'aceita' ? `aceita por ${j.por || '—'}` : `recusada por ${j.por || '—'}`}</span>
              </div>
            )}
            {ok ? (
              <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                {x.status !== 'presente' && <button type="button" className="btn sm ok" disabled={busy} onClick={() => marcar(x, 'presente')}>✓ Presente</button>}
                {x.status !== 'falta' && x.status !== 'abonada' && <button type="button" className="btn sm ghost" style={{ color: 'var(--red)' }} disabled={busy} onClick={() => marcar(x, 'falta')}>✗ Falta</button>}
                {(x.presencaId || x.pendenteId || x.faltaIds?.length > 0) && <button type="button" className="btn sm ghost" disabled={busy} title="Apaga o registro desta aula" onClick={() => marcar(x, 'limpar')}>↺ Limpar</button>}
                {j?.status === 'pendente' && (
                  <>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => avaliar(x, 'aceita')}>✅ Aceitar justificativa</button>
                    <button type="button" className="btn sm ghost" disabled={busy} onClick={() => avaliar(x, 'recusada')}>Recusar</button>
                  </>
                )}
                {x.status !== 'presente' && j?.status !== 'pendente' && (x.status === 'abonada'
                  ? <button type="button" className="btn sm ghost" disabled={busy} onClick={() => abonar(x, false)}>Remover abono</button>
                  : <button type="button" className="btn sm ghost" disabled={busy} title="Abona sem precisar de justificativa do aluno" onClick={() => abonar(x, true)}>🩹 Abonar</button>)}
              </div>
            ) : (
              <div className="xs muted">Aula de outra filial: quem corrige é o professor dela ou a Central.</div>
            )}
          </div>
        );
      })}
      {lista.length > limite && <button type="button" className="btn sm ghost" onClick={() => setLimite(limite + 60)}>Ver mais ({lista.length - limite})</button>}

      {fr.extrasLista?.length > 0 && filtro !== 'faltas' && filtro !== 'justificativas' && (
        <div className="mt">
          <b className="small">Treinos extra (fora dos horários do aluno)</b>
          {fr.extrasLista.map((p) => (
            <div key={p.id} className="list-item">
              <div className="grow small">{fmtDate(p.data)} · {diaSemana(p.data)}{p.turno ? ` · ${nomeTurno(p.turno)}` : ''} · {filialNome(db, p.filialId)}</div>
              {(isAdmin || minhas.has(p.filialId)) && <button type="button" className="btn sm ghost" onClick={() => (setDB((d) => { d.presencas = d.presencas.filter((y) => y.id !== p.id); }), toast('Registro removido.'))}>↺ Remover</button>}
            </div>
          ))}
        </div>
      )}

      <div className="mt">
        <b className="small">Presenças por mês</b>
        <AttendanceChart alunoId={a.id} />
      </div>
    </div>
  );
}
