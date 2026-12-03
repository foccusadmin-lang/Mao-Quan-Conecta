import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useDB, setDB, setSession, notificacoesDe, temRecurso, setFilialAtiva } from '../lib/db';
import { fmtDateTime } from '../lib/utils';
import { Avatar, Modal, Empty } from './ui';
import { WhatsFab } from './shared';
import { BuscaAluno } from './BuscaAluno';

export const NAVS = {
  admin: [
    ['', '📊', 'Dashboard'],
    ['filiais', '🏯', 'Academias Filiadas'],
    ['professores', '👨‍🏫', 'Professores'],
    ['alunos', '🥋', 'Alunos & Prontuários'],
    ['chamada', '✅', 'Chamada'],
    ['monitoramento', '📈', 'Monitoramento de Performance'],
    ['graduacao', '🎖️', 'Graduação & Exame'],
    ['financeiro', '💳', 'Financeiro'],
    ['carteirinhas', '🪪', 'Carteirinhas'],
    ['certificados', '🎓', 'Certificados'],
    ['documentos', '📁', 'Documentos de Atletas'],
    ['declaracoes', '📄', 'Declarações'],
    ['resultados', '🏅', 'Resultados dos Atletas'],
    ['eventos', '📅', 'Eventos & Reuniões'],
    ['comunicados', '📢', 'Comunicados'],
    ['materiais', '🎬', 'Material Didático'],
    ['diretoria', '🏛️', 'Diretoria'],
    ['institucional', '📜', 'Institucional'],
    ['termos', '✍️', 'Termos & Fidelidade'],
    ['config', '⚙️', 'Configurações'],
    ['tutoriais', '📘', 'Tutoriais'],
  ],
  professor: [
    ['', '📊', 'Minha Unidade'],
    ['alunos', '🥋', 'Alunos da Filial'],
    ['presenca', '✅', 'Presença & Chamada'],
    ['monitoramento', '📈', 'Monitoramento do Atleta'],
    ['graduacao', '🎖️', 'Graduação & Exame'],
    ['financeiro', '💳', 'Mensalidades'],
    ['materiais', '🎬', 'Material Didático'],
    ['estudo', '📚', 'Estudo Próprio'],
    ['sede', '📢', 'Comunicação da Sede'],
    ['eventos', '📅', 'Eventos'],
    ['onde-treinar', '📍', 'Onde Treinar'],
    ['carteira', '🪪', 'Minha Carteirinha'],
    ['certificados', '🎓', 'Certificados'],
    ['documentos', '📁', 'Documentos de Atletas'],
    ['declaracoes', '📄', 'Declarações'],
    ['resultados', '🏅', 'Resultados dos Atletas'],
    ['filiacao', '🏅', 'Filiação'],
    ['plano', '📋', 'Meu Plano'],
    ['atleta', '🏆', 'Atleta'],
    ['meu-monitoramento', '📝', 'Meu Monitoramento'],
    ['dados', '📝', 'Meus Dados'],
    ['tutoriais', '📘', 'Tutoriais'],
  ],
  aluno: [
    ['', '🏠', 'Início'],
    ['carteira', '🪪', 'Carteira Digital'],
    ['certificados', '🎓', 'Meus Certificados'],
    ['conteudo', '🎬', 'Meu Conteúdo'],
    ['presenca', '✅', 'Presença'],
    ['eventos', '📅', 'Eventos'],
    ['onde-treinar', '📍', 'Onde Treinar'],
    ['atleta', '🏆', 'Atleta'],
    ['monitoramento', '📈', 'Monitoramento de Performance'],
    ['institucional', '📜', 'Institucional'],
    ['diretoria', '🏛️', 'Diretoria'],
    ['plano', '📋', 'Meu Plano'],
    ['pagamentos', '💳', 'Pagamentos'],
    ['perfil', '📝', 'Meus Dados'],
    ['tutoriais', '📘', 'Tutoriais'],
  ],
};

const LOJA_URL = 'https://www.maochuenloja.com.br/';

const ROLE_LABEL = { admin: 'Central Mao · Administrador', professor: 'Painel do Laoshi', aluno: 'Área do Aluno' };

