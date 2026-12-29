/* ══════════════════════════════════════════════════════════
   Perfil (#perfil/{sobre|atividade}/{uid}) no desenho do sistema de
   Termos (APLICATIVO TERMO, telaPerfilUsuario):
   - cartão com as iniciais, o nome, o e-mail e Membro desde · Unidade ·
     Perfil · Status;
   - à esquerda Sobre / Atividade / Alterar senha (no perfil de outra
     pessoa, Redefinir senha, para quem pode);
   - Sobre: clicar no dado abre a edição e "Salvar alterações" grava. A
     própria pessoa muda o nome, o telefone e o "Sobre"; quem tem "Editar
     usuário" muda o nome dos outros. No perfil de outra pessoa, o
     Administrador troca também o Perfil, e o Status (Ativo / Bloqueado)
     quem pode bloquear em Configurações (pedido de 29/12), com as mesmas
     travas da janela do usuário. A unidade (só o Administrador) e o setor
     (Administrador e quem tem "Editar usuário") também mudam aqui (pedido
     de 29/12), com as contas do formulário de Configurações. O e-mail não
     muda (as regras do banco conferem);
   - à direita, "Todas as atividades" (administrador) ou "Minhas
     atividades": os registros do Gestão TI e do Financeiro (activityLog,
     que a casca já ouve) e do Inventário (itLogs, lido uma vez quando o
     Perfil abre), com filtro por pessoa e por evento, busca, separados
     por dia, e baixar em CSV. Apagar: só o administrador, depois de
     baixar a cópia.
   Os registros antigos não têm o uid de quem fez: a pessoa é achada pelo
   nome. Os novos gravam atorUid (activityLog) e uid (itLogs).
   A bolinha da conta, no menu lateral, abre o próprio perfil
   (App.abrirMeuPerfil); a seta ao lado abre o menu da conta.
   ══════════════════════════════════════════════════════════ */
