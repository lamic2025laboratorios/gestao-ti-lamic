/* ══════════════════════════════════════════════════════════
   Gestão TI — login e cadastro
   Mesmo sistema do Supervisão (sistema-supervisao/js/nuvem.js + login.js),
   adaptado ao Firebase modular v10 que a casca já carrega (window._fb, ver
   o <script type="module"> do index.html).

   Login: Firebase Authentication, e-mail e senha.
   Banco (Realtime Database):
     usuarios/{uid}              -> {nome, email, perfil, unidade, criado_em, alterado_em, alterado_por, perfil_antes}
                                    perfil: "pendente" | "unidade" | "tecnico" | "supervisor" | "admin" | "bloqueado"
                                    unidade: id da unidade (só para o nível Unidade — é a unidade dos pedidos dela)
     permissoes/{nível}/{função} -> true/false (o que Técnico e Supervisor podem fazer;
                                    Administrador pode tudo — Configurações › Permissões)
   O sistema só abre depois que a pessoa entra com um nível liberado. Aí este
   arquivo chama App.aoEntrar(sessao) do script.js.
   ══════════════════════════════════════════════════════════ */
(function(){
"use strict";
const GT = window.GT = window.GT || {};
const $ = GT.$ = s => document.querySelector(s);
GT.esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/* ---------- hierarquia: níveis e funções ---------- */
GT.NIVEIS = {unidade:"Unidade", tecnico:"Técnico", supervisor:"Supervisor", admin:"Administrador"};
GT.PERFIL_TXT = {admin:"Administrador", supervisor:"Supervisor", tecnico:"Técnico", unidade:"Unidade", pendente:"Aguardando aprovação", bloqueado:"Bloqueado"};
// Funções que o administrador liga/desliga por nível em Configurações › Permissões. [chave, nome, grupo da tela, explicação]
GT.FUNCOES = [
  ["ver_financeiro","Ver o Financeiro","Módulos","Abrir o módulo Financeiro (solicitações, compras, estoque, calendário)."],
  ["ver_inventario","Ver o Inventário TI","Módulos","Abrir o Inventário TI."],
  ["editar_cadastros","Unidades e setores","Configurações","Abrir Configurações › Unidades e cadastrar, renomear ou apagar unidades e setores."],
  ["usuarios_ver","Ver a lista de usuários","Usuários","Abrir a aba Usuários e ver nome, e-mail, nível e unidade."],
  ["usuarios_criar","Cadastrar usuário","Usuários","Criar a conta de outra pessoa (nunca de administrador)."],
  ["usuarios_aprovar","Aprovar e editar usuário","Usuários","Liberar cadastro pendente e mudar nível (Unidade/Técnico/Supervisor) e a unidade de quem é nível Unidade."],
  ["usuarios_bloquear","Bloquear e desbloquear","Usuários","Tirar ou devolver o acesso sem apagar o cadastro."],
  ["usuarios_apagar_unidade","Apagar usuário Unidade","Usuários","Remover do sistema quem tem nível Unidade."],
  ["usuarios_apagar_tecnico","Apagar usuário Técnico","Usuários","Remover do sistema quem tem nível Técnico."],
  ["usuarios_apagar_supervisor","Apagar usuário Supervisor","Usuários","Remover do sistema quem tem nível Supervisor."],
  ["usuarios_redefinir_senha","Redefinir senha de usuário","Usuários","Enviar para o e-mail da pessoa o link para criar senha nova."]
];
// Só administrador, sempre (não dá para liberar para outro nível)
GT.FUNCOES_ADMIN = [["Dar ou tirar o nível Administrador","Só um administrador promove ou rebaixa outro administrador."],
  ["Editar, bloquear ou apagar um Administrador","Ninguém abaixo mexe na conta de um administrador."],
  ["Configurar as permissões","Só administrador muda esta tabela."]];
// Nível Unidade: entra direto na tela "Solicitar Compra TI" (fixo, não depende da tabela)
GT.PERMS_PADRAO = {
  unidade:{},
  tecnico:{ver_financeiro:true, ver_inventario:true},
  supervisor:{ver_financeiro:true, ver_inventario:true, editar_cadastros:true, usuarios_ver:true, usuarios_criar:true, usuarios_aprovar:true}
};
/* Abas dos módulos: cada uma tem "ver" (<chave>_ver) e, onde faz sentido,
   "editar" (<chave>_editar). Ficam em Configurações › Permissões (por nível)
   e em Usuários › Acessos (por pessoa).
   Padrão: a aba segue o módulo. Quem tem "Ver o Financeiro" (ou o Inventário)
   continua vendo todas as abas dele, como antes, até o administrador desligar
   alguma. A exceção é soAdmin: a aba começa liberada só para administrador.
   No banco (database.rules.json) já vale: o módulo do Inventário
   (ver_inventario) e só administrador mudar permissões e acessos. A
   conferência de cada aba no banco é o passo seguinte das regras. */
GT.MODULOS = [
  {id:"financeiro", nome:"Financeiro", perm:"ver_financeiro", abas:[
    {k:"fin_dashboard",    nome:"Dashboard",     editar:false},
    {k:"fin_calendario",   nome:"Calendário",    editar:true},
    {k:"fin_solicitacoes", nome:"Solicitações",  editar:true},
    {k:"fin_estoque",      nome:"Estoque",       editar:true},
    {k:"fin_config",       nome:"Configurações", editar:true}]},
  {id:"inventario", nome:"Inventário TI", perm:"ver_inventario", abas:[
    {k:"inv_dashboard",    nome:"Dashboard (unidades e guichês)", editar:true},
    {k:"inv_acessos",      nome:"Acessos",       editar:true, soAdmin:true},
    {k:"inv_equip",        nome:"Equipamentos",  editar:true},
    {k:"inv_estoque",      nome:"Estoque",       editar:true},
    {k:"inv_config",       nome:"Configurações", editar:true}]}
];
// função → {módulo, aba, tipo}: "fin_estoque_editar" → Financeiro, Estoque, editar
GT.ABA_DE = {};
GT.MODULOS.forEach(m => m.abas.forEach(a => {
  GT.ABA_DE[a.k + "_ver"] = {m, a, tipo:"ver"};
  if(a.editar) GT.ABA_DE[a.k + "_editar"] = {m, a, tipo:"editar"};
}));
GT.perms = JSON.parse(JSON.stringify(GT.PERMS_PADRAO));
// Exceções por pessoa (permissoes_pessoa/<uid>): "liberar" ou "bloquear"; sem valor = segue o nível
GT.permsPessoa = {};
GT.sessao = null;
// O que o NÍVEL dá, sem as exceções da pessoa. Aba sem valor gravado segue o módulo.
GT.permNivel = (nivel, f) => {
  const t = GT.perms[nivel] || {};
  if(t[f] !== undefined) return !!t[f];
  const x = GT.ABA_DE[f];
  if(!x || x.a.soAdmin) return false;
  return GT.permNivel(nivel, x.m.perm);
};
// Regra de uma função para um nível + exceções de uma pessoa (sem as travas de módulo)
const valorDe = (nivel, pessoa, f) => {
  const p = (pessoa || {})[f];
  if(p === "liberar") return true;
  if(p === "bloquear") return false;
  return GT.permNivel(nivel, f);
};
/* Pode? Ordem: administrador (pode tudo) → exceção da pessoa → nível.
   Aba só vale com o módulo liberado; "editar" só vale com o "ver" da aba. */
GT.podeComo = (nivel, pessoa, f) => {
  if(nivel === "admin") return true;
  const x = GT.ABA_DE[f];
  if(x){
    if(!valorDe(nivel, pessoa, x.m.perm)) return false;
    if(x.tipo === "editar" && !valorDe(nivel, pessoa, x.a.k + "_ver")) return false;
  }
  return valorDe(nivel, pessoa, f);
};
// A pessoa logada pode fazer isto?
GT.pode = f => { const s = GT.sessao; if(!s) return false; return GT.podeComo(s.perfil, GT.permsPessoa, f); };
// Quem quer saber quando as permissões mudam (menu, módulos abertos): GT.aoMudarPermissoes.push(fn)
GT.aoMudarPermissoes = [];
const avisarPermissoes = () => GT.aoMudarPermissoes.forEach(fn => { try { fn(); } catch(e){ console.error("[permissões]", e); } });

const domPronto = () => document.readyState !== "loading" ? Promise.resolve() : new Promise(r => document.addEventListener("DOMContentLoaded", r, {once:true}));
const fbPronto  = () => window._firebaseReady ? Promise.resolve() : new Promise(r => document.addEventListener("firebaseReady", r, {once:true}));

/* ══════════ Nuvem: Auth + Realtime Database ══════════ */
const N = GT.nuvem = {};
const F = () => window._fb;
const ref = p => window._ref(window._db, p);
const ler = async p => (await window._get(ref(p))).val();
const agora = () => new Date().toISOString();
const quem = () => (F().auth.currentUser && F().auth.currentUser.email) || "";

// Mensagens de erro do Firebase em português
N.msgErro = e => {
  const c = (e && (e.code || e.message)) || String(e);
  const T = {
    "auth/invalid-credential":"E-mail ou senha incorretos.", "auth/wrong-password":"E-mail ou senha incorretos.",
    "auth/user-not-found":"E-mail ou senha incorretos.", "auth/invalid-login-credentials":"E-mail ou senha incorretos.",
    "auth/invalid-email":"E-mail inválido.", "auth/missing-password":"Digite a senha.", "auth/missing-email":"Digite o e-mail.",
    "auth/email-already-in-use":"Já existe uma conta com este e-mail. Use \"Entrar\" ou \"Esqueci a senha\".",
    "auth/weak-password":"Senha fraca: use pelo menos 6 caracteres.",
    "auth/too-many-requests":"Muitas tentativas. Aguarde alguns minutos e tente de novo.",
    "auth/network-request-failed":"Sem conexão com o Firebase. Verifique a internet.",
    "auth/operation-not-allowed":"O login por e-mail e senha não está ativado no Firebase (Authentication > Sign-in method).",
    "auth/configuration-not-found":"O Authentication ainda não foi ativado neste projeto do Firebase (Console › Authentication › Vamos começar › E-mail/senha).",
    "auth/user-disabled":"Esta conta foi desativada.",
    "auth/unauthorized-domain":"Este endereço não está autorizado no Firebase (Authentication > Configurações > Domínios autorizados).",
    "auth/api-key-not-valid":"A apiKey do Firebase não é válida."
  };
  for(const k in T) if(c.includes(k)) return T[k];
  if(/PERMISSION_DENIED|permission[_ ]denied/i.test(c)) return "Sem permissão no banco de dados.";
  return c;
};

/* ---------- login ---------- */
N.observar = cb => F().onAuthStateChanged(F().auth, cb);
N.entrar = async (email, senha, lembrar) => {
  await F().setPersistence(F().auth, lembrar ? F().browserLocalPersistence : F().browserSessionPersistence);
  return F().signInWithEmailAndPassword(F().auth, String(email).trim(), senha);
};
N.redefinir = email => F().sendPasswordResetEmail(F().auth, String(email).trim());
N.sair = () => F().signOut(F().auth);
N.perfil = uid => ler("usuarios/" + uid);
/* Cria o perfil de quem se cadastrou. Toda conta nova nasce "Aguardando
   aprovação": quem libera é um administrador (Configurações › Usuários).
   As regras do banco (database.rules.json) só aceitam "pendente" aqui.
   Não lê mais a lista de usuários: antes, a 1ª conta virava administradora
   quando o nó usuarios estava vazio, e cada cadastro baixava a lista inteira.
   Banco sem nenhum administrador: o primeiro é criado à mão no console do
   Firebase (o console não passa pelas regras). */
N.criarPerfil = async (user, nome) => {
  const perfil = "pendente";
  await window._set(ref("usuarios/" + user.uid), {nome:String(nome || user.displayName || user.email).trim(), email:user.email, criado_em:agora(), perfil});
  return perfil;
};
N.cadastrar = async (nome, email, senha) => {
  await F().setPersistence(F().auth, F().browserSessionPersistence);
  const c = await F().createUserWithEmailAndPassword(F().auth, String(email).trim(), senha);
  try { await F().updateProfile(c.user, {displayName:nome}); } catch(e){}
  return N.criarPerfil(c.user, nome);
};

/* ---------- administração de usuários ---------- */
N.usuarios = async () => { const v = (await ler("usuarios")) || {}; return Object.entries(v).map(([uid,u]) => Object.assign({uid}, u)); };
N.definirPerfil = (uid, perfil) => window._update(ref("usuarios/" + uid), {perfil, alterado_em:agora(), alterado_por:quem()});
// guarda o nível que a pessoa tinha antes do bloqueio, para devolver ao desbloquear
N.bloquear = (uid, perfilAntes) => window._update(ref("usuarios/" + uid), {perfil:"bloqueado", perfil_antes:perfilAntes, alterado_em:agora(), alterado_por:quem()});
N.definirUnidade = (uid, unidade) => window._update(ref("usuarios/" + uid), {unidade:unidade || null, alterado_em:agora(), alterado_por:quem()});
// Cadastrar outra pessoa sem sair da própria conta: usa uma segunda conexão só para criar o login
N.criarUsuario = async (nome, email, senha, perfil, unidade) => {
  const f = F();
  const sec = f.initializeApp(f.config, "cadastro-" + Date.now());
  try {
    const a2 = f.getAuth(sec);
    const c = await f.createUserWithEmailAndPassword(a2, String(email).trim(), senha);
    try { await f.updateProfile(c.user, {displayName:nome}); } catch(e){}
    await window._set(ref("usuarios/" + c.user.uid), {nome:String(nome).trim(), email:c.user.email, perfil, unidade:(perfil === "unidade" && unidade) || null, criado_em:agora(), criado_por:quem()});
    try { await f.signOut(a2); } catch(e){}
    return c.user.uid;
  } finally { try { await f.deleteApp(sec); } catch(e){} }
};
N.removerUsuario = uid => window._remove(ref("usuarios/" + uid));

/* ---------- permissões por nível (Configurações › Permissões) ---------- */
N.carregarPermissoes = () => ler("permissoes");
N.salvarPermissoes = perms => window._set(ref("permissoes"), perms);
N.definirPermissao = (nivel, funcao, valor) => window._set(ref("permissoes/" + nivel + "/" + funcao), !!valor);
// Exceção de uma pessoa: "liberar", "bloquear" ou null (volta a seguir o nível). Só administrador grava.
N.acessosPessoa = uid => ler("permissoes_pessoa/" + uid);
N.definirAcessoPessoa = (uid, funcao, valor) => window._set(ref("permissoes_pessoa/" + uid + "/" + funcao), valor === "liberar" || valor === "bloquear" ? valor : null);
// Tabela padrão de permissões, montada como o login a monta (sem nó: padrão; sem supervisor: padrão dele)
const permsDe = pm => pm ? {unidade:pm.unidade || {}, tecnico:pm.tecnico || {}, supervisor:pm.supervisor || GT.PERMS_PADRAO.supervisor} : JSON.parse(JSON.stringify(GT.PERMS_PADRAO));

/* ══════════ Tela de login ══════════ */
let resolver; GT.sessaoPronta = new Promise(r => resolver = r);

function tela(qual){ // "entrar" | "cadastro" | "esqueci" | "espera"
  document.querySelectorAll("#auth [data-tela]").forEach(s => s.hidden = s.dataset.tela !== qual);
  msg(""); const f = document.querySelector(`#auth [data-tela="${qual}"] input`); if(f) setTimeout(() => f.focus(), 30);
}
function msg(t, ok){ document.querySelectorAll("#auth .au-msg").forEach(m => { m.textContent = t || ""; m.className = "au-msg" + (ok ? " ok" : t ? " erro" : ""); }); }
function ocupado(btn, sim, txt){ if(!btn) return; if(sim){ btn.dataset.txt = btn.textContent; btn.textContent = txt || "Aguarde…"; btn.disabled = true; } else { btn.textContent = btn.dataset.txt || btn.textContent; btn.disabled = false; } }

/* Tela de carregamento (a mesma azul da casca: #login-loading.mod) — ao abrir a
   página com sessão salva, ao entrar e ao criar conta. Fica no ar um tempo
   mínimo, senão vira só um piscão. */
let carregInicio = 0;
function carregando(texto){
  const b = $("#login-loading"); if(!b) return;
  const t = $("#login-loading-txt"); if(t) t.textContent = texto || "Carregando...";
  b.classList.add("mod"); b.classList.remove("hidden");
  carregInicio = Date.now();
}
async function fecharCarregando(minimo){
  const b = $("#login-loading"); if(!b) return;
  const falta = (minimo || 0) - (Date.now() - carregInicio);
  if(falta > 0) await new Promise(r => setTimeout(r, falta));
  b.classList.add("hidden"); b.classList.remove("mod");
}

function liberar(s){
  GT.sessao = s;
  document.documentElement.classList.remove("sem-sessao", "carregando");
  $("#auth").hidden = true;
  // Se o administrador bloquear, apagar ou mudar o nível da pessoa, a sessão
  // dela se ajusta na hora (no Supervisão vale no próximo login).
  window._onValue(ref("usuarios/" + s.uid), snap => {
    const p = snap.val();
    if(!p || !GT.NIVEIS[p.perfil]){ N.sair().finally(() => location.reload()); return; }
    if(p.perfil !== s.perfil) location.reload();
    // Unidade trocada pelo administrador: a próxima solicitação já vai pra unidade nova
    if((p.unidade || "") !== (s.unidade || "")){ s.unidade = p.unidade || ""; if(window.App && App._pintarUnidade) App._pintarUnidade(); }
  }, () => {});
  // Permissões na hora: o administrador muda a tabela do nível ou os acessos
  // da pessoa e o menu e as abas abertas se ajustam, sem entrar de novo.
  window._onValue(ref("permissoes"), snap => { GT.perms = permsDe(snap.val()); avisarPermissoes(); }, () => {});
  window._onValue(ref("permissoes_pessoa/" + s.uid), snap => { GT.permsPessoa = snap.val() || {}; avisarPermissoes(); }, () => {});
  resolver(s);
  if(window.App && App.aoEntrar) App.aoEntrar(s);
  fecharCarregando(1200);   // o sistema monta por trás da tela azul
}
function espera(perfil, email){
  tela("espera");
  $("#auEsperaT").textContent = perfil === "bloqueado" ? "Acesso bloqueado" : "Cadastro recebido";
  $("#auEsperaP").innerHTML = perfil === "bloqueado"
    ? `O acesso de <b>${GT.esc(email)}</b> está bloqueado. Fale com o administrador do sistema.`
    : `A conta <b>${GT.esc(email)}</b> foi criada e está <b>aguardando aprovação</b> do administrador. Assim que ele liberar, é só entrar de novo.`;
}
function mostrarAuth(){ document.documentElement.classList.add("sem-sessao"); document.documentElement.classList.remove("carregando"); $("#auth").hidden = false; fecharCarregando(0); }

async function iniciar(){
  await domPronto();
  carregando("Carregando...");   // até saber se já existe sessão salva
  await fbPronto();
  const lembrar = $("#auLembrar");
  try { lembrar.checked = localStorage.getItem("tic_lembrar") !== "0"; } catch(e){}
  document.querySelectorAll("#auth [data-ir]").forEach(a => a.onclick = e => { e.preventDefault(); tela(a.dataset.ir); });
  document.querySelectorAll("#auth .au-olho").forEach(b => b.onclick = () => { const i = b.parentElement.querySelector("input"); const v = i.type === "password"; i.type = v ? "text" : "password"; b.setAttribute("aria-label", v ? "Esconder senha" : "Mostrar senha"); b.classList.toggle("on", v); });

  if(!F() || !F().auth){ mostrarAuth(); tela("entrar"); msg("Não foi possível carregar o login do Firebase. Recarregue a página."); return; }
  try { F().auth.languageCode = "pt"; } catch(e){}

  let cadastrando = null;
  $("#fEntrar").onsubmit = async e => {
    e.preventDefault(); const f = e.target, b = f.querySelector("button[type=submit]");
    try { localStorage.setItem("tic_lembrar", lembrar.checked ? "1" : "0"); } catch(_){}
    ocupado(b, true, "Entrando…"); msg(""); carregando("Entrando...");
    try { await N.entrar(f.email.value, f.senha.value, lembrar.checked); }
    catch(err){ fecharCarregando(0); msg(N.msgErro(err)); ocupado(b, false); }
  };
  $("#fCadastro").onsubmit = async e => {
    e.preventDefault(); const f = e.target, b = f.querySelector("button[type=submit]");
    if(!f.nome.value.trim()){ msg("Digite o seu nome."); f.nome.focus(); return; }
    if(f.senha.value !== f.senha2.value){ msg("As senhas não são iguais."); f.senha2.focus(); return; }
    if(f.senha.value.length < 6){ msg("A senha precisa ter pelo menos 6 caracteres."); f.senha.focus(); return; }
    ocupado(b, true, "Criando conta…"); msg(""); carregando("Criando conta...");
    cadastrando = f.nome.value.trim();
    try { await N.cadastrar(cadastrando, f.email.value, f.senha.value); }
    catch(err){ cadastrando = null; fecharCarregando(0); msg(N.msgErro(err)); ocupado(b, false); }
  };
  $("#fEsqueci").onsubmit = async e => {
    e.preventDefault(); const f = e.target, b = f.querySelector("button[type=submit]");
    ocupado(b, true, "Enviando…");
    try { await N.redefinir(f.email.value); msg("Pronto. Se o e-mail estiver cadastrado, chega um link para criar uma senha nova (veja também o spam).", true); }
    catch(err){ msg(N.msgErro(err)); }
    ocupado(b, false);
  };
  $("#auSairEspera").onclick = async () => { await N.sair(); location.reload(); };
  $("#auSolicitar").onclick = async () => {
    const u = F().auth.currentUser; if(!u) return;
    try { const p = await N.criarPerfil(u, u.displayName || u.email); if(p === "admin") location.reload(); else espera(p, u.email); }
    catch(err){ msg(N.msgErro(err)); }
  };

  N.observar(async user => {
    if(!user){ if(GT.sessao) location.reload(); mostrarAuth(); tela("entrar"); return; }
    if(GT.sessao) return; // já entrou; renovação de token não recarrega nada
    try {
      // durante o cadastro o perfil é criado logo depois do login: espera um pouco
      let p = await N.perfil(user.uid);
      for(let i=0; !p && cadastrando && i<20; i++){ await new Promise(r => setTimeout(r, 250)); p = await N.perfil(user.uid); }
      if(!p){ // conta existe no Firebase, mas não no Gestão TI
        mostrarAuth(); tela("espera");
        $("#auEsperaT").textContent = "Solicitar acesso";
        $("#auEsperaP").innerHTML = `A conta <b>${GT.esc(user.email)}</b> ainda não tem acesso ao Gestão TI. Clique abaixo para pedir ao administrador.`;
        $("#auSolicitar").hidden = false; return;
      }
      if(GT.NIVEIS[p.perfil]){
        // permissões do nível (Configurações › Permissões); se ainda não existem no banco, o administrador grava as padrão
        try { const pm = await N.carregarPermissoes();
          if(pm) GT.perms = permsDe(pm);
          else if(p.perfil === "admin") await N.salvarPermissoes(GT.PERMS_PADRAO);
        } catch(e){ console.warn("[GT] permissões padrão", e); }
        // exceções desta pessoa (Usuários › Acessos), já na primeira tela
        try { GT.permsPessoa = (await N.acessosPessoa(user.uid)) || {}; } catch(e){ GT.permsPessoa = {}; }
        return liberar({uid:user.uid, nome:p.nome, email:user.email, perfil:p.perfil, unidade:p.unidade || ""});
      }
      mostrarAuth(); $("#auSolicitar").hidden = true; espera(p.perfil, user.email);
    } catch(err){
      mostrarAuth(); tela("entrar"); msg(N.msgErro(err));
    }
  });
}
iniciar().catch(err => { console.error("[GT login]", err); });
})();
