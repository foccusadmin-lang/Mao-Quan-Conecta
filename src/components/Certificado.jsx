// Certificado de graduação — modelo oficial da Associação (public/certificado/modelo.jpg, 2000x1411),
// com nome, documento, graduação, data e assinaturas preenchidos pelo sistema.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toPng, toJpeg } from 'html-to-image';
import { createRoot } from 'react-dom/client';
import { jsPDF } from 'jspdf';
import { imprimirImagens } from '../lib/imprimir';
import { maskCPF, maskRG } from '../lib/utils';
import { generoDoAluno } from '../lib/db';
import { toast } from './ui';

const W = 2000;
const H = 1411;
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const dataExtenso = (iso) => {
  const d = new Date((iso || '').slice(0, 10) + 'T12:00:00');
  return isNaN(d) ? '' : `${d.getDate()} de ${MESES[d.getMonth()]} de ${d.getFullYear()}`;
};
const cidadeDe = (filial) => ((filial?.cidade || '').split(/\s[-–—]\s|\s-|-\s|,/)[0] || 'Barueri').trim();

const PRIMEIRA_CONCLUIDA = 2; // faixa Branca: a 1ª que dá certificado (Neutra e Branca Ponta Vermelha são de ingresso)

/** Faixa que o aluno concluiu ao chegar na faixa `chegou` (pelo resultado do exame; da Neutra vai direto à Branca) */
function faixaConcluida(aluno, chegou) {
  const ex = [...(aluno.exames || [])].reverse().find((r) => r.resultado === 'apto' && r.faixaPara === chegou);
  if (ex && Number.isInteger(ex.faixaDe)) return ex.faixaDe;
  return chegou === 2 ? 0 : chegou - 1;
}

/**
 * Lista de certificados do aluno: um por FAIXA CONCLUÍDA. Cada graduação conquistada (histórico + faixa atual)
 * gera o certificado da faixa que o aluno deixou — ex.: passou de Cinza para Cinza Ponta Amarela → certificado da Cinza,
 * com a data dessa graduação. A faixa atual ainda não foi concluída, então não tem certificado.
 */
export function certificadosDoAluno(db, aluno) {
  if (!aluno) return [];
  const hist = (aluno.historicoGraduacao || []).filter((h) => !h.modalidade && Number.isInteger(h.faixaIdx));
  // Graduações conquistadas (só as que subiram de faixa e não passam da faixa atual)
  const chegadas = new Set(hist.filter((h) => !(Number.isInteger(h.de) && h.de >= h.faixaIdx)).map((h) => h.faixaIdx).filter((i) => i <= aluno.faixaIdx));
  chegadas.add(aluno.faixaIdx);
  const porConcluida = new Map();
  for (const chegou of [...chegadas].sort((a, b) => a - b)) {
    const concluida = faixaConcluida(aluno, chegou);
    if (concluida >= PRIMEIRA_CONCLUIDA && concluida < aluno.faixaIdx) porConcluida.set(concluida, chegou);
  }
  const lista = [...porConcluida.entries()].map(([concluida, chegou]) => certificadoDaFaixa(db, aluno, concluida, { chave: chegou }));
  // Certificados de graduações anteriores registradas à mão (aluno que entrou já graduado): faixa e data informadas
  for (const r of aluno.certificadosAnteriores || []) {
    if (r.faixaIdx < PRIMEIRA_CONCLUIDA || r.faixaIdx >= aluno.faixaIdx || porConcluida.has(r.faixaIdx)) continue;
    lista.push({ ...certificadoDaFaixa(db, aluno, r.faixaIdx, { chave: `ant-${r.faixaIdx}`, data: aluno.certificados?.[`ant-${r.faixaIdx}`]?.data || r.data }), anterior: r });
  }
  return lista.sort((a, b) => a.faixaIdx - b.faixaIdx);
}

/** Graduações anteriores à faixa atual (a partir da Branca) que ainda não têm certificado */
export function graduacoesSemCertificado(db, aluno) {
  const tem = new Set(certificadosDoAluno(db, aluno).map((c) => c.faixaIdx));
  const out = [];
  for (let i = PRIMEIRA_CONCLUIDA; i < (aluno?.faixaIdx ?? 0); i++) if (!tem.has(i)) out.push(i);
  return out;
}

/**
 * Certificado da faixa CONCLUÍDA `idx`. `extra.chave` é a faixa conquistada nessa graduação (padrão: a seguinte),
 * usada para achar a data no histórico e os ajustes salvos; `extra.data` / `extra.por` fixam data e quem assina
 * (ex.: data do exame e o professor que lançou o resultado).
 */
