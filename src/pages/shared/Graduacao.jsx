import { useState } from 'react';
import { useDB, setDB, notify, professorVeAluno, frequencia, filialNome, taxaExameFaixa, ehTaxaDoExame, proximaFaixa } from '../../lib/db';
import { uid, todayISO, addDays, fmtDate, brl } from '../../lib/utils';
import { PageHead, Card, Avatar, Faixa, Tabs, useConfirm, toast, Empty, Search } from '../../components/ui';
import { certificadoDaFaixa, certificadosEmLote } from '../../components/Certificado';

// Resultado do exame de graduação
const RESULTADO = {
  apto: { rotulo: '✅ Apto (aprovado)', curto: 'Aprovado', cor: 'var(--ok, #1a8f4a)', badge: 'ok' },
  reforco: { rotulo: '⚠️ Necessita reforço', curto: 'Necessita reforço', cor: '#b45309', badge: 'warn' },
  nao_apto: { rotulo: '✗ Não apto (reprovado)', curto: 'Não aprovado', cor: 'var(--red)', badge: 'red' },
};
const MESES_NOVA_TENTATIVA = 6;
const maisMeses = (iso, n) => {
  const d = new Date(iso + 'T12:00:00');
  d.setMonth(d.getMonth() + n);
  return d.toISOString().slice(0, 10);
};

