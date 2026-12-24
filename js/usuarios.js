/* ══════════════════════════════════════════════════════════
   Gestão TI — Configurações › Usuários e Permissões
   Mesmo sistema do Supervisão (sistema-supervisao/js/usuarios.js).
   Níveis: Unidade · Técnico · Supervisor · Administrador.
   - Administrador faz tudo; só ele dá ou tira o nível Administrador e mexe na
     conta de outro administrador.
   - O que Técnico e Supervisor podem fazer vem da tabela de Permissões
     (GT.perms), que o administrador edita.
   - Nível Unidade: é quem pede ao TI. A unidade dela é escolhida aqui (coluna
     Unidade) e é para essa unidade que vão os pedidos da Área do Cliente.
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
    apagar: !eu && (adm || (u.perfil === "unidade" && GT.pode("usuarios_apagar_unidade")) || (u.perfil === "tecnico" && GT.pode("usuarios_apagar_tecnico")) || (u.perfil === "supervisor" && GT.pode("usuarios_apagar_supervisor")) || ((u.perfil === "pendente" || u.perfil === "bloqueado") && GT.pode("usuarios_aprovar")))
  };
}
// Níveis que a pessoa logada pode atribuir
const niveisQuePosso = () => souAdmin() ? ["admin","supervisor","tecnico","unidade"] : ["supervisor","tecnico","unidade"];

// <select> de unidade (só para quem é nível Unidade)
function selUnidade(u, podeEditar){
  if(u.perfil !== "unidade") return '<span class="sx-sub">—</span>';
  const lista = unidades();
  if(!podeEditar) return nomeUnidade(u.unidade) ? esc(nomeUnidade(u.unidade)) : '<span class="sx-av">sem unidade</span>';
  const opts = ['<option value="">— escolha —</option>'].concat(lista.map(x => `<option value="${esc(x.id)}"${x.id === u.unidade ? " selected" : ""}>${esc(x.nome)}</option>`));
  if(u.unidade && !lista.some(x => x.id === u.unidade)) opts.push(`<option value="${esc(u.unidade)}" selected>(unidade apagada)</option>`);
  return `<select data-uid="${esc(u.uid)}" data-campo="unidade" class="${u.unidade ? "" : "sx-sel-falta"}" aria-label="Unidade de ${esc(u.nome)}">${opts.join("")}</select>`;
}

let lista = [];
async function listar(){
  const el = $("#sxUsuarios"); if(!el) return;
  if(!lista.length) el.innerHTML = '<p class="sx-sub" style="padding:10px 12px">Carregando…</p>';
  try {
    const ordem = {pendente:0, admin:1, supervisor:2, tecnico:3, unidade:4, bloqueado:5};
    lista = (await N().usuarios()).sort((a,b) => (ordem[a.perfil] ?? 9) - (ordem[b.perfil] ?? 9) || String(a.nome).localeCompare(String(b.nome)));
    // A casca usa este mapa (por uid) para a página de perfil
    if(window.State){ State.admins = {}; lista.forEach(u => { State.admins[u.uid] = u; }); }
    const nPend = lista.filter(u => u.perfil === "pendente").length;
    const nSemUni = lista.filter(u => u.perfil === "unidade" && !u.unidade).length;
    $("#sxPendTxt").textContent = [nPend ? `${nPend} cadastro(s) aguardando aprovação.` : "", nSemUni ? `${nSemUni} usuário(s) de nível Unidade sem unidade definida.` : ""].filter(Boolean).join(" ");
    el.innerHTML = `<table class="sx-us"><thead><tr><th>Nome</th><th>E-mail</th><th>Nível</th><th>Unidade</th><th>Cadastro</th><th>Ações</th></tr></thead><tbody>${lista.map(u => {
      const a = acoes(u);
      const ops = [...new Set([...(u.perfil === "pendente" ? ["pendente"] : []), ...niveisQuePosso(), u.perfil])].filter(v => v !== "bloqueado" || u.perfil === "bloqueado");
      const nivel = a.nivel ? `<select data-uid="${esc(u.uid)}" data-campo="perfil" aria-label="Nível de ${esc(u.nome)}">${ops.map(v => `<option value="${esc(v)}"${v === u.perfil ? " selected" : ""}>${esc(GT.PERFIL_TXT[v] || v)}</option>`).join("")}</select>` : `<span class="sx-nivel n-${esc(u.perfil)}">${esc(GT.PERFIL_TXT[u.perfil] || u.perfil)}</span>`;
      const bts = [a.senha && `<button type="button" data-uid="${esc(u.uid)}" data-ac="senha" title="Envia para o e-mail da pessoa o link para criar senha nova">Redefinir senha</button>`,
        a.bloquear && `<button type="button" data-uid="${esc(u.uid)}" data-ac="${u.perfil === "bloqueado" ? "desbloquear" : "bloquear"}">${u.perfil === "bloqueado" ? "Desbloquear" : "Bloquear"}</button>`,
        a.apagar && `<button type="button" class="sx-danger" data-uid="${esc(u.uid)}" data-ac="apagar">Apagar</button>`].filter(Boolean).join(" ");
      return `<tr class="${u.perfil === "pendente" ? "sx-pend" : u.perfil === "bloqueado" ? "sx-bloq" : ""}"><td><button type="button" class="sx-nome" data-uid="${esc(u.uid)}" data-ac="perfil" title="Ver perfil">${esc(u.nome)}</button>${GT.sessao.uid === u.uid ? ' <span class="sx-sub">(você)</span>' : ""}</td><td>${esc(u.email)}</td><td>${nivel}</td><td>${selUnidade(u, a.unidade)}</td><td>${fmtData(u.criado_em)}</td><td class="sx-acs">${bts || '<span class="sx-sub">—</span>'}<span class="sx-okt sx-okt-u"></span></td></tr>`; }).join("")}</tbody></table>`;
  } catch(err){ el.innerHTML = `<p class="sx-av" style="padding:10px 12px">${esc(N().msgErro(err))}</p>`; }
}
const acha = uid => lista.find(u => u.uid === uid);
const ok = (el, t) => { const s = el.closest("tr").querySelector(".sx-okt-u"); if(s){ s.textContent = " " + t; setTimeout(() => { s.textContent = ""; }, 4000); } };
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
      // Só o nível Unidade tem unidade; nos outros níveis ela não vale
      if(novo !== "unidade" && u.unidade) await N().definirUnidade(uid, null);
      log(u.perfil === "pendente" ? "Cadastro aprovado" : "Nível alterado", `${u.nome}: ${GT.PERFIL_TXT[u.perfil] || u.perfil} → ${GT.PERFIL_TXT[novo] || novo}`);
      if(eu) return location.reload();
      await listar();
      if(novo === "unidade") alert(`Escolha agora, na coluna Unidade, a unidade de ${u.nome}. Sem ela a pessoa não consegue fazer pedidos.`);
    } else if(t.dataset.campo === "unidade"){
      t.disabled = true; await N().definirUnidade(uid, t.value); u.unidade = t.value || null; t.disabled = false;
      t.classList.toggle("sx-sel-falta", !t.value); ok(t, "✓ salvo");
      log("Unidade do usuário alterada", `${u.nome}: ${nomeUnidade(t.value) || "—"}`);
    }
  } catch(err){ falha(err); listar(); }
}
async function clicou(e){
  const b = e.target.closest("button[data-ac]"); if(!b) return;
  const u = acha(b.dataset.uid); if(!u) return;
  try {
    if(b.dataset.ac === "perfil"){ window.App && App.abrirPerfil && App.abrirPerfil(u.uid); }
    else if(b.dataset.ac === "senha"){
      if(!confirm(`Enviar para ${u.email} o link para criar uma senha nova?`)) return;
      await N().redefinir(u.email); ok(b, "✓ link enviado");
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
function tabelaPerms(){
  const el = $("#sxPerms"); if(!el) return; let grupo = "";
  el.innerHTML = `<table class="sx-perm"><thead><tr><th>Função</th><th>Unidade</th><th>Técnico</th><th>Supervisor</th><th>Administrador</th></tr></thead><tbody>${GT.FUNCOES.map(([k,nome,g,exp]) => {
    const cab = g !== grupo ? `<tr class="sx-pg"><td colspan="5">${esc(grupo = g)}</td></tr>` : "";
    const cx = n => `<td><label class="sx-sw2"><input type="checkbox" data-nivel="${n}" data-func="${k}"${GT.perms[n] && GT.perms[n][k] ? " checked" : ""} aria-label="${esc(nome)} · ${GT.NIVEIS[n]}"><span aria-hidden="true"></span></label></td>`;
    // Unidade nunca abre o painel (entra direto na Área do Cliente): coluna fixa em "—"
    return cab + `<tr><td><b>${esc(nome)}</b><span class="sx-sub">${esc(exp)}</span></td><td><span class="flat">—</span></td>${cx("tecnico")}${cx("supervisor")}<td><span class="sx-okt" title="Administrador pode tudo">✓</span></td></tr>`; }).join("")}
    <tr class="sx-pg"><td colspan="5">Nível Unidade (fixo)</td></tr><tr><td><b>Área do Cliente</b><span class="sx-sub">Quem tem o nível Unidade entra direto na Área do Cliente da unidade definida no cadastro: faz o pedido e acompanha até o recebimento.</span></td><td><span class="sx-okt">✓</span></td><td><span class="flat">—</span></td><td><span class="flat">—</span></td><td><span class="flat">—</span></td></tr>
    <tr class="sx-pg"><td colspan="5">Só administrador (fixo)</td></tr>${GT.FUNCOES_ADMIN.map(([n,e]) => `<tr><td><b>${esc(n)}</b><span class="sx-sub">${esc(e)}</span></td><td><span class="flat">—</span></td><td><span class="flat">—</span></td><td><span class="flat">—</span></td><td><span class="sx-okt">✓</span></td></tr>`).join("")}</tbody></table>`;
}

let montado = false;
GT.montarUsuarios = () => {
  if(montado) return; montado = true;
  if(GT.pode("usuarios_ver")){
    GT.listarUsuarios = listar;                           // a casca chama sempre que a aba Usuários abre
    $("#sxUsuarios").addEventListener("change", mudou);
    $("#sxUsuarios").addEventListener("click", clicou);
    const podeCriar = GT.pode("usuarios_criar");
    $("#sxNovoBox").hidden = !podeCriar;
    if(podeCriar){
      $("#sxNovoNivel").innerHTML = niveisQuePosso().map(v => `<option value="${v}"${v === "unidade" ? " selected" : ""}>${GT.NIVEIS[v]}</option>`).join("");
      const f = $("#sxNovo"), msg = $("#sxNovoMsg");
      // Unidade só aparece (e é obrigatória) quando o nível escolhido é Unidade
      const encherUnidades = () => { const atual = f.unidade.value; $("#sxNovoUnidade").innerHTML = '<option value="">— escolha a unidade —</option>' + unidades().map(x => `<option value="${esc(x.id)}">${esc(x.nome)}</option>`).join(""); f.unidade.value = atual; };
      const ajustaNivel = () => { const ehUni = f.perfil.value === "unidade"; $("#sxNovoUnidadeLbl").hidden = !ehUni; f.unidade.required = ehUni; if(ehUni) encherUnidades(); };
      f.perfil.addEventListener("change", ajustaNivel); f.unidade.addEventListener("focus", encherUnidades); ajustaNivel();
      f.onsubmit = async e => {
        e.preventDefault(); const b = f.querySelector("button[type=submit]");
        if(f.perfil.value === "unidade" && !f.unidade.value){ msg.className = "sx-msg sx-av"; msg.textContent = "Escolha a unidade da pessoa."; f.unidade.focus(); return; }
        if(f.perfil.value === "admin" && !confirm(`Cadastrar ${f.nome.value} como ADMINISTRADOR?`)) return;
        b.disabled = true; msg.className = "sx-msg"; msg.textContent = "Cadastrando…";
        try { await N().criarUsuario(f.nome.value, f.email.value, f.senha.value, f.perfil.value, f.unidade.value);
          log("Usuário cadastrado", `${f.nome.value} (${f.email.value}) · ${GT.NIVEIS[f.perfil.value]}${f.perfil.value === "unidade" ? " · " + nomeUnidade(f.unidade.value) : ""}`);
          msg.className = "sx-msg sx-okt"; msg.textContent = `✓ ${f.nome.value} cadastrado(a) como ${GT.NIVEIS[f.perfil.value]}.`; f.reset(); f.perfil.value = "unidade"; ajustaNivel(); listar(); }
        catch(err){ msg.className = "sx-msg sx-av"; msg.textContent = N().msgErro(err); }
        b.disabled = false;
      };
    }
  }
  if(souAdmin()){
    GT.tabelaPerms = tabelaPerms;
    $("#sxPerms").addEventListener("change", async e => {
      const c = e.target; if(!c.dataset.func) return; const msg = $("#sxPermsMsg");
      c.disabled = true;
      try { await N().definirPermissao(c.dataset.nivel, c.dataset.func, c.checked);
        (GT.perms[c.dataset.nivel] = GT.perms[c.dataset.nivel] || {})[c.dataset.func] = c.checked;
        msg.className = "sx-msg sx-okt"; msg.textContent = "✓ salvo"; setTimeout(() => { msg.textContent = ""; }, 2500); }
      catch(err){ c.checked = !c.checked; msg.className = "sx-msg sx-av"; msg.textContent = N().msgErro(err); }
      c.disabled = false;
    });
    $("#sxPermsPad").onclick = async () => {
      if(!confirm("Voltar todas as permissões de Técnico e Supervisor para o padrão?")) return;
      try { await N().salvarPermissoes(GT.PERMS_PADRAO); GT.perms = JSON.parse(JSON.stringify(GT.PERMS_PADRAO)); tabelaPerms(); log("Permissões voltaram ao padrão", ""); }
      catch(err){ falha(err); }
    };
  }
};
})();