export function certificadoDaFaixa(db, aluno, idx, extra = {}) {
  const faixas = db.config.faixas || [];
  const filial = db.filiais.find((f) => f.id === aluno.filialId);
  const hist = (aluno.historicoGraduacao || []).filter((h) => !h.modalidade && Number.isInteger(h.faixaIdx));
  const profDaFilial = db.professores.find((p) => p.id === filial?.professorId);
  const chave = extra.chave ?? (idx === 0 ? 2 : idx + 1);
  const h = [...hist].reverse().find((x) => x.faixaIdx === chave);
  const f = faixas[idx] || {};
  const aj = aluno.certificados?.[chave] || {}; // ajustes feitos pelo professor/Central (guardados pela graduação conquistada)
  const porNome = extra.por || h?.por;
  const aprovador = porNome && db.professores.find((p) => p.nome?.trim().toLowerCase() === porNome.trim().toLowerCase());
  const escolhido = aj.professorId && db.professores.find((p) => p.id === aj.professorId);
  const prof = escolhido || aprovador || profDaFilial;
  return {
    id: `${aluno.id}-${idx}`,
    faixaIdx: idx,
    chave, // graduação conquistada (onde ficam os ajustes deste certificado)
    ordem: idx - 1,
    faixa: f.nome || '—',
    fase: f.nivel || '',
    data: extra.data || aj.data || h?.data || aluno.aprovadoEm || aluno.criadoEm || new Date().toISOString(),
    cidade: aj.cidade || cidadeDe(filial),
    ajustado: !!(aj.data || aj.cidade || aj.professorId),
    professorId: prof?.id || null,
    aluno: aluno.nome,
    genero: generoDoAluno(aluno), // 'f' → a aluna / Portadora; 'm' → o aluno / Portador; '' → o(a)
    documento: aluno.cpf ? { tipo: 'CPF', numero: maskCPF(aluno.cpf) } : aluno.rg ? { tipo: 'RG', numero: maskRG(aluno.rg) } : null,
    professor: prof ? { nome: prof.nome?.trim(), titulo: prof.titulo || 'Laoshi' } : porNome ? { nome: porNome, titulo: '' } : null,
    atual: chave === aluno.faixaIdx, // o certificado mais recente (da faixa que o aluno acabou de concluir)
  };
}

const P = (v) => `${(v / W) * 100}cqw`; // medida do modelo (px em 2000) → proporcional à largura
const texto = { position: 'absolute', left: 0, right: 0, textAlign: 'center', fontFamily: "'Delius', 'Comic Sans MS', cursive", color: '#1d1b1b', whiteSpace: 'nowrap' };
const brilho = { textShadow: '0 0 6px #fff, 0 0 10px #fff, 0 0 14px #fff' };

/**
 * Nome do aluno embaixo da linha de assinatura: sempre inteiro (nunca "…").
 * Usa o espaço livre entre o Presidente e a linha do professor; diminui a letra até caber e,
 * se mesmo assim não couber (nomes muito longos), quebra em duas linhas.
 */
function NomeAssinatura({ nome }) {
  const ref = useRef(null);
  const [ajuste, setAjuste] = useState({ nome, fonte: 43, duas: false });
  const [fontes, setFontes] = useState(0); // remede quando a fonte do certificado terminar de carregar
  const atual = ajuste.nome === nome ? ajuste : { nome, fonte: 43, duas: false };
  useEffect(() => {
    document.fonts?.ready.then(() => setFontes((n) => n + 1));
  }, []);
  useEffect(() => setAjuste({ nome, fonte: 43, duas: false }), [fontes]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || ajuste.nome !== nome) return setAjuste({ nome, fonte: 43, duas: false });
    if (el.scrollWidth <= el.clientWidth + 1) return;
    if (!ajuste.duas && ajuste.fonte > 32) setAjuste({ nome, fonte: Math.max(32, Math.floor(ajuste.fonte * 0.93)), duas: false });
    else if (!ajuste.duas) setAjuste({ nome, fonte: 31, duas: true });
    else if (ajuste.fonte > 22) setAjuste({ nome, fonte: ajuste.fonte - 2, duas: true });
  });
  return (
    <div
      ref={ref}
      style={{
        ...texto, left: P(650), right: P(800), top: P(atual.duas ? 1256 : 1262), fontSize: P(atual.fonte),
        ...(atual.duas ? { whiteSpace: 'normal', lineHeight: 1.05, textWrap: 'balance' } : {}),
      }}
    >
      {nome}
    </div>
  );
}

