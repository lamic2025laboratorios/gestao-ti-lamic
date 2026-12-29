/* ══════════════════════════════════════════════════════════
   Gestão TI — Configurações › Gerais (Configurações padrão, Unidades e Setores)
   Desenho do sistema de Termos (APLICATIVO TERMO/app.js: cfgUnidades e a
   janela "equipe" da unidade). Os dados são os mesmos de antes:
   - units/{id} = nome da unidade; unitSetores/{unidade}/{setor} = nome do
     setor. Toda unidade tem ao menos um setor: a que não tem ganha
     "Própria Unidade" (chave fixa "padrao", nunca duplica).
   - Configurações padrão: permissoes/unidade/solicitacoes_direto. Ligada,
     quem tem o perfil Colaborador entra direto na Área de Solicitações,
     mesmo com a Área do Sistema liberada (só o administrador muda).
   - A equipe da unidade são as pessoas com usuarios/{uid}.unidade = id.
     "Vincular" troca a unidade da pessoa (e tira o setor, que era da outra).
   Usa as janelas de js/usuarios.js (GT.janela, GT.confirmar).
   ══════════════════════════════════════════════════════════ */
(function(){
"use strict";
const GT = window.GT, $ = GT.$, esc = GT.esc;
const N = () => GT.nuvem;
const ICO = () => GT.ICO;
const souAdmin = () => !!GT.sessao && GT.sessao.perfil === "admin";
const log = (acao, detalhe) => { try { window.App && App._logActivity && App._logActivity("Configurações", acao, detalhe); } catch(e){} };
const aviso = (t, tipo) => { try { window.toast ? toast(t, tipo) : alert(t); } catch(e){} };
const igual = (a, b) => String(a || "").trim().toLocaleLowerCase("pt-BR") === String(b || "").trim().toLocaleLowerCase("pt-BR");

const unidades = () => Object.entries((window.State && State.units) || {})
  .map(([id, nome]) => ({ id, nome: String(nome || "") })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
// Pessoas cadastradas (a casca escuta usuarios só para quem pode ver usuários)
const vePessoas = () => GT.pode("usuarios_ver") && !!(window.State && State._adminsChegaram);
const pessoas = () => Object.values((window.State && State.admins) || {}).filter(u => u && u.uid);
const daUnidade = id => pessoas().filter(u => u.unidade === id);
const doSetor = (un, s) => pessoas().filter(u => u.unidade === un && u.setor === s);
const nPessoas = n => n === 1 ? "1 pessoa" : n + " pessoas";
const nSetores = n => n === 1 ? "1 setor" : n + " setores";

/* Setores de uma unidade. A que não tem nenhum ganha "Própria Unidade" na
   hora (set na chave fixa "padrao": Financeiro e casca podem tentar juntos
   sem duplicar; as regras deixam só se ainda não existe). */
const semeando = new Set();
function setores(un){
  const l = GT.setoresDe(un);
  if(!l.length && un && ((window.State && State.units) || {})[un] && !semeando.has(un)){
    semeando.add(un);
    Promise.resolve(DB.set(`unitSetores/${un}/padrao`, "Própria Unidade")).then(() => semeando.delete(un), () => semeando.delete(un));
  }
  return l;
}

const iniciaisUn = nome => GT.iniciais(nome).slice(0, 2);
const linhaVazia = t => `<li class="linha-vazia">${esc(t)}</li>`;

/* ══════════ Gerais › Configurações padrão ══════════ */
function desenharPadrao(){
  const sec = $("#cfg-sec-padrao"); if(!sec || !souAdmin()) return;
  if(!sec.dataset.feito){
    sec.dataset.feito = "1";
    sec.innerHTML = `<section class="tc-card"><h3>Configurações padrão</h3>
      <p class="tc-hint">Valem para todo o sistema. O que cada perfil pode fazer fica em Usuários › Permissões.</p>
      <div class="linhas" id="padLinhas"></div><p class="perm-msg" id="padMsg" role="status"></p></section>`;
    sec.addEventListener("change", async e => {
      const c = e.target; if(!c.dataset || c.dataset.pad !== "direto") return;
      const v = c.checked; c.disabled = true;
      const m = $("#padMsg");
      try {
        await N().definirPermissao("unidade", "solicitacoes_direto", v);
        (GT.perms.unidade = GT.perms.unidade || {}).solicitacoes_direto = v;
        log("Configuração padrão alterada", `Colaborador entra direto na Área de Solicitações: ${v ? "ligado" : "desligado"}`);
        m.className = "perm-msg"; m.textContent = v ? "✓ Ligado: o Colaborador entra direto na Área de Solicitações." : "✓ Desligado: o Colaborador com as duas áreas escolhe ao entrar.";
      } catch(err){ c.checked = !v; m.className = "perm-msg erro"; m.textContent = N().msgErro(err); }
      c.disabled = false;
      clearTimeout(m._t); m._t = setTimeout(() => { m.textContent = ""; }, 4000);
    });
  }
  $("#padLinhas").innerHTML = GT.linhaChave("Automático: tela de Solicitações para o perfil Colaborador",
    "Ligado, quem tem o perfil Colaborador entra direto na Área de Solicitações ao fazer login, mesmo que também tenha a Área do Sistema liberada. Desligado, quem tem as duas áreas escolhe ao entrar.",
    GT.tgl('data-pad="direto"', GT.colaboradorDireto(), "Automático: tela de Solicitações para o perfil Colaborador"));
}

/* ══════════ Gerais › Unidades ══════════ */
const podeCad = () => GT.pode("editar_cadastros");
function desenharUnidades(){
  const sec = $("#cfg-sec-unidades"); if(!sec) return;
  if(!sec.dataset.feito){
    sec.dataset.feito = "1";
    sec.innerHTML = `<section class="tc-card"><div class="tc-lh"><h3>Unidades</h3>${podeCad() ? `<button type="button" class="tb-b" data-ac="nova">${ICO().mais} Nova unidade</button>` : ""}</div>
      <p class="tc-hint">As unidades da LAMIC. A unidade do cadastro de cada pessoa é para onde vão os pedidos dela. Clique em “pessoas” para ver a equipe e vincular usuários.</p>
      <ul class="linhas" id="unLinhas"></ul></section>`;
    sec.addEventListener("click", e => {
      const b = e.target.closest("button[data-ac]"); if(!b || b.disabled) return;
      const id = b.dataset.id, ac = b.dataset.ac;
      if(ac === "nova") formUnidade(null);
      else if(ac === "editar") formUnidade(id);
      else if(ac === "apagar") apagarUnidade(id);
      else if(ac === "equipe") abrirEquipe(id);
      else if(ac === "setores"){ unSel = id; App.ir("configuracoes/gerais/setores"); }
    });
  }
  const l = unidades();
  $("#unLinhas").innerHTML = l.length ? l.map(u => {
    const n = setores(u.id).length, eq = vePessoas() ? daUnidade(u.id).length : null;
    return `<li class="linha"><span class="un-cod" aria-hidden="true">${esc(iniciaisUn(u.nome))}</span>
      <div class="linha-txt"><b>${esc(u.nome)}</b><small><button type="button" class="tc-link" data-ac="setores" data-id="${esc(u.id)}">${esc(nSetores(n))}</button></small></div>
      <div class="linha-acoes">${eq === null ? "" : `<button type="button" class="un-equipe${eq ? "" : " zero"}" data-ac="equipe" data-id="${esc(u.id)}" aria-label="Equipe de ${esc(u.nome)}: ${esc(nPessoas(eq))}">${ICO().pessoas}${esc(nPessoas(eq))}</button>`}
        ${podeCad() ? `<button type="button" class="tc-ic" data-ac="editar" data-id="${esc(u.id)}" title="Renomear" aria-label="Renomear ${esc(u.nome)}">${ICO().lapis}</button>
        <button type="button" class="tc-ic perigo" data-ac="apagar" data-id="${esc(u.id)}" title="Apagar" aria-label="Apagar ${esc(u.nome)}">${ICO().lixo}</button>` : ""}</div></li>`;
  }).join("") : linhaVazia(podeCad() ? "Nenhuma unidade cadastrada. Use “Nova unidade”." : "Nenhuma unidade cadastrada.");
}
// Janela com um campo só (nome da unidade ou do setor)
function formNome({ titulo, sub, rotulo, valor = "", dica = "", botao, salvar }){
  const j = GT.janela({ titulo, sub, classe: "jan-p", fixa: true });
  j.corpo.innerHTML = `<div class="jan-form"><label>${esc(rotulo)} <input data-nome maxlength="80" autocomplete="off"></label>
    ${dica ? `<small class="campo-dica">${esc(dica)}</small>` : ""}<div class="jan-err" role="alert"></div>
    <div class="jan-acoes"><button type="button" class="tb-b sec" data-volta>Cancelar</button><button type="button" class="tb-b" data-ok>${esc(botao)}</button></div></div>`;
  const inp = j.corpo.querySelector("[data-nome]"), err = j.corpo.querySelector(".jan-err"), ok = j.corpo.querySelector("[data-ok]");
  inp.value = valor; inp.focus(); inp.select();
  j.corpo.querySelector("[data-volta]").onclick = j.fechar;
  const ir = async () => {
    const nome = inp.value.trim().replace(/\s+/g, " ").slice(0, 80);
    ok.disabled = true;
    try { const m = await salvar(nome); if(m){ err.textContent = m; ok.disabled = false; inp.focus(); return; } j.fechar(); }
    catch(e){ err.textContent = "Não foi possível salvar: " + N().msgErro(e); ok.disabled = false; }
  };
  ok.onclick = ir;
  inp.addEventListener("keydown", e => { if(e.key === "Enter"){ e.preventDefault(); ir(); } });
}
function formUnidade(id){
  if(!podeCad()) return;
  const u = id ? unidades().find(x => x.id === id) : null; if(id && !u) return;
  formNome({ titulo: u ? "Renomear unidade" : "Nova unidade", sub: u ? u.nome : "Cadastre uma unidade da LAMIC.", rotulo: "Nome da unidade", valor: u ? u.nome : "",
    dica: u ? "As pessoas e os pedidos continuam ligados à unidade: só o nome muda." : "A unidade nasce com o setor “Própria Unidade”. Os outros setores ficam em Gerais › Setores.",
    botao: u ? "Salvar" : "Cadastrar unidade",
    salvar: async nome => {
      if(!nome) return "Informe o nome da unidade.";
      if(unidades().some(x => x.id !== id && igual(x.nome, nome))) return "Já existe uma unidade com esse nome.";
      if(u){ if(nome === u.nome) return; await DB.set(`units/${u.id}`, nome); log("Unidade renomeada", `${u.nome} → ${nome}`); aviso("✓ Unidade renomeada."); }
      // Só cria a unidade: o setor "Própria Unidade" nasce no próximo desenho (setores())
      else { await DB.push("units", nome); log("Unidade cadastrada", nome); aviso("✓ Unidade cadastrada."); }
      repintar();
    } });
}
function apagarUnidade(id){
  if(!podeCad()) return;
  const u = unidades().find(x => x.id === id); if(!u) return;
  const eq = vePessoas() ? daUnidade(id).length : 0;
  GT.confirmar({ titulo: "Apagar unidade", sub: u.nome, botao: "Apagar unidade",
    texto: `Apagar a unidade "${u.nome}"? Os setores dela também saem. Pedidos antigos continuam guardados com o nome da unidade.`,
    alerta: eq ? `${nPessoas(eq)} ${eq === 1 ? "está" : "estão"} nesta unidade e ${eq === 1 ? "fica" : "ficam"} com “unidade apagada” no cadastro: escolha outra unidade para ${eq === 1 ? "ela" : "elas"} depois.` : "",
    acao: async () => { await Promise.all([DB.remove(`units/${id}`), DB.remove(`unitSetores/${id}`)]); log("Unidade apagada", u.nome); } })
    .then(ok => { if(ok){ aviso("Unidade apagada."); repintar(); } });
}

/* Equipe da unidade: as pessoas dela por perfil e "Vincular usuário" */
let janEq = null;   // {id, j}
const podeVincular = u => { const a = GT.acoesUsuario ? GT.acoesUsuario(u) : {}; return !!a.unidade; };
function abrirEquipe(id){
  if(!vePessoas()) return;
  if(janEq) janEq.j.fechar();
  const j = GT.janela({ classe: "jan-m" });
  janEq = { id, j };
  j.aoFechar(() => { if(janEq && janEq.j === j) janEq = null; });
  j.corpo.addEventListener("click", async e => {
    const b = e.target.closest("button[data-ac]"); if(!b || b.disabled) return;
    if(b.dataset.ac === "ver"){ const uid = b.dataset.uid; j.fechar(); GT.abrirUsuario(uid); }
    if(b.dataset.ac === "vincular"){
      const s = j.corpo.querySelector("#eqPessoa"), u = s && ((State.admins || {})[s.value]); if(!u) return;
      const msg = j.corpo.querySelector(".ud-ok");
      b.disabled = true;
      try {
        const campos = { unidade: id };
        if(u.setor && !GT.nomeSetor(id, u.setor)) campos.setor = null;   // o setor era da outra unidade
        await N().salvarUsuario(u.uid, campos);
        log("Usuário vinculado à unidade", `${u.nome} → ${GT.nomeUnidade(id)}`);
        msg.style.color = ""; msg.textContent = `✓ ${u.nome} agora é da ${GT.nomeUnidade(id)}.`;
      } catch(err){ msg.style.color = "var(--tc-bad)"; msg.textContent = N().msgErro(err); b.disabled = false; }
    }
  });
  pintarEquipe();
}
function pintarEquipe(){
  if(!janEq) return;
  const { id, j } = janEq, nome = GT.nomeUnidade(id);
  if(!nome){ j.fechar(); return; }
  const eq = daUnidade(id);
  j.titulo("Equipe · " + nome); j.subtitulo(nPessoas(eq.length) + " nesta unidade"); j.avatar(iniciaisUn(nome));
  const msg = j.corpo.querySelector(".ud-ok"), txt = msg ? msg.textContent : "";
  const fora = pessoas().filter(u => u.unidade !== id && podeVincular(u)).sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR"));
  const podeAlgum = GT.pode("usuarios_aprovar") || souAdmin();
  j.corpo.innerHTML = `<div class="ugs">${GT.gruposUsuarios(eq, false) || '<p class="ug-vazio">Ninguém nesta unidade ainda.</p>'}</div>
    ${podeAlgum ? `<div class="vinc"><label>Vincular usuário a esta unidade <select id="eqPessoa"${fora.length ? "" : " disabled"}>${fora.length ? fora.map(u => `<option value="${esc(u.uid)}">${esc(u.nome)} · ${esc(GT.PERFIL_TXT[u.perfil] || u.perfil)}${u.unidade ? " · " + esc(GT.nomeUnidade(u.unidade) || "unidade apagada") : ""}</option>`).join("") : "<option>Todos já estão nesta unidade</option>"}</select></label>
      <button type="button" class="tb-b" data-ac="vincular"${fora.length ? "" : " disabled"}>${ICO().mais} Vincular</button></div>` : ""}
    <div class="ud-pe"><span class="ud-ok" role="status"></span></div>`;
  if(txt) j.corpo.querySelector(".ud-ok").textContent = txt;
}

/* ══════════ Gerais › Setores ══════════ */
let unSel = "";   // unidade escolhida em Setores
function desenharSetores(){
  const sec = $("#cfg-sec-setores"); if(!sec) return;
  const lu = unidades();
  if(!lu.some(u => u.id === unSel)) unSel = lu.length ? lu[0].id : "";
  if(!sec.dataset.feito){
    sec.dataset.feito = "1";
    sec.innerHTML = `<section class="tc-card"><div class="tc-lh"><h3>Setores</h3><span id="seBt"></span></div>
      <p class="tc-hint">Cada unidade tem os próprios setores. O setor entra no cadastro da pessoa (Usuários › Gerenciar). Toda unidade precisa de ao menos um setor.</p>
      <div class="tc-setor-uni"><label for="seUn">Unidade</label><select id="seUn" class="tc-sel"></select></div>
      <ul class="linhas" id="seLinhas"></ul></section>`;
    sec.querySelector("#seUn").addEventListener("change", e => { unSel = e.target.value; desenharSetores(); });
    sec.addEventListener("click", e => {
      const b = e.target.closest("button[data-ac]"); if(!b || b.disabled) return;
      if(b.dataset.ac === "novo") formSetor(unSel, null);
      else if(b.dataset.ac === "editar") formSetor(unSel, b.dataset.id);
      else if(b.dataset.ac === "apagar") apagarSetor(unSel, b.dataset.id);
    });
  }
  $("#seUn").innerHTML = lu.length ? lu.map(u => `<option value="${esc(u.id)}"${u.id === unSel ? " selected" : ""}>${esc(u.nome)}</option>`).join("") : '<option value="">— nenhuma unidade —</option>';
  $("#seUn").disabled = !lu.length;
  $("#seBt").innerHTML = podeCad() && unSel ? `<button type="button" class="tb-b" data-ac="novo">${ICO().mais} Novo setor</button>` : "";
  if(!unSel){ $("#seLinhas").innerHTML = linhaVazia("Cadastre uma unidade antes, em Gerais › Unidades."); return; }
  const l = setores(unSel);
  $("#seLinhas").innerHTML = l.length ? l.map(s => {
    const n = vePessoas() ? doSetor(unSel, s.id).length : null;
    return `<li class="linha"><span class="un-cod" aria-hidden="true">${ICO().setor}</span>
      <div class="linha-txt"><b>${esc(s.nome)}</b>${n === null ? "" : `<small>${esc(nPessoas(n))}</small>`}</div>
      ${podeCad() ? `<div class="linha-acoes"><button type="button" class="tc-ic" data-ac="editar" data-id="${esc(s.id)}" title="Renomear" aria-label="Renomear ${esc(s.nome)}">${ICO().lapis}</button>
        <button type="button" class="tc-ic perigo" data-ac="apagar" data-id="${esc(s.id)}" title="${l.length <= 1 ? "A unidade precisa ter ao menos um setor" : "Apagar"}" aria-label="Apagar ${esc(s.nome)}"${l.length <= 1 ? " disabled" : ""}>${ICO().lixo}</button></div>` : ""}</li>`;
  }).join("") : linhaVazia("Criando o setor “Própria Unidade”…");
}
function formSetor(un, id){
  if(!podeCad() || !un) return;
  const nUn = GT.nomeUnidade(un), s = id ? GT.setoresDe(un).find(x => x.id === id) : null; if(id && !s) return;
  formNome({ titulo: s ? "Renomear setor" : "Novo setor", sub: nUn, rotulo: "Nome do setor", valor: s ? s.nome : "",
    dica: s ? "Quem está neste setor continua nele: só o nome muda." : "", botao: s ? "Salvar" : "Cadastrar setor",
    salvar: async nome => {
      if(!nome) return "Informe o nome do setor.";
      if(GT.setoresDe(un).some(x => x.id !== id && igual(x.nome, nome))) return "Esse setor já existe nesta unidade.";
      if(s){ if(nome === s.nome) return; await DB.set(`unitSetores/${un}/${s.id}`, nome); log("Setor renomeado", `${nUn}: ${s.nome} → ${nome}`); aviso("✓ Setor renomeado."); }
      else { await DB.push(`unitSetores/${un}`, nome); log("Setor cadastrado", `${nUn} › ${nome}`); aviso("✓ Setor cadastrado."); }
      repintar();
    } });
}
function apagarSetor(un, id){
  if(!podeCad()) return;
  const l = GT.setoresDe(un), s = l.find(x => x.id === id); if(!s) return;
  if(l.length <= 1){ aviso("A unidade precisa ter ao menos um setor.", "error"); return; }
  const nUn = GT.nomeUnidade(un), n = vePessoas() ? doSetor(un, id).length : 0;
  GT.confirmar({ titulo: "Apagar setor", sub: `${nUn} › ${s.nome}`, botao: "Apagar setor",
    texto: `Apagar o setor "${s.nome}"? Pedidos antigos que usaram este setor mantêm o nome salvo: ele só some da lista de opções.`,
    alerta: n ? `${nPessoas(n)} ${n === 1 ? "está" : "estão"} neste setor e ${n === 1 ? "fica" : "ficam"} sem setor no cadastro.` : "",
    acao: async () => { await DB.remove(`unitSetores/${un}/${id}`); log("Setor apagado", `${nUn} › ${s.nome}`); } })
    .then(ok => { if(ok){ aviso("Setor apagado."); repintar(); } });
}

/* ══════════ Entrada: a casca chama ao abrir cada sub-aba ══════════ */
const DESENHO = { "gerais/padrao": desenharPadrao, "gerais/unidades": desenharUnidades, "gerais/setores": desenharSetores };
let subAberta = "";
function repintar(){
  const fn = DESENHO[subAberta], sec = subAberta && document.getElementById("cfg-sec-" + subAberta.split("/")[1]);
  if(fn && sec && !sec.hidden && document.getElementById("tab-home-config")?.classList.contains("active")) fn();
  pintarEquipe();
}
GT.cfgGerais = {
  desenhar(sub){ subAberta = sub; const fn = DESENHO[sub]; if(fn) fn(); },
  repintar
};
// Outro administrador mudou as permissões (ou a Configuração padrão): acompanha
if(GT.aoMudarPermissoes) GT.aoMudarPermissoes.push(() => repintar());
})();
