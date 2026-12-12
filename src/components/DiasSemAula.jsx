import { useState } from 'react';
import { useDB, setDB, TIPOS_SEM_AULA, rotuloSemAula, feriadosNacionais } from '../lib/db';
import { uid, todayISO, fmtDate } from '../lib/utils';
import { Card, toast } from './ui';

export const periodoSemAula = (x) => (x.ate && x.ate !== x.data ? `${fmtDate(x.data)} a ${fmtDate(x.ate)}` : fmtDate(x.data));

function Linha({ x, extra, onRemover }) {
  const [, icone, rotulo] = rotuloSemAula(x.tipo);
  return (
    <div className="row small" style={{ gap: 6, margin: '4px 0', flexWrap: 'nowrap' }}>
      <span className="grow">
        {icone} <b>{periodoSemAula(x)}</b> · {x.nome || rotulo}
        <span className="xs muted"> · {rotulo}{extra ? ` · ${extra}` : ''}{x.por ? ` · por ${x.por}` : ''}</span>
      </span>
      {onRemover && <button type="button" className="btn sm ghost icon" aria-label="Remover" title="Remover" onClick={onRemover}>✕</button>}
    </div>
  );
}

/**
 * Feriados, pontos facultativos, férias e dias sem aula cadastrados à mão (um dia ou um período).
 * Nesses dias ninguém fica com falta: nem a automática nem a lançada na chamada.
 * `filiais`: quando informado (Central), dá para escolher uma filial ou todas.
 */
export function DiasSemAulaLista({ lista, onChange, filiais, por }) {
  const [novo, setNovo] = useState({ tipo: 'facultativo', data: '', ate: '', nome: '', filialId: '' });
  const ordenada = [...lista].sort((a, b) => b.data.localeCompare(a.data));
  const nomeFilial = (id) => filiais?.find((f) => f.id === id)?.nome || id;
  const adicionar = () => {
    if (!novo.data) return toast('Escolha a data.');
    if (novo.ate && novo.ate < novo.data) return toast('A data final precisa ser igual ou depois da inicial.');
    const ate = novo.ate && novo.ate !== novo.data ? novo.ate : null;
    const fim = ate || novo.data;
    if (lista.some((x) => (x.filialId || '') === novo.filialId && x.data <= fim && novo.data <= (x.ate || x.data))) return toast('Já existe um dia cadastrado nesse período.');
    onChange([
      ...lista,
      {
        id: uid('sa'), tipo: novo.tipo, data: novo.data, ...(ate ? { ate } : {}),
        nome: novo.nome.trim() || rotuloSemAula(novo.tipo)[2],
        ...(novo.filialId ? { filialId: novo.filialId } : {}), ...(por ? { por } : {}), em: new Date().toISOString(),
      },
    ]);
    setNovo({ ...novo, data: '', ate: '', nome: '' });
  };
  return (
    <>
      {ordenada.length === 0 && <div className="xs muted">Nenhum cadastrado.</div>}
      {ordenada.map((x) => (
        <Linha key={x.id || x.data + (x.filialId || '')} x={x} extra={filiais ? (x.filialId ? nomeFilial(x.filialId) : 'todas as filiais') : ''} onRemover={() => onChange(lista.filter((y) => y !== x))} />
      ))}
      <div className="row mt" style={{ gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <label className="xs" style={{ display: 'grid', gap: 2 }}>Tipo
          <select value={novo.tipo} onChange={(e) => setNovo({ ...novo, tipo: e.target.value })} style={{ maxWidth: 190 }}>
            {TIPOS_SEM_AULA.map(([v, ic, r]) => <option key={v} value={v}>{ic} {r}</option>)}
          </select>
        </label>
        <label className="xs" style={{ display: 'grid', gap: 2 }}>{novo.tipo === 'ferias' ? 'Início' : 'Data'}
          <input type="date" value={novo.data} onChange={(e) => setNovo({ ...novo, data: e.target.value })} style={{ maxWidth: 160 }} />
        </label>
        <label className="xs" style={{ display: 'grid', gap: 2 }}>{novo.tipo === 'ferias' ? 'Fim' : 'Até (opcional)'}
          <input type="date" value={novo.ate} min={novo.data || undefined} onChange={(e) => setNovo({ ...novo, ate: e.target.value })} style={{ maxWidth: 160 }} />
        </label>
        <label className="xs" style={{ display: 'grid', gap: 2, flex: '1 1 160px' }}>Descrição
          <input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} placeholder={novo.tipo === 'ferias' ? 'Ex.: Férias de janeiro' : 'Ex.: Aniversário da cidade'} />
        </label>
        {filiais && (
          <label className="xs" style={{ display: 'grid', gap: 2 }}>Filial
            <select value={novo.filialId} onChange={(e) => setNovo({ ...novo, filialId: e.target.value })} style={{ maxWidth: 200 }}>
              <option value="">Todas as filiais</option>
              {filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="btn sm" onClick={adicionar}>+ Adicionar</button>
      </div>
    </>
  );
}

/** Professores: dias sem aula desta filial definidos por eles (gravados na filial), com os da Central só para consulta. */
export function DiasSemAulaFilial({ filial, user }) {
  const db = useDB();
  const lista = filial.diasSemAula || [];
  const salvar = (nova) => {
    setDB((d) => {
      const f = d.filiais.find((x) => x.id === filial.id);
      if (nova.length) f.diasSemAula = nova;
      else delete f.diasSemAula;
    });
    toast('Dias sem aula atualizados.');
  };
  const ano = +todayISO().slice(0, 4);
  const daCentral = (db.config.diasSemAula || []).filter((x) => !x.filialId || x.filialId === filial.id).sort((a, b) => b.data.localeCompare(a.data));
  const comAula = db.config.feriadosComAula || [];
  const nacionais = [...feriadosNacionais(ano), ...feriadosNacionais(ano + 1)].filter((f) => f.data >= todayISO() && !comAula.includes(f.data)).slice(0, 6);
  return (
    <>
      <Card title={`🎌 Feriados, ponto facultativo e férias · ${filial.nome}`} className="mb">
        <p className="xs muted" style={{ marginTop: 0 }}>
          Nos dias cadastrados não há aula prevista e <b>nenhum aluno fica com falta</b> (nem a automática, nem a lançada na chamada). Para férias, informe o início e o fim.
        </p>
        <DiasSemAulaLista lista={lista} onChange={salvar} por={user?.nome} />
      </Card>
      <Card title="Definidos pela Central" className="mb">
        {daCentral.length === 0 && <div className="xs muted">Nenhum dia cadastrado pela Central.</div>}
        {daCentral.map((x) => <Linha key={x.id || x.data + (x.filialId || '')} x={x} extra={x.filialId ? 'só esta filial' : 'todas as filiais'} />)}
        <b className="small mt" style={{ display: 'block' }}>Próximos feriados nacionais</b>
        {nacionais.map((f) => <Linha key={f.data} x={{ ...f, tipo: 'feriado' }} />)}
        <div className="xs muted mt">Feriados nacionais entram sozinhos. Se houver aula num deles, a Central marca em Configurações → Feriados.</div>
      </Card>
    </>
  );
}