export default function Graduacao({ user }) {
  const db = useDB();
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState('taxa');
  const [q, setQ] = useState('');
  const [ask, confirmEl] = useConfirm();
  const [filial, setFilial] = useState(''); // ADM: filtrar por filial
  const [faixaLote, setFaixaLote] = useState(''); // '' = todas as graduações
  const hoje = todayISO();
  const exames = db.eventos.filter((e) => e.tipo === 'exame').sort((a, b) => a.data.localeCompare(b.data));
  const proximoExame = exames.find((e) => e.data >= hoje);
  const ultimoExame = [...exames].reverse().find((e) => e.data <= hoje);
  const [vencimento, setVencimento] = useState(() => (proximoExame ? [addDays(proximoExame.data, -2), hoje].sort()[1] : addDays(hoje, 7)));
  const [dataExame, setDataExame] = useState(() => ultimoExame?.data || hoje); // data do exame cujo resultado está sendo lançado
  const [foraDaImpressao, setForaDaImpressao] = useState(() => new Set()); // aprovados desmarcados da impressão
  const [gerando, setGerando] = useState('');

  if (!isAdmin && !user.filialId) return <Empty icon="🏯">Você ainda não foi vinculado a uma filial.</Empty>;

  const alunos = db.alunos
    .filter((a) => a.status === 'aprovado' && (isAdmin ? !filial || a.filialId === filial : a.filialId === user.filialId && professorVeAluno(db, user, a)))
    .filter((a) => (a.nome + ' ' + (a.matricula || '')).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => a.nome.localeCompare(b.nome));
  const faixaNome = (idx) => db.config.faixas[idx]?.nome || '—';

  // ---------------- Taxa de exame (separada do resultado) ----------------
  const proxima = (a) => db.config.faixas[proximaFaixa(a.faixaIdx)];
  const taxaDe = (a) => db.pagamentos.find((p) => p.pessoaId === a.id && ehTaxaDoExame(db, p, a.faixaIdx));
  const podeLiberar = (a) => !!proxima(a) && !taxaDe(a);
  const liberarTaxas = (lista) => {
    const alvo = lista.filter(podeLiberar);
    if (!alvo.length) return toast('Todos já estão com a taxa liberada.');
    const agora = new Date().toISOString();
    setDB((d) => {
      for (const a of alvo) {
        const de = a.faixaIdx ?? 0;
        const para = proximaFaixa(de);
        const nome = d.config.faixas[para]?.nome || 'graduação';
        const atual = d.config.faixas[de]?.nome || '—';
        // A taxa é a da faixa que o aluno está concluindo (tabela em Configurações)
        const valor = taxaExameFaixa(d, de);
        d.pagamentos.push({
          id: uid('pg'), tipo: 'exame', pessoaId: a.id, filialId: a.filialId, competencia: hoje.slice(0, 7),
          descricao: `Taxa de exame — ${nome} (conclusão da ${atual})`, faixaDe: de, faixaPara: para,
          valor, vencimento, status: 'pendente', criadoEm: agora, lembretes: [], liberadaPor: user.nome,
        });
        notify(d, a.id, 'Taxa de exame liberada 🎖️', `Conclusão da faixa ${atual} → ${nome}: ${brl(valor)}, vencimento ${fmtDate(vencimento)}. Acesse Pagamentos para pagar e confirmar sua inscrição.`);
      }
    });
    toast(alvo.length === 1 ? `Taxa liberada para ${alvo[0].nome.split(' ')[0]}.` : `${alvo.length} taxas de exame liberadas.`);
  };
  // Desfazer a liberação (liberada por engano): só enquanto não foi paga e não tem comprovante enviado
  const podeDesfazerTaxa = (t) => t && t.status === 'pendente' && !t.comprovantes?.length && t.analise !== 'enviado';
  const desfazerTaxa = (a, t) =>
    ask(`Desfazer a liberação da taxa de exame de ${a.nome} (${t.descricao}, ${brl(t.valor)})? A cobrança sai do app do aluno.`, () => {
      setDB((d) => {
        d.pagamentos = d.pagamentos.filter((p) => p.id !== t.id);
        notify(d, a.id, 'Taxa de exame cancelada', `A cobrança "${t.descricao}" (${brl(t.valor)}) foi cancelada pelo professor. Desconsidere-a.`);
      });
      toast('Liberação da taxa desfeita.');
    }, 'Desfazer');
  const liberarUma = (a) =>
    ask(`Liberar a taxa de exame de ${a.nome} (${proxima(a)?.nome}): ${brl(taxaExameFaixa(db, a.faixaIdx))}, vencimento ${fmtDate(vencimento)}?`, () => liberarTaxas([a]), 'Liberar taxa');
  const grupos = Object.values(
    alunos.filter(podeLiberar).reduce((acc, a) => {
      (acc[a.faixaIdx] ||= { idx: a.faixaIdx, alunos: [] }).alunos.push(a);
      return acc;
    }, {})
  ).sort((x, y) => x.idx - y.idx);
  const gruposLote = grupos.filter((g) => faixaLote === '' || String(g.idx) === faixaLote);
  const doLote = gruposLote.flatMap((g) => g.alunos);
  const totalLote = doLote.reduce((s, a) => s + taxaExameFaixa(db, a.faixaIdx), 0);
  const liberarLote = () =>
    ask(
      `Liberar ${doLote.length} taxa(s) de exame, vencimento ${fmtDate(vencimento)}: ` +
        gruposLote.map((g) => `${faixaNome(g.idx)} → ${faixaNome(proximaFaixa(g.idx))}: ${g.alunos.length} × ${brl(taxaExameFaixa(db, g.idx))}`).join('; ') +
        `. Total ${brl(totalLote)}.`,
      () => liberarTaxas(doLote),
      'Liberar taxas'
    );

  // ---------------- Resultado do exame ----------------
  // Resultado lançado para o exame da data escolhida (cada exame tem o seu resultado)
  const resultadoDe = (a) => [...(a.exames || [])].reverse().find((r) => r.data === dataExame) || null;
  const ultimoResultado = (a) => (a.exames || []).at(-1) || null;

  const lancar = (a, resultado) => {
    const de = a.faixaIdx;
    const para = Math.min(db.config.faixas.length - 1, proximaFaixa(de));
    // Da Neutra, quem não é aprovado vai para a Branca Ponta Vermelha (mesmo valor da Neutra)
    const neutraNaoAprovado = resultado === 'nao_apto' && de === 0;
    const taxa = taxaDe(a);
    const aviso = resultado === 'apto' && taxa?.status !== 'pago' ? ' Atenção: a taxa de exame desta graduação ainda não consta como paga.' : '';
    const texto = {
      apto: `${a.nome} foi APROVADO(A) no exame de ${fmtDate(dataExame)}? A faixa avança de ${faixaNome(de)} para ${faixaNome(para)} e o conteúdo da nova faixa é liberado.${de >= 2 ? ` O certificado da faixa concluída (${faixaNome(de)}) fica disponível.` : ''}${aviso}`,
      nao_apto: neutraNaoAprovado
        ? `${a.nome} NÃO foi aprovado(a) no exame de ${fmtDate(dataExame)}? Da Neutra, passa para a ${faixaNome(1)}.`
        : `${a.nome} NÃO foi aprovado(a) no exame de ${fmtDate(dataExame)}? Continua na faixa ${faixaNome(de)}.`,
      reforco: `${a.nome} precisa de reforço (exame de ${fmtDate(dataExame)})? Continua na faixa ${faixaNome(de)}, podendo fazer uma 2ª chamada ou o próximo exame a partir de ${fmtDate(maisMeses(dataExame, MESES_NOVA_TENTATIVA))}.`,
    }[resultado];
    ask(texto, () => {
      const agora = new Date().toISOString();
      setDB((d) => {
        const x = d.alunos.find((y) => y.id === a.id);
        const reg = {
          id: uid('ex'), data: dataExame, resultado, faixaDe: de, por: user.nome, em: agora,
          ...(resultado === 'apto' ? { faixaPara: para } : neutraNaoAprovado ? { faixaPara: 1 } : {}),
          ...(resultado === 'reforco' ? { novaTentativa: maisMeses(dataExame, MESES_NOVA_TENTATIVA) } : {}),
        };
        x.exames = [...(x.exames || []).filter((r) => r.data !== dataExame), reg];
        x.preExame = { status: resultado, por: user.nome, data: agora, exame: dataExame, ...(reg.novaTentativa ? { novaTentativa: reg.novaTentativa } : {}) };
        if (resultado === 'apto') {
          // Aprovado: a faixa avança na hora (o histórico com a data do exame vira o certificado)
          x.faixaIdx = para;
          x.historicoGraduacao = [...(x.historicoGraduacao || []), { data: dataExame, faixaIdx: para, por: user.nome, exame: true }];
          x.inscritoExame = false;
          if (x.propostaGraduacao) x.propostaGraduacao.decidida = true;
          notify(d, a.id, 'Parabéns! Aprovado(a) no exame 🎖️', `Você agora é ${d.config.faixas[para].nome}. O conteúdo técnico da nova faixa foi liberado.`);
        } else if (neutraNaoAprovado) {
          x.faixaIdx = 1;
          x.historicoGraduacao = [...(x.historicoGraduacao || []), { data: dataExame, faixaIdx: 1, por: user.nome, exame: true, resultado: 'nao_apto' }];
          notify(d, a.id, 'Resultado do exame de graduação', `Você passa para a faixa ${d.config.faixas[1].nome}. Continue treinando para o próximo exame!`);
        } else if (resultado === 'nao_apto') {
          notify(d, a.id, 'Resultado do exame de graduação', `Desta vez você não foi aprovado(a) e continua na faixa ${d.config.faixas[de].nome}. Converse com seu professor sobre os próximos passos.`);
        } else {
          notify(d, a.id, 'Resultado do exame: necessita reforço 💪', `Você continua na faixa ${d.config.faixas[de].nome}. Pode fazer uma 2ª chamada ou o próximo exame a partir de ${fmtDate(reg.novaTentativa)}. Seu professor vai indicar os pontos de reforço.`);
        }
      });
      toast(resultado === 'apto' ? `${a.nome.split(' ')[0]} aprovado(a): agora ${faixaNome(para)}.` : `Resultado lançado: ${RESULTADO[resultado].curto}.`);
    }, RESULTADO[resultado].curto);
  };

  // Desfazer o resultado do exame (se foi aprovado, a faixa volta para a anterior)
  // Se a faixa foi corrigida na ficha depois do exame, a faixa atual fica como está: sai só o resultado
  // (e a graduação registrada por esta aprovação, para não sobrar certificado dela).
  const desfazer = (a, r) => {
    const aprovado = Number.isInteger(r.faixaPara); // o resultado mudou a faixa (aprovado, ou Neutra → Branca Ponta Vermelha)
    const voltaFaixa = aprovado && a.faixaIdx === r.faixaPara;
    const mudouDepois = aprovado && !voltaFaixa;
    ask(
      `Desfazer o resultado (${RESULTADO[r.resultado].curto}) de ${a.nome}?` +
        (voltaFaixa ? ` A faixa volta para ${faixaNome(r.faixaDe)}.` : '') +
        (mudouDepois ? ` A faixa foi alterada na ficha depois deste exame e continua ${faixaNome(a.faixaIdx)}.` : ''),
      () => {
      setDB((d) => {
        const x = d.alunos.find((y) => y.id === a.id);
        x.exames = (x.exames || []).filter((y) => y.id !== r.id);
        if (aprovado) {
          if (voltaFaixa) x.faixaIdx = r.faixaDe;
          const hist = [...(x.historicoGraduacao || [])];
          const i = hist.map((h) => h.exame && h.data === r.data && h.faixaIdx === r.faixaPara).lastIndexOf(true);
          if (i >= 0) hist.splice(i, 1);
          x.historicoGraduacao = hist;
        }
        const ant = (x.exames || []).at(-1);
        x.preExame = ant ? { status: ant.resultado, por: ant.por, data: ant.em, exame: ant.data, ...(ant.novaTentativa ? { novaTentativa: ant.novaTentativa } : {}) } : null;
      });
      toast('Resultado desfeito.');
    }, 'Desfazer');
  };

  const aprovarProposta = (a) => {
    setTab('resultado');
    toast(`Lance o resultado de ${a.nome.split(' ')[0]} em “Resultado do exame”.`);
  };
  // Certificados dos aprovados neste exame: o certificado é da faixa que o aluno CONCLUIU (a de saída),
  // com a data do exame. Neutra e Branca Ponta Vermelha são faixas de ingresso (sem certificado).
  const PRIMEIRA_COM_CERTIFICADO = 2;
  const aprovados = alunos.map((a) => ({ a, r: resultadoDe(a) })).filter((x) => x.r?.resultado === 'apto');
  const comCertificado = aprovados.filter((x) => x.r.faixaDe >= PRIMEIRA_COM_CERTIFICADO);
  const paraImprimir = comCertificado.filter((x) => !foraDaImpressao.has(x.a.id));
  const imprimirCertificados = async (formato) => {
    if (!paraImprimir.length) return toast('Nenhum aprovado selecionado.');
    setGerando('Preparando…');
    try {
      await certificadosEmLote(paraImprimir.map((x) => certificadoDaFaixa(db, x.a, x.r.faixaDe, { data: x.r.data, por: x.r.por, chave: x.r.faixaPara })), formato, (i, n) => setGerando(`Gerando ${i} de ${n}…`));
    } catch (e) {
      toast('Falha ao gerar: ' + e.message);
    } finally {
      setGerando('');
    }
  };
  const propostas = alunos.filter((a) => a.propostaGraduacao && !a.propostaGraduacao.decidida);
  const comResultado = alunos.filter((a) => resultadoDe(a));

  return (
    <>
      <PageHead title="Graduação & Exame" sub="Taxa de exame e resultado do exame de graduação">
        <Search value={q} onChange={setQ} placeholder="Buscar aluno" />
        {isAdmin && (
          <select value={filial} onChange={(e) => (setFilial(e.target.value), setFaixaLote(''))} style={{ maxWidth: 220 }}>
            <option value="">Todas as filiais</option>
            {db.filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        )}
      </PageHead>
      <Tabs
        tabs={[['taxa', '💳 Taxa de exame'], ['resultado', `🎖️ Resultado do exame${comResultado.length ? ` (${comResultado.length})` : ''}`], ['propostas', `📨 Propostas (${propostas.length})`]]}
        value={tab}
        onChange={setTab}
      />

      {/* ---------------- Taxa de exame ---------------- */}
      {tab === 'taxa' && (
        <>
          <Card title="💳 Liberar taxa de exame em lote" className="mb">
            <p className="small muted" style={{ marginTop: 0 }}>
              Libera a cobrança no app do aluno (Pagamentos) com o valor da tabela de cada graduação. Quem já tem a taxa da próxima faixa liberada fica de fora.
            </p>
            <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
              <label className="small" style={{ display: 'grid', gap: 4 }}>
                Graduação
                <select value={faixaLote} onChange={(e) => setFaixaLote(e.target.value)} style={{ minWidth: 260 }}>
                  <option value="">Todas as graduações ({grupos.reduce((s, g) => s + g.alunos.length, 0)} alunos)</option>
                  {grupos.map((g) => (
                    <option key={g.idx} value={String(g.idx)}>
                      {faixaNome(g.idx)} → {faixaNome(proximaFaixa(g.idx))} · {g.alunos.length} × {brl(taxaExameFaixa(db, g.idx))}
                    </option>
                  ))}
                </select>
              </label>
              <label className="small" style={{ display: 'grid', gap: 4 }}>
                Vencimento
                <input type="date" value={vencimento} min={hoje} onChange={(e) => setVencimento(e.target.value)} />
              </label>
              <button className="btn" disabled={!doLote.length || !vencimento} onClick={liberarLote}>
                Liberar para {doLote.length} aluno{doLote.length === 1 ? '' : 's'} · {brl(totalLote)}
              </button>
            </div>
            {proximoExame && <div className="xs muted mt">📅 Próximo exame: {proximoExame.titulo} — {fmtDate(proximoExame.data)}</div>}
            {!grupos.length && alunos.length > 0 && <div className="xs muted mt">Todos os alunos da lista já estão com a taxa liberada.</div>}
          </Card>
          <Card>
            {alunos.length === 0 && <Empty>Nenhum aluno ativo.</Empty>}
            {alunos.map((a) => {
              const taxa = taxaDe(a);
              return (
                <div key={a.id} className="list-item" style={{ flexWrap: 'wrap' }}>
                  <Avatar src={a.foto} name={a.nome} />
                  <div className="grow" style={{ minWidth: 180 }}>
                    <div style={{ fontWeight: 600 }}>{a.nome}</div>
                    <div className="row xs muted" style={{ gap: 6 }}>
                      <Faixa idx={a.faixaIdx} /> → <Faixa idx={proximaFaixa(a.faixaIdx)} />
                      {isAdmin && <span>· {filialNome(db, a.filialId)}</span>}
                    </div>
                  </div>
                  {taxa ? (
                    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                      <span className={`badge ${taxa.status === 'pago' ? 'ok' : 'warn'}`}>{taxa.status === 'pago' ? `✓ Taxa paga · ${brl(taxa.valor)}` : `Taxa liberada · ${brl(taxa.valor)} · vence ${fmtDate(taxa.vencimento)}`}</span>
                      {podeDesfazerTaxa(taxa) ? (
                        <button type="button" className="btn sm ghost" title="Cancela esta cobrança (liberada por engano)" onClick={() => desfazerTaxa(a, taxa)}>↺ Desfazer</button>
                      ) : taxa.status === 'pendente' ? (
                        <span className="xs muted" title="Já tem comprovante enviado: confira no Financeiro">comprovante enviado</span>
                      ) : null}
                    </div>
                  ) : proxima(a) ? (
                    <button className="btn sm dark" title={`Taxa para ${proxima(a)?.nome}`} onClick={() => liberarUma(a)}>💳 Liberar taxa · {brl(taxaExameFaixa(db, a.faixaIdx))}</button>
                  ) : (
                    <span className="badge">Última graduação</span>
                  )}
                </div>
              );
            })}
          </Card>
        </>
      )}

      {/* ---------------- Resultado do exame ---------------- */}
      {tab === 'resultado' && (
        <>
          <Card className="mb">
            <div className="row" style={{ gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label className="small" style={{ display: 'grid', gap: 4 }}>
                Data do exame
                <input type="date" value={dataExame} max={hoje} onChange={(e) => setDataExame(e.target.value)} />
              </label>
              {exames.length > 0 && (
                <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                  {exames.filter((e) => e.data <= hoje).slice(-3).map((e) => (
                    <button key={e.id} type="button" className={`btn sm ${dataExame === e.data ? 'dark' : 'ghost'}`} onClick={() => setDataExame(e.data)}>{e.titulo} · {fmtDate(e.data)}</button>
                  ))}
                </div>
              )}
            </div>
            <ul className="small muted" style={{ margin: '10px 0 0', paddingLeft: 18, lineHeight: 1.5 }}>
              <li><b style={{ color: RESULTADO.apto.cor }}>Apto</b>: passou no exame — a faixa avança automaticamente (o certificado sai com a data do exame).</li>
              <li><b style={{ color: RESULTADO.nao_apto.cor }}>Não apto</b>: reprovou — continua na mesma graduação.</li>
              <li><b style={{ color: RESULTADO.reforco.cor }}>Necessita reforço</b>: continua na mesma graduação; pode fazer uma 2ª chamada ou o próximo exame depois de {MESES_NOVA_TENTATIVA} meses.</li>
            </ul>
          </Card>
          <Card title={`📜 Certificados dos aprovados — exame de ${fmtDate(dataExame)}`} className="mb">
            <p className="small muted" style={{ marginTop: 0 }}>Cada certificado sai com a <b>faixa que o aluno concluiu</b> (a de saída — ex.: Cinza → Cinza Ponta Amarela imprime a conclusão da Cinza) e a data do exame. Desmarque na lista quem não deve ser impresso.</p>
            {aprovados.length === 0 ? (
              <div className="small muted">Nenhum aprovado lançado para esta data.</div>
            ) : (
              <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                {gerando ? (
                  <span className="small muted">⏳ {gerando}</span>
                ) : (
                  <>
                    <button className="btn" disabled={!paraImprimir.length} onClick={() => imprimirCertificados('print')}>🖨 Imprimir certificados ({paraImprimir.length})</button>
                    <button className="btn ghost" disabled={!paraImprimir.length} onClick={() => imprimirCertificados('pdf')}>⬇ PDF</button>
                  </>
                )}
                {aprovados.length > comCertificado.length && <span className="xs muted">{aprovados.length - comCertificado.length} aprovado(s) saindo de faixa de ingresso (Neutra / Branca Ponta Vermelha) não têm certificado.</span>}
              </div>
            )}
          </Card>
          <Card>
            {alunos.length === 0 && <Empty>Nenhum aluno ativo.</Empty>}
            {alunos.map((a) => {
              const r = resultadoDe(a);
              const ult = !r && ultimoResultado(a);
              const taxa = taxaDe(a);
              const fr = frequencia(db, a);
              const de = r?.faixaDe ?? a.faixaIdx;
              return (
                <div key={a.id} className="list-item" style={{ flexWrap: 'wrap' }}>
                  <Avatar src={a.foto} name={a.nome} />
                  <div className="grow" style={{ minWidth: 180 }}>
                    <div style={{ fontWeight: 600 }}>{a.nome}</div>
                    <div className="row xs muted" style={{ gap: 6 }}>
                      <Faixa idx={de} /> → <Faixa idx={r?.faixaPara ?? proximaFaixa(de)} />
                      {isAdmin && <span>· {filialNome(db, a.filialId)}</span>}
                    </div>
                    {r?.resultado === 'apto' && a.faixaIdx !== r.faixaPara && (
                      <div className="xs" style={{ color: '#b45309', marginTop: 2 }}>⚠️ Faixa alterada na ficha depois deste exame — agora {faixaNome(a.faixaIdx)}. Use “Desfazer” para tirar este resultado.</div>
                    )}
                    {!r && (
                      <div className="xs" style={{ marginTop: 2 }}>
                        {taxa?.status === 'pago' ? <span style={{ color: 'var(--ok)' }}>✓ Taxa paga</span> : taxa ? <span style={{ color: '#b45309' }}>Taxa liberada, não paga</span> : <span className="muted">Taxa não liberada</span>}
                        {!fr.ok && <span style={{ color: 'var(--red)' }}> · frequência {fr.pct}%</span>}
                        {ult && <span className="muted"> · último exame {fmtDate(ult.data)}: {RESULTADO[ult.resultado]?.curto}{ult.novaTentativa ? ` (nova tentativa a partir de ${fmtDate(ult.novaTentativa)})` : ''}</span>}
                      </div>
                    )}
                  </div>
                  {r ? (
                    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                      {r.resultado === 'apto' && r.faixaDe >= PRIMEIRA_COM_CERTIFICADO && (
                        <label className="check xs" title="Incluir na impressão de certificados">
                          <input type="checkbox" checked={!foraDaImpressao.has(a.id)} onChange={() => setForaDaImpressao((s) => { const n = new Set(s); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n; })} /> 📜 imprimir ({faixaNome(r.faixaDe)})
                        </label>
                      )}
                      <span className={`badge ${RESULTADO[r.resultado].badge}`}>
                        {RESULTADO[r.resultado].curto}
                        {Number.isInteger(r.faixaPara) ? ` → ${faixaNome(r.faixaPara)}` : ''}
                        {r.novaTentativa ? ` · nova tentativa a partir de ${fmtDate(r.novaTentativa)}` : ''}
                      </span>
                      <span className="xs muted">por {r.por}</span>
                      <button type="button" className="btn sm ghost" onClick={() => desfazer(a, r)}>↺ Desfazer</button>
                    </div>
                  ) : proxima(a) ? (
                    <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                      {['apto', 'reforco', 'nao_apto'].map((st) => (
                        <button key={st} type="button" className="btn sm" style={{ background: 'transparent', borderColor: 'var(--line, #ddd)', color: RESULTADO[st].cor }} onClick={() => lancar(a, st)}>
                          {RESULTADO[st].rotulo}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="badge">Última graduação</span>
                  )}
                </div>
              );
            })}
          </Card>
        </>
      )}

      {tab === 'propostas' && (
        <Card>
          {propostas.length === 0 && <Empty icon="📨">Nenhuma proposta em aberto.</Empty>}
          {propostas.map((a) => (
            <div key={a.id} className="list-item" style={{ flexWrap: 'wrap' }}>
              <div className="grow">
                <div style={{ fontWeight: 600 }}>{a.nome}</div>
                <div className="xs muted">Proposta de {a.propostaGraduacao.por} em {fmtDate(a.propostaGraduacao.data)}</div>
              </div>
              {isAdmin && (
                <>
                  <button className="btn sm ghost" onClick={() => setDB((d) => (d.alunos.find((y) => y.id === a.id).propostaGraduacao.decidida = true))}>Arquivar</button>
                  <button className="btn sm" onClick={() => aprovarProposta(a)}>Lançar resultado</button>
                </>
              )}
            </div>
          ))}
        </Card>
      )}
      {confirmEl}
    </>
  );
}