(function(){
"use strict";
const GT = window.GT, esc = GT.esc;
const N = () => GT.nuvem;
const $ = (s, el) => (el || document).querySelector(s);
const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  voltar: svg('<path d="M19 12H5M12 19l-7-7 7-7"/>'),
  sobre: svg('<rect x="2" y="4" width="20" height="16" rx="2"/><circle cx="8" cy="10" r="2"/><path d="M14 9h4M14 13h4M5 16c.8-1.5 2-2 3-2s2.2.5 3 2"/>'),
  ativ: svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
  chave: svg('<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L20 3M16 7l3 3M18 5l2 2"/>'),
  lapis: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>'),
  alerta: svg('<path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><path d="M12 9v4M12 17h.01"/>'),
  ok: svg('<path d="M20 6L9 17l-5-5"/>'),
  ref: svg('<path d="M21 12a9 9 0 11-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>'),
  baixar: svg('<path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/>'),
  lixo: svg('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/>'),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>'),
  cfg: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  fin: svg('<path d="M12 1v22M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/>'),
  inv: svg('<path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12"/>')
};
const PAGINA = 50;       // "Mostrar mais" abre mais 50 registros
const LOTE_INV = 2000;   // do Inventário vêm os 2000 mais recentes (o mesmo que o Inventário guarda na tela)
const log = (acao, detalhe) => { try { window.App && App._logActivity && App._logActivity("Perfil", acao, detalhe); } catch(e){} };
const logCfg = (acao, detalhe) => { try { window.App && App._logActivity && App._logActivity("Configurações", acao, detalhe); } catch(e){} };
const aviso = (t, tipo) => { try { window.toast ? toast(t, tipo) : alert(t); } catch(e){} };
const souAdmin = () => !!(GT.sessao && GT.sessao.perfil === "admin");
const norm = s => String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const doisDig = n => String(n).padStart(2, "0");
const soData = ms => { if(!ms) return "—"; const d = new Date(ms); return `${doisDig(d.getDate())}/${doisDig(d.getMonth() + 1)}/${d.getFullYear()}`; };
const dataHora = ms => ms ? new Date(ms).toLocaleString("pt-BR") : "—";
const hora = ms => { const d = new Date(ms); return `${doisDig(d.getHours())}:${doisDig(d.getMinutes())}`; };
const num = n => Number(n || 0).toLocaleString("pt-BR");
function rotuloDia(ms){
  if(!ms) return "Sem data";
  const d = new Date(ms), hoje = new Date(), ontem = new Date(); ontem.setDate(hoje.getDate() - 1);
  const igual = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  return igual(d, hoje) ? "Hoje" : igual(d, ontem) ? "Ontem" : soData(ms);
}

/* ══════════ Os registros: de onde vêm e em que evento caem ══════════ */
// Configurações da casca (js/usuarios.js e js/cfg_gerais.js) gravam o módulo
// "Configurações", o mesmo das Configurações do Financeiro: a ação separa.
const ACOES_CASCA = new Set(["Acesso de usuário alterado", "Configuração padrão alterada", "Permissão alterada", "Permissões voltaram ao padrão",
  "Redefinição de senha enviada", "Setor apagado", "Setor cadastrado", "Setor renomeado", "Unidade apagada", "Unidade cadastrada",
  "Unidade do usuário alterada", "Unidade renomeada", "Usuário bloqueado", "Usuário cadastrado", "Usuário desbloqueado",
  "Usuário removido", "Usuário vinculado à unidade", "Cadastro aprovado", "Perfil alterado", "Usuário alterado"]);
const RE_CASCA = /usu[aá]rio|permiss|setor|perfil|n[ií]vel|senha|acesso|configura[cç][aã]o padr|unidade (renomeada|cadastrada|apagada)/i;
// Eventos do filtro, por módulo. "fin" e "inv" juntam tudo do módulo.
const EVENTOS = [
  ["Gestão TI", [["g-cfg", "Configurações do sistema"], ["g-perfil", "Perfil"], ["g-area", "Área de Solicitações"], ["g-outros", "Outros"]]],
  ["Financeiro", [["fin", "Tudo do Financeiro"], ["fin-sol", "Solicitações"], ["fin-est", "Estoque"], ["fin-cfg", "Configurações"], ["fin-cal", "Calendário"]]],
  ["Inventário", [["inv", "Tudo do Inventário"], ["inv-dashboard", "Dashboard"], ["inv-equip", "Equipamentos"], ["inv-estoque", "Estoque"], ["inv-manutencao", "Manutenção"]]]
];
const NOME_EV = {};
EVENTOS.forEach(([g, l]) => l.forEach(([k, n]) => { NOME_EV[k] = k === "fin" || k === "inv" ? g : g + " › " + n; }));
const FIN_MOD = { "Solicitações": "fin-sol", "Estoque": "fin-est", "Calendário": "fin-cal" };
function tagsAtividade(l){
  const m = l.modulo || "", a = l.acao || "";
  if(FIN_MOD[m]) return ["fin", FIN_MOD[m]];
  if(m === "Configurações") return ACOES_CASCA.has(a) || RE_CASCA.test(a) ? ["g", "g-cfg"] : ["fin", "fin-cfg"];
  if(m === "Perfil") return ["g", "g-perfil"];
  if(m === "Tela de Unidade") return ["g", "g-area"];
  return ["g", "g-outros"];
}
/* Seção de cada registro do Inventário: a mesma conta dos cards de Logs que
   ficavam em Inventário › Configurações (_secaoDoLog e _ehLogManutencao, em
   js/inv_script.js). Manutenção é uma 2ª lente: o registro conta nas duas. */
const INV_FIXA = { guiche: "dashboard", peca: "estoque", licenca: "estoque", lixeira: "estoque", "equip-analitico": "equip" };
const INV_RE_UNIDADE = /guich|atribu[ií]|vinculad|desvinculad|movido/i;
const INV_MANUT = ["Peça trocada", "Desvinculado (troca de guichê)", "Movido de guichê", "Template desmontado", "Hardware desvinculado do guichê",
  "Template desvinculado do guichê", "Template religado ao guichê", "Peça removida da montagem", "Peça descartada",
  "Peça voltou pro último Template", "Peça retirada (voltou pro estoque)"];
function tagsInventario(l){
  const sec = l.secao || INV_FIXA[l.tipo] || (INV_RE_UNIDADE.test(l.acao || "") ? "dashboard" : "estoque");
  const t = ["inv", "inv-" + sec], a = l.acao || "";
  if((l.tipo === "pc" || l.tipo === "peca") && (a.startsWith("Status alterado") || INV_MANUT.some(p => a.startsWith(p)))) t.push("inv-manutencao");
  return t;
}
const deAtividade = (k, l) => !l || typeof l !== "object" ? null : {
  fonte: "activityLog", chave: k, ts: Date.parse(l.ts) || 0, nome: String(l.ator || ""), uid: String(l.atorUid || ""),
  titulo: String(l.acao || "—"), detalhe: String(l.detalhe || ""), extra: l.unitName ? String(l.unitName) : "", tags: tagsAtividade(l)
};
const deInventario = (k, l) => !l || typeof l !== "object" ? null : {
  fonte: "itLogs", chave: k, ts: Date.parse(l.ts) || 0, nome: String(l.user || ""), uid: String(l.uid || ""),
  titulo: String(l.acao || "—"), detalhe: String(l.detalhe || ""), extra: l.equipCode ? String(l.equipCode) : "", tags: tagsInventario(l)
};
// Origem que aparece embaixo do título: "Financeiro › Solicitações", "Inventário › Estoque"…
const origem = x => NOME_EV[x.tags[1]] || NOME_EV[x.tags[0]] || "";
const icone = x => x.tags[0] === "fin" ? IC.fin : x.tags[0] === "inv" ? IC.inv : x.tags[1] === "g-perfil" ? IC.user : IC.cfg;
// Cor do ícone pelo tipo da ação (como TOM_EVENTO no Termos)
function tom(x){
  const t = x.titulo;
  if(/desbloq|aprovad/i.test(t)) return "ok";
  if(/remov|apag|exclu|bloquead|descart|recus|erro|falha|cancel/i.test(t)) return "perigo";
  if(/criad|cadastr|adicion|nov[ao]|entrada|recebi|liberad|vinculad/i.test(t)) return "ok";
  if(/manuten|danific|alerta|status/i.test(t)) return "alerta";
  if(/alter|atualiz|renome|edit|mud|troc|defin|senha/i.test(t)) return "azul";
  return "neutro";
}

// activityLog: a casca já ouve (State.activityLog). Convertido de novo só quando muda.
let cacheAtiv = null, cacheAtivDe = null;
function registrosAtividade(){
  const v = (window.State && State.activityLog) || {};
  if(v !== cacheAtivDe){ cacheAtivDe = v; cacheAtiv = Object.entries(v).map(([k, l]) => deAtividade(k, l)).filter(Boolean); }
  return cacheAtiv;
}
// itLogs: lido uma vez (os LOTE_INV mais recentes); "Atualizar" lê de novo
let inv = null, invLendo = false, invErro = "";
const podeInv = () => souAdmin() || GT.pode("ver_inventario");
function lerInventario(forcar){
  if(!podeInv()){ inv = []; return; }
  if(invLendo || (inv && !forcar)) return;
  invLendo = true; invErro = "";
  const q = window._query(window._ref(window._db, "itLogs"), window._orderByKey(), window._limitToLast(LOTE_INV));
  window._get(q).then(s => {
    const v = s.val() || {};
    inv = Object.entries(v).map(([k, l]) => deInventario(k, l)).filter(Boolean);
  }).catch(e => { invErro = "Não foi possível ler os registros do Inventário: " + N().msgErro(e); inv = inv || []; })
    .then(() => { invLendo = false; if(aberto()) { pintarGeral(); pintarBox(); } });
}
const todos = () => registrosAtividade().concat(inv || []).sort((a, b) => b.ts - a.ts);

/* Quem fez: o uid (registro novo) ou o nome do cadastro (registro antigo).
   Nome que não é de ninguém (unidade, "(não identificado)") fica com o nome. */
function cadastro(){
  const m = Object.assign({}, (window.State && State.admins) || {});
  if(GT.eu && GT.eu.uid) m[GT.eu.uid] = Object.assign({}, m[GT.eu.uid], GT.eu);
  return m;
}
let idxNome = null, idxDe = null;
function chaveDe(x, cad){
  if(x.uid) return x.uid;
  if(idxDe !== cad){
    idxDe = cad; idxNome = new Map();
    const repetido = new Set();
    Object.values(cad).forEach(u => { if(!u || !u.uid) return; const n = norm(u.nome); if(!n) return; if(idxNome.has(n)) repetido.add(n); else idxNome.set(n, u.uid); });
    repetido.forEach(n => idxNome.delete(n));
  }
  return idxNome.get(norm(x.nome)) || ("n:" + norm(x.nome));
}
const nomeDaChave = (k, cad, x) => k === GT.sessao.uid ? "Você" : (cad[k] && cad[k].nome) || (x && x.nome) || "—";

/* ══════════ Estado da tela ══════════ */
const S = { uid: "", aba: "sobre", abertos: new Set(), gQuem: "", gEv: "", gBusca: "", gMostrar: PAGINA, foco: null };
const tela = () => document.getElementById("tab-perfil");
const corpo = () => document.getElementById("ppCorpo");
const aberto = () => !!(tela() && tela().classList.contains("active") && S.uid);
const eu = () => !!(GT.sessao && S.uid === GT.sessao.uid);
// Os dados da pessoa: o próprio cadastro (login.js ouve) ou a lista de usuários (Configurações)
function pessoa(){
  if(eu() && GT.eu) return Object.assign({}, ((window.State && State.admins) || {})[S.uid], GT.eu);
  const u = ((window.State && State.admins) || {})[S.uid];
  return u ? Object.assign({ uid: S.uid }, u) : null;
}
const perfilBase = u => u.perfil === "bloqueado" ? (GT.NIVEIS[u.perfil_antes] ? u.perfil_antes : "unidade") : u.perfil;
const acoesDe = u => eu() ? { senha: true } : (GT.acoesUsuario ? GT.acoesUsuario(u) : {});
const CAMPOS = [["nome", "Nome"], ["email", "E-mail"], ["tel", "Telefone"], ["sobre", "Sobre"], ["unidade", "Unidade"], ["setor", "Setor"], ["perfil", "Perfil"], ["status", "Status"]];
const podeEditar = (u, c) => {
  if(eu()) return c === "nome" || c === "tel" || c === "sobre";
  const a = acoesDe(u);
  if(c === "nome") return !!a.nome;
  if(c === "perfil") return !!a.nivel;                              // só o Administrador
  if(c === "status") return !!a.bloquear && u.perfil !== "pendente"; // quem pode bloquear
  if(c === "unidade") return !!a.unidade;                          // só o Administrador
  if(c === "setor") return !!(a.unidade || a.setor);               // como no formulário de Configurações
  return false;
};
const txtPerfil = p => p === "pendente" ? "Aguardando aprovação" : GT.PERFIL_TXT[p] || p || "—";
const podeSenha = u => eu() || !!acoesDe(u).senha;
function valor(u, c){
  if(c === "nome") return u.nome || "—";
  if(c === "email") return u.email || "—";
  if(c === "tel") return u.tel || "";
  if(c === "sobre") return u.sobre || "";
  if(c === "unidade") return (GT.nomeUnidade && GT.nomeUnidade(u.unidade)) || (u.unidade ? "(unidade apagada)" : "—");
  if(c === "setor") return (GT.nomeSetor && GT.nomeSetor(u.unidade, u.setor)) || "—";
  if(c === "perfil") return u.perfil === "pendente" ? "Aguardando aprovação" : GT.PERFIL_TXT[perfilBase(u)] || u.perfil || "—";
  if(c === "status") return u.perfil === "pendente" ? "Aguardando" : u.perfil === "bloqueado" ? "Bloqueado" : "Ativo";   // na tela vai a pílula
  return "";
}

/* ══════════ Desenho ══════════ */
function topo(u){
  const t = $("#ppTit"), sub = $("#ppSub"), v = $("#ppVolta");
  if(t) t.textContent = eu() ? "Meu perfil" : (u ? u.nome || u.email || "Perfil" : "Perfil");
  if(sub) sub.textContent = eu() ? "Seus dados de acesso e tudo o que você fez no sistema" : "Perfil e atividade do usuário";
  if(v) v.hidden = eu();
}
function pintarCard(u){
  const c = $("#ppCard"); if(!c) return;
  const acoes = GT.pode("usuarios_ver") && GT.abrirUsuario && ((window.State && State.admins) || {})[S.uid];
  c.innerHTML = `<span class="pp-av ${esc(u.perfil === "bloqueado" ? "bloqueado" : u.perfil || "")}" aria-hidden="true">${esc(GT.iniciais ? GT.iniciais(u.nome || u.email || "?") : (u.nome || "?")[0])}</span>
    <div class="pp-quem"><b class="pp-nome">${esc(u.nome || "—")}</b><span class="pp-mail">${esc(u.email || "")}</span>
      <dl class="pp-stats"><div><dt>Membro desde</dt><dd>${esc(soData(Date.parse(u.criado_em) || 0))}</dd></div><div><dt>Unidade</dt><dd>${esc(valor(u, "unidade"))}</dd></div>
        <div><dt>Perfil</dt><dd>${esc(valor(u, "perfil"))}</dd></div><div><dt>Status</dt><dd>${GT.pilulaStatus ? GT.pilulaStatus(u) : ""}</dd></div></dl></div>
    ${acoes ? `<button type="button" class="pp-acoes" id="ppAcoes">${IC.user} Acessos e ações</button>` : ""}`;
  const s = $("#ppSenha"); if(s) s.hidden = !podeSenha(u);
}
function linha(u, c, rot){
  const v = valor(u, c), vazio = !v && (c === "tel" || c === "sobre");
  const mostra = c === "status" ? (GT.pilulaStatus ? GT.pilulaStatus(u) : "") : vazio ? '<span class="pp-vazio">Não informado</span>' : esc(v);
  const dd = podeEditar(u, c)
    ? `<button type="button" class="pp-valor" data-campo="${c}" title="Clique para editar" aria-label="${esc(rot)}: ${esc(v || "não informado")}. Clique para editar"><span>${mostra}</span>${IC.lapis}</button>` : mostra;
  return `<div class="pp-linha" id="ppL-${c}"><dt>${esc(rot)}</dt><dd>${dd}</dd></div>`;
}
function caixaSobre(u){
  const txt = eu()
    ? "Clique no seu nome, no telefone ou no “Sobre” para editar e depois em “Salvar alterações”. E-mail, unidade, setor, perfil e status só o administrador muda, em Configurações › Usuários."
    : CAMPOS.some(([c]) => podeEditar(u, c))
      ? "Clique num dado para editar e depois em “Salvar alterações”." + (podeEditar(u, "unidade") ? " Os acessos mudam no botão “Acessos e ações”." : " Unidade e acessos: só o Administrador muda.")
      : "Dados de acesso da pessoa. Quem muda é o administrador, em Configurações › Usuários.";
  const senha = podeSenha(u) ? `<button type="button" class="tb-b sec pp-senha" data-senha>${IC.chave} ${eu() ? "Alterar senha" : "Redefinir senha"}</button>
      <small>${eu() ? "Informe a senha atual e a nova." : "Envia para o e-mail da pessoa o link para criar uma senha nova (vale 1 hora)."}</small>` : "—";
  return `<h2 class="pp-h2">Sobre</h2><p class="pp-txt">${txt}</p>
    <dl class="pp-dados">${CAMPOS.map(([c, r]) => linha(u, c, r)).join("")}
      <div class="pp-linha"><dt>Cadastro</dt><dd>${esc(dataHora(Date.parse(u.criado_em) || 0))}</dd></div>
      <div class="pp-linha pp-l-senha"><dt>Senha</dt><dd>${senha}</dd></div></dl>
    <div class="pp-salvar" id="ppSalvar" hidden><span>${IC.alerta} Alterações não salvas</span>
      <div class="pp-salvar-bts"><button type="button" class="tb-b sec" id="ppDesc">Descartar</button><button type="button" class="tb-b" id="ppOk">${IC.ok} Salvar alterações</button></div></div>
    <div class="jan-err pp-err" id="ppErr" role="alert"></div>`;
}
function caixaAtiv(u){
  const cad = cadastro(), meus = todos().filter(x => chaveDe(x, cad) === u.uid);
  const conta = t => meus.filter(x => x.tags[0] === t).length;
  const nums = [["Último registro", meus[0] ? dataHora(meus[0].ts) : "—"], ["Gestão TI", num(conta("g"))], ["Financeiro", num(conta("fin"))],
    ["Inventário", !podeInv() ? "—" : inv === null ? "…" : num(conta("inv"))]];
  const titG = tituloGeral(u);
  return `<div class="pp-cab"><h2 class="pp-h2">Atividade</h2></div>
    <div class="pp-nums">${nums.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>
    <p class="tc-hint">${eu() ? "Os números contam o que você fez" : "Os números contam o que a pessoa fez"} no Gestão TI, no Financeiro e no Inventário${podeInv() ? ` (do Inventário, entre os ${num(LOTE_INV)} registros mais recentes)` : ""}. Cada registro, com o dia e a hora, fica em “${esc(titG)}”, ao lado${souAdmin() && !eu() ? ", já filtrado por esta pessoa" : ""}.</p>`;
}
function pintarBox(forcar){
  const box = $("#ppBox"), u = pessoa(); if(!box || !u) return;
  if(S.aba === "sobre" && S.abertos.size && !forcar) return;   // editando: o que foi digitado fica
  box.innerHTML = S.aba === "sobre" ? caixaSobre(u) : caixaAtiv(u);
  document.querySelectorAll("#ppCorpo .pp-nav [data-aba]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.aba === S.aba)));
}

/* ── O painel ao lado: Todas as atividades (administrador), Minhas atividades
      ou, no perfil de outra pessoa (quem vê usuários), Atividades da pessoa ── */
const tituloGeral = u => souAdmin() ? "Todas as atividades" : eu() ? "Minhas atividades" : "Atividades de " + ((u && u.nome) || "—");
function filtrados(u){
  const cad = cadastro(), base0 = todos(), adm = souAdmin();
  // quem não é administrador vê só os registros da pessoa do perfil
  const base = adm ? (S.gQuem ? base0.filter(x => chaveDe(x, cad) === S.gQuem) : base0) : base0.filter(x => chaveDe(x, cad) === u.uid);
  const q = norm(S.gBusca);
  const comBusca = q ? base.filter(x => norm(`${x.titulo} ${x.detalhe} ${x.extra} ${x.nome} ${origem(x)}`).includes(q)) : base;
  const l = S.gEv ? comBusca.filter(x => x.tags.includes(S.gEv)) : comBusca;
  return { cad, base0, base: comBusca, l };
}
function itemHtml(x, cad, comQuem){
  const k = chaveDe(x, cad), quem = nomeDaChave(k, cad, x);
  const extra = [origem(x), x.extra, x.detalhe].filter(Boolean).map(esc).join(" · ");
  const sub = comQuem ? `<span class="pp-quem-fez">${esc(quem)}</span>${extra ? " · " + extra : ""}` : extra;
  return `<li><span class="pp-ic t-${tom(x)}" aria-hidden="true">${icone(x)}</span><div><b>${esc(x.titulo)}</b>${sub ? `<small>${sub}</small>` : ""}</div>${x.ts ? `<time datetime="${new Date(x.ts).toISOString()}" title="${esc(dataHora(x.ts))}">${esc(hora(x.ts))}</time>` : ""}</li>`;
}
function porDia(vis, cad, comQuem){
  let dia = null, s = "";
  vis.forEach(x => {
    const d = rotuloDia(x.ts);
    if(d !== dia){ if(dia !== null) s += "</ul>"; dia = d; s += `<h3 class="pp-dia">${esc(d)}</h3><ul class="pp-ativ">`; }
    s += itemHtml(x, cad, comQuem);
  });
  return dia !== null ? s + "</ul>" : s;
}
function caixaGeral(u){
  const adm = souAdmin(), tit = tituloGeral(u);
  const cab = `<div class="pp-cab"><div><h2 class="pp-h2" id="ppGT">${esc(tit)}</h2><p class="pp-txt">${adm ? "Tudo o que é feito no sistema, por todos os usuários" : eu() ? "Tudo o que você fez no sistema" : "Tudo o que a pessoa fez no sistema"}</p></div>
    <button type="button" class="tc-ic" id="ppGAtual" title="Atualizar" aria-label="Atualizar ${esc(tit.toLowerCase())}"${invLendo ? " disabled" : ""}>${IC.ref}</button></div>`;
  const { cad, base0, base, l } = filtrados(u);
  let filtroQuem = "";
  if(adm){
    // pessoas que aparecem nos registros, com o nome do cadastro; você primeiro
    const pes = new Map();
    if(!eu()) pes.set(u.uid, u.nome || u.email || "—");
    base0.forEach(x => { const k = chaveDe(x, cad); if(!pes.has(k)) pes.set(k, nomeDaChave(k, cad, x)); });
    if(S.gQuem && !pes.has(S.gQuem)) S.gQuem = "";
    const ordem = [...pes].sort((a, b) => (b[0] === GT.sessao.uid) - (a[0] === GT.sessao.uid) || String(a[1]).localeCompare(String(b[1]), "pt-BR"));
    filtroQuem = `<select id="ppGQuem" aria-label="Filtrar por pessoa"><option value="">Todas as pessoas (${num(pes.size)})</option>${ordem.map(([k, v]) => `<option value="${esc(k)}"${k === S.gQuem ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`;
  }
  const conta = k => base.filter(x => x.tags.includes(k)).length;
  if(S.gEv && !conta(S.gEv)) S.gEv = "";
  const grupos = EVENTOS.map(([g, itens]) => {
    const ops = itens.filter(([k]) => conta(k)).map(([k, n]) => `<option value="${k}"${k === S.gEv ? " selected" : ""}>${esc(n)} (${num(conta(k))})</option>`).join("");
    return ops ? `<optgroup label="${esc(g)}">${ops}</optgroup>` : "";
  }).join("");
  const vis = l.slice(0, S.gMostrar);
  const invAviso = invErro ? `<p class="pp-g-aviso">${esc(invErro)}</p>` : invLendo && inv === null ? '<p class="pp-g-aviso">Lendo os registros do Inventário…</p>' : "";
  const mais = l.length > vis.length ? `<button type="button" class="tb-b sec pp-mais" id="ppGMais">Mostrar mais ${num(Math.min(PAGINA, l.length - vis.length))}</button>` : "";
  const total = base0.length;
  return cab + `<div class="pp-g-filtros">${filtroQuem}
      <select id="ppGEv" aria-label="Filtrar por evento"><option value="">Todos os eventos (${num(base.length)})</option>${grupos}</select>
      <input type="search" id="ppGBusca" placeholder="Buscar na atividade" aria-label="Buscar na atividade" value="${esc(S.gBusca)}" autocomplete="off"></div>
    <div class="pp-g-info"><span class="pp-conta">${num(adm ? total : base.length)} registro${(adm ? total : base.length) === 1 ? "" : "s"}</span><small>${l.length > vis.length ? `Mostrando ${num(vis.length)} de ${num(l.length)}` : l.length !== (adm ? total : base.length) ? `${num(l.length)} no filtro` : ""}</small></div>
    ${invAviso}
    <div class="pp-g-lista" id="ppGL" tabindex="0" aria-label="${esc(tit)}">${l.length ? porDia(vis, cad, adm) : `<p class="vazio">${base0.length ? "Nenhum registro neste filtro." : "Nenhuma atividade registrada ainda."}</p>`}${mais}</div>
    <div class="pp-g-pe"><span>${adm ? "Só o administrador apaga registros, e sempre depois de baixar a cópia." : "Os registros não podem ser alterados nem apagados."}</span>
      <span class="pp-g-bts"><button type="button" class="tb-b sec" id="ppGBaixar"${l.length ? "" : " disabled"} title="Baixa em CSV (abre no Excel) o que a lista mostra, com o filtro e a busca">${IC.baixar} Baixar</button>
      ${adm ? `<button type="button" class="tb-b sec perigo" id="ppGApagar"${l.length ? "" : " disabled"} title="Apaga os registros que a lista mostra, depois de baixar a cópia">${IC.lixo} Apagar</button>` : ""}</span></div>`;
}
// Redesenha sem perder a rolagem da lista nem o foco (topo = filtro trocado: volta ao começo)
function pintarGeral(topoLista){
  const g = $("#ppGeral"), u = pessoa(); if(!g || !u) return;
  const sc = $("#ppGL", g), y = sc && !topoLista ? sc.scrollTop : 0;
  const ativo = document.activeElement, idFoco = S.foco || (ativo && g.contains(ativo) ? ativo.id : "");
  const cur = ativo && ativo.id === "ppGBusca" ? ativo.selectionStart : null;
  g.innerHTML = caixaGeral(u);
  const n = $("#ppGL", g); if(n) n.scrollTop = y;
  if(idFoco){
    const f = $("#" + idFoco, g) || (idFoco === "ppGMais" ? $("#ppGL", g) : null);
    if(f && !f.disabled){ f.focus({ preventScroll: true }); if(idFoco === "ppGBusca" && cur != null) try { f.setSelectionRange(cur, cur); } catch(e){} }
  }
  S.foco = null;
}

/* ══════════ Montar a tela (uma vez por pessoa) ══════════ */
function montar(){
  const el = corpo(); if(!el) return;
  el.classList.add("com-geral");
  el.innerHTML = `<div class="pp-esq"><section class="pp-card" id="ppCard"></section>
      <div class="pp-meio"><nav class="pp-nav" aria-label="Perfil">
          <button type="button" data-aba="sobre" aria-pressed="true">${IC.sobre}<span>Sobre</span></button>
          <button type="button" data-aba="ativ" aria-pressed="false">${IC.ativ}<span>Atividade</span></button>
          <button type="button" class="pp-nav-senha" id="ppSenha">${IC.chave}<span>${eu() ? "Alterar senha" : "Redefinir senha"}</span></button></nav>
        <section class="pp-box" id="ppBox"></section></div></div>
    <aside class="pp-geral" id="ppGeral" aria-labelledby="ppGT"></aside>`;
  $("#ppSenha", el).title = eu() ? "Troque a sua senha informando a senha atual" : "Manda para o e-mail da pessoa o link para criar uma senha nova (vale 1 hora)";
  el.onclick = e => {
    const v = e.target.closest(".pp-valor[data-campo]"); if(v) return abrirEdicao(v.dataset.campo);
    const b = e.target.closest("button"); if(!b || b.disabled) return;
    if(b.id === "ppAcoes") return GT.abrirUsuario(S.uid);
    if(b.id === "ppSenha" || b.hasAttribute("data-senha")) return acaoSenha(b);
    if(b.dataset.aba) return trocarAba(b.dataset.aba);
    if(b.id === "ppDesc") return fecharEdicao();
    if(b.id === "ppOk") return salvar();
    if(b.id === "ppGAtual"){ S.foco = "ppGAtual"; lerInventario(true); return pintarGeral(); }
    if(b.id === "ppGMais"){ S.gMostrar += PAGINA; S.foco = "ppGMais"; return pintarGeral(); }
    if(b.id === "ppGBaixar") return baixar();
    if(b.id === "ppGApagar") return apagar();
  };
  el.onchange = e => {
    const id = e.target.id;
    // trocou a unidade: os setores da lista passam a ser os da unidade nova
    if(id === "ppE-unidade"){ const s = $("#ppE-setor"); if(s){ const v = s.value; s.innerHTML = GT.opcoesSetor(e.target.value, v); } return; }
    if(id === "ppGQuem") S.gQuem = e.target.value; else if(id === "ppGEv") S.gEv = e.target.value; else return;
    S.gMostrar = PAGINA; S.foco = id; pintarGeral(true);
  };
  el.oninput = e => {
    if(e.target.id !== "ppGBusca") return;
    S.gBusca = e.target.value; S.gMostrar = PAGINA; pintarGeral(true);
  };
  el.onkeydown = e => {
    if(S.aba !== "sobre" || !S.abertos.size || !e.target.closest("#ppBox")) return;
    if(e.key === "Enter" && e.target.matches("input")){ e.preventDefault(); salvar(); }
    else if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); escEdicao(); }
  };
}
function trocarAba(a){
  if(a === S.aba) return;
  if(S.abertos.size){ aviso("Salve ou descarte as alterações antes de trocar de aba.", "error"); const ok = $("#ppOk"); if(ok) ok.focus(); return; }
  window.App && App.ir(["perfil", a === "ativ" ? "atividade" : "sobre", S.uid]);
}

/* ══════════ Sobre: editar e salvar ══════════ */
function editor(c, u){
  if(c === "perfil"){
    const pend = u.perfil === "pendente", atual = pend ? "pendente" : perfilBase(u);
    const ops = [...new Set([...(pend ? ["pendente"] : []), ...(GT.niveisQuePosso ? GT.niveisQuePosso() : []), atual])];
    return `<select id="ppE-perfil" aria-label="Perfil">${ops.map(v => `<option value="${esc(v)}"${v === atual ? " selected" : ""}>${esc(txtPerfil(v))}</option>`).join("")}</select>`;
  }
  // Setor: os da unidade escolhida (a que está sendo editada, se estiver aberta)
  if(c === "unidade") return `<select id="ppE-unidade" aria-label="Unidade">${GT.opcoesUnidade(u.unidade || "")}</select>`;
  if(c === "setor"){ const e = $("#ppE-unidade"); return `<select id="ppE-setor" aria-label="Setor">${GT.opcoesSetor(e ? e.value : u.unidade || "", u.setor || "")}</select>`; }
  if(c === "status") return `<select id="ppE-status" aria-label="Status"><option value="ativo"${u.perfil !== "bloqueado" ? " selected" : ""}>Ativo</option><option value="bloqueado"${u.perfil === "bloqueado" ? " selected" : ""}>Bloqueado</option></select>`;
  if(c === "nome") return `<input id="ppE-nome" maxlength="80" autocomplete="off" aria-label="Nome" value="${esc(u.nome || "")}">`;
  if(c === "tel") return `<input id="ppE-tel" type="tel" maxlength="30" autocomplete="off" inputmode="tel" aria-label="Telefone" placeholder="Ex.: (11) 98765-4321" value="${esc(u.tel || "")}">`;
  return `<textarea id="ppE-sobre" maxlength="500" rows="3" aria-label="Sobre" placeholder="Ex.: o que você faz no TI, horários, como falar com você">${esc(u.sobre || "")}</textarea>`;
}
function abrirEdicao(c){
  const u = pessoa(); if(!u || !podeEditar(u, c) || S.abertos.has(c)) return;
  const l = $("#ppL-" + c); if(!l) return;
  S.abertos.add(c);
  const dd = $("dd", l); dd.innerHTML = editor(c, u); l.classList.add("editando");
  $("#ppSalvar").hidden = false;
  const f = dd.querySelector("input, textarea, select"); if(f){ f.focus(); if(f.select && f.tagName !== "SELECT") f.select(); }
}
function fecharEdicao(){ S.abertos.clear(); pintarBox(true); }
// Esc na edição: mudou algum dado? js/esc.js pergunta Salvar/Cancelar; senão só fecha
function escEdicao(){
  const box = $("#ppBox");
  if(window.GTEsc && box) GTEsc.fechar(box, fecharEdicao, $("#ppOk")); else fecharEdicao();
}
function coletar(u){
  const muda = {}, partes = [];
  if(S.abertos.has("nome")){
    const v = $("#ppE-nome").value.replace(/\s+/g, " ").trim().slice(0, 80);
    if(!v) throw "Informe o nome.";
    if(v !== (u.nome || "")){ muda.nome = v; partes.push(`nome: ${u.nome || "—"} → ${v}`); }
  }
  if(S.abertos.has("tel")){
    const v = $("#ppE-tel").value.trim().slice(0, 30);
    if(v && !/^[0-9()+\-.\s]{6,30}$/.test(v)) throw "Telefone: use só números, espaço, ( ), + e -.";
    if(v !== (u.tel || "")){ muda.tel = v || null; partes.push(v ? "telefone alterado" : "telefone apagado"); }
  }
  if(S.abertos.has("sobre")){
    const v = $("#ppE-sobre").value.trim().slice(0, 500);
    if(v !== (u.sobre || "")){ muda.sobre = v || null; partes.push(v ? "“Sobre” alterado" : "“Sobre” apagado"); }
  }
  // Perfil e Status: a mesma conta de Configurações › Editar usuário (js/usuarios.js).
  // Bloqueado guarda o perfil de antes (perfil_antes) para devolver ao desbloquear.
  const conta = {}, partesConta = [];
  let novoPerfil = "";
  if(S.abertos.has("perfil") || S.abertos.has("status")){
    const a = acoesDe(u), pend = u.perfil === "pendente", base = perfilBase(u);
    const perf = S.abertos.has("perfil") ? $("#ppE-perfil").value : (pend ? "pendente" : base);
    const ativo = S.abertos.has("status") ? $("#ppE-status").value === "ativo" : u.perfil !== "bloqueado";
    if(pend){ if(perf !== "pendente" && a.nivel){ conta.perfil = perf; partesConta.push("aprovado como " + txtPerfil(perf)); } }
    else if(!ativo && a.bloquear){
      if(u.perfil !== "bloqueado"){ conta.perfil = "bloqueado"; conta.perfil_antes = a.nivel ? perf : base; partesConta.push("bloqueado" + (a.nivel && perf !== base ? " · perfil: " + txtPerfil(perf) : "")); }
      else if(a.nivel && perf !== base){ conta.perfil_antes = perf; partesConta.push("perfil: " + txtPerfil(base) + " → " + txtPerfil(perf) + " (continua bloqueado)"); }
    }
    else if(ativo && u.perfil === "bloqueado" && a.bloquear){ conta.perfil = a.nivel ? perf : base; partesConta.push("desbloqueado como " + txtPerfil(conta.perfil)); }
    else if(a.nivel && perf !== u.perfil){ conta.perfil = perf; partesConta.push(`perfil: ${txtPerfil(u.perfil)} → ${txtPerfil(perf)}`); }
    if(a.nivel && perf !== (pend ? "pendente" : base) && perf !== "pendente") novoPerfil = perf;
  }
  // Unidade e setor: a mesma conta de Configurações › Editar usuário. O setor é da unidade:
  // trocou a unidade e o setor de antes não existe na nova, ele sai. Os pedidos já feitos
  // continuam na unidade em que foram pedidos; só os novos vão para a unidade nova.
  if(S.abertos.has("unidade") || S.abertos.has("setor")){
    const a = acoesDe(u);
    const un = S.abertos.has("unidade") && a.unidade ? $("#ppE-unidade").value : (u.unidade || "");
    let setor = S.abertos.has("setor") ? $("#ppE-setor").value : (u.setor || "");
    if(setor && !GT.nomeSetor(un, setor)) setor = "";
    if(a.unidade && un !== (u.unidade || "")){
      // quem faz pedidos (Área de Solicitações) precisa de unidade
      const fim = conta.perfil === "bloqueado" ? conta.perfil_antes : conta.perfil || (u.perfil === "pendente" ? "pendente" : perfilBase(u));
      if(!un && fim !== "admin" && fim !== "pendente" && GT.podeComo(fim, GT.acessosPessoa ? GT.acessosPessoa(u.uid) : {}, "area_solicitacoes"))
        throw "Escolha a unidade: é para ela que vão os pedidos da Área de Solicitações.";
      conta.unidade = un || null; partesConta.push("unidade: " + (GT.nomeUnidade(un) || "—"));
    }
    if((a.unidade || a.setor) && setor !== (u.setor || "")){ conta.setor = setor || null; partesConta.push("setor: " + (GT.nomeSetor(un, setor) || "—")); }
  }
  return { muda, partes, conta, partesConta, novoPerfil };
}
async function salvar(){
  const u = pessoa(); if(!u) return;
  const err = m => { const e = $("#ppErr"); if(e) e.textContent = m; };
  let r; try { r = coletar(u); } catch(m){ return err(String(m)); }
  err("");
  if(!r.partes.length && !r.partesConta.length){ fecharEdicao(); return aviso("Nada foi alterado."); }
  // Dar ou tirar o perfil Administrador: as travas e a confirmação de Configurações
  if(r.novoPerfil && GT.podeTrocarPerfil && !(await GT.podeTrocarPerfil(u, r.novoPerfil, err))) return;
  if(r.conta.perfil === "bloqueado" && !(await GT.confirmar({ titulo: "Bloquear usuário", sub: `${u.nome} · ${u.email}`, botao: "Bloquear e salvar", icone: GT.ICO ? GT.ICO.bloq : IC.alerta,
    texto: "A pessoa perde o acesso ao sistema na hora, até ser desbloqueada. O cadastro e o que ela fez continuam guardados." }))) return;
  const b = $("#ppOk"); if(b) b.disabled = true;
  try {
    // a própria pessoa grava só nome, telefone e "sobre" (as regras não deixam o resto);
    // o nome, o perfil e o status de outra pessoa vão com quem alterou e quando, como em Configurações
    const grava = Object.assign({}, "nome" in r.muda ? { nome: r.muda.nome } : {}, r.conta);
    if(eu()) await N().salvarMeuPerfil(u.uid, r.muda);
    else await N().salvarUsuario(u.uid, grava);
    const nome = r.muda.nome || u.nome;
    if(eu()) log("Perfil atualizado", `${u.email} · ${r.partes.join(" · ")} (pelo próprio usuário)`);
    else {
      if(r.partes.length) log("Nome do usuário alterado", `${u.email} · ${r.partes.join(" · ")}`);
      if(r.partesConta.length) logCfg(u.perfil === "pendente" ? "Cadastro aprovado" : "Usuário alterado", `${nome} (${u.email}) · ${r.partesConta.join(" · ")} (no Perfil)`);
    }
    // a lista e o cadastro próprio chegam pelos ouvintes; até lá, a tela mostra o novo
    if(eu() && GT.eu) Object.keys(r.muda).forEach(k => { if(r.muda[k] == null) delete GT.eu[k]; else GT.eu[k] = r.muda[k]; });
    else if(window.State && State.admins && State.admins[u.uid]) Object.assign(State.admins[u.uid], grava);
    const unFim = "unidade" in r.conta ? r.conta.unidade : u.unidade;
    const fim = r.conta.perfil && r.conta.perfil !== "bloqueado" && r.conta.perfil !== "admin" && !unFim && GT.podeComo && GT.podeComo(r.conta.perfil, {}, "area_solicitacoes")
      ? " Escolha também a unidade: sem ela a pessoa não faz pedidos." : "";
    aviso(eu() ? "Seu perfil foi atualizado." : `Usuário ${nome} atualizado.${fim}`);
    S.abertos.clear(); repintar();
  } catch(e){ err("Não foi possível salvar: " + N().msgErro(e)); if(b && b.isConnected) b.disabled = false; }
}

/* ══════════ Senha ══════════ */
function acaoSenha(b){
  const u = pessoa(); if(!u || !podeSenha(u)) return;
  if(eu()) return trocarMinhaSenha();
  return GT.confirmar({ titulo: "Redefinir senha", sub: `${u.nome} · ${u.email}`, botao: "Enviar o link", perigo: false, icone: IC.chave,
    texto: `Enviar para ${u.email} o e-mail "Gestão TI · LAMIC" com o link para criar uma senha nova? O link vale por 1 hora. A senha atual continua valendo até a pessoa criar a nova.`,
    alerta: "Peça para olhar também a caixa de spam. Depois de criar a senha, é só clicar em “Continuar” e entrar.",
    acao: async () => { await N().redefinir(u.email); logCfg("Redefinição de senha enviada", `${u.nome} (${u.email})`); } })
    .then(ok => { if(ok) aviso(`Link de senha nova enviado para ${u.email}.`); });
}
function trocarMinhaSenha(){
  const s = GT.sessao;
  const j = GT.janela({ titulo: "Alterar minha senha", sub: `${s.nome || ""} · ${s.email}`, classe: "jan-p", fixa: true });
  j.corpo.innerHTML = `<form class="jan-form" id="tsForm" autocomplete="on" novalidate>
      <input type="email" name="username" autocomplete="username" value="${esc(s.email)}" hidden>
      <label>Senha atual <input id="tsAt" type="password" autocomplete="current-password" required></label>
      <p class="tc-hint pp-ts-link"><button type="button" class="pp-link" id="tsLink">Não lembra a senha atual? Receber o link no e-mail</button></p>
      <label>Nova senha <input id="tsN1" type="password" autocomplete="new-password" minlength="6" placeholder="Pelo menos 6 caracteres" required></label>
      <label>Repita a nova senha <input id="tsN2" type="password" autocomplete="new-password" minlength="6" required></label>
      <div class="jan-err" id="tsErr" role="alert"></div>
      <div class="jan-acoes"><button type="button" class="tb-b sec" data-volta>Cancelar</button><button type="submit" class="tb-b" id="tsOk">Salvar nova senha</button></div></form>`;
  const q = x => j.corpo.querySelector(x), err = m => { q("#tsErr").textContent = m; };
  q("[data-volta]").onclick = j.fechar;
  q("#tsAt").focus();
  q("#tsLink").onclick = async e => {
    const b = e.currentTarget; if(b.disabled) return; b.disabled = true;
    try { await N().redefinir(s.email); log("Link de senha nova enviado", "para o próprio e-mail: " + s.email); j.fechar(); aviso(`Enviamos para ${s.email} o link para criar uma senha nova.`); }
    catch(x){ err("Não foi possível enviar o link: " + N().msgErro(x)); b.disabled = false; }
  };
  q("#tsForm").onsubmit = async e => {
    e.preventDefault();
    const at = q("#tsAt").value, n1 = q("#tsN1").value, b = q("#tsOk");
    if(!at){ err("Digite a senha atual."); return q("#tsAt").focus(); }
    if(n1.length < 6){ err("A nova senha precisa ter pelo menos 6 caracteres."); return q("#tsN1").focus(); }
    if(n1 === at){ err("A nova senha precisa ser diferente da atual."); return q("#tsN1").focus(); }
    if(n1 !== q("#tsN2").value){ err("As duas senhas novas não são iguais."); return q("#tsN2").focus(); }
    err(""); b.disabled = true;
    try {
      await N().trocarMinhaSenha(at, n1);
      log("Senha alterada", "pelo próprio usuário, com a senha atual");
      j.fechar(); aviso("Senha alterada.");
    } catch(x){
      const c = (x && x.code) || "";
      err(/wrong-password|invalid-credential|invalid-login/.test(c) ? "A senha atual está incorreta." : N().msgErro(x));
      b.disabled = false;
    }
  };
}

/* ══════════ Baixar e apagar (o que a lista mostra) ══════════ */
function csv(lista, cad){
  const c = v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const linhas = [["Data/Hora", "Quem", "Origem", "Ação", "Detalhe"].join(";")];
  lista.slice().sort((a, b) => a.ts - b.ts).forEach(x => {
    const k = chaveDe(x, cad), quem = k === GT.sessao.uid ? (GT.sessao.nome || x.nome) : nomeDaChave(k, cad, x);
    linhas.push([dataHora(x.ts), quem, origem(x), x.titulo, [x.extra, x.detalhe].filter(Boolean).join(" · ")].map(c).join(";"));
  });
  return "\ufeff" + linhas.join("\r\n");   // BOM: o Excel abre com os acentos certos
}
function salvarArquivo(texto, nome){
  const url = URL.createObjectURL(new Blob([texto], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = `${nome}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function baixar(){
  const u = pessoa(); if(!u) return;
  const { cad, l } = filtrados(u);
  if(!l.length) return aviso("Nenhum registro para baixar.", "error");
  salvarArquivo(csv(l, cad), "atividades");
  aviso(`${num(l.length)} registro${l.length === 1 ? "" : "s"} baixado${l.length === 1 ? "" : "s"}.`);
}
function apagar(){
  const u = pessoa(); if(!u || !souAdmin()) return;
  const { cad, l } = filtrados(u), n = l.length;
  if(!n) return;
  const filtro = [S.gQuem ? nomeDaChave(S.gQuem, cad) : "", S.gEv ? NOME_EV[S.gEv] : "", S.gBusca ? `busca “${S.gBusca}”` : ""].filter(Boolean).join(" · ");
  GT.confirmar({ titulo: "Apagar registros", sub: `${num(n)} registro${n === 1 ? "" : "s"}${filtro ? " · " + filtro : " · todos os mostrados"}`, botao: "Baixar a cópia e apagar",
    texto: `Apaga os ${num(n)} registros que a lista mostra agora (com o filtro e a busca de cima). Antes, o sistema baixa uma cópia em CSV, que abre no Excel. Depois de apagados, os registros não voltam.`,
    alerta: "Guarde o arquivo baixado: ele é a única cópia desses registros.",
    acao: async () => {
      salvarArquivo(csv(l, cad), "copia-atividades-apagadas");
      const mud = {}; l.forEach(x => { mud[x.fonte + "/" + x.chave] = null; });
      await window._update(window._ref(window._db), mud);
      const fora = new Set(l.filter(x => x.fonte === "itLogs").map(x => x.chave));
      if(inv) inv = inv.filter(x => !fora.has(x.chave));
      log("Registros de atividade apagados", `${num(n)} registro${n === 1 ? "" : "s"}${filtro ? " (" + filtro + ")" : ""} · cópia em CSV baixada antes`);
    } }).then(ok => { if(ok){ aviso(`${num(n)} registro${n === 1 ? "" : "s"} apagado${n === 1 ? "" : "s"}.`); S.gMostrar = PAGINA; pintarGeral(true); pintarBox(); } });
}

/* ══════════ Entrada (App._desenharPerfil) e repintura ══════════ */
function desenhar(uid, aba){
  const el = corpo(); if(!el) return;
  const novo = uid !== S.uid || !$("#ppCard", el);
  if(novo){
    S.uid = uid; S.abertos.clear(); S.gEv = ""; S.gBusca = ""; S.gMostrar = PAGINA;
    S.gQuem = souAdmin() && uid !== GT.sessao.uid ? uid : "";
  } else if(S.abertos.size && aba !== S.aba){ S.abertos.clear(); }
  S.aba = aba === "ativ" ? "ativ" : "sobre";
  const u = pessoa();
  topo(u);
  if(!u){ el.innerHTML = '<p class="vazio">Carregando…</p>'; return; }
  if(novo) montar();
  lerInventario(false);
  pintarCard(u); pintarBox(true); if(novo) pintarGeral(true);
}
// Os dados mudaram (lista de usuários, o próprio cadastro): redesenha o que está à vista
function repintar(){
  if(!aberto()) return;
  const u = pessoa(), el = corpo();
  topo(u);
  if(!u) return;
  if(!$("#ppCard", el)){ desenhar(S.uid, S.aba); return; }
  pintarCard(u); pintarBox(); pintarGeral();
}
// activityLog mudou (a casca ouve): só o painel e os números
let pendLogs = 0;
function logsMudaram(){
  if(!aberto() || pendLogs) return;
  pendLogs = setTimeout(() => { pendLogs = 0; if(!aberto()) return; pintarGeral(); if(S.aba === "ativ") pintarBox(); }, 150);
}
GT.perfil = { desenhar, repintar, logsMudaram, editando: () => S.abertos.size > 0, esc: () => escEdicao(), trocarMinhaSenha };
})();