/** Certificado renderizado sobre o modelo (escala com a largura do contêiner) */
export function CertificadoVisual({ c, innerRef }) {
  return (
    <div ref={innerRef} style={{ position: 'relative', width: '100%', aspectRatio: `${W} / ${H}`, containerType: 'inline-size', background: '#fff', overflow: 'hidden' }}>
      <img src="./certificado/modelo.jpg" alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} crossOrigin="anonymous" />
      <div style={{ ...texto, ...brilho, top: P(676), fontSize: P(45) }}>
        Certifico que {c.genero === 'f' ? 'a aluna' : c.genero === 'm' ? 'o aluno' : 'o(a) aluno(a)'} <b>{c.aluno}</b>,
      </div>
      <div style={{ ...texto, ...brilho, top: P(753), fontSize: P(45) }}>
        {c.documento ? <>{c.genero === 'f' ? 'Portadora' : c.genero === 'm' ? 'Portador' : 'Portador(a)'} do {c.documento.tipo} nº <b>{c.documento.numero}</b>, </> : null}concluiu com êxito a <b>{c.ordem}ª</b> graduação
      </div>
      <div style={{ ...texto, ...brilho, top: P(830), fontSize: P(45) }}>
        na fase {c.fase} da faixa <b>{c.faixa}</b> na Avaliação Técnica, Física,
      </div>
      <div style={{ ...texto, ...brilho, top: P(906), fontSize: P(45) }}>Psicológica e Conhecimentos Especiais do Curso de Kung Fu Wushu Mao Quan.</div>
      <div style={{ ...texto, left: P(1100), right: P(280), top: P(1028), fontSize: P(44), textAlign: 'right' }}>
        {c.cidade}, {dataExtenso(c.data)}
      </div>
      <NomeAssinatura nome={c.aluno} />
      {c.professor && (
        <div style={{ ...texto, ...brilho, left: P(1225), right: P(170), top: P(1198), fontSize: P(43), lineHeight: 1.1 }}>
          {c.professor.nome}
          {c.professor.titulo && <div>{c.professor.titulo}</div>}
        </div>
      )}
    </div>
  );
}

async function gerarImagem(node, jpg) {
  const escala = W / node.getBoundingClientRect().width; // exporta em 2000px de largura
  const opts = { pixelRatio: escala, cacheBust: true, backgroundColor: '#ffffff' };
  return jpg ? toJpeg(node, { ...opts, quality: 0.93 }) : toPng(node, opts);
}

/**
 * Vários certificados de uma vez: cada um é montado fora da tela, vira imagem e entra numa
 * única impressão ou num PDF (uma página A4 deitada por certificado).
 */
export async function certificadosEmLote(lista, formato, aoProgresso) {
  const caixa = document.createElement('div');
  caixa.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;background:#fff';
  document.body.appendChild(caixa);
  const root = createRoot(caixa);
  const imagens = [];
  try {
    await document.fonts?.ready;
    for (const [i, c] of lista.entries()) {
      aoProgresso?.(i + 1, lista.length);
      let no = null;
      root.render(<CertificadoVisual c={c} innerRef={(n) => (no = n)} />);
      await new Promise((ok) => setTimeout(ok, 120)); // tempo para o nome se ajustar à linha de assinatura
      await Promise.all([...caixa.querySelectorAll('img')].map((im) => (im.complete ? 0 : new Promise((r) => ((im.onload = r), (im.onerror = r))))));
      imagens.push(await gerarImagem(no, true));
    }
  } finally {
    root.unmount();
    caixa.remove();
  }
  const arquivo = lista.length === 1 ? `certificado-${lista[0].aluno}-${lista[0].faixa}`.replace(/[^\w-]+/g, '_') : `certificados-${lista.length}`;
  if (formato === 'pdf') {
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    imagens.forEach((img, i) => {
      if (i) pdf.addPage('a4', 'landscape');
      pdf.addImage(img, 'JPEG', 0, 0, 297, 210);
    });
    pdf.save(`${arquivo}.pdf`);
  } else {
    await imprimirImagens(imagens, { orientacao: 'landscape', titulo: arquivo });
  }
}

/** Certificado + botões de download (PDF A4, JPG, PNG) e impressão */
export function CertificadoComAcoes({ c, liberado = true, motivo }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const nome = `certificado-${c.aluno}-${c.faixa}`.replace(/[^\w-]+/g, '_');
  const exportar = async (formato) => {
    if (!liberado) return toast(motivo || 'Download bloqueado.');
    setBusy(true);
    try {
      if (formato === 'pdf') {
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
        pdf.addImage(await gerarImagem(ref.current, true), 'JPEG', 0, 0, 297, 210);
        pdf.save(`${nome}.pdf`);
      } else if (formato === 'print') {
        await imprimirImagens([await gerarImagem(ref.current, true)], { orientacao: 'landscape', titulo: nome });
      } else {
        const a = document.createElement('a');
        a.href = await gerarImagem(ref.current, formato === 'jpg');
        a.download = `${nome}.${formato}`;
        a.click();
      }
    } catch (e) {
      toast('Falha ao exportar: ' + e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col">
      <div style={{ boxShadow: '0 6px 24px rgba(0,0,0,.12)', borderRadius: 6, overflow: 'hidden' }}>
        <CertificadoVisual c={c} innerRef={ref} />
      </div>
      <div className="row" style={{ justifyContent: 'center' }}>
        {['pdf', 'jpg', 'png'].map((f) => (
          <button key={f} className="btn sm dark" disabled={busy} onClick={() => exportar(f)}>⬇ {f.toUpperCase()}</button>
        ))}
        <button className="btn sm ghost" disabled={busy} onClick={() => exportar('print')}>🖨 Imprimir</button>
      </div>
    </div>
  );
}
