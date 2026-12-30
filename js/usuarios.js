/* ══════════════════════════════════════════════════════════
   Gestão TI — Configurações › Usuários (Grupos, Gerenciar e Permissões)
   Desenho do sistema de Termos (APLICATIVO TERMO/app.js: cfgUsuarios,
   cfgGerenciar, abrirUsuario, formUsuario e cfgPermissoes); a lógica é a do
   Gestão TI, a mesma de antes:
   - Perfis: Colaborador (valor "unidade" no banco: quem pede ao TI), Técnico,
     Supervisor e Administrador. Quem se cadastra no login fica "Aguardando
     aprovação"; bloqueado guarda o perfil de antes.
   - Administrador faz tudo; só ele dá ou tira o perfil Administrador, mexe na
     conta de outro administrador e muda as permissões. Ninguém muda o próprio
     usuário (as regras do banco também não deixam).
   - O que Técnico, Supervisor e Colaborador podem fazer vem da tabela de
     Permissões (GT.perms); o que vale só para uma pessoa (permissoes_pessoa)
     o administrador escolhe na janela dela, em "Editar acessos".
   - A lista de usuários vem do nó usuarios, que a casca já escuta
     (State.admins, js/script.js): abrir a aba não baixa a lista de novo.
   Também ficam aqui as janelas com faixa azul (GT.janela, GT.confirmar), que
   js/cfg_gerais.js (Gerais) usa.
   ══════════════════════════════════════════════════════════ */
