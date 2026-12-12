import { useEffect, useRef, useState } from 'react';
import { useDB, setDB, replaceDB, DEPARTAMENTOS_PADRAO, feriadosNacionais, proximaFaixa } from '../../lib/db';
import { uid, brl, todayISO, fmtDate } from '../../lib/utils';
import { PageHead, Card, Field, Inp, toast, useConfirm, faixaFundo, useAutoSalvar, BarraSalvar } from '../../components/ui';
import { FAIXAS_PADRAO, NIVEIS, TAXAS_EXAME_2026, GRAD_MODALIDADES_PADRAO } from '../../lib/seed';
import { PixBox } from '../../components/shared';

export default function Config() {
  const db = useDB();
  const [c, setC] = useState(db.config);
  const [ask, confirmEl] = useConfirm();
  // Configuração como a página viu por último (abertura, último salvamento ou atualização do servidor)
  const baseCfg = useRef(db.config);
  const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // Mudou no servidor (outra aba, outro ADM, correção direta): atualiza o que esta página não está editando
  useEffect(() => {
    const novo = db.config;
    const velho = baseCfg.current;
    if (novo === velho) return;
    setC((prev) => {
      const out = { ...prev };
      for (const k of new Set([...Object.keys(novo), ...Object.keys(velho)])) if (igual(prev[k], velho[k])) out[k] = novo[k];
      return out;
    });
    baseCfg.current = novo;
  }, [db.config]);
  // Grava só os campos alterados nesta página (não desfaz o que mudou em outro lugar)
  const salvar = () => {
    const limpo = { ...c };
    if (c.gradModalidades) limpo.gradModalidades = c.gradModalidades.filter((t) => t.modalidade?.trim()).map((t) => ({ ...t, modalidade: t.modalidade.trim(), niveis: t.niveis.map((n) => n.trim()).filter(Boolean) }));
    const mudados = Object.keys(limpo).filter((k) => !igual(limpo[k], baseCfg.current[k]));
    if (!mudados.length) return;
    setDB((d) => mudados.forEach((k) => (d.config[k] = limpo[k])));
  };
  // Salva sozinho 3 s depois da última alteração (ou na hora, pelo botão)
  const [estado, salvarAgora] = useAutoSalvar(c, salvar);

  const exportar = () => {
    const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mao-quan-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };
  const importar = (file) => {
    const r = new FileReader();
    r.onload = () => {
      try {
        const data = JSON.parse(r.result);
        if (!data.filiais || !data.config) throw new Error();
        ask('Substituir todos os dados atuais pelo backup?', () => (replaceDB(data), setC(data.config), toast('Backup restaurado.')), 'Restaurar');
      } catch {
        toast('Arquivo de backup inválido.');
      }
    };
    r.readAsText(file);
  };

  return (
    <>
      <PageHead title="Configurações" sub="Investimento, PIX, cobrança automática, acessos e faixas">
        <button className="btn" disabled={estado !== 'pendente'} onClick={() => (salvarAgora(), toast('Configurações salvas.'))}>{estado === 'pendente' ? 'Salvar configurações' : '✓ Salvo'}</button>
      </PageHead>

      <div className="grid g2">
        <Card title="💰 Investimento & Ações rápidas">
          <label className="check mb">
            <Inp obj={c} set={setC} k="investimentoAtivo" type="checkbox" /> Botão de investimento ativo em todos os painéis
          </label>
          <div className="col">
            <Field label="Link oficial"><Inp obj={c} set={setC} k="investimentoLink" type="url" /></Field>
            <Field label="Código de indicação"><Inp obj={c} set={setC} k="codigoRef" /></Field>
          </div>
        </Card>

        <Card title="🔁 Cobrança recorrente automática">
          <div className="form-grid">
            <Field label="Dia de vencimento"><Inp obj={c} set={setC} k="diaVencimento" type="number" min="1" max="28" /></Field>
            <Field label="Lembrete (dias antes)"><Inp obj={c} set={setC} k="lembreteDiasAntes" type="number" min="0" /></Field>
            <Field label="Tolerância até bloqueio (dias)" hint="Após isso: bloqueio de material e de exames"><Inp obj={c} set={setC} k="diasTolerancia" type="number" min="0" /></Field>
            <Field label="Taxa de exame padrão (R$)" hint="Para faixas sem valor na tabela de exame"><Inp obj={c} set={setC} k="taxaExame" type="number" min="0" /></Field>
            <Field label="Renovação da filiação (dias antes)" hint="Novo ciclo anual gerado automaticamente"><Inp obj={c} set={setC} k="renovacaoDiasAntes" type="number" min="0" /></Field>
          </div>
          <div className="xs muted" style={{ fontWeight: 700, margin: '14px 0 6px' }}>FILIAÇÃO ANUAL DO PROFESSOR</div>
          <div className="col" style={{ gap: 6 }}>
            {c.planosFiliacao.map((pl, i) => {
              const set = (patch) => setC({ ...c, planosFiliacao: c.planosFiliacao.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              return (
                <div key={pl.id} className="row" style={{ gap: 6 }}>
                  <input value={pl.nome} onChange={(e) => set({ nome: e.target.value })} style={{ flex: '1 1 150px' }} />
                  <label className="xs row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                    <input type="number" min="1" max="12" value={pl.parcelas} onChange={(e) => set({ parcelas: Math.max(1, Math.min(12, +e.target.value || 1)) })} style={{ width: 64 }} />x
                  </label>
                  <label className="xs row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                    R$ <input type="number" min="0" step="0.01" value={pl.valorParcela} onChange={(e) => set({ valorParcela: +e.target.value })} style={{ width: 100 }} />
                  </label>
                  <span className="xs muted">= {(pl.parcelas * pl.valorParcela).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}/ano</span>
                </div>
              );
            })}
          </div>
        </Card>

        <Card title="🏦 PIX & meios de pagamento">
          <div className="form-grid">
            <Field label="Chave PIX"><Inp obj={c} set={setC} k="pixChave" /></Field>
            <Field label="Nome do recebedor"><Inp obj={c} set={setC} k="pixNome" /></Field>
            <Field label="Cidade"><Inp obj={c} set={setC} k="pixCidade" /></Field>
            <Field label="Link InfinitePay (cartão)"><Inp obj={c} set={setC} k="infinitePay" type="url" placeholder="https://…" /></Field>
            <Field label="Link da Loja Oficial" style={{ gridColumn: '1/-1' }}><Inp obj={c} set={setC} k="lojaOficial" type="url" placeholder="https://…" /></Field>
          </div>
          <div className="mt"><PixBox descricao="Teste" /></div>
        </Card>

        <Card title="🔐 Acesso & Suporte">
          <div className="form-grid">
            <Field label="Conta Google do Administrador" hint="Definida no servidor (Supabase) por segurança"><input value={c.adminEmail} disabled /></Field>
            <Field label="WhatsApp suporte (com DDI)"><Inp obj={c} set={setC} k="whatsapp" /></Field>
            <Field label="Nome do suporte"><Inp obj={c} set={setC} k="suporteNome" /></Field>
          </div>
        </Card>

        <Card title="🎖️ Graduações (faixas)">
          <p className="xs muted" style={{ marginTop: 0 }}>A ordem define a progressão (de cima para baixo). Ponta e hanzi são opcionais.</p>
          {c.faixas.map((f, i) => {
            const set = (patch) => setC({ ...c, faixas: c.faixas.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            const novoNivel = i === 0 || c.faixas[i - 1].nivel !== f.nivel;
            return (
              <div key={i}>
                {novoNivel && <div className="xs" style={{ fontWeight: 800, color: 'var(--red)', letterSpacing: 1, margin: '10px 0 6px' }}>{(f.nivel || 'Sem nível').toUpperCase()}</div>}
                <div className="row mb" style={{ gap: 6 }}>
                  <span className="faixa"><i style={{ background: faixaFundo(f), width: 34, height: 12 }} /></span>
                  <input value={f.nome} onChange={(e) => set({ nome: e.target.value })} style={{ flex: '1 1 180px' }} />
                  <select value={f.nivel || ''} onChange={(e) => set({ nivel: e.target.value })} style={{ width: 140 }}>
                    {NIVEIS.map((n) => <option key={n}>{n}</option>)}
                  </select>
                  <label className="xs" title="Cor da faixa">Faixa <input type="color" value={f.cor} style={{ width: 40 }} onChange={(e) => set({ cor: e.target.value })} /></label>
                  <label className="xs" title="Cor da ponta">
                    <input type="checkbox" checked={!!f.ponta} onChange={(e) => set({ ponta: e.target.checked ? '#d0121b' : null })} /> Ponta
                    {f.ponta && <input type="color" value={f.ponta} style={{ width: 40 }} onChange={(e) => set({ ponta: e.target.value })} />}
                  </label>
                  <label className="xs" title="Cor do bordado hanzi">
                    <input type="checkbox" checked={!!f.hanzi} onChange={(e) => set({ hanzi: e.target.checked ? '#d0121b' : null })} /> Hanzi
                    {f.hanzi && <input type="color" value={f.hanzi} style={{ width: 40 }} onChange={(e) => set({ hanzi: e.target.value })} />}
                  </label>
                  <button className="btn sm ghost icon" onClick={() => setC({ ...c, faixas: c.faixas.filter((_, j) => j !== i) })} aria-label="Remover">✕</button>
                </div>
              </div>
            );
          })}
          <div className="row">
            <button className="btn sm ghost" onClick={() => setC({ ...c, faixas: [...c.faixas, { nivel: 'Professor', nome: 'Nova graduação', cor: '#999999', ponta: null, hanzi: null }] })}>+ Graduação</button>
            <button className="btn sm ghost" onClick={() => ask('Restaurar a tabela oficial de graduações?', () => setC({ ...c, faixas: FAIXAS_PADRAO }), 'Restaurar')}>↺ Tabela oficial</button>
          </div>
          <Field label="Polos de atleta (um por linha)" style={{ marginTop: 14 }}>
            <textarea rows={3} value={c.polos.join('\n')} onChange={(e) => setC({ ...c, polos: e.target.value.split('\n') })} />
          </Field>
          <Field label="Modalidades das filiais (uma por linha)" hint="Usadas para definir a área de cada professor responsável em Filiais">
            <textarea rows={4} value={(c.departamentos || DEPARTAMENTOS_PADRAO).join('\n')} onChange={(e) => setC({ ...c, departamentos: e.target.value.split('\n') })} />
          </Field>
        </Card>

        <Card title="☯️ Graduações por modalidade">
          <p className="xs muted" style={{ marginTop: 0 }}>Níveis próprios de cada modalidade, além da faixa (ex.: TCQ Iniciante → TCQ Avançado). O professor da filial ou a Central define na ficha do aluno.</p>
          {(c.gradModalidades?.length ? c.gradModalidades : GRAD_MODALIDADES_PADRAO).map((t, i, lista) => {
            const set = (patch) => setC({ ...c, gradModalidades: lista.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            return (
              <div key={i} className="card mb" style={{ padding: 12 }}>
                <div className="row" style={{ gap: 6 }}>
                  <input value={t.icone || ''} onChange={(e) => set({ icone: e.target.value })} style={{ width: 56, textAlign: 'center' }} aria-label="Ícone" />
                  <input value={t.modalidade} onChange={(e) => set({ modalidade: e.target.value })} style={{ flex: '1 1 160px' }} aria-label="Modalidade" />
                  <button className="btn sm ghost icon" aria-label="Remover modalidade" onClick={() => setC({ ...c, gradModalidades: lista.filter((_, j) => j !== i) })}>✕</button>
                </div>
                <Field label="Níveis (um por linha, do primeiro ao último)" style={{ marginTop: 8 }}>
                  <textarea rows={3} value={t.niveis.join('\n')} onChange={(e) => set({ niveis: e.target.value.split('\n') })} />
                </Field>
              </div>
            );
          })}
          <div className="row">
            <button className="btn sm ghost" onClick={() => setC({ ...c, gradModalidades: [...(c.gradModalidades?.length ? c.gradModalidades : GRAD_MODALIDADES_PADRAO), { modalidade: 'Nova modalidade', icone: '🎖️', niveis: ['Iniciante', 'Intermediário', 'Avançado'] }] })}>+ Modalidade</button>
            <button className="btn sm ghost" onClick={() => ask('Restaurar as graduações padrão (TCQ e Sanda)?', () => setC({ ...c, gradModalidades: GRAD_MODALIDADES_PADRAO }), 'Restaurar')}>↺ Padrão</button>
          </div>
        </Card>

        <Card title="🎖️ Taxa de exame de faixa">
          <p className="xs muted" style={{ marginTop: 0 }}>Taxa de <b>conclusão</b> de cada faixa: quem está na faixa paga o valor dela no exame para ir à faixa seguinte (ex.: Azul Ponta Vermelha → Vermelha paga o valor da Azul Ponta Vermelha). Faixas sem valor usam a taxa padrão ({brl(+c.taxaExame || 0)}).</p>
          {c.faixas.map((f, i) => {
            const prox = c.faixas[proximaFaixa(i)];
            const tabela = c.taxasExame || TAXAS_EXAME_2026;
            return (
              <div key={i} className="row mb" style={{ gap: 8, flexWrap: 'nowrap' }}>
                <span className="faixa"><i style={{ background: faixaFundo(f), width: 34, height: 12 }} /></span>
                <span className="grow small" style={{ fontWeight: 600 }}>{f.nome}{prox && <span className="xs muted" style={{ fontWeight: 400, display: 'block' }}>→ {prox.nome}</span>}</span>
                <span className="small muted">R$</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={tabela[f.nome] ?? ''}
                  placeholder={String(+c.taxaExame || 0)}
                  onChange={(e) => setC({ ...c, taxasExame: { ...tabela, [f.nome]: e.target.value === '' ? undefined : +e.target.value } })}
                  style={{ width: 110 }}
                />
              </div>
            );
          })}
          <button className="btn sm ghost" onClick={() => ask('Restaurar a tabela de exame de faixa 2026?', () => setC({ ...c, taxasExame: { ...TAXAS_EXAME_2026 } }), 'Restaurar')}>↺ Tabela oficial 2026</button>
        </Card>

        <Card title="🗂️ Tabela de valores e pacotes">
          {db.precos.map((p) => (
            <div key={p.id} className="row mb" style={{ flexWrap: 'nowrap' }}>
              <input value={p.nome} onChange={(e) => setDB((d) => (d.precos.find((x) => x.id === p.id).nome = e.target.value))} />
              <input type="number" style={{ width: 110 }} value={p.valor} onChange={(e) => setDB((d) => (d.precos.find((x) => x.id === p.id).valor = +e.target.value))} />
              <button className="btn sm ghost icon" onClick={() => setDB((d) => { d.precos = d.precos.filter((x) => x.id !== p.id); })} aria-label="Remover">✕</button>
            </div>
          ))}
          <button className="btn sm ghost" onClick={() => setDB((d) => d.precos.push({ id: uid('p'), nome: 'Novo pacote', valor: 0, descricao: '' }))}>+ Pacote</button>
        </Card>

        <FeriadosEditor c={c} setC={setC} filiais={db.filiais} />

        <Card title="💾 Dados">
          <div className="row">
            <button className="btn dark" onClick={exportar}>⬇ Exportar backup</button>
            <label className="btn ghost">
              ⬆ Restaurar backup
              <input type="file" accept="application/json" hidden onChange={(e) => e.target.files[0] && importar(e.target.files[0])} />
            </label>
          </div>
        </Card>
      </div>
      <BarraSalvar estado={estado} onSalvar={salvarAgora} />
      {confirmEl}
    </>
  );
}

/**
 * Feriados e dias sem aula: nesses dias ninguém fica com falta automática.
 * Feriados nacionais entram sozinhos (dá para marcar que teve aula); os municipais, recessos e
 * folgas são cadastrados aqui, para todas as filiais ou só uma.
 */
function FeriadosEditor({ c, setC, filiais }) {
  const ano = +todayISO().slice(0, 4);
  const [verAno, setVerAno] = useState(ano);
  const [novo, setNovo] = useState({ data: '', nome: '', filialId: '' });
  const comAula = c.feriadosComAula || [];
  const extras = [...(c.diasSemAula || [])].sort((a, b) => a.data.localeCompare(b.data));
  const alternaNacional = (data) => setC({ ...c, feriadosComAula: comAula.includes(data) ? comAula.filter((d) => d !== data) : [...comAula, data] });
  const adicionar = () => {
    if (!novo.data) return toast('Escolha a data.');
    if (extras.some((x) => x.data === novo.data && (x.filialId || '') === novo.filialId)) return toast('Essa data já está na lista.');
    setC({ ...c, diasSemAula: [...extras, { data: novo.data, nome: novo.nome.trim() || 'Sem aula', ...(novo.filialId ? { filialId: novo.filialId } : {}) }] });
    setNovo({ data: '', nome: '', filialId: novo.filialId });
  };
  const nomeFilial = (id) => filiais.find((f) => f.id === id)?.nome || id;
  return (
    <Card title="🎌 Feriados e dias sem aula">
      <p className="xs muted" style={{ marginTop: 0 }}>Nesses dias a aula não é prevista: ninguém fica com falta automática. Falta lançada na chamada continua valendo.</p>
      <div className="row between mb">
        <b className="small">Feriados nacionais de {verAno}</b>
        <div className="row" style={{ gap: 4 }}>
          <button type="button" className="btn sm ghost" onClick={() => setVerAno(verAno - 1)} aria-label="Ano anterior">‹</button>
          <button type="button" className="btn sm ghost" onClick={() => setVerAno(verAno + 1)} aria-label="Próximo ano">›</button>
        </div>
      </div>
      {feriadosNacionais(verAno).map((f) => (
        <label key={f.data} className="check small" style={{ justifyContent: 'space-between', width: '100%' }}>
          <span>{fmtDate(f.data)} · {f.nome}</span>
          <span className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={comAula.includes(f.data)} onChange={() => alternaNacional(f.data)} />
            <span className="xs">teve / terá aula</span>
          </span>
        </label>
      ))}
      <b className="small mt" style={{ display: 'block' }}>Feriados municipais, recessos e outros dias sem aula</b>
      {extras.length === 0 && <div className="xs muted">Nenhum cadastrado.</div>}
      {extras.map((x, i) => (
        <div key={x.data + (x.filialId || '') + i} className="row small" style={{ gap: 6, margin: '4px 0' }}>
          <span className="grow">{fmtDate(x.data)} · {x.nome} <span className="xs muted">· {x.filialId ? nomeFilial(x.filialId) : 'todas as filiais'}</span></span>
          <button type="button" className="btn sm ghost icon" aria-label="Remover" onClick={() => setC({ ...c, diasSemAula: extras.filter((_, j) => j !== i) })}>✕</button>
        </div>
      ))}
      <div className="row mt" style={{ gap: 6, alignItems: 'flex-end' }}>
        <input type="date" value={novo.data} onChange={(e) => setNovo({ ...novo, data: e.target.value })} style={{ maxWidth: 160 }} />
        <input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} placeholder="Ex.: Aniversário de Barueri, recesso" style={{ flex: '1 1 160px' }} />
        <select value={novo.filialId} onChange={(e) => setNovo({ ...novo, filialId: e.target.value })} style={{ maxWidth: 200 }}>
          <option value="">Todas as filiais</option>
          {filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
        </select>
        <button type="button" className="btn sm" onClick={adicionar}>+ Adicionar</button>
      </div>
    </Card>
  );
}