export default function Layout({ user }) {
  const db = useDB();
  const [open, setOpen] = useState(false);
  const [bell, setBell] = useState(false);
  const loc = useLocation();
  const base = '/' + user.role;
  // Professor também pode ser atleta: vale a ficha de praticante (mesmo e-mail)
  const praticante = user.role === 'professor' ? db.alunos.find((a) => (a.email || '').toLowerCase() === (user.email || '').toLowerCase()) : user;
  // Monitoramento: o formulário só aparece para atletas (aluno ou professor que também é atleta)
  const soAtleta = (p) => (user.role === 'aluno' && (p === 'atleta' || p === 'monitoramento')) || (user.role === 'professor' && p === 'meu-monitoramento');
  const nav = NAVS[user.role].filter(([p]) => !(soAtleta(p) && !praticante?.atleta?.ativo) && (user.role !== 'professor' || !p || temRecurso(user, p)));
  const EXTRAS = { carreira: 'Construir Carreira' };
  const extra = EXTRAS[loc.pathname.split('/')[2]];
  const current = nav.find(([p]) => loc.pathname === (p ? `${base}/${p}` : base)) || (extra ? ['', '', extra] : nav[0]);
  const notes = notificacoesDe(db, user);
  const unread = notes.filter((n) => !n.lida.includes(user.id)).length;

  useEffect(() => setOpen(false), [loc.pathname]);

  const openBell = () => {
    setBell(true);
    if (unread)
      setDB((d) => {
        const ids = new Set(notes.map((n) => n.id));
        d.notificacoes.forEach((n) => ids.has(n.id) && !n.lida.includes(user.id) && n.lida.push(user.id));
      });
  };

  return (
    <div className="shell">
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand">
          <img src="./logo.webp" alt="Mao Quan Conecta" />
          <div>
            <div className="t1">MAO QUAN</div>
            <div className="t2">CONECTA</div>
          </div>
        </div>
        <div className="role">{ROLE_LABEL[user.role]}</div>
        <nav className="nav">
          {nav.map(([p, ico, label]) => (
            <NavLink key={p} to={p ? `${base}/${p}` : base} end>
              <span className="ico">{ico}</span>
              {label}
            </NavLink>
          ))}
          {/* Loja oficial (site externo): em todos os painéis, abre em nova aba */}
          <a href={LOJA_URL} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
            <span className="ico">🛒</span>
            Loja MAO QUAN <span className="xs" style={{ opacity: 0.6, marginLeft: 'auto' }}>↗</span>
          </a>
        </nav>
        <div className="foot row">
          <Avatar src={user.foto} name={user.nome} />
          <div className="grow">
            <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.nome}</div>
            <button className="btn link sm" style={{ padding: 0, color: '#bbb' }} onClick={() => setSession(null)}>Sair ↩</button>
          </div>
        </div>
      </aside>
      <div className={`scrim ${open ? 'open' : ''}`} onClick={() => setOpen(false)} />
      <div className="main">
        <header className="topbar">
          <button className="btn icon ghost burger" onClick={() => setOpen(true)} aria-label="Menu">☰</button>
          <h1>{current[2]}</h1>
          {(user.role === 'admin' || user.role === 'professor') && <BuscaAluno user={user} />}
          {user.role === 'professor' && user.filiais?.length > 1 && (
            <label className="row" style={{ gap: 6, flexWrap: "nowrap" }} title="Você responde por mais de uma filial: escolha em qual está trabalhando">
              <span className="xs muted hide-sm">Filial:</span>
              <select value={user.filialId} onChange={(e) => setFilialAtiva(e.target.value)} style={{ maxWidth: 220, padding: '6px 10px', fontWeight: 600 }}>
                {user.filiais.map((fid) => <option key={fid} value={fid}>{db.filiais.find((f) => f.id === fid)?.nome || fid}</option>)}
              </select>
            </label>
          )}
          <button className="btn icon ghost bell" onClick={openBell} aria-label="Notificações">
            🔔{unread > 0 && <span className="dot">{unread}</span>}
          </button>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
      <WhatsFab />
      <Modal open={bell} onClose={() => setBell(false)} title="Notificações">
        {notes.length === 0 ? (
          <Empty icon="🔕">Nenhuma notificação.</Empty>
        ) : (
          notes.slice(0, 60).map((n) => (
            <div className="list-item" key={n.id} style={{ alignItems: 'flex-start' }}>
              <div className="grow">
                <div style={{ fontWeight: 700 }}>{n.titulo}</div>
                {n.texto && <div className="small">{n.texto}</div>}
                <div className="xs muted">{fmtDateTime(n.data)}</div>
              </div>
            </div>
          ))
        )}
      </Modal>
    </div>
  );
}