(function(){
"use strict";
const GT = window.GT, $ = GT.$, esc = GT.esc;
const N = () => GT.nuvem;
const souAdmin = () => !!GT.sessao && GT.sessao.perfil === "admin";
const fmtData = d => d ? new Date(d).toLocaleDateString("pt-BR") : "—";
const log = (acao, detalhe) => { try { window.App && App._logActivity && App._logActivity("Configurações", acao, detalhe); } catch(e){} };
const aviso = (t, tipo) => { try { window.toast ? toast(t, tipo) : alert(t); } catch(e){} };
const semAcento = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const iniciais = nome => { const p = String(nome || "").trim().split(/\s+/).filter(Boolean); return p.length ? (Array.from(p[0])[0] + (p.length > 1 ? Array.from(p[p.length - 1])[0] : "")).toUpperCase() : "?"; };
GT.iniciais = iniciais;

// Unidades (nó units) e setores de cada unidade (unitSetores), que a casca escuta
const unidades = () => Object.entries((window.State && State.units) || {})
  .map(([id, nome]) => ({ id, nome: String(nome || "") })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
const nomeUnidade = id => (id && ((window.State && State.units) || {})[id]) || "";
const setoresDe = un => Object.entries(((window.State && State.unitSetores) || {})[un] || {})
  .map(([id, nome]) => ({ id, nome: String(nome || "") })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
const nomeSetor = (un, s) => (s && (((window.State && State.unitSetores) || {})[un] || {})[s]) || "";
GT.nomeUnidade = nomeUnidade; GT.setoresDe = setoresDe; GT.nomeSetor = nomeSetor;

/* ---------- Ícones (traço, como no sistema de Termos) ---------- */
const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICO = GT.ICO = {
  seta: svg('<path d="M9 6l6 6-6 6"/>'),
  predio: svg('<path d="M3 21h18M5 21V7l7-4 7 4v14M9 9h1M14 9h1M9 13h1M14 13h1M10 21v-4h4v4"/>'),
  setor: svg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
  chave: svg('<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L20 3M16 7l3 3M18 5l2 2"/>'),
  bloq: svg('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>'),
  desbloq: svg('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 017.9-1"/>'),
  lixo: svg('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/>'),
  lapis: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>'),
  mais: svg('<path d="M12 5v14M5 12h14"/>'),
  x: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>'),
  pessoas: svg('<path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>'),
  telas: svg('<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
  escudo: svg('<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z"/><path d="M9 12l2 2 4-4"/>')
};

/* ══════════ Janelas (pop-ups) com a faixa azul no topo ══════════
   GT.janela({titulo, sub, avatar, classe, fixa}) → {d, corpo, titulo(),
   subtitulo(), avatar(), fechar(), aoFechar(fn)}. Esc fecha a de cima;
   clicar fora fecha (menos as fixas: formulários); o X fecha. Nos três, se a
   pessoa mudou algum campo de um formulário, js/esc.js pergunta antes: Salvar
   ou Cancelar (j.fechar() do código fecha direto). Trocar de tela fecha todas
   (App._fecharJanelas). A camada usa .sx-modal: o Esc da casca sabe que há
   um pop-up aberto e não sai da tela. */
const janelas = [];
let seqJan = 0;
GT.janela = ({ titulo = "", sub = "", avatar = "", classe = "", fixa = false } = {}) => {
  const d = document.createElement("div"), n = "gtJanT" + (++seqJan), volta = document.activeElement;
  d.className = "sx-modal gt-jan-veu";
  d.innerHTML = `<div class="gt-jan ${esc(classe)}" role="dialog" aria-modal="true" aria-labelledby="${n}">
    <header class="jan-cab"><span class="jan-av" aria-hidden="true" hidden></span><div class="jan-tit"><h2 id="${n}"></h2><p class="jan-sub"></p></div>
      <button type="button" class="jan-x" title="Fechar" aria-label="Fechar">${ICO.x}</button></header>
    <div class="jan-corpo"></div></div>`;
  const h2 = d.querySelector("h2"), sp = d.querySelector(".jan-sub"), av = d.querySelector(".jan-av");
  const fns = [];
  const j = {
    d, corpo: d.querySelector(".jan-corpo"),
    titulo: t => { h2.textContent = t || ""; },
    subtitulo: s => { sp.textContent = s || ""; },
    avatar: t => { av.textContent = t || ""; av.hidden = !t; },
    aoFechar: fn => fns.push(fn),
    fechar: () => {
      const i = janelas.indexOf(j); if(i < 0) return;
      janelas.splice(i, 1);
      document.removeEventListener("keydown", tecla);
      d.remove();
      fns.forEach(fn => { try { fn(); } catch(e){ console.error("[janela]", e); } });
      if(volta && volta.isConnected && typeof volta.focus === "function") volta.focus();
    }
  };
  // Esc, X e clique fora: mudou algo num formulário? Pergunta antes de fechar
  const pedirFechar = () => { if(window.GTEsc) GTEsc.fechar(d.querySelector(".gt-jan"), j.fechar); else j.fechar(); };
  const tecla = e => {
    if(e.key !== "Escape" || e.defaultPrevented || janelas[janelas.length - 1] !== j) return;
    e.preventDefault();
    pedirFechar();
  };
  j.titulo(titulo); j.subtitulo(sub); j.avatar(avatar);
  document.body.appendChild(d);
  janelas.push(j);
  document.addEventListener("keydown", tecla);
  let fora = false;   // só fecha se o clique começou e terminou fora da janela
  d.addEventListener("pointerdown", e => { fora = e.target === d; });
  d.addEventListener("click", e => { if(!fixa && fora && e.target === d) pedirFechar(); });
  d.querySelector(".jan-x").onclick = pedirFechar;
  d.querySelector(".jan-x").focus();
  return j;
};
GT.fecharJanelas = () => janelas.slice().reverse().forEach(j => j.fechar());
GT.secaoJanela = (icone, titulo, conteudo) => `<section class="jan-sec"><h3 class="jan-sec-t">${icone}<span>${esc(titulo)}</span></h3><div class="jan-sec-c">${conteudo}</div></section>`;
// Interruptor (checkbox com cara de chave) e linha com título, explicação e chave
GT.tgl = (attrs, ligado, rotulo, travado) => `<input type="checkbox" class="tg" role="switch" ${attrs}${ligado ? " checked" : ""}${travado ? " disabled" : ""} aria-label="${esc(rotulo)}">`;
GT.linhaChave = (titulo, desc, chave) => `<div class="linha"><div class="linha-txt"><b>${esc(titulo)}</b><small>${esc(desc)}</small></div>${chave}</div>`;
/* Confirmação de algo que não se desfaz (apagar, bloquear…). `acao` é
   assíncrona: erro fica escrito na janela; sem erro, a janela fecha.
   Devolve uma promessa: true se confirmou e deu certo. */
GT.confirmar = ({ titulo, sub = "", texto, alerta = "", botao, acao, perigo = true, icone = ICO.lixo }) => new Promise(res => {
  const j = GT.janela({ titulo, sub, classe: "jan-p" });
  j.corpo.innerHTML = `<p class="jan-txt"></p><div class="jan-alerta"></div><div class="jan-err" role="alert"></div>
    <div class="jan-acoes"><button type="button" class="tb-b sec" data-volta>Voltar</button><button type="button" class="tb-b${perigo ? " perigo-f" : ""}" data-ok>${icone}<span></span></button></div>`;
  j.corpo.querySelector(".jan-txt").textContent = texto;
  j.corpo.querySelector(".jan-alerta").textContent = alerta;
  j.corpo.querySelector("[data-ok] span").textContent = botao;
  let ok = false;
  j.aoFechar(() => res(ok));
  j.corpo.querySelector("[data-volta]").onclick = j.fechar;
  j.corpo.querySelector("[data-ok]").onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try { if(acao) await acao(); ok = true; j.fechar(); }
    catch(err){ j.corpo.querySelector(".jan-err").textContent = "Não foi possível concluir: " + N().msgErro(err); b.disabled = false; }
  };
});

/* ══════════ Quem pode o quê ══════════ */
// Exceções por pessoa de todo mundo (só o administrador lê; os outros veem o padrão do perfil)
let pessoas = {}, pessoasLidas = false;
const pessoaDe = uid => pessoas[uid] || {};
async function lerPessoas(){
  if(!souAdmin()) return;
  try { pessoas = (await N().acessosTodos()) || {}; } catch(e){ pessoas = {}; }
  pessoasLidas = true;
}
const lista = () => Object.values((window.State && State.admins) || {}).filter(u => u && u.uid)
  .sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR"));
const acha = uid => ((window.State && State.admins) || {})[uid] || null;
const chegou = () => !!(window.State && State._adminsChegaram);
// Pode f de fato? Perfil + exceções da pessoa. Aguardando aprovação e Bloqueado não entram em nada.
const podeU = (u, f) => u.perfil === "admin" || (!!GT.NIVEIS[u.perfil] && GT.podeComo(u.perfil, pessoaDe(u.uid), f));
const temSolic = u => podeU(u, "area_solicitacoes");
const semUnidade = u => u.perfil !== "admin" && temSolic(u) && !u.unidade;
// Perfil "de verdade" de quem está bloqueado (o de antes do bloqueio)
const perfilBase = u => u.perfil === "bloqueado" ? (GT.NIVEIS[u.perfil_antes] ? u.perfil_antes : "unidade") : u.perfil;
// O que a pessoa logada pode fazer com o usuário u
function acoes(u){
  const eu = GT.sessao.uid === u.uid, adm = souAdmin();
  if(eu) return { senha: true, eu: true };                 // ninguém muda o próprio usuário
  if(perfilBase(u) === "admin" && !adm) return {};
  // Perfil, unidade e aprovar cadastro novo: só o Administrador, aqui em Configurações
  // (pedido de 29/12; as regras do banco conferem). Quem tem "Editar usuário" muda o
  // setor e, no Perfil da pessoa, o nome — de quem já foi aprovado.
  const editaDados = adm || (GT.pode("usuarios_aprovar") && u.perfil !== "pendente");
  const a = {
    nivel: adm,
    unidade: adm,
    setor: editaDados,
    nome: editaDados,
    bloquear: (adm || GT.pode("usuarios_bloquear")) && u.perfil !== "pendente",
    senha: adm || GT.pode("usuarios_redefinir_senha"),
    acessos: adm && perfilBase(u) !== "admin" && u.perfil !== "pendente",
    apagar: adm || (u.perfil === "unidade" && GT.pode("usuarios_apagar_unidade")) || (u.perfil === "tecnico" && GT.pode("usuarios_apagar_tecnico")) || (u.perfil === "supervisor" && GT.pode("usuarios_apagar_supervisor")) || ((u.perfil === "pendente" || u.perfil === "bloqueado") && GT.pode("usuarios_aprovar"))
  };
  a.editar = a.nivel || a.unidade || a.setor || a.bloquear || a.acessos;
  return a;
}
GT.acoesUsuario = acoes;   // Gerais › Unidades (vincular) usa
// Perfis que a pessoa logada pode dar
const niveisQuePosso = () => souAdmin() ? ["admin", "supervisor", "tecnico", "unidade"] : ["supervisor", "tecnico", "unidade"];
GT.niveisQuePosso = niveisQuePosso;

/* ══════════ Cartões e grupos (Grupos e a equipe da unidade) ══════════ */
const GRUPOS = [["pendente", "Aguardando aprovação", false], ["admin", "Administradores", true], ["supervisor", "Supervisores", true],
  ["tecnico", "Técnicos", true], ["unidade", "Colaboradores", true], ["bloqueado", "Bloqueados", false]];
const perfilTxt = p => GT.PERFIL_TXT[p] || p || "—";
// Status do usuário (como no sistema de Termos): verde ativo, amarelo aguardando, vermelho bloqueado
const pilulaStatus = u => u.perfil === "pendente" ? '<span class="su pend">Aguardando</span>'
  : u.perfil === "bloqueado" ? '<span class="su desat">Bloqueado</span>' : '<span class="su ok">Ativo</span>';
GT.pilulaStatus = pilulaStatus;
// Etiquetas embaixo do nome: perfil, unidade, setor e (com `comStatus`) o status.
// Com o status, o perfil não se repete: bloqueado mostra o perfil de antes e o
// pendente fica só com "Aguardando".
function chips(u, comStatus){
  const pf = comStatus ? (u.perfil === "pendente" ? "" : perfilBase(u)) : u.perfil;
  const un = nomeUnidade(u.unidade), st = nomeSetor(u.unidade, u.setor);
  const uni = un ? `<span class="uc-chip">${ICO.predio}${esc(un)}</span>`
    : u.unidade ? '<span class="uc-chip av">unidade apagada</span>' : semUnidade(u) ? '<span class="uc-chip av">sem unidade</span>' : "";
  return `<span class="uc-chips">${pf ? `<span class="uc-nivel ${esc(pf)}">${esc(perfilTxt(pf))}</span>` : ""}${uni}${st ? `<span class="uc-chip">${ICO.setor}${esc(st)}</span>` : ""}${comStatus ? pilulaStatus(u) : ""}</span>`;
}
function cartao(u){
  const eu = GT.sessao.uid === u.uid, p = esc(u.perfil);
  return `<button type="button" class="uc ${p}${u.perfil === "bloqueado" ? " fora" : ""}" data-uid="${esc(u.uid)}" data-ac="ver" aria-label="${esc(u.nome)}: ver acessos e ações">
    <span class="uc-av ${p}" aria-hidden="true">${esc(iniciais(u.nome))}</span>
    <span class="uc-txt"><span class="uc-nome">${esc(u.nome)}${eu ? " <small>(você)</small>" : ""}</span><span class="uc-mail">${esc(u.email)}</span>${chips(u)}</span>${ICO.seta}</button>`;
}
// Um grupo por perfil. Sem busca nem filtro, mostra os 4 perfis mesmo vazios.
function grupos(l, mostrarVazios){
  return GRUPOS.map(([p, nome, fixo]) => {
    const g = l.filter(u => u.perfil === p);
    if(!g.length && !(mostrarVazios && fixo)) return "";
    return `<section class="ug" data-grupo="${esc(p)}"><h3 class="ug-t">${esc(nome)}<span class="ug-n">${g.length}</span></h3>
      ${g.length ? `<div class="uc-grade">${g.map(cartao).join("")}</div>` : '<p class="ug-vazio">Nenhum usuário neste grupo.</p>'}</section>`;
  }).join("");
}
GT.gruposUsuarios = grupos;
const naBusca = (u, q) => !q || semAcento([u.nome, u.email, nomeUnidade(u.unidade), nomeSetor(u.unidade, u.setor), perfilTxt(u.perfil)].join(" ")).includes(q);
function avisoTopo(l){
  const nPend = l.filter(u => u.perfil === "pendente").length, nSem = l.filter(semUnidade).length;
  const adm = souAdmin();   // perfil e unidade: só o Administrador escolhe
  return [nPend ? `${nPend === 1 ? "1 cadastro aguardando" : nPend + " cadastros aguardando"} aprovação: ${adm ? "escolha o perfil na janela da pessoa ou em Gerenciar." : "quem aprova é o Administrador."}` : "",
    nSem ? `${nSem === 1 ? "1 usuário está" : nSem + " usuários estão"} com a Área de Solicitações sem unidade: sem ela a pessoa não consegue fazer pedidos.${adm ? "" : " Quem escolhe a unidade é o Administrador."}` : ""].filter(Boolean).join(" ");
}

/* ══════════ Usuários › Grupos ══════════ */
function desenharGrupos(){
  const sec = $("#cfg-sec-grupos"); if(!sec) return;
  if(!sec.dataset.feito){
    sec.dataset.feito = "1";
    sec.innerHTML = `<p class="tc-aviso" id="uAviso"></p>
      <div class="tc-filtros"><input id="uBusca" type="search" placeholder="Buscar por nome, e-mail, unidade ou setor" aria-label="Buscar usuário" autocomplete="off">
        <select id="uFiltro" aria-label="Perfil"><option value="">Todos os perfis</option>${GRUPOS.map(([p]) => `<option value="${esc(p)}">${esc(perfilTxt(p))}</option>`).join("")}</select>
        <small id="uConta" aria-live="polite"></small></div>
      <div id="uGrupos" class="ugs"><p class="ug-vazio">Carregando…</p></div>
      <p class="tc-hint">Clique num usuário para ver os acessos, mudar o perfil ou a unidade, enviar o link de senha nova, bloquear ou apagar.${GT.pode("usuarios_criar") ? " Para cadastrar um usuário, use Gerenciar." : ""}</p>`;
    $("#uBusca").addEventListener("input", desenharGrupos);
    $("#uFiltro").addEventListener("change", desenharGrupos);
  }
  const el = $("#uGrupos");
  if(!chegou()){ el.innerHTML = '<p class="ug-vazio">Carregando…</p>'; return; }
  const todos = lista(), q = semAcento($("#uBusca").value.trim()), f = $("#uFiltro").value;
  const l = todos.filter(u => naBusca(u, q) && (!f || u.perfil === f));
  $("#uConta").textContent = `${l.length} de ${todos.length} usuário${todos.length === 1 ? "" : "s"}`;
  $("#uAviso").textContent = avisoTopo(todos);
  el.innerHTML = grupos(l, !q && !f) || '<p class="ug-vazio">Nenhum usuário nesta busca.</p>';
}

/* ══════════ Usuários › Gerenciar (lista com etiquetas, como no sistema de Termos) ══════════
   Uma linha por pessoa: nome e e-mail e, embaixo, as etiquetas de perfil,
   unidade, setor e status. Editar e apagar no fim da linha; o nome abre a janela. */
function desenharGerenciar(){
  const sec = $("#cfg-sec-gerenciar"); if(!sec) return;
  if(!sec.dataset.feito){
    sec.dataset.feito = "1";
    sec.innerHTML = `<p class="tc-aviso" id="mAviso"></p>
      <section class="tc-card"><div class="tc-lh"><h3>Gerenciar usuários</h3>${GT.pode("usuarios_criar") ? `<button type="button" class="tb-b" id="uNovo">${ICO.mais} Novo usuário</button>` : ""}</div>
      <p class="tc-hint">Todos os usuários do sistema. Edite ou apague em cada linha; clique no nome para ver os acessos e as ações. O nome muda no Perfil da pessoa.</p>
      <div class="tc-filtros"><input id="mBusca" type="search" placeholder="Buscar por nome, e-mail, unidade ou setor" aria-label="Buscar usuário" autocomplete="off"><small id="mConta" aria-live="polite"></small></div>
      <div id="mTabela"><p class="ug-vazio">Carregando…</p></div></section>`;
    $("#mBusca").addEventListener("input", desenharGerenciar);
    const nv = $("#uNovo"); if(nv) nv.addEventListener("click", () => formUsuario(null));
  }
  const el = $("#mTabela");
  if(!chegou()){ el.innerHTML = '<p class="ug-vazio">Carregando…</p>'; return; }
  const todos = lista(), q = semAcento($("#mBusca").value.trim()), l = todos.filter(u => naBusca(u, q));
  $("#mConta").textContent = `${l.length} de ${todos.length} usuário${todos.length === 1 ? "" : "s"}`;
  $("#mAviso").textContent = avisoTopo(todos);
  if(!l.length){ el.innerHTML = `<p class="ug-vazio">${todos.length ? "Nenhum usuário nesta busca." : "Nenhum usuário cadastrado ainda."}</p>`; return; }
  el.innerHTML = `<ul class="linhas ul-lista" id="mTb">${l.map(u => {
    const a = acoes(u), eu = !!a.eu, p = esc(u.perfil);
    const trava = eu ? ' disabled title="Você não pode alterar nem apagar o próprio usuário. Peça a outro administrador."' : "";
    return `<li class="linha${u.perfil === "bloqueado" ? " fora" : ""}" data-uid="${esc(u.uid)}">
      <span class="uc-av ${p}" aria-hidden="true">${esc(iniciais(u.nome))}</span>
      <button type="button" class="linha-txt ul-abre" data-ac="ver" aria-label="${esc(u.nome)}: ver acessos e ações"><b>${esc(u.nome)}${eu ? " <small>(você)</small>" : ""}</b><small>${esc(u.email)}</small>${chips(u, true)}</button>
      <div class="linha-acoes"><button type="button" class="tc-ic" data-ac="editar" aria-label="Editar ${esc(u.nome)}"${trava || (a.editar ? ' title="Editar usuário"' : ' disabled title="Sem permissão para editar este usuário"')}>${ICO.lapis}</button>
        <button type="button" class="tc-ic perigo" data-ac="apagar" aria-label="Apagar ${esc(u.nome)}"${trava || (a.apagar ? ' title="Apagar usuário"' : ' disabled title="Sem permissão para apagar este usuário"')}>${ICO.lixo}</button></div></li>`;
  }).join("")}</ul>`;
}

/* ══════════ Usuários › Permissões ══════════ */
const PERFIS_PERM = ["supervisor", "tecnico", "unidade"];   // o administrador tem tudo, fixo
const DESC_PERFIL = {
  admin: "Acesso total: as duas áreas, todas as abas, os usuários, as permissões e as Configurações padrão.",
  supervisor: "Acompanha e cuida do sistema: módulos, cadastros e usuários, conforme as permissões abaixo.",
  tecnico: "Trabalha nos módulos Financeiro e Inventário, conforme as permissões abaixo.",
  unidade: "Faz pedidos ao TI na Área de Solicitações, para a unidade do cadastro dele."
};
const MOD_PERMS = new Set(GT.MODULOS.map(m => m.perm));
const funcoesPainel = () => GT.FUNCOES.filter(([k]) => !MOD_PERMS.has(k));
// Nome legível de uma função, para o log: "Financeiro › Solicitações (editar)"
function rotulo(f){
  const ar = GT.AREAS.find(([k]) => k === f); if(ar) return ar[1];
  const x = GT.ABA_DE[f]; if(x) return `${x.m.nome} › ${x.a.nome} (${x.tipo})`;
  const m = GT.MODULOS.find(m => m.perm === f); if(m) return `${m.nome} (módulo inteiro)`;
  const fn = GT.FUNCOES.find(([k]) => k === f); return fn ? fn[1] : f;
}
const notaAba = a => a.soAdmin ? "Começa liberada só para administrador."
  : a.semAba ? "Não é aba do menu: mostra e deixa trocar essas senhas no Dashboard." : "";
// Travada = não vale enquanto a de cima estiver desligada (área, módulo, ver)
function travada(n, f){
  if(GT.ehArea(f)) return false;
  if(!GT.permNivel(n, "area_sistema")) return true;
  const x = GT.ABA_DE[f];
  if(x){ if(!GT.permNivel(n, x.m.perm)) return true; if(x.tipo === "editar" && !GT.permNivel(n, x.a.k + "_ver")) return true; }
  return false;
}
// Linhas da tabela: [função, nome, explicação, é aba?]; null = título de grupo
function linhasPerm(){
  const l = [["Áreas de acesso"]];
  GT.AREAS.forEach(([k, nome, exp]) => l.push([k, nome, exp]));
  l.push(["Painel geral"]);
  funcoesPainel().forEach(([k, nome, , exp]) => l.push([k, nome, exp]));
  GT.MODULOS.forEach(m => {
    const fn = GT.FUNCOES.find(([k]) => k === m.perm);
    l.push([m.nome]);
    l.push([m.perm, "Abrir o módulo", (fn ? fn[3] + " " : "") + "Desligado, o módulo some do menu com todas as abas."]);
    m.abas.forEach(a => {
      l.push([a.k + "_ver", a.nome + " · ver", notaAba(a), true]);
      if(a.editar) l.push([a.k + "_editar", a.nome + " · editar", "", true]);
    });
  });
  return l;
}
function corpoPerm(){
  const cel = (n, f, nome) => { const t = travada(n, f); return `<td>${GT.tgl(`data-nivel="${esc(n)}" data-func="${esc(f)}"`, !t && GT.permNivel(n, f), GT.NIVEIS[n] + ": " + nome, t)}</td>`; };
  const fixoAdm = nome => `<td>${GT.tgl("", true, "Administrador: " + nome, true)}</td>`;
  return linhasPerm().map(([f, nome, exp, aba]) => nome === undefined
    ? `<tr class="grupo"><th colspan="5">${esc(f)}</th></tr>`
    : `<tr data-k="${esc(f)}"><td${aba ? ' class="aba"' : ""}><b>${esc(nome)}</b>${exp ? `<small>${esc(exp)}</small>` : ""}</td>${fixoAdm(nome)}${PERFIS_PERM.map(n => cel(n, f, nome)).join("")}</tr>`).join("")
    + `<tr class="grupo"><th colspan="5">Só administrador (fixo)</th></tr>` + GT.FUNCOES_ADMIN.map(([t, e]) =>
      `<tr><td><b>${esc(t)}</b><small>${esc(e)}</small></td>${fixoAdm(t)}${PERFIS_PERM.map(n => `<td>${GT.tgl("", false, GT.NIVEIS[n] + ": " + t, true)}</td>`).join("")}</tr>`).join("");
}
function desenharPermissoes(){
  const sec = $("#cfg-sec-permissoes"); if(!sec || !souAdmin()) return;
  if(!sec.dataset.feito){
    sec.dataset.feito = "1";
    sec.innerHTML = `<div class="perfis">${["admin"].concat(PERFIS_PERM).map(p => `<div class="perfil-c"><span class="u-av ${esc(p)}" aria-hidden="true">${ICO.user}</span>
        <div><b>${esc(GT.NIVEIS[p])}</b><small>${esc(DESC_PERFIL[p])}</small><span class="perfil-n" data-n="${esc(p)}"></span></div></div>`).join("")}</div>
      <section class="tc-card"><h3>Permissões por perfil</h3>
        <p class="tc-hint">Ligue ou desligue o que cada perfil pode fazer, começando pelas áreas: quem tem as duas escolhe ao entrar; quem tem uma só entra direto nela. Vale na hora para todos com esse perfil. O Administrador tem tudo, sempre. Uma aba só vale com o módulo ligado, e "editar" só com o "ver". O que vale só para uma pessoa fica na janela dela, em "Editar acessos".</p>
        <div class="tbw"><table class="tb perm" id="tbPerm"><thead><tr><th>Permissão</th><th>Administrador</th>${PERFIS_PERM.map(n => `<th>${esc(GT.NIVEIS[n])}</th>`).join("")}</tr></thead><tbody></tbody></table></div>
        <div class="perm-pe"><button type="button" class="tb-b sec" id="permPad">Voltar às permissões padrão</button><span class="perm-msg" id="permMsg" role="status"></span></div></section>`;
    $("#tbPerm").addEventListener("change", mudouPerm);
    $("#permPad").addEventListener("click", voltarPadrao);
  }
  const foco = document.activeElement && document.activeElement.closest && document.activeElement.closest("#tbPerm [data-func]");
  const fk = foco ? [foco.dataset.nivel, foco.dataset.func] : null;
  $("#tbPerm tbody").innerHTML = corpoPerm();
  if(fk){ const e = $(`#tbPerm [data-nivel="${CSS.escape(fk[0])}"][data-func="${CSS.escape(fk[1])}"]`); if(e) e.focus(); }
  const todos = lista();
  ["admin"].concat(PERFIS_PERM).forEach(p => { const el = sec.querySelector(`[data-n="${p}"]`); if(!el) return;
    const n = todos.filter(u => u.perfil === p).length; el.textContent = chegou() ? `${n} usuário${n === 1 ? "" : "s"}` : ""; });
}
const msgPerm = (t, erro) => { const m = $("#permMsg"); if(!m) return; m.textContent = t; m.className = "perm-msg" + (erro ? " erro" : ""); clearTimeout(m._t); m._t = setTimeout(() => { m.textContent = ""; }, 3000); };
async function mudouPerm(e){
  const c = e.target; if(!c.dataset || !c.dataset.func) return;
  const n = c.dataset.nivel, f = c.dataset.func, v = c.checked;
  c.disabled = true;
  try {
    await N().definirPermissao(n, f, v);
    (GT.perms[n] = GT.perms[n] || {})[f] = v;
    log("Permissão alterada", `Perfil ${GT.NIVEIS[n]} · ${rotulo(f)}: ${v ? "liberado" : "bloqueado"}`);
    msgPerm(`✓ ${GT.NIVEIS[n]}: ${v ? "liberado" : "bloqueado"} · ${rotulo(f)}`);
  } catch(err){ c.checked = !v; msgPerm(N().msgErro(err), true); }
  desenharPermissoes();   // liga ou trava o que depende desta (abas do módulo, editar da aba)
}
function voltarPadrao(){
  GT.confirmar({ titulo: "Voltar às permissões padrão", botao: "Voltar ao padrão", perigo: false, icone: ICO.escudo,
    texto: "As permissões de Supervisor, Técnico e Colaborador (áreas e abas) voltam ao padrão. O que vale só para uma pessoa e as Configurações padrão continuam como estão.",
    acao: async () => {
      const cheia = GT.tabelaCompleta(GT.PERMS_PADRAO);
      if(GT.colaboradorDireto()) cheia.unidade.solicitacoes_direto = true;   // é de Gerais, não é permissão
      await N().salvarPermissoes(cheia); GT.perms = cheia;
      log("Permissões voltaram ao padrão", "");
    } }).then(ok => { if(ok){ desenharPermissoes(); msgPerm("✓ Permissões no padrão"); } });
}

/* ══════════ Janela do usuário: acessos e ações ══════════ */
// Só o ícone: V verde (pode) ou X vermelho (não pode); o texto fica para o leitor de tela e na dica do mouse
const pill = s => `<span class="ua-p ${s ? "sim" : "nao"}" title="${s ? "Pode" : "Não pode"}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${s ? "M3.5 8.5l3 3 6-7" : "M4.5 4.5l7 7M11.5 4.5l-7 7"}"/></svg><span class="au-oculto">${s ? "Pode" : "Não pode"}</span></span>`;
const AREA_DESC = { area_sistema: "Entra no painel: Dashboard, Financeiro, Inventário e Configurações", area_solicitacoes: "Faz pedidos ao TI" };
function areaCard(u, k, nome){
  const s = podeU(u, k), un = nomeUnidade(u.unidade);
  const txt = !s ? "Sem acesso" : k !== "area_solicitacoes" ? AREA_DESC[k] : un ? "Pedidos da " + un : "Liberada, mas falta escolher a unidade";
  // Só a cor (verde com acesso, vermelho sem) e o nome; o texto de baixo diz o que vale
  return `<div class="ua-i ${s ? "sim" : "nao"}"><b>${esc(nome)}</b><span>${esc(txt)}</span></div>`;
}
function acessosHtml(u){
  if(u.perfil === "admin") return `<div class="ua">${GT.AREAS.map(([k, nome]) => areaCard(u, k, nome)).join("")}</div><p class="ua-nota">Administrador tem acesso a tudo: as duas áreas, todas as abas e todas as funções.</p>`;
  if(u.perfil === "pendente") return '<p class="ua-nota">Aguardando aprovação: ainda não entra em nada. Escolha um perfil acima para liberar o acesso.</p>';
  if(u.perfil === "bloqueado") return `<p class="ua-nota">Bloqueado: não entra em nada até ser desbloqueado. O perfil de antes era ${esc(perfilTxt(perfilBase(u)))}.</p>`;
  const areas = `<div class="ua">${GT.AREAS.map(([k, nome]) => areaCard(u, k, nome)).join("")}</div>`;
  if(!podeU(u, "area_sistema")) return areas + '<p class="ua-nota">Sem a Área do Sistema, a pessoa não abre o painel (Dashboard, Financeiro, Inventário e Configurações).</p>';
  const grupo = (titulo, itens) => `<div class="ua-g"><b>${esc(titulo)}</b><ul>${itens.map(([nome, f]) => `<li><span>${esc(nome)}</span>${pill(podeU(u, f))}</li>`).join("")}</ul></div>`;
  const mods = GT.MODULOS.map(m => {
    const itens = [["Abrir o módulo", m.perm]];
    if(podeU(u, m.perm)) m.abas.forEach(a => { itens.push([a.nome, a.k + "_ver"]); if(a.editar) itens.push([a.nome + " · editar", a.k + "_editar"]); });
    return grupo(m.nome, itens);
  }).join("");
  return areas + `<div class="ua-gs">${grupo("Painel geral", funcoesPainel().map(([k, nome]) => [nome, k]))}${mods}</div>`;
}
let janU = null;   // {uid, j}: janela do usuário aberta
function abrirUsuario(uid){
  const u = acha(uid); if(!u) return;
  if(janU) janU.j.fechar();
  const j = GT.janela({ classe: "jan-u jan-usr" });
  janU = { uid, j };
  j.aoFechar(() => { if(janU && janU.j === j) janU = null; });
  j.corpo.addEventListener("change", mudouNaJanela);
  j.corpo.addEventListener("click", clicouNaJanela);
  pintarUsuario();
  if(souAdmin() && !pessoasLidas) lerPessoas().then(() => pintarUsuario());
}
GT.abrirUsuario = abrirUsuario;
function okJanela(t, erro){
  const s = janU && janU.j.corpo.querySelector(".ud-ok"); if(!s) return;
  s.textContent = t; s.style.color = erro ? "var(--tc-bad)" : ""; clearTimeout(s._t); s._t = setTimeout(() => { s.textContent = ""; }, 4000);
}
function pintarUsuario(){
  if(!janU) return;
  const u = acha(janU.uid); if(!u){ janU.j.fechar(); return; }
  const j = janU.j, a = acoes(u), eu = !!a.eu, at = `data-uid="${esc(u.uid)}"`;
  const foco = document.activeElement && j.corpo.contains(document.activeElement) ? (document.activeElement.dataset.campo || document.activeElement.dataset.ac) : "";
  j.titulo(u.nome + (eu ? " (você)" : "")); j.avatar(iniciais(u.nome));
  // e-mail · perfil · status, como no sistema de Termos (bloqueado mostra o perfil de antes)
  j.subtitulo(u.perfil === "pendente" ? `${u.email} · Aguardando aprovação` : `${u.email} · ${perfilTxt(perfilBase(u))} · ${u.perfil === "bloqueado" ? "Bloqueado" : "Ativo"}`);
  const ops = [...new Set([...(u.perfil === "pendente" ? ["pendente"] : []), ...(u.perfil === "bloqueado" ? ["bloqueado"] : []), ...niveisQuePosso(), u.perfil])];
  const perf = a.nivel ? `<select ${at} data-campo="perfil" aria-label="Perfil de ${esc(u.nome)}">${ops.map(v => `<option value="${esc(v)}"${v === u.perfil ? " selected" : ""}${v === "bloqueado" ? " disabled" : ""}>${esc(perfilTxt(v))}</option>`).join("")}</select>`
    : `<span class="uc-nivel ${esc(u.perfil)}">${esc(perfilTxt(u.perfil))}</span>`;
  const lu = unidades(), falta = u.unidade && !lu.some(x => x.id === u.unidade);
  const un = a.unidade ? `<select ${at} data-campo="unidade" aria-label="Unidade de ${esc(u.nome)}"><option value="">— sem unidade —</option>${lu.map(x => `<option value="${esc(x.id)}"${x.id === u.unidade ? " selected" : ""}>${esc(x.nome)}</option>`).join("")}${falta ? `<option value="${esc(u.unidade)}" selected>(unidade apagada)</option>` : ""}</select>`
    : `<b>${esc(nomeUnidade(u.unidade) || "—")}</b>`;
  const st = nomeSetor(u.unidade, u.setor);
  j.corpo.innerHTML = `<div class="ud">
      <div class="ud-c"><span>Perfil</span>${perf}</div>
      <div class="ud-c"><span>Unidade</span>${un}${st ? `<small>Setor: ${esc(st)}</small>` : ""}</div>
      <div class="ud-c"><span>Status</span><b>${pilulaStatus(u)}</b></div>
      <div class="ud-c"><span>Cadastro</span><b>${esc(fmtData(u.criado_em))}</b></div>
      <div class="ud-c"><span>Atividade</span><button type="button" class="ud-link" ${at} data-ac="perfil">Ver perfil e atividade</button></div></div>
    <section class="ud-sec"><div class="ud-sec-cab"><h3>Acessos</h3>${a.editar ? `<button type="button" class="tb-b sec" ${at} data-ac="editar">${ICO.lapis} Editar acessos</button>` : ""}</div>
      ${acessosHtml(u)}
      ${u.perfil === "admin" || !GT.NIVEIS[u.perfil] ? "" : `<p class="ua-nota">As permissões vêm do perfil ${esc(perfilTxt(u.perfil))} e valem para todos com esse perfil${souAdmin() ? ': mude em <button type="button" data-ac="permissoes">Permissões</button>. O que vale só para esta pessoa fica em “Editar acessos”.' : ". As escolhas só desta pessoa o administrador vê."}</p>`}</section>
    <div class="ud-pe"><span class="ud-ok" role="status"></span><div class="ud-bts">
      ${a.senha ? `<button type="button" class="tb-b sec" ${at} data-ac="senha" title="${eu ? "Troque a sua senha informando a senha atual" : "Manda para o e-mail da pessoa o link para criar uma senha nova (vale 1 hora)"}">${ICO.chave} ${eu ? "Alterar senha" : "Redefinir senha"}</button>` : ""}
      ${a.bloquear ? (u.perfil === "bloqueado" ? `<button type="button" class="tb-b sec" ${at} data-ac="desbloquear">${ICO.desbloq} Desbloquear</button>` : `<button type="button" class="tb-b sec bloq" ${at} data-ac="bloquear">${ICO.bloq} Bloquear</button>`) : ""}
      ${a.apagar ? `<button type="button" class="tb-b sec perigo" ${at} data-ac="apagar">${ICO.lixo} Apagar</button>` : ""}
      ${!a.senha && !a.bloquear && !a.apagar ? '<span class="tc-hint">Nenhuma ação liberada para você neste usuário.</span>' : ""}</div></div>`;
  if(foco){ const e = j.corpo.querySelector(`[data-campo="${CSS.escape(foco)}"], [data-ac="${CSS.escape(foco)}"]`); if(e) e.focus(); }
}
// Perfil e unidade mudam direto na janela (como no sistema de Termos)
async function mudouNaJanela(e){
  const t = e.target, u = janU && acha(janU.uid); if(!u || !t.dataset.campo) return;
  try {
    if(t.dataset.campo === "perfil"){
      const novo = t.value;
      if(novo === u.perfil || novo === "pendente" || novo === "bloqueado"){ t.value = u.perfil; return; }
      if(!(await podeTrocarPerfil(u, novo))){ t.value = u.perfil; return; }
      t.disabled = true;
      await N().definirPerfil(u.uid, novo);
      log(u.perfil === "pendente" ? "Cadastro aprovado" : "Perfil alterado", `${u.nome}: ${perfilTxt(u.perfil)} → ${perfilTxt(novo)}`);
      okJanela("✓ perfil salvo");
      if(novo !== "admin" && GT.podeComo(novo, pessoaDe(u.uid), "area_solicitacoes") && !u.unidade) okJanela("✓ perfil salvo. Escolha também a unidade: sem ela a pessoa não faz pedidos.");
    } else if(t.dataset.campo === "unidade"){
      const v = t.value, campos = { unidade: v || null };
      if(u.setor && !nomeSetor(v, u.setor)) campos.setor = null;   // o setor é da unidade: trocou, sai
      t.disabled = true;
      await N().salvarUsuario(u.uid, campos);
      log("Unidade do usuário alterada", `${u.nome}: ${nomeUnidade(v) || "—"}`);
      okJanela("✓ unidade salva");
    }
  } catch(err){ t.disabled = false; okJanela(N().msgErro(err), true); pintarUsuario(); }
}
// Dar ou tirar o perfil Administrador: só administrador, com confirmação; nunca o último
async function podeTrocarPerfil(u, novo){
  const antes = perfilBase(u);
  if((novo === "admin" || antes === "admin") && !souAdmin()){ okJanela("Só um administrador dá ou tira o perfil Administrador.", true); return false; }
  if(antes === "admin" && novo !== "admin"){
    if(lista().filter(x => perfilBase(x) === "admin" && x.perfil !== "bloqueado").length < 2){ okJanela("Este é o único administrador. Dê o perfil Administrador a outra pessoa antes.", true); return false; }
    return GT.confirmar({ titulo: "Tirar o perfil Administrador", sub: `${u.nome} · ${u.email}`, botao: "Tirar o perfil", perigo: false, icone: ICO.user,
      texto: `${u.nome} passa a ter só o que o perfil ${perfilTxt(novo)} permite em Permissões.` });
  }
  if(novo === "admin" && antes !== "admin")
    return GT.confirmar({ titulo: "Dar o perfil Administrador", sub: `${u.nome} · ${u.email}`, botao: "Dar o perfil Administrador", perigo: false, icone: ICO.user,
      texto: `${u.nome} passa a poder tudo, inclusive mexer em usuários, permissões e Configurações padrão.` });
  return true;
}
function clicouNaJanela(e){
  const b = e.target.closest("button[data-ac]"); if(!b || b.disabled) return;
  const u = janU && acha(janU.uid); if(!u) return;
  const ac = b.dataset.ac;
  if(ac === "perfil"){ janU.j.fechar(); window.App && App.abrirPerfil && App.abrirPerfil(u.uid); }
  else if(ac === "senha" && GT.sessao.uid === u.uid && GT.perfil && GT.perfil.trocarMinhaSenha){ janU.j.fechar(); GT.perfil.trocarMinhaSenha(); }
  else if(ac === "permissoes"){ janU.j.fechar(); window.App && App.ir && App.ir("configuracoes/usuarios/permissoes"); }
  else if(ac === "editar"){ janU.j.fechar(); formUsuario(u); }
  else acaoUsuario(ac, u);
}
// Redefinir senha, bloquear, desbloquear e apagar (da janela e da tabela de Gerenciar)
function acaoUsuario(ac, u){
  const sub = `${u.nome} · ${u.email}`;
  if(ac === "senha") return GT.confirmar({ titulo: GT.sessao.uid === u.uid ? "Trocar minha senha" : "Redefinir senha", sub, botao: "Enviar o link", perigo: false, icone: ICO.chave,
    texto: `Enviar para ${u.email} o e-mail "Gestão TI · LAMIC" com o link para criar uma senha nova? O link vale por 1 hora. A senha atual continua valendo até a pessoa criar a nova.`,
    alerta: "Peça para olhar também a caixa de spam. Depois de criar a senha, é só clicar em “Continuar” e entrar.",
    acao: async () => { await N().redefinir(u.email); log("Redefinição de senha enviada", `${u.nome} (${u.email})`); } })
    .then(ok => { if(ok){ okJanela("✓ link enviado"); aviso(`Link de senha nova enviado para ${u.email}.`); } });
  if(ac === "bloquear") return GT.confirmar({ titulo: "Bloquear usuário", sub, botao: "Bloquear", icone: ICO.bloq,
    texto: "A pessoa perde o acesso ao sistema na hora, até ser desbloqueada. O cadastro e o que ela fez continuam guardados.",
    acao: async () => { await N().bloquear(u.uid, u.perfil); log("Usuário bloqueado", u.nome); } })
    .then(ok => { if(ok) okJanela("✓ usuário bloqueado"); });
  if(ac === "desbloquear"){
    const volta = u.perfil_antes && GT.NIVEIS[u.perfil_antes] && (u.perfil_antes !== "admin" || souAdmin()) ? u.perfil_antes : "unidade";
    return N().definirPerfil(u.uid, volta).then(() => { log("Usuário desbloqueado", u.nome); okJanela("✓ usuário desbloqueado"); }, err => okJanela(N().msgErro(err), true));
  }
  if(ac === "apagar") return GT.confirmar({ titulo: "Apagar usuário", sub, botao: "Apagar usuário",
    texto: "A pessoa perde o acesso na hora e sai da lista. O que ela fez continua no histórico. Para dar o acesso de novo, ela precisa pedir cadastro outra vez.",
    acao: async () => { await N().removerUsuario(u.uid); log("Usuário removido", `${u.nome} (${u.email})`); } })
    .then(ok => { if(ok){ if(janU && janU.uid === u.uid) janU.j.fechar(); aviso(`Usuário ${u.nome} apagado.`); } });
}

/* ══════════ Cadastro e edição (Novo usuário · Editar acessos) ══════════
   Mesma janela para os dois. Nome e e-mail só no cadastro novo (o nome
   muda no Perfil da pessoa); unidade, setor, perfil e "Usuário ativo"; embaixo, as telas que a pessoa pode acessar (só a cor:
   verde com acesso, vermelho sem) e, para o administrador, as abas e funções
   só desta pessoa. Tudo grava junto no "Salvar". */
const txtAcesso = v => v === "liberar" ? "Liberar" : v === "bloquear" ? "Bloquear" : "Seguir o perfil";
const emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
function opcoesUnidade(sel){
  const lu = unidades(), falta = sel && !lu.some(x => x.id === sel);
  return `<option value="">— sem unidade —</option>${lu.map(x => `<option value="${esc(x.id)}"${x.id === sel ? " selected" : ""}>${esc(x.nome)}</option>`).join("")}${falta ? `<option value="${esc(sel)}" selected>(unidade apagada)</option>` : ""}`;
}
function opcoesSetor(un, sel){
  const l = setoresDe(un);
  if(!un) return '<option value="">— escolha a unidade antes —</option>';
  return `<option value="">— sem setor —</option>${l.map(x => `<option value="${esc(x.id)}"${x.id === sel ? " selected" : ""}>${esc(x.nome)}</option>`).join("")}`;
}
// O Perfil da pessoa (js/perfil.js) usa as mesmas listas e os acessos dela
GT.opcoesUnidade = opcoesUnidade; GT.opcoesSetor = opcoesSetor; GT.acessosPessoa = uid => pessoaDe(uid);
const selAcesso = (n, pessoa, f, aria) => {
  const v = pessoa[f] || "", doPerfil = GT.permNivel(n, f) ? "Liberado" : "Bloqueado";
  return `<select data-func="${esc(f)}" aria-label="${esc(aria)}"><option value=""${!v ? " selected" : ""}>Seguir o perfil (${doPerfil})</option><option value="liberar"${v === "liberar" ? " selected" : ""}>Liberar</option><option value="bloquear"${v === "bloquear" ? " selected" : ""}>Bloquear</option></select>`;
};
function tabelaPessoa(n, pessoa){
  const linha = (f, nome, aba) => `<tr><td${aba ? ' class="aba"' : ""}>${esc(nome)}</td><td>${selAcesso(n, pessoa, f, nome)}</td></tr>`;
  return `<table class="pa-tb"><thead><tr><th>Aba ou função</th><th>Só para esta pessoa</th></tr></thead><tbody>
    <tr class="grupo"><td colspan="2">Painel geral</td></tr>${funcoesPainel().map(([k, nome]) => linha(k, nome)).join("")}
    ${GT.MODULOS.map(m => `<tr class="grupo"><td colspan="2">${esc(m.nome)}</td></tr>${linha(m.perm, "Abrir o módulo")}${m.abas.map(a => linha(a.k + "_ver", a.nome + " · ver", true) + (a.editar ? linha(a.k + "_editar", a.nome + " · editar", true) : "")).join("")}`).join("")}
  </tbody></table>`;
}
async function formUsuario(u){
  const novo = !u;
  if(novo && !GT.pode("usuarios_criar")) return;
  const a = novo ? { nivel: true, unidade: true, nome: true, bloquear: true, acessos: souAdmin() } : acoes(u);
  if(!novo && (!a.editar || a.eu)) return;
  if(souAdmin() && !pessoasLidas) await lerPessoas();
  const pend = !novo && u.perfil === "pendente";
  const base = novo ? "unidade" : perfilBase(u);
  const ativoIni = novo ? true : u.perfil !== "bloqueado";
  const pessoa = novo ? {} : Object.assign({}, pessoaDe(u.uid));
  const podeAreas = souAdmin();   // as telas de uma pessoa: só o administrador muda (regras do banco)
  const ops = [...new Set([...(pend ? ["pendente"] : []), ...niveisQuePosso(), ...(novo ? [] : [base])])];
  const j = GT.janela({ titulo: novo ? "Novo usuário" : pend ? "Aprovar cadastro" : "Editar usuário", sub: novo ? "Cadastre quem vai acessar o sistema." : `${u.nome} · ${u.email}`, classe: "jan-m", fixa: true });
  j.corpo.innerHTML = `<div class="jan-form">
    ${GT.secaoJanela(ICO.user, "Dados de acesso", `
      ${novo ? `<label>Nome <input id="fuNome" maxlength="80" autocomplete="off" placeholder="Ex.: Maria Souza"></label>
      <label>E-mail <input id="fuEmail" type="email" maxlength="120" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="email" placeholder="Ex.: maria.souza@gmail.com"></label>
      <small class="campo-dica">A pessoa recebe neste e-mail o link para criar a própria senha. Depois é só entrar com o e-mail e essa senha.</small>` : ""}
      <div class="grid2"><label>Unidade <select id="fuUn"${a.unidade ? "" : " disabled"}>${opcoesUnidade(novo ? "" : u.unidade)}</select></label>
        <label>Setor <select id="fuSetor"${a.unidade || a.setor ? "" : " disabled"}>${opcoesSetor(novo ? "" : u.unidade, novo ? "" : u.setor)}</select></label></div>
      <label>Perfil <select id="fuPerf"${a.nivel ? "" : " disabled"}>${ops.map(v => `<option value="${esc(v)}"${v === (pend ? "pendente" : base) ? " selected" : ""}>${esc(perfilTxt(v))}</option>`).join("")}</select></label>
      ${!novo && !a.nivel ? '<small class="campo-dica">Perfil e unidade: só o Administrador muda.</small>' : ""}
      ${pend ? "" : GT.linhaChave("Usuário ativo", "Desativado, a pessoa não consegue entrar no sistema até ser ativada de novo.", GT.tgl('id="fuAtivo"', ativoIni, "Usuário ativo", !a.bloquear))}`)}
    ${GT.secaoJanela(ICO.telas, "Telas que pode acessar", `<div class="ar-tela" id="fuAreas"></div>
      ${podeAreas ? "" : '<p class="tc-hint" style="margin:10px 0 0">Só o administrador muda as telas de uma pessoa. Aqui aparece o que o perfil escolhido dá.</p>'}`)}
    ${a.acessos && !novo ? GT.secaoJanela(ICO.escudo, "Abas e funções só desta pessoa", `<details class="pa"><summary>Ver e mudar as abas e funções só desta pessoa</summary>${tabelaPessoa(base, pessoa)}</details>`) : ""}
    <div class="jan-err" id="fuErr" role="alert"></div>
    <div class="jan-acoes"><button type="button" class="tb-b sec" data-volta>Cancelar</button><button type="button" class="tb-b" id="fuOk">${novo ? "Cadastrar usuário" : pend ? "Aprovar e salvar" : "Salvar alterações"}</button></div></div>`;
  const q = s => j.corpo.querySelector(s);
  // Editar não muda nome nem e-mail: o nome muda no Perfil da pessoa; o e-mail de login não muda
  // (para trocar, apague o usuário e cadastre de novo com o e-mail novo)
  // Telas: começa com o que vale hoje (perfil + escolha da pessoa); trocar o perfil refaz as que não foram tocadas
  const areaSel = {}, tocada = {};
  const perfAtual = () => q("#fuPerf").value;
  const valeArea = (p, k) => p === "admin" ? true : p === "pendente" ? false : GT.podeComo(p, pessoa, k);
  const pintarAreas = () => {
    const p = perfAtual(), trava = !podeAreas || p === "admin" || p === "pendente";
    GT.AREAS.forEach(([k]) => { if(!tocada[k] || trava) areaSel[k] = valeArea(p, k); });
    q("#fuAreas").innerHTML = GT.AREAS.map(([k, nome]) => `<button type="button" class="ar-op" data-area="${esc(k)}" aria-pressed="${areaSel[k]}"${trava ? " disabled" : ""}><span>${esc(nome)}</span><small>${areaSel[k] ? "Com acesso" : "Sem acesso"}</small></button>`).join("");
  };
  pintarAreas();
  q("#fuPerf").addEventListener("change", pintarAreas);
  q("#fuAreas").addEventListener("click", e => { const b = e.target.closest("[data-area]"); if(!b || b.disabled) return; const k = b.dataset.area; areaSel[k] = !areaSel[k]; tocada[k] = true; pintarAreas(); q(`[data-area="${k}"]`).focus(); });
  q("#fuUn").addEventListener("change", () => { const s = q("#fuSetor").value; q("#fuSetor").innerHTML = opcoesSetor(q("#fuUn").value, s); });
  q("[data-volta]").onclick = j.fechar;
  (novo ? q("#fuNome") : (q(".jan-form select:not(:disabled)") || q("[data-volta]"))).focus();
  q("#fuOk").onclick = async () => {
    const err = m => { q("#fuErr").textContent = m; }, b = q("#fuOk"), rot = b.textContent;
    const nome = novo ? q("#fuNome").value.trim().slice(0, 80) : (u.nome || ""), email = novo ? q("#fuEmail").value.trim().toLowerCase() : (u.email || "");
    const un = q("#fuUn").value, setor = q("#fuSetor").value, perf = perfAtual();
    const ativo = q("#fuAtivo") ? q("#fuAtivo").checked : true;
    if(novo && !nome) return err("Informe o nome.");
    if(novo && !emailOk(email)) return err("Informe um e-mail válido, como maria.souza@gmail.com.");
    if(novo && lista().some(x => String(x.email || "").toLowerCase() === email)) return err("Já existe um usuário com este e-mail.");
    if((novo || a.unidade) && perf !== "admin" && perf !== "pendente" && areaSel.area_solicitacoes && !un) return err("Escolha a unidade: é para ela que vão os pedidos da Área de Solicitações.");
    if(novo){
      if(perf === "admin" && !(await GT.confirmar({ titulo: "Cadastrar Administrador", sub: `${nome} · ${email}`, botao: "Cadastrar como Administrador", perigo: false, icone: ICO.user, texto: `${nome} vai poder tudo, inclusive mexer em usuários, permissões e Configurações padrão.` }))) return;
    } else if(!pend && perf !== base && a.nivel){
      if(!(await podeTrocarPerfilForm(u, perf, err))) return;
    }
    err(""); b.disabled = true; b.textContent = novo ? "Cadastrando…" : "Salvando…";
    try {
      // Telas e abas só desta pessoa: grava só o que é diferente do perfil (sem valor = segue o perfil)
      const extras = {};
      if(podeAreas && perf !== "admin" && perf !== "pendente"){
        GT.AREAS.forEach(([k]) => { const def = GT.permNivel(perf, k), want = areaSel[k]; const v = want === def ? null : (want ? "liberar" : "bloquear"); if(v !== (pessoa[k] || null)) extras[k] = v; });
        j.corpo.querySelectorAll(".pa-tb select[data-func]").forEach(s => { const v = s.value || null; if(v !== (pessoa[s.dataset.func] || null)) extras[s.dataset.func] = v; });
      }
      if(novo){
        const r = await N().criarUsuario({ nome, email, perfil: perf, unidade: un, setor, ativo });
        log("Usuário cadastrado", `${nome} (${email}) · ${perfilTxt(perf)}${un ? " · " + nomeUnidade(un) : ""}${setor ? " · " + nomeSetor(un, setor) : ""}${ativo ? "" : " · desativado"}`);
        for(const [f, v] of Object.entries(extras)) if(v){ await N().definirAcessoPessoa(r.uid, f, v); log("Acesso de usuário alterado", `${nome} (${email}) · ${rotulo(f)}: ${txtAcesso(v)}`); }
        if(Object.keys(extras).length){ pessoas[r.uid] = Object.assign({}, extras); }
        j.fechar();
        aviso(r.enviado ? `✓ ${nome} cadastrado(a). Enviamos para ${email} o link para criar a senha.` : `${nome} foi cadastrado(a), mas o e-mail com o link não saiu. Abra o usuário e use “Redefinir senha”.`, r.enviado ? undefined : "error");
        return;
      }
      const campos = {}, muda = [];
      if(a.unidade && un !== (u.unidade || "")){ campos.unidade = un || null; muda.push("unidade: " + (nomeUnidade(un) || "—")); }
      if((a.unidade || a.setor) && setor !== (u.setor || "")){ campos.setor = setor || null; muda.push("setor: " + (nomeSetor(un, setor) || "—")); }
      if(pend){ if(perf !== "pendente" && a.nivel){ campos.perfil = perf; muda.push("aprovado como " + perfilTxt(perf)); } }
      else if(!ativo && a.bloquear){ if(u.perfil !== "bloqueado" || (a.nivel && u.perfil_antes !== perf)){ campos.perfil = "bloqueado"; campos.perfil_antes = a.nivel ? perf : base; muda.push("desativado"); } }
      else if(ativo && u.perfil === "bloqueado" && a.bloquear){ campos.perfil = a.nivel ? perf : base; muda.push("ativado como " + perfilTxt(campos.perfil)); }
      else if(a.nivel && perf !== u.perfil){ campos.perfil = perf; muda.push("perfil: " + perfilTxt(perf)); }
      if(Object.keys(campos).length) await N().salvarUsuario(u.uid, campos);
      if(muda.length) log(pend ? "Cadastro aprovado" : "Usuário alterado", `${nome} (${u.email}) · ${muda.join(" · ")}`);
      for(const [f, v] of Object.entries(extras)){
        await N().definirAcessoPessoa(u.uid, f, v); if(v) pessoa[f] = v; else delete pessoa[f];
        log("Acesso de usuário alterado", `${nome} (${u.email}) · ${rotulo(f)}: ${txtAcesso(v)}`); muda.push(rotulo(f));
      }
      pessoas[u.uid] = pessoa;
      j.fechar();
      aviso(muda.length ? `✓ ${nome} atualizado(a).` : "Nada mudou.");
      repintar();
    } catch(e){
      err(/email-already-in-use/.test((e && e.code) || "") ? "Já existe uma conta com este e-mail no sistema." : "Não foi possível salvar: " + N().msgErro(e));
      b.disabled = false; b.textContent = rot;
    }
  };
}
// Mesmas travas da janela, com o aviso no formulário (e no Perfil da pessoa, js/perfil.js)
async function podeTrocarPerfilForm(u, novo, err){
  const antes = perfilBase(u);
  if((novo === "admin" || antes === "admin") && !souAdmin()){ err("Só um administrador dá ou tira o perfil Administrador."); return false; }
  if(antes === "admin" && novo !== "admin" && lista().filter(x => perfilBase(x) === "admin" && x.perfil !== "bloqueado").length < 2){ err("Este é o único administrador. Dê o perfil Administrador a outra pessoa antes."); return false; }
  if(antes !== "admin" && novo === "admin") return GT.confirmar({ titulo: "Dar o perfil Administrador", sub: `${u.nome} · ${u.email}`, botao: "Dar o perfil Administrador", perigo: false, icone: ICO.user, texto: `${u.nome} passa a poder tudo, inclusive mexer em usuários, permissões e Configurações padrão.` });
  if(antes === "admin" && novo !== "admin") return GT.confirmar({ titulo: "Tirar o perfil Administrador", sub: `${u.nome} · ${u.email}`, botao: "Tirar o perfil", perigo: false, icone: ICO.user, texto: `${u.nome} passa a ter só o que o perfil ${perfilTxt(novo)} permite em Permissões.` });
  return true;
}
GT.podeTrocarPerfil = podeTrocarPerfilForm;

/* ══════════ Entrada: a casca chama ao abrir cada sub-aba ══════════ */
const DESENHO = { "usuarios/grupos": desenharGrupos, "usuarios/gerenciar": desenharGerenciar, "usuarios/permissoes": desenharPermissoes };
let subAberta = "";
GT.cfgUsuarios = {
  desenhar(sub){ subAberta = sub; const fn = DESENHO[sub]; if(fn) fn(); },
  // Dados mudaram (usuários, unidades, setores, permissões): redesenha o que está à vista
  repintar
};
function repintar(){
  const fn = DESENHO[subAberta], sec = subAberta && document.getElementById("cfg-sec-" + subAberta.split("/")[1]);
  if(fn && sec && !sec.hidden && document.getElementById("tab-home-config")?.classList.contains("active")) fn();
  pintarUsuario();
}
GT.listarUsuarios = repintar;   // nome antigo, chamado pela casca
let montado = false;
GT.montarUsuarios = () => {
  if(montado) return; montado = true;
  // Cartões (Grupos) e tabela (Gerenciar): clique abre a janela, edita ou apaga
  ["#cfg-sec-grupos", "#cfg-sec-gerenciar"].forEach(s => { const el = $(s); if(el) el.addEventListener("click", e => {
    const b = e.target.closest("button[data-ac]"); if(!b || b.disabled) return;
    const uid = b.dataset.uid || (b.closest("[data-uid]") || {}).dataset?.uid, u = uid && acha(uid); if(!u) return;
    if(b.dataset.ac === "ver") abrirUsuario(u.uid);
    else if(b.dataset.ac === "editar") formUsuario(u);
    else if(b.dataset.ac === "apagar") acaoUsuario("apagar", u);
  }); });
  // Permissões mudaram (outro administrador, ou o padrão): a tabela e as janelas acompanham
  if(GT.aoMudarPermissoes) GT.aoMudarPermissoes.push(() => { const s = $("#cfg-sec-permissoes"); if(s && s.dataset.feito && !s.hidden) desenharPermissoes(); pintarUsuario(); });
};
})();
