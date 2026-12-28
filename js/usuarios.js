/* ══════════════════════════════════════════════════════════
   Gestão TI — Configurações › Usuários e Permissões
   Mesmo sistema do Supervisão (sistema-supervisao/js/usuarios.js).
   Níveis: Unidade · Técnico · Supervisor · Administrador.
   - Administrador faz tudo; só ele dá ou tira o nível Administrador e mexe na
     conta de outro administrador.
   - O que Técnico e Supervisor podem fazer vem da tabela de Permissões
     (GT.perms), que o administrador edita.
   - Nível Unidade: é quem pede ao TI. A unidade dela é escolhida aqui (no
     pop-up do usuário, que abre ao clicar no card) e é para essa unidade que
     vão os pedidos da Área de Solicitações.
   ══════════════════════════════════════════════════════════ */
(function(){
"use strict";
const GT = window.GT, $ = GT.$, esc = GT.esc;
const N = () => GT.nuvem;
const souAdmin = () => GT.sessao && GT.sessao.perfil === "admin";
const fmtData = d => d ? new Date(d).toLocaleDateString("pt-BR") : "—";
const falha = err => alert(N().msgErro(err));
// Unidades cadastradas em Configurações › Unidades (nó units, lido pela casca)
const unidades = () => Object.entries((window.State && State.units) || {})
  .map(([id, nome]) => ({ id, nome: String(nome || "") }))
  .sort((a, b) => a.nome.localeCompare(b.nome));
const nomeUnidade = id => (id && ((window.State && State.units) || {})[id]) || "";

// O que a pessoa logada pode fazer com o usuário u
function acoes(u){
  const eu = GT.sessao.uid === u.uid, adm = souAdmin();
  if(u.perfil === "admin" && !adm) return {};
  return {
    nivel: adm || (!eu && GT.pode("usuarios_aprovar")),
    unidade: adm || GT.pode("usuarios_aprovar"),
    bloquear: !eu && (adm || GT.pode("usuarios_bloquear")) && u.perfil !== "pendente",
    senha: adm || GT.pode("usuarios_redefinir_senha"),
    // Exceções por área e aba desta pessoa: só administrador
    acessos: adm && !eu && (u.perfil === "tecnico" || u.perfil === "supervisor" || u.perfil === "unidade"),
    apagar: !eu && (adm || (u.perfil === "unidade" && GT.pode("usuarios_apagar_unidade")) || (u.perfil === "tecnico" && GT.pode("usuarios_apagar_tecnico")) || (u.perfil === "supervisor" && GT.pode("usuarios_apagar_supervisor")) || ((u.perfil === "pendente" || u.perfil === "bloqueado") && GT.pode("usuarios_aprovar")))
  };
}
// Níveis que a pessoa logada pode atribuir
const niveisQuePosso = () => souAdmin() ? ["admin","supervisor","tecnico","unidade"] : ["supervisor","tecnico","unidade"];

// Exceções por pessoa de todo mundo (só o administrador lê; os outros veem o padrão do nível)
let pessoas = {};
const pessoaDe = uid => pessoas[uid] || {};
// A pessoa tem a Área de Solicitações? (é para a unidade dela que vão os pedidos)
const temSolic = u => u.perfil === "admin" || (!!GT.NIVEIS[u.perfil] && GT.podeComo(u.perfil, pessoaDe(u.uid), "area_solicitacoes"));
// <select> de unidade (para quem tem a Área de Solicitações)
function selUnidade(u, podeEditar){
  if(!temSolic(u) && !u.unidade) return '<span class="sx-sub">—</span>';
  const lista = unidades();
  if(!podeEditar) return nomeUnidade(u.unidade) ? esc(nomeUnidade(u.unidade)) : '<span class="sx-av">sem unidade</span>';
  const opts = ['<option value="">— escolha —</option>'].concat(lista.map(x => `<option value="${esc(x.id)}"${x.id === u.unidade ? " selected" : ""}>${esc(x.nome)}</option>`));
  if(u.unidade && !lista.some(x => x.id === u.unidade)) opts.push(`<option value="${esc(u.unidade)}" selected>(unidade apagada)</option>`);
  return `<select data-uid="${esc(u.uid)}" data-campo="unidade" class="${u.unidade ? "" : "sx-sel-falta"}" aria-label="Unidade de ${esc(u.nome)}">${opts.join("")}</select>`;
}

let lista = [];
/* ---------- Lista em cards ----------
   Cada usuário é um card (nome, e-mail, nível, unidade e áreas). Clicar abre
   o pop-up do usuário (#sxUsuario): todos os acessos e as ações (nível,
   unidade, Acessos, Redefinir senha, Bloquear, Apagar). A busca e o filtro só
   mudam o que aparece na tela. */
let filtro = "todos", busca = "", detalheUid = null, voltaFoco = null;
const semAcento = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const iniciais = nome => { const p = String(nome || "").trim().split(/\s+/).filter(Boolean); return p.length ? (p[0][0] + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase() : "?"; };
// Pode f de fato? Nível + exceções da pessoa. Aguardando aprovação e Bloqueado não entram em nada.
const podeU = (u, f) => u.perfil === "admin" || (!!GT.NIVEIS[u.perfil] && GT.podeComo(u.perfil, pessoaDe(u.uid), f));
const semUnidade = u => u.perfil !== "admin" && temSolic(u) && !u.unidade;
const FILTROS = [["todos","Todos"],["pendente","Aguardando aprovação"],["admin","Administrador"],["supervisor","Supervisor"],["tecnico","Técnico"],["unidade","Unidade"],["bloqueado","Bloqueado"],["semunidade","Sem unidade"]];
const noFiltro = (u, f) => f === "todos" || (f === "semunidade" ? semUnidade(u) : u.perfil === f);
const naBusca = u => !busca || semAcento([u.nome, u.email, nomeUnidade(u.unidade), GT.PERFIL_TXT[u.perfil]].join(" ")).includes(busca);
const AREA_CURTA = {area_sistema:"Sistema", area_solicitacoes:"Solicitações"};
const ICO = {
  seta: '<svg class="sx-useta" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  uni: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21h18M5 21V7l7-4 7 4v14M9 9h1M14 9h1M9 13h1M14 13h1M10 21v-4h4v4"/></svg>',
  senha: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L20 3M16 7l3 3M18 5l2 2"/></svg>',
  bloq: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>',
  desbloq: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 017.9-1"/></svg>',
  apagar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>',
  acessos: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z"/><path d="M9 12l2 2 4-4"/></svg>'
};
function cardUsuario(u){
  const eu = GT.sessao.uid === u.uid;
  // Unidade: o nome; aviso só quando falta para quem faz pedidos (o administrador não precisa)
  const uni = nomeUnidade(u.unidade) ? `<span class="sx-uchip">${ICO.uni}${esc(nomeUnidade(u.unidade))}</span>`
    : u.unidade ? '<span class="sx-uchip sx-uchip-av">unidade apagada</span>'
    : semUnidade(u) ? '<span class="sx-uchip sx-uchip-av">sem unidade</span>' : "";
  const areas = GT.NIVEIS[u.perfil] ? GT.AREAS.filter(([k]) => podeU(u, k)).map(([k]) => `<span class="sx-uchip">${escHTML(AREA_CURTA[k])}</span>`).join("") : "";
  return `<button type="button" class="sx-ucard n-${esc(u.perfil)}" data-uid="${esc(u.uid)}" data-ac="detalhe" aria-label="${esc(u.nome)}: ver acessos e ações">
    <span class="sx-uav n-${esc(u.perfil)}" aria-hidden="true">${esc(iniciais(u.nome))}</span>
    <span class="sx-utxt"><span class="sx-unome">${esc(u.nome)}${eu ? " <small>(você)</small>" : ""}</span><span class="sx-umail">${esc(u.email)}</span>
      <span class="sx-uchips"><span class="sx-nivel n-${esc(u.perfil)}">${esc(GT.PERFIL_TXT[u.perfil] || u.perfil)}</span>${uni}${areas}</span></span>${ICO.seta}</button>`;
}
function pintarCards(){
  const el = $("#sxUsuarios"), barra = $("#sxUsuariosBarra"); if(!el) return;
  if(barra) barra.hidden = !lista.length;
  const conta = f => lista.filter(u => noFiltro(u, f)).length;
  const fl = $("#sxUsuariosFiltros");
  if(fl) fl.innerHTML = FILTROS.filter(([f]) => f === "todos" || f === filtro || conta(f)).map(([f, nome]) => `<button type="button" data-filtro="${escHTML(f)}" aria-pressed="${f === filtro}">${esc(nome)} <span>${escHTML(conta(f))}</span></button>`).join("");
  const vis = lista.filter(u => noFiltro(u, filtro) && naBusca(u));
  el.innerHTML = vis.length ? vis.map(cardUsuario).join("") : `<p class="sx-uvazio">${lista.length ? "Nenhum usuário com essa busca ou filtro." : "Nenhum usuário cadastrado ainda."}</p>`;
}
async function listar(){
  const el = $("#sxUsuarios"); if(!el) return;
  if(!lista.length) el.innerHTML = '<p class="sx-uvazio">Carregando…</p>';
  try {
    const ordem = {pendente:0, admin:1, supervisor:2, tecnico:3, unidade:4, bloqueado:5};
    if(souAdmin()){ try { pessoas = (await N().acessosTodos()) || {}; } catch(e){ pessoas = {}; } }
    lista = (await N().usuarios()).sort((a,b) => (ordem[a.perfil] ?? 9) - (ordem[b.perfil] ?? 9) || String(a.nome).localeCompare(String(b.nome)));
    // A casca usa este mapa (por uid) para a página de perfil
    if(window.State){ State.admins = {}; lista.forEach(u => { State.admins[u.uid] = u; }); }
    const nPend = lista.filter(u => u.perfil === "pendente").length;
    const nSemUni = lista.filter(semUnidade).length;
    $("#sxPendTxt").textContent = [nPend ? `${nPend} cadastro(s) aguardando aprovação.` : "", nSemUni ? `${nSemUni} usuário(s) com a Área de Solicitações sem unidade definida.` : ""].filter(Boolean).join(" ");
    pintarCards();
    if(detalheUid){ if(acha(detalheUid)) pintarDetalhe(); else fecharDetalhe(); }
  } catch(err){ el.innerHTML = `<p class="sx-av">${esc(N().msgErro(err))}</p>`; }
}
const acha = uid => lista.find(u => u.uid === uid);
// Aviso curto ("✓ salvo") no rodapé do pop-up do usuário
const ok = (el, t) => { const box = el.closest("#sxUsuario"), s = box && box.querySelector(".sx-okt-u"); if(s){ s.textContent = t; setTimeout(() => { s.textContent = ""; }, 4000); } };

/* ---------- Pop-up do usuário: acessos e ações ---------- */
const pill = (sim, txt) => `<span class="sx-upill ${sim ? "sim" : "nao"}">${sim ? "✓" : "✕"} ${esc(txt)}</span>`;
function acessosHtml(u){
  if(u.perfil === "admin") return '<p class="sx-unota">Administrador tem acesso a tudo: as duas áreas, todas as abas e todas as funções.</p>';
  if(u.perfil === "pendente") return '<p class="sx-unota">Aguardando aprovação: ainda não entra em nada. Escolha um nível acima para liberar o acesso.</p>';
  if(u.perfil === "bloqueado") return '<p class="sx-unota sx-unota-av">Bloqueado: não entra em nada até ser desbloqueado.</p>';
  const areas = `<div class="sx-uareas">${GT.AREAS.map(([k, nome]) => {
    const s = podeU(u, k);
    const txt = !s ? "Sem acesso" : k !== "area_solicitacoes" ? "Liberada" : nomeUnidade(u.unidade) ? "Pedidos da " + nomeUnidade(u.unidade) : "Liberada, mas falta escolher a unidade";
    return `<div class="sx-uarea ${s ? "sim" : "nao"}"><b>${s ? "✓" : "✕"} ${esc(nome)}</b><span>${esc(txt)}</span></div>`;
  }).join("")}</div>`;
  if(!podeU(u, "area_sistema")) return areas + '<p class="sx-unota">Sem a Área do Sistema, a pessoa não abre o painel (Dashboard, Financeiro, Inventário e Configurações).</p>';
  const mods = GT.MODULOS.map(m => {
    const on = podeU(u, m.perm);
    const abas = m.abas.map(a => `<li><span>${esc(a.nome)}</span><span class="sx-upills">${pill(podeU(u, a.k + "_ver"), "Ver")}${a.editar ? pill(podeU(u, a.k + "_editar"), "Editar") : ""}</span></li>`).join("");
    return `<div class="sx-umod"><div class="sx-umod-cab"><b>${esc(m.nome)}</b>${pill(on, on ? "Liberado" : "Bloqueado")}</div>${on ? `<ul>${abas}</ul>` : ""}</div>`;
  }).join("");
  const painel = `<div class="sx-umod"><div class="sx-umod-cab"><b>Configurações e usuários</b></div><ul>${funcoesPainel().map(([k, nome]) => `<li><span>${esc(nome)}</span><span class="sx-upills">${pill(podeU(u, k), podeU(u, k) ? "Pode" : "Não pode")}</span></li>`).join("")}</ul></div>`;
  return areas + `<div class="sx-umods">${mods}${painel}</div>`;
}
function pintarDetalhe(){
  const u = acha(detalheUid); if(!u) return fecharDetalhe();
  const a = acoes(u), eu = GT.sessao.uid === u.uid, at = `data-uid="${esc(u.uid)}"`;
  $("#sxUsuarioAv").textContent = iniciais(u.nome);
  $("#sxUsuarioT").textContent = u.nome + (eu ? " (você)" : "");
  $("#sxUsuarioSub").textContent = `${u.email} · ${GT.PERFIL_TXT[u.perfil] || u.perfil}`;
  const ops = [...new Set([...(u.perfil === "pendente" ? ["pendente"] : []), ...niveisQuePosso(), u.perfil])].filter(v => v !== "bloqueado" || u.perfil === "bloqueado");
  const nivel = a.nivel ? `<select ${at} data-campo="perfil" aria-label="Nível de ${esc(u.nome)}">${ops.map(v => `<option value="${esc(v)}"${v === u.perfil ? " selected" : ""}>${esc(GT.PERFIL_TXT[v] || v)}</option>`).join("")}</select>` : `<span class="sx-nivel n-${esc(u.perfil)}">${esc(GT.PERFIL_TXT[u.perfil] || u.perfil)}</span>`;
  $("#sxUsuarioCorpo").innerHTML = `<div class="sx-udados">
      <div class="sx-ucampo"><span>Nível</span>${nivel}</div>
      <div class="sx-ucampo"><span>Unidade dos pedidos</span>${selUnidade(u, a.unidade)}</div>
      <div class="sx-ucampo"><span>Cadastro</span><b>${escHTML(fmtData(u.criado_em))}</b></div>
      <div class="sx-ucampo"><span>Perfil</span><button type="button" class="sx-ulink" ${at} data-ac="perfil">Ver perfil e atividade</button></div>
    </div>
    <div class="sx-usec"><div class="sx-usec-cab"><h3>Acessos</h3>${a.acessos ? `<button type="button" class="sx-b2" ${at} data-ac="acessos" title="Liberar ou bloquear áreas e abas só para esta pessoa">${ICO.acessos}Liberar ou bloquear só para esta pessoa</button>` : ""}</div>
      ${souAdmin() || !GT.NIVEIS[u.perfil] || u.perfil === "admin" ? "" : '<p class="sx-unota">Mostra o que o nível dá. As exceções por pessoa só o administrador vê.</p>'}
      ${acessosHtml(u)}</div>`;
  const bts = [a.senha && `<button type="button" class="sx-b2" ${at} data-ac="senha" title="Envia para o e-mail da pessoa o link para criar senha nova">${ICO.senha}Redefinir senha</button>`,
    a.bloquear && (u.perfil === "bloqueado" ? `<button type="button" class="sx-b2" ${at} data-ac="desbloquear">${ICO.desbloq}Desbloquear</button>` : `<button type="button" class="sx-b2 sx-bloquear" ${at} data-ac="bloquear">${ICO.bloq}Bloquear</button>`),
    a.apagar && `<button type="button" class="sx-b2 sx-danger" ${at} data-ac="apagar">${ICO.apagar}Apagar</button>`].filter(Boolean).join("");
  $("#sxUsuarioPe").innerHTML = `<span class="sx-okt sx-okt-u" role="status"></span><div class="sx-upe-bts">${bts || '<span class="sx-sub">Nenhuma ação liberada para você neste usuário.</span>'}</div>`;
}
function abrirDetalhe(u, origem){
  detalheUid = u.uid; voltaFoco = origem || null;
  pintarDetalhe();
  $("#sxUsuario").hidden = false;
  const x = $("#sxUsuarioX"); if(x) x.focus();
}
function fecharDetalhe(){
  const m = $("#sxUsuario"); if(m) m.hidden = true;
  const uid = detalheUid; detalheUid = null;
  // Volta o foco para o card de onde abriu (se ele ainda existe)
  const card = uid && document.querySelector(`#sxUsuarios [data-ac="detalhe"][data-uid="${CSS.escape(uid)}"]`);
  (card || voltaFoco || { focus(){} }).focus();
  voltaFoco = null;
}
const log = (acao, detalhe) => { try { window.App && App._logActivity && App._logActivity("Configurações", acao, detalhe); } catch(e){} };

async function mudou(e){
  const t = e.target, uid = t.dataset.uid, u = acha(uid); if(!u) return;
  try {
    if(t.dataset.campo === "perfil"){
      const novo = t.value, eu = GT.sessao.uid === uid;
      if(novo === "pendente"){ t.value = u.perfil; return; }
      if((novo === "admin" || u.perfil === "admin") && !souAdmin()){ t.value = u.perfil; return alert("Só um administrador dá ou tira o nível Administrador."); }
      if(u.perfil === "admin" && novo !== "admin"){
        if(lista.filter(x => x.perfil === "admin").length < 2){ t.value = u.perfil; return alert("Este é o único administrador. Promova outra pessoa antes de tirar este nível."); }
        if(!confirm(eu ? "Você vai tirar o SEU nível de administrador. Continuar?" : `Tirar o nível Administrador de ${u.nome}?`)){ t.value = u.perfil; return; }
      }
      if(novo === "admin" && !confirm(`Dar o nível Administrador para ${u.nome}? A pessoa passa a poder tudo, inclusive mexer em usuários e permissões.`)){ t.value = u.perfil; return; }
      t.disabled = true; await N().definirPerfil(uid, novo);
      log(u.perfil === "pendente" ? "Cadastro aprovado" : "Nível alterado", `${u.nome}: ${GT.PERFIL_TXT[u.perfil] || u.perfil} → ${GT.PERFIL_TXT[novo] || novo}`);
      if(eu) return location.reload();
      await listar();
      if(novo !== "admin" && GT.podeComo(novo, pessoaDe(uid), "area_solicitacoes") && !u.unidade) alert(`Escolha agora, na coluna Unidade, a unidade de ${u.nome}. Sem ela a pessoa não consegue fazer pedidos na Área de Solicitações.`);
    } else if(t.dataset.campo === "unidade"){
      t.disabled = true; await N().definirUnidade(uid, t.value); u.unidade = t.value || null; t.disabled = false;
      log("Unidade do usuário alterada", `${u.nome}: ${nomeUnidade(t.value) || "—"}`);
      pintarCards(); if(detalheUid === uid){ pintarDetalhe(); ok($("#sxUsuarioPe"), "✓ unidade salva"); }
    }
  } catch(err){ falha(err); listar(); }
}
async function clicou(e){
  const b = e.target.closest("button[data-ac]"); if(!b) return;
  const u = acha(b.dataset.uid); if(!u) return;
  try {
    if(b.dataset.ac === "detalhe"){ abrirDetalhe(u, b); }
    else if(b.dataset.ac === "perfil"){ fecharDetalhe(); window.App && App.abrirPerfil && App.abrirPerfil(u.uid); }
    else if(b.dataset.ac === "acessos"){ abrirAcessos(u); }
    else if(b.dataset.ac === "senha"){
      if(!confirm(`Enviar para ${u.email} o e-mail "Gestão TI · LAMIC" com o link para criar uma senha nova?\n\nO link vale por 1 hora. A senha atual continua valendo até a pessoa criar a nova.`)) return;
      await N().redefinir(u.email); ok(b, "✓ e-mail enviado");
      alert(`Pronto! ${u.nome} vai receber o e-mail com o link (vale por 1 hora; peça para olhar também a caixa de spam). Depois de criar a senha, é só clicar em "Continuar" e entrar.`);
      log("Redefinição de senha enviada", `${u.nome} (${u.email})`);
    } else if(b.dataset.ac === "bloquear"){
      if(!confirm(`Bloquear ${u.nome}? A pessoa perde o acesso até ser desbloqueada.`)) return;
      await N().bloquear(u.uid, u.perfil); log("Usuário bloqueado", u.nome); listar();
    } else if(b.dataset.ac === "desbloquear"){
      await N().definirPerfil(u.uid, u.perfil_antes && GT.NIVEIS[u.perfil_antes] && (u.perfil_antes !== "admin" || souAdmin()) ? u.perfil_antes : "unidade");
      log("Usuário desbloqueado", u.nome); listar();
    } else if(b.dataset.ac === "apagar"){
      if(!confirm(`Apagar ${u.nome} (${u.email}) do sistema? A pessoa perde o acesso na hora. Para voltar, precisa pedir acesso de novo.`)) return;
      await N().removerUsuario(u.uid); log("Usuário removido", `${u.nome} (${u.email})`); listar();
    }
  } catch(err){ falha(err); }
}

/* ---------- Permissões ---------- */
// Por nível (Configurações › Permissões), por pessoa (Permissões › Por pessoa
// e Usuários › Acessos). A lista de áreas e abas e a conta de quem pode o quê
// ficam no login.js (GT.AREAS, GT.MODULOS, GT.permNivel, GT.podeComo); as
// regras do banco (database.rules.json) fazem a mesma conta.
const NIVEIS_PERM = ["tecnico", "supervisor", "unidade"];
let nivelSel = "tecnico";
const MOD_PERMS = new Set(GT.MODULOS.map(m => m.perm));
const funcoesPainel = () => GT.FUNCOES.filter(([k]) => !MOD_PERMS.has(k));
// Nome legível de uma função, para o log: "Financeiro › Solicitações (editar)"
function rotulo(f){
  const ar = GT.AREAS.find(([k]) => k === f); if(ar) return ar[1];
  const x = GT.ABA_DE[f]; if(x) return `${x.m.nome} › ${x.a.nome} (${x.tipo})`;
  const m = GT.MODULOS.find(m => m.perm === f); if(m) return `${m.nome} (módulo inteiro)`;
  const fn = GT.FUNCOES.find(([k]) => k === f); return fn ? fn[1] : f;
}
const notaAba = a => a.soAdmin ? '<span class="sx-sub">Começa liberada só para administrador.</span>'
  : a.semAba ? '<span class="sx-sub">Não é aba do menu: mostra e deixa trocar essas senhas no Dashboard. Ficam num caminho próprio do banco.</span>' : "";
const chave = (attrs, ligado, travado, aria) => `<label class="sx-sw2"><input type="checkbox" ${attrs}${ligado ? " checked" : ""}${travado ? " disabled" : ""} aria-label="${esc(aria)}"><span aria-hidden="true"></span></label>`;
const quadroFixo = () => `<div class="sx-tbl"><table class="sx-perm"><tbody><tr class="sx-pg"><td colspan="2">Só administrador (fixo)</td></tr>${GT.FUNCOES_ADMIN.map(([t,e]) => `<tr><td><b>${esc(t)}</b><span class="sx-sub">${esc(e)}</span></td><td><span class="sx-okt" title="Administrador pode tudo">✓</span></td></tr>`).join("")}</tbody></table></div>`;

function tabelaPerms(){
  const el = $("#sxPerms"); if(!el) return;
  const pills = $("#sxPermsNiveis");
  if(pills) pills.innerHTML = NIVEIS_PERM.concat("pessoas").map(n => `<button type="button" role="tab" data-nivel-sel="${escHTML(n)}" aria-selected="${n === nivelSel}">${n === "pessoas" ? "Por pessoa" : esc(GT.NIVEIS[n])}</button>`).join("");
  $("#sxPermsPad").hidden = nivelSel === "pessoas";
  if(nivelSel === "pessoas"){ tabelaPessoas(); return; }
  const n = nivelSel, v = f => GT.permNivel(n, f);
  // Travada (área ou módulo desligado) aparece desligada: é o que vale de fato.
  // O valor gravado volta a aparecer quando destrava.
  const cx = (f, travado, aria) => chave(`data-nivel="${escHTML(n)}" data-func="${esc(f)}"`, !travado && v(f), travado, aria + " · " + GT.NIVEIS[n]);
  const sis = v("area_sistema");
  const areas = `<div class="sx-tbl"><table class="sx-perm"><thead><tr><th>Áreas de acesso</th><th>Liberado</th></tr></thead><tbody>${GT.AREAS.map(([k, nome, exp]) => `<tr class="sx-mod"><td>${esc(nome)}<span class="sx-sub">${esc(exp)}</span></td><td>${cx(k, false, nome)}</td></tr>`).join("")}<tr><td colspan="2"><span class="sx-sub">Com as duas, a pessoa escolhe ao entrar; com uma só, entra direto nela. Sem a Área do Sistema, nada abaixo vale.</span></td></tr></tbody></table></div>`;
  const painel = `<div class="sx-tbl"><table class="sx-perm"><thead><tr><th>Painel geral</th><th>Liberado</th></tr></thead><tbody>${funcoesPainel().map(([k,nome,g,exp]) => `<tr><td><b>${esc(nome)}</b><span class="sx-sub">${esc(g)} · ${esc(exp)}</span></td><td>${cx(k, !sis, nome)}</td></tr>`).join("")}</tbody></table></div>`;
  const mods = GT.MODULOS.map(m => {
    const on = sis && v(m.perm), fn = GT.FUNCOES.find(([k]) => k === m.perm);
    const linhas = m.abas.map(a => {
      const ver = v(a.k + "_ver");
      return `<tr><td class="sx-aba"><b>${esc(a.nome)}</b>${notaAba(a)}</td><td>${cx(a.k + "_ver", !on, m.nome + " › " + a.nome + " · ver")}</td><td>${a.editar ? cx(a.k + "_editar", !on || !ver, m.nome + " › " + a.nome + " · editar") : '<span class="flat">—</span>'}</td></tr>`;
    }).join("");
    return `<div class="sx-tbl"><table class="sx-perm"><thead><tr><th>${esc(m.nome)}</th><th>Ver</th><th>Editar</th></tr></thead><tbody><tr class="sx-mod"><td>Módulo inteiro<span class="sx-sub">${esc(fn ? fn[3] : "")} Desligado, o módulo some do menu com todas as abas.</span></td><td colspan="2">${cx(m.perm, !sis, m.nome + " · módulo inteiro")}</td></tr>${linhas}</tbody></table></div>`;
  }).join("");
  el.innerHTML = areas + painel + mods + quadroFixo();
}

/* Por pessoa: cada usuário (menos administrador) com as duas áreas, a unidade
   dos pedidos e o botão Acessos (todas as abas). */
const selAcesso = (n, pessoa, f, aria, attrs) => {
  const v = pessoa[f] || "", doNivel = GT.permNivel(n, f) ? "Liberado" : "Bloqueado";
  return `<select ${attrs} data-func="${esc(f)}" aria-label="${esc(aria)}"><option value=""${!v ? " selected" : ""}>Seguir o nível (${doNivel})</option><option value="liberar"${v === "liberar" ? " selected" : ""}>Liberar</option><option value="bloquear"${v === "bloquear" ? " selected" : ""}>Bloquear</option></select>`;
};
const ficaTxt = (n, pessoa, f) => GT.podeComo(n, pessoa, f) ? '<span class="sx-fica sim">✓ pode</span>' : '<span class="sx-fica">não pode</span>';
async function tabelaPessoas(){
  const el = $("#sxPerms");
  el.innerHTML = '<p class="sx-sub">Carregando…</p>';
  try { pessoas = (await N().acessosTodos()) || {}; if(!lista.length) lista = await N().usuarios(); }
  catch(err){ el.innerHTML = `<p class="sx-av">${esc(N().msgErro(err))}</p>`; return; }
  const gente = lista.filter(u => NIVEIS_PERM.includes(u.perfil)).sort((a, b) => String(a.nome).localeCompare(String(b.nome)));
  if(!gente.length){ el.innerHTML = '<p class="sx-sub">Nenhum usuário Técnico, Supervisor ou Unidade ainda.</p>'; return; }
  el.innerHTML = `<div class="sx-tbl"><table class="sx-perm sx-pessoas"><thead><tr><th>Pessoa</th><th>Área do Sistema</th><th>Área de Solicitações</th><th>Unidade dos pedidos</th><th>Abas</th></tr></thead><tbody>${gente.map(u => {
    const p = pessoaDe(u.uid), at = `data-uid="${esc(u.uid)}"`;
    return `<tr><td><b>${esc(u.nome)}</b><span class="sx-sub">${esc(u.email)} · ${esc(GT.NIVEIS[u.perfil])}</span></td>
      <td>${selAcesso(u.perfil, p, "area_sistema", "Área do Sistema de " + u.nome, at)} ${ficaTxt(u.perfil, p, "area_sistema")}</td>
      <td>${selAcesso(u.perfil, p, "area_solicitacoes", "Área de Solicitações de " + u.nome, at)} ${ficaTxt(u.perfil, p, "area_solicitacoes")}</td>
      <td>${selUnidade(u, true)}</td>
      <td><button type="button" class="sx-b2" ${at} data-ac="acessos" title="Liberar ou bloquear áreas e abas só para esta pessoa">Acessos</button></td></tr>`;
  }).join("")}</tbody></table></div>`;
}

/* ---------- Acessos de uma pessoa (pop-up, só administrador) ---------- */
let acessoU = null, acessoP = {};
async function abrirAcessos(u){
  acessoU = u; acessoP = {};
  $("#sxAcessosSub").textContent = `${u.nome} · ${GT.PERFIL_TXT[u.perfil] || u.perfil}`;
  $("#sxAcessosCorpo").innerHTML = '<p class="sx-sub">Carregando…</p>';
  $("#sxAcessosMsg").textContent = "";
  $("#sxAcessos").hidden = false;
  try { acessoP = (await N().acessosPessoa(u.uid)) || {}; }
  catch(err){ $("#sxAcessosCorpo").innerHTML = `<p class="sx-av">${esc(N().msgErro(err))}</p>`; return; }
  pintarAcessos();
  const x = $("#sxAcessosX"); if(x) x.focus();
}
function fecharAcessos(){
  $("#sxAcessos").hidden = true;
  // O que mudou aqui já vale nos cards e no pop-up do usuário
  if(acessoU) pessoas[acessoU.uid] = Object.assign({}, acessoP);
  acessoU = null;
  if(nivelSel === "pessoas" && !$("#cfg-sec-permissoes").hidden) tabelaPerms();
  pintarCards();
  if(detalheUid){ pintarDetalhe(); const x = $("#sxUsuarioX"); if(x) x.focus(); }
}
function pintarAcessos(){
  const u = acessoU; if(!u) return; const n = u.perfil;
  const sel = (f, aria) => selAcesso(n, acessoP, f, aria, "");
  // O que vale de fato (área, módulo e "ver" entram na conta)
  const fica = f => ficaTxt(n, acessoP, f);
  const areas = `<div class="sx-tbl"><table class="sx-perm"><thead><tr><th>Áreas de acesso</th><th>Acesso</th><th>Fica</th></tr></thead><tbody>${GT.AREAS.map(([k, nome]) => `<tr><td><b>${esc(nome)}</b></td><td>${sel(k, nome)}</td><td>${fica(k)}</td></tr>`).join("")}</tbody></table></div>`;
  const painel = `<div class="sx-tbl"><table class="sx-perm"><thead><tr><th>Painel geral</th><th>Acesso</th><th>Fica</th></tr></thead><tbody>${funcoesPainel().map(([k,nome]) => `<tr><td><b>${esc(nome)}</b></td><td>${sel(k, nome)}</td><td>${fica(k)}</td></tr>`).join("")}</tbody></table></div>`;
  const mods = GT.MODULOS.map(m => `<div class="sx-tbl"><table class="sx-perm"><thead><tr><th>${esc(m.nome)}</th><th>Ver</th><th>Editar</th></tr></thead><tbody><tr class="sx-mod"><td>Módulo inteiro</td><td colspan="2">${sel(m.perm, m.nome + " · módulo inteiro")} ${fica(m.perm)}</td></tr>${m.abas.map(a => `<tr><td class="sx-aba"><b>${esc(a.nome)}</b></td><td>${sel(a.k + "_ver", m.nome + " › " + a.nome + " · ver")} ${fica(a.k + "_ver")}</td><td>${a.editar ? sel(a.k + "_editar", m.nome + " › " + a.nome + " · editar") + " " + fica(a.k + "_editar") : '<span class="flat">—</span>'}</td></tr>`).join("")}</tbody></table></div>`).join("");
  $("#sxAcessosCorpo").innerHTML = areas + painel + mods;
}

let montado = false;
GT.montarUsuarios = () => {
  if(montado) return; montado = true;
  if(GT.pode("usuarios_ver")){
    GT.listarUsuarios = listar;                           // a casca chama sempre que a aba Usuários abre
    $("#sxUsuarios").addEventListener("click", clicou);   // card → pop-up do usuário
    $("#sxUsuario").addEventListener("change", mudou);    // nível e unidade
    $("#sxUsuario").addEventListener("click", e => { if(e.target.id === "sxUsuario") return fecharDetalhe(); clicou(e); });
    $("#sxUsuarioX").onclick = fecharDetalhe;
    // Esc fecha o pop-up do usuário (se o de Acessos estiver aberto por cima, ele fecha primeiro)
    document.addEventListener("keydown", e => { if(e.key === "Escape" && detalheUid && $("#sxAcessos").hidden){ e.preventDefault(); fecharDetalhe(); } });
    $("#sxUsuariosFiltros").addEventListener("click", e => { const b = e.target.closest("[data-filtro]"); if(!b) return; filtro = b.dataset.filtro; pintarCards(); });
    $("#sxUsuariosBusca").addEventListener("input", e => { busca = semAcento(e.target.value.trim()); pintarCards(); });
    const podeCriar = GT.pode("usuarios_criar");
    $("#sxNovoBox").hidden = !podeCriar;
    if(podeCriar){
      $("#sxNovoNivel").innerHTML = niveisQuePosso().map(v => `<option value="${escHTML(v)}"${v === "unidade" ? " selected" : ""}>${escHTML(GT.NIVEIS[v])}</option>`).join("");
      const f = $("#sxNovo"), msg = $("#sxNovoMsg");
      // Unidade aparece quando o nível escolhido tem a Área de Solicitações; é
      // obrigatória quando essa é a única área do nível (senão a pessoa não entra em nada)
      const encherUnidades = () => { const atual = f.unidade.value; $("#sxNovoUnidade").innerHTML = '<option value="">— escolha a unidade —</option>' + unidades().map(x => `<option value="${esc(x.id)}">${esc(x.nome)}</option>`).join(""); f.unidade.value = atual; };
      const precisaUnidade = nv => nv !== "admin" && GT.podeComo(nv, {}, "area_solicitacoes") && !GT.podeComo(nv, {}, "area_sistema");
      const ajustaNivel = () => { const nv = f.perfil.value, mostra = nv === "admin" || GT.podeComo(nv, {}, "area_solicitacoes"); $("#sxNovoUnidadeLbl").hidden = !mostra; f.unidade.required = precisaUnidade(nv); if(mostra) encherUnidades(); else f.unidade.value = ""; };
      f.perfil.addEventListener("change", ajustaNivel); f.unidade.addEventListener("focus", encherUnidades); ajustaNivel();
      f.onsubmit = async e => {
        e.preventDefault(); const b = f.querySelector("button[type=submit]");
        if(precisaUnidade(f.perfil.value) && !f.unidade.value){ msg.className = "sx-msg sx-av"; msg.textContent = "Escolha a unidade da pessoa."; f.unidade.focus(); return; }
        if(f.perfil.value === "admin" && !confirm(`Cadastrar ${f.nome.value} como ADMINISTRADOR?`)) return;
        b.disabled = true; msg.className = "sx-msg"; msg.textContent = "Cadastrando…";
        try { await N().criarUsuario(f.nome.value, f.email.value, f.senha.value, f.perfil.value, f.unidade.value);
          log("Usuário cadastrado", `${f.nome.value} (${f.email.value}) · ${GT.NIVEIS[f.perfil.value]}${f.unidade.value ? " · " + nomeUnidade(f.unidade.value) : ""}`);
          msg.className = "sx-msg sx-okt"; msg.textContent = `✓ ${f.nome.value} cadastrado(a) como ${GT.NIVEIS[f.perfil.value]}.`; f.reset(); f.perfil.value = "unidade"; ajustaNivel(); listar(); }
        catch(err){ msg.className = "sx-msg sx-av"; msg.textContent = N().msgErro(err); }
        b.disabled = false;
      };
    }
  }
  if(souAdmin()){
    GT.tabelaPerms = tabelaPerms;
    $("#sxPermsNiveis").addEventListener("click", e => { const b = e.target.closest("[data-nivel-sel]"); if(!b) return; nivelSel = b.dataset.nivelSel; tabelaPerms(); });
    $("#sxPerms").addEventListener("click", e => {
      const b = e.target.closest("button[data-ac='acessos']"); if(!b) return;
      const u = acha(b.dataset.uid); if(u) abrirAcessos(u);
    });
    $("#sxPerms").addEventListener("change", async e => {
      const c = e.target; const msg = $("#sxPermsMsg");
      // Por pessoa: unidade dos pedidos
      if(c.dataset.uid && c.dataset.campo === "unidade"){
        const u = acha(c.dataset.uid); if(!u) return;
        c.disabled = true;
        try { await N().definirUnidade(u.uid, c.value); u.unidade = c.value || null;
          log("Unidade do usuário alterada", `${u.nome}: ${nomeUnidade(c.value) || "—"}`);
          msg.className = "sx-msg sx-okt"; msg.textContent = "✓ salvo"; setTimeout(() => { msg.textContent = ""; }, 2500);
        } catch(err){ msg.className = "sx-msg sx-av"; msg.textContent = N().msgErro(err); }
        tabelaPessoas(); return;
      }
      // Por pessoa: área liberada/bloqueada/seguir o nível
      if(c.dataset.uid && c.dataset.func){
        const u = acha(c.dataset.uid); if(!u) return;
        const func = c.dataset.func, val = c.value || null;
        c.disabled = true;
        try { await N().definirAcessoPessoa(u.uid, func, val);
          log("Acesso de usuário alterado", `${u.nome} (${u.email}) · ${rotulo(func)}: ${val === "liberar" ? "Liberar" : val === "bloquear" ? "Bloquear" : "Seguir o nível"}`);
          msg.className = "sx-msg sx-okt"; msg.textContent = "✓ salvo"; setTimeout(() => { msg.textContent = ""; }, 2500);
          const p = Object.assign({}, pessoaDe(u.uid)); if(val) p[func] = val; else delete p[func];
          if(func === "area_solicitacoes" && GT.podeComo(u.perfil, p, func) && !u.unidade) alert(`Escolha também a unidade dos pedidos de ${u.nome}. Sem ela a pessoa não consegue fazer pedidos.`);
        } catch(err){ msg.className = "sx-msg sx-av"; msg.textContent = N().msgErro(err); }
        tabelaPessoas(); return;
      }
      if(!c.dataset.func) return;
      const nivel = c.dataset.nivel, func = c.dataset.func;
      c.disabled = true;
      try { await N().definirPermissao(nivel, func, c.checked);
        (GT.perms[nivel] = GT.perms[nivel] || {})[func] = c.checked;
        // quem mudou e quando o log já registra; aqui vai de quem e o quê
        log("Permissão alterada", `Nível ${GT.NIVEIS[nivel]} · ${rotulo(func)}: ${c.checked ? "liberado" : "bloqueado"}`);
        msg.className = "sx-msg sx-okt"; msg.textContent = "✓ salvo"; setTimeout(() => { msg.textContent = ""; }, 2500);
        tabelaPerms();   // liga/desliga o que depende desta (abas do módulo, editar da aba)
      }
      catch(err){ c.checked = !c.checked; c.disabled = false; msg.className = "sx-msg sx-av"; msg.textContent = N().msgErro(err); }
    });
    // Pop-up Acessos: cada escolha grava na hora
    $("#sxAcessosCorpo").addEventListener("change", async e => {
      const s = e.target; if(!s.dataset.func || !acessoU) return;
      const u = acessoU, f = s.dataset.func, val = s.value || null, msg = $("#sxAcessosMsg");
      s.disabled = true;
      try { await N().definirAcessoPessoa(u.uid, f, val);
        if(val) acessoP[f] = val; else delete acessoP[f];
        log("Acesso de usuário alterado", `${u.nome} (${u.email}) · ${rotulo(f)}: ${val === "liberar" ? "Liberar" : val === "bloquear" ? "Bloquear" : "Seguir o nível"}`);
        msg.className = "sx-msg sx-okt"; msg.textContent = "✓ salvo"; setTimeout(() => { msg.textContent = ""; }, 2500);
      } catch(err){ msg.className = "sx-msg sx-av"; msg.textContent = N().msgErro(err); }
      pintarAcessos();
    });
    $("#sxAcessosX").onclick = fecharAcessos;
    $("#sxAcessos").addEventListener("click", e => { if(e.target.id === "sxAcessos") fecharAcessos(); });
    document.addEventListener("keydown", e => { if(e.key === "Escape" && !$("#sxAcessos").hidden){ e.preventDefault(); fecharAcessos(); } });
    $("#sxPermsPad").onclick = async () => {
      if(!confirm("Voltar as permissões de Técnico, Supervisor e Unidade (áreas e abas) para o padrão? As escolhas feitas por pessoa continuam.")) return;
      try { const cheia = GT.tabelaCompleta(GT.PERMS_PADRAO); await N().salvarPermissoes(cheia); GT.perms = cheia; tabelaPerms(); log("Permissões voltaram ao padrão", ""); }
      catch(err){ falha(err); }
    };
  }
};
})();
