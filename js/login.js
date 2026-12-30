/* ══════════════════════════════════════════════════════════
   Gestão TI — login e cadastro
   Mesmo sistema do Supervisão (sistema-supervisao/js/nuvem.js + login.js),
   adaptado ao Firebase modular v10 que a casca já carrega (window._fb, ver
   o <script type="module"> do index.html).

   Login: Firebase Authentication, e-mail e senha.
   Banco (Realtime Database):
     usuarios/{uid}              -> {nome, email, perfil, unidade, setor, criado_em, alterado_em, alterado_por, perfil_antes}
                                    perfil: "pendente" | "unidade" (Colaborador) | "tecnico" | "supervisor" | "admin" | "bloqueado"
                                    unidade: id da unidade da pessoa (é para ela que vão os pedidos dela)
                                    setor: id do setor da unidade (unitSetores/{unidade}/{setor})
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

/* ---------- versão do sistema ----------
   Único lugar do número da versão. Aparece no rodapé das telas de login
   ("Sistema TI · vX.Y.Z", nos <span class="au-versao"> do index.html).
   A cada versão nova (tag vX.Y.Z do PR), trocar aqui no mesmo commit. */
GT.VERSAO = "v5.15.1";
document.querySelectorAll("#auth .au-versao").forEach(e => { e.textContent = "Sistema TI · " + GT.VERSAO; });

/* ---------- hierarquia: níveis e funções ---------- */
// Perfis. O valor gravado no banco continua o mesmo ("unidade" etc.); só o nome
// na tela mudou: o perfil "unidade" se chama Colaborador (quem pede ao TI).
GT.NIVEIS = {unidade:"Colaborador", tecnico:"Técnico", supervisor:"Supervisor", admin:"Administrador"};
GT.PERFIL_TXT = {admin:"Administrador", supervisor:"Supervisor", tecnico:"Técnico", unidade:"Colaborador", pendente:"Aguardando aprovação", bloqueado:"Bloqueado"};
// Funções que o administrador liga/desliga por nível em Configurações › Permissões. [chave, nome, grupo da tela, explicação]
GT.FUNCOES = [
  ["ver_financeiro","Ver o Financeiro","Módulos","Abrir o módulo Financeiro (solicitações, compras, estoque, calendário)."],
  ["ver_inventario","Ver o Inventário TI","Módulos","Abrir o Inventário TI."],
  ["editar_cadastros","Unidades e setores","Configurações","Abrir Configurações › Gerais › Unidades e Setores e cadastrar, renomear ou apagar unidades e setores."],
  ["usuarios_ver","Ver a lista de usuários","Usuários","Abrir Configurações › Usuários (Grupos e Gerenciar) e ver nome, e-mail, perfil, unidade e setor."],
  ["usuarios_criar","Cadastrar usuário","Usuários","Criar a conta de outra pessoa (nunca de administrador). A pessoa recebe no e-mail o link para criar a senha."],
  ["usuarios_aprovar","Editar usuário","Usuários","Mudar o setor (em Configurações) e o nome (no Perfil da pessoa) e recusar cadastro pendente. Perfil, unidade e aprovar: só o Administrador."],
  ["usuarios_bloquear","Bloquear e desbloquear","Usuários","Tirar ou devolver o acesso sem apagar o cadastro."],
  ["usuarios_apagar_unidade","Apagar usuário Colaborador","Usuários","Remover do sistema quem tem o perfil Colaborador."],
  ["usuarios_apagar_tecnico","Apagar usuário Técnico","Usuários","Remover do sistema quem tem o perfil Técnico."],
  ["usuarios_apagar_supervisor","Apagar usuário Supervisor","Usuários","Remover do sistema quem tem o perfil Supervisor."],
  ["usuarios_redefinir_senha","Redefinir senha de usuário","Usuários","Enviar para o e-mail da pessoa o link para criar senha nova."]
];
// Só administrador, sempre (não dá para liberar para outro perfil)
GT.FUNCOES_ADMIN = [["Dar ou tirar o perfil Administrador","Só um administrador promove ou rebaixa outro administrador."],
  ["Editar, bloquear ou apagar um Administrador","Ninguém abaixo mexe na conta de um administrador."],
  ["Mudar o perfil e a unidade e aprovar cadastro","Só em Configurações › Usuários, pelo administrador. O banco também confere."],
  ["Configurar as permissões e as Configurações padrão","Só administrador muda esta tabela e Gerais › Configurações padrão."]];
/* Gerais › Configurações padrão: "Colaborador entra direto em Solicitações".
   Fica na tabela do perfil (permissoes/unidade/solicitacoes_direto), que todo
   mundo lê e só o administrador grava. Não é permissão: não entra na conta do
   GT.podeComo nem na tabela de Permissões. */
GT.colaboradorDireto = () => !!((GT.perms || {}).unidade || {}).solicitacoes_direto;
// Perfil Colaborador ("unidade"): só a Área de Solicitações, até o administrador liberar mais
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
   O banco (database.rules.json, gerado por ferramentas/gerar_regras.js a
   partir desta lista) confere o mesmo: áreas, módulos e abas, por nível e
   por pessoa. */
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
    {k:"inv_config",       nome:"Configurações", editar:true},
    // Não é aba do menu: mostra (ver) e deixa trocar (editar) as senhas de
    // Wi-Fi, AnyDesk, PC e RDP dos guichês. Ficam num caminho próprio do banco
    // (itSenhas), que só quem tem esta permissão lê.
    {k:"inv_senhas",       nome:"Senhas dos guichês (Wi-Fi, AnyDesk, PC e RDP)", editar:true, semAba:true}]}
];
/* Áreas: para onde a pessoa vai depois do login. Quem tem as duas escolhe ao
   entrar; quem tem uma só entra direto nela. Tudo do painel (Dashboard,
   módulos, Configurações) fica dentro da Área do Sistema.
   Padrão (antes de o administrador mudar): Unidade só Solicitações; Técnico e
   Supervisor só o Sistema. Administrador tem as duas. */
GT.AREAS = [
  ["area_sistema", "Área do Sistema", "Painel de gestão: Dashboard, Financeiro, Inventário e Configurações, conforme o que estiver liberado abaixo."],
  ["area_solicitacoes", "Área de Solicitações", "Pedir ao TI e acompanhar autorização, envio e recebimento. Os pedidos vão para a unidade do cadastro da pessoa."]
];
GT.AREA_PADRAO = {unidade:{area_solicitacoes:true}, tecnico:{area_sistema:true}, supervisor:{area_sistema:true}};
GT.ehArea = f => f === "area_sistema" || f === "area_solicitacoes";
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
/* O que o NÍVEL dá, sem as exceções da pessoa. Aba sem valor gravado fica
   liberada (menos soAdmin): ela só vale com o módulo ligado (GT.podeComo), então
   na prática segue o módulo, como antes. */
GT.permNivel = (nivel, f) => {
  const t = GT.perms[nivel] || {};
  if(t[f] !== undefined) return !!t[f];
  if(GT.ehArea(f)) return !!(GT.AREA_PADRAO[nivel] || {})[f];
  const x = GT.ABA_DE[f];
  return !!x && !x.a.soAdmin;
};
/* Tabela COMPLETA de um ou mais níveis: toda função, área e aba com o valor
   gravado. As regras do banco (database.rules.json) leem só o valor gravado
   (permissoes/<nível>/<função>), sem recalcular os padrões, então a tabela no
   banco precisa estar sempre completa. "fonte" = tabela a partir da qual
   calcular (GT.perms atual ou GT.PERMS_PADRAO). */
GT.todasFuncoes = () => GT.FUNCOES.map(([k]) => k).concat(GT.AREAS.map(([k]) => k), Object.keys(GT.ABA_DE));
GT.tabelaCompleta = fonte => {
  const antes = GT.perms; GT.perms = fonte || antes;
  try {
    const r = {};
    ["unidade", "tecnico", "supervisor"].forEach(n => { r[n] = {}; GT.todasFuncoes().forEach(f => { r[n][f] = GT.permNivel(n, f); }); });
    return r;
  } finally { GT.perms = antes; }
};
// Regra de uma função para um nível + exceções de uma pessoa (sem as travas de módulo)
const valorDe = (nivel, pessoa, f) => {
  const p = (pessoa || {})[f];
  if(p === "liberar") return true;
  if(p === "bloquear") return false;
  return GT.permNivel(nivel, f);
};
/* Pode? Ordem: administrador (pode tudo) → exceção da pessoa → nível.
   Tudo o que não é área exige a Área do Sistema; aba só vale com o módulo
   liberado; "editar" só vale com o "ver" da aba. */
GT.podeComo = (nivel, pessoa, f) => {
  if(nivel === "admin") return true;
  if(GT.ehArea(f)) return valorDe(nivel, pessoa, f);
  if(!valorDe(nivel, pessoa, "area_sistema")) return false;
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
    "auth/too-many-requests":"O Firebase travou o acesso deste e-mail por excesso de tentativas. Crie uma senha nova em \"Esqueci a senha\" ou aguarde alguns minutos.",
    "auth/captcha-check-failed":"A verificação \"não sou um robô\" falhou. Tente de novo.",
    "auth/network-request-failed":"Sem conexão com o Firebase. Verifique a internet.",
    "auth/operation-not-allowed":"O login por e-mail e senha não está ativado no Firebase (Authentication > Sign-in method).",
    "auth/configuration-not-found":"O Authentication ainda não foi ativado neste projeto do Firebase (Console › Authentication › Vamos começar › E-mail/senha).",
    "auth/user-disabled":"Esta conta foi desativada.",
    "auth/unauthorized-domain":"Este endereço não está autorizado no Firebase (Authentication > Configurações > Domínios autorizados).",
    "auth/unauthorized-continue-uri":"Este endereço do sistema não está autorizado no Firebase para o link de senha nova. Use o site oficial ou peça ao TI para autorizar este endereço (Authentication > Configurações > Domínios autorizados).",
    "auth/invalid-continue-uri":"Abra o sistema pelo site (endereço com https) para pedir a senha nova.",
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
/* E-mail de senha nova (Esqueci a senha e Usuários › Redefinir senha). Depois
   de criar a senha no link, o botão "Continuar" volta para o sistema com
   ?senha=nova: o login avisa e libera o bloqueio de tentativas deste e-mail. */
N.endereco = () => location.origin + location.pathname.replace(/[^/]*$/, "");
/* O Firebase não deixa editar o modelo deste e-mail neste projeto (Authentication
   › Modelos: "As atualizações de modelos de e-mail não estão disponíveis").
   Por isso o pedido vai com o idioma pt-BR: o Firebase manda a tradução dele em
   português do texto padrão. %APP_NAME% no e-mail é o "Nome exibido ao público"
   (Configurações do projeto › Geral). O endereço do "Continuar" precisa estar em
   Authentication › Configurações › Domínios autorizados (GitHub Pages e Vercel). */
N.redefinir = async email => {
  const e = String(email).trim(), a = F().auth, idioma = a.languageCode;
  try { a.languageCode = "pt-BR"; } catch(_){}
  try { return await F().sendPasswordResetEmail(a, e, {url: N.endereco() + "?senha=nova&e=" + encodeURIComponent(e)}); }
  finally { try { a.languageCode = idioma; } catch(_){} }
};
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
// Muda vários campos de uma vez (nome, unidade, setor, perfil…) — Usuários › Editar
N.salvarUsuario = (uid, campos) => window._update(ref("usuarios/" + uid), Object.assign({}, campos, {alterado_em:agora(), alterado_por:quem()}));
// Perfil › Sobre: a própria pessoa grava só nome, telefone e "sobre" (as regras do banco não deixam o resto)
N.salvarMeuPerfil = (uid, campos) => {
  const ok = {}; ["nome", "tel", "sobre"].forEach(k => { if(k in campos) ok[k] = campos[k]; });
  return window._update(ref("usuarios/" + uid), ok);
};
// Perfil › Alterar senha: confirma a senha atual e grava a nova (nada disso passa pelo banco)
N.trocarMinhaSenha = async (atual, nova) => {
  const u = F().auth.currentUser;
  if(!u || !u.email) throw new Error("Sua sessão terminou. Entre de novo.");
  await F().reauthenticateWithCredential(u, F().EmailAuthProvider.credential(u.email, atual));
  await F().updatePassword(u, nova);
};
// Senha que ninguém fica sabendo: só existe para criar a conta; a pessoa cria a dela pelo link do e-mail
const senhaDescartavel = () => { const b = new Uint8Array(18); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/[^A-Za-z0-9]/g, "") + "Aa1!"; };
/* Cadastrar outra pessoa sem sair da própria conta: uma segunda conexão só
   para criar o login. Sem senha provisória (como no sistema de Termos): a
   conta nasce com uma senha aleatória e a pessoa recebe no e-mail o link para
   criar a própria. `d` = {nome, email, perfil, unidade, setor, ativo}.
   Desativado (ativo false) nasce Bloqueado, guardando o perfil escolhido.
   Devolve {uid, enviado} (enviado: o e-mail com o link saiu). */
N.criarUsuario = async d => {
  const f = F(), nome = String(d.nome).trim();
  const sec = f.initializeApp(f.config, "cadastro-" + Date.now());
  let uid, email;
  try {
    const a2 = f.getAuth(sec);
    const c = await f.createUserWithEmailAndPassword(a2, String(d.email).trim(), senhaDescartavel());
    try { await f.updateProfile(c.user, {displayName:nome}); } catch(e){}
    uid = c.user.uid; email = c.user.email;
    const reg = {nome, email, perfil: d.ativo === false ? "bloqueado" : d.perfil, unidade:d.unidade || null, setor:d.setor || null, criado_em:agora(), criado_por:quem()};
    if(d.ativo === false) reg.perfil_antes = d.perfil;
    await window._set(ref("usuarios/" + uid), reg);
    try { await f.signOut(a2); } catch(e){}
  } finally { try { await f.deleteApp(sec); } catch(e){} }
  let enviado = true;
  try { await N.redefinir(email); } catch(e){ enviado = false; console.warn("[cadastro] e-mail do link", e); }
  return {uid, enviado};
};
N.removerUsuario = uid => window._remove(ref("usuarios/" + uid));

/* ---------- permissões por nível (Configurações › Permissões) ---------- */
N.carregarPermissoes = () => ler("permissoes");
N.salvarPermissoes = perms => window._set(ref("permissoes"), perms);
N.definirPermissao = (nivel, funcao, valor) => window._set(ref("permissoes/" + nivel + "/" + funcao), !!valor);
// Exceção de uma pessoa: "liberar", "bloquear" ou null (volta a seguir o nível). Só administrador grava.
N.acessosPessoa = uid => ler("permissoes_pessoa/" + uid);
N.acessosTodos = () => ler("permissoes_pessoa");   // Permissões › Por pessoa (só administrador lê)
N.definirAcessoPessoa = (uid, funcao, valor) => window._set(ref("permissoes_pessoa/" + uid + "/" + funcao), valor === "liberar" || valor === "bloquear" ? valor : null);
// Tabela padrão de permissões, montada como o login a monta (sem nó: padrão; sem supervisor: padrão dele)
const permsDe = pm => pm ? {unidade:pm.unidade || {}, tecnico:pm.tecnico || {}, supervisor:pm.supervisor || GT.PERMS_PADRAO.supervisor} : JSON.parse(JSON.stringify(GT.PERMS_PADRAO));

/* ══════════ Limite de tentativas de login ══════════
   Neste aparelho, por e-mail: a partir do 3º erro pede o reCAPTCHA ("não sou
   um robô") antes de cada nova tentativa; no 5º erro bloqueia o e-mail por
   completo (nenhuma tentativa, nem com reCAPTCHA) por 24 horas, ou até a
   pessoa criar uma senha nova pelo link do e-mail. Erros de vários e-mails
   seguidos também acionam o reCAPTCHA.
   Do lado do servidor, o próprio Firebase Auth trava o e-mail depois de muitas
   tentativas (auth/too-many-requests), em qualquer aparelho. */
const TENT = {chave:"tic_login_tentativas", captcha:3, bloqueio:5, janela:864e5, dur:864e5};
const tentLer = () => { try { const t = JSON.parse(localStorage.getItem(TENT.chave) || "{}"); return t && typeof t === "object" ? t : {}; } catch(e){ return {}; } };
const tentGravar = t => { try { localStorage.setItem(TENT.chave, JSON.stringify(t)); } catch(e){} };
const tentEmail = e => String(e || "").trim().toLowerCase();
function tentEstado(email){
  const t = tentLer(), agora = Date.now(), r = (t.e || {})[tentEmail(email)] || {};
  let erros = r.n || 0, ate = r.bloq || 0;
  if(ate && agora >= ate){ erros = 0; ate = 0; }                       // bloqueio venceu
  if(!ate && agora - (r.ts || 0) > TENT.janela) erros = 0;              // erros antigos não contam
  const total = t.total && agora - t.total.ts <= TENT.janela ? t.total.n : 0;
  return {erros, ate, total, captcha: erros >= TENT.captcha || total >= TENT.captcha};
}
function tentErro(email){
  const t = tentLer(), agora = Date.now(), k = tentEmail(email), est = tentEstado(email);
  t.e = t.e || {};
  const n = est.erros + 1;
  t.e[k] = {n, ts:agora, bloq: n >= TENT.bloqueio ? agora + TENT.dur : 0};
  t.total = {n: est.total + 1, ts: agora};
  tentGravar(t);
  return tentEstado(email);
}
function tentLimpar(email){ const t = tentLer(); if(t.e) delete t.e[tentEmail(email)]; delete t.total; tentGravar(t); }
const ERRO_SENHA = /auth\/(invalid-credential|wrong-password|user-not-found|invalid-login-credentials|invalid-email)/;
const quandoTxt = ms => new Date(ms).toLocaleString("pt-BR", {day:"2-digit", month:"2-digit", hour:"2-digit", minute:"2-digit"});
const msgBloqueio = ate => `Acesso bloqueado neste aparelho depois de ${TENT.bloqueio} tentativas erradas. Para liberar agora, clique em "Esqueci a senha" e crie uma senha nova pelo link do e-mail. Sem isso, libera em ${quandoTxt(ate)}.`;
GT.tentativas = {estado: tentEstado, limpar: tentLimpar};   // para os testes e para o suporte

/* reCAPTCHA do próprio Firebase Auth (o mesmo do login por telefone): não
   precisa criar chave nem conta à parte, e funciona nos domínios autorizados. */
let captcha = null, captchaOk = false;
async function mostrarCaptcha(){
  const box = $("#auCaptcha"); if(!box || !F().RecaptchaVerifier) return;
  box.hidden = false; captchaOk = false;
  if(captcha){ try { captcha.clear(); } catch(e){} captcha = null; }
  box.querySelectorAll(".au-captcha-alvo").forEach(n => n.remove());
  const alvo = document.createElement("div"); alvo.className = "au-captcha-alvo"; box.appendChild(alvo);
  try {
    captcha = new (F().RecaptchaVerifier)(F().auth, alvo, {size:"normal",
      callback: () => { captchaOk = true; msg(""); },
      "expired-callback": () => { captchaOk = false; }});
    await captcha.render();
  } catch(e){ console.warn("[GT] reCAPTCHA", e); }
}
function esconderCaptcha(){ const box = $("#auCaptcha"); if(box) box.hidden = true; if(captcha){ try { captcha.clear(); } catch(e){} captcha = null; } captchaOk = false; }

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
    // O próprio cadastro inteiro (Perfil › Sobre: telefone, "sobre", setor…) e o nome novo no menu
    GT.eu = Object.assign({uid:s.uid}, p);
    if(p.nome && p.nome !== s.nome) s.nome = p.nome;
    if(window.App && App._euMudou) App._euMudou(GT.eu);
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
/* O login aparece no mesmo instante em que a tela azul sai (pedido de 29/12). Até lá a
   classe "carregando" o esconde (login.css). O mínimo (contado desde que a página começou
   a abrir) evita que a tela azul vire só um piscão; o foco vai para o 1º campo depois,
   porque escondido o campo não recebe foco. */
const LOGIN_MIN_MS = 1000;
function mostrarAuth(){
  const h = document.documentElement;
  h.classList.add("sem-sessao"); $("#auth").hidden = false;
  setTimeout(() => {
    h.classList.remove("carregando"); fecharCarregando(0);
    const f = document.querySelector("#auth [data-tela]:not([hidden]) input");
    if(f && !$("#auth").contains(document.activeElement)) f.focus();
  }, Math.max(0, LOGIN_MIN_MS - performance.now()));
}

async function iniciar(){
  await domPronto();
  carregando("Carregando...");   // até saber se já existe sessão salva
  // Se o Firebase não chegar (internet caiu, bloqueio), em 30 s o login aparece com o aviso abaixo
  await Promise.race([fbPronto(), new Promise(r => setTimeout(r, 30000))]);
  const lembrar = $("#auLembrar");
  try { lembrar.checked = localStorage.getItem("tic_lembrar") !== "0"; } catch(e){}
  document.querySelectorAll("#auth [data-ir]").forEach(a => a.onclick = e => { e.preventDefault(); tela(a.dataset.ir); });
  document.querySelectorAll("#auth .au-olho").forEach(b => b.onclick = () => { const i = b.parentElement.querySelector("input"); const v = i.type === "password"; i.type = v ? "text" : "password"; b.setAttribute("aria-label", v ? "Esconder senha" : "Mostrar senha"); b.classList.toggle("on", v); });

  if(!F() || !F().auth){ mostrarAuth(); tela("entrar"); msg("Não foi possível carregar o login do Firebase. Recarregue a página."); return; }
  let voltouSenhaNova = null;
  try {
    const q = new URLSearchParams(location.search);
    if(q.get("senha") === "nova"){
      voltouSenhaNova = q.get("e") || "";
      tentLimpar(voltouSenhaNova);
      history.replaceState(null, "", location.pathname + location.hash);
    }
  } catch(e){}
  try { F().auth.languageCode = "pt"; } catch(e){}

  let cadastrando = null;
  $("#fEntrar").onsubmit = async e => {
    e.preventDefault(); const f = e.target, b = f.querySelector("button[type=submit]");
    try { localStorage.setItem("tic_lembrar", lembrar.checked ? "1" : "0"); } catch(_){}
    const email = f.email.value;
    const est = tentEstado(email);
    if(est.ate){ esconderCaptcha(); msg(msgBloqueio(est.ate)); return; }
    if(est.captcha && !captchaOk){
      if($("#auCaptcha").hidden || !captcha) await mostrarCaptcha();
      msg("Por segurança, marque \"Não sou um robô\" e clique em Entrar de novo.");
      return;
    }
    ocupado(b, true, "Entrando…"); msg(""); carregando("Entrando...");
    try {
      await N.entrar(email, f.senha.value, lembrar.checked);
      tentLimpar(email); esconderCaptcha();
    }
    catch(err){
      fecharCarregando(0); ocupado(b, false);
      const c = String((err && (err.code || err.message)) || "");
      if(ERRO_SENHA.test(c)){
        const d = tentErro(email);
        if(d.ate){ esconderCaptcha(); msg(msgBloqueio(d.ate)); return; }
        const resta = TENT.bloqueio - d.erros;
        msg(`E-mail ou senha incorretos. ${resta === 1 ? "Resta 1 tentativa" : "Restam " + resta + " tentativas"} antes do bloqueio.` + (d.captcha ? " Marque \"Não sou um robô\" para tentar de novo." : ""));
        if(d.captcha) mostrarCaptcha(); else esconderCaptcha();
      } else {
        msg(N.msgErro(err));
        if(captcha) mostrarCaptcha();   // o reCAPTCHA vale uma tentativa só
      }
    }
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
    try { await N.redefinir(f.email.value); msg("Pronto! Se este e-mail estiver cadastrado, enviamos um link para criar uma senha nova. O link vale por 1 hora; veja também a caixa de spam. Depois de criar a senha, clique em \"Continuar\" para voltar e entrar.", true); }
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
    if(!user){
      // Saiu (ou a sessão acabou) com o sistema aberto: a página recarrega com o
      // "Saindo..." ainda na tela. Sem o return, o login aparecia antes da recarga,
      // com a barra azul do menu por cima (pedido de 29/12).
      if(GT.sessao){ location.reload(); return; }
      mostrarAuth(); tela("entrar");
      if(voltouSenhaNova !== null){
        if(voltouSenhaNova) $("#auEmail").value = voltouSenhaNova;
        msg("Senha nova criada. Entre com ela.", true); voltouSenhaNova = null;
      }
      return;
    }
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
          // O administrador deixa a tabela do banco completa (as regras leem só o
          // valor gravado): grava o que falta, sem mudar o que já está lá
          if(p.perfil === "admin"){
            const cheia = GT.tabelaCompleta(GT.perms), falta = {};
            Object.keys(cheia).forEach(n => Object.keys(cheia[n]).forEach(f => { if(!pm || !pm[n] || pm[n][f] === undefined) falta[n + "/" + f] = cheia[n][f]; }));
            if(Object.keys(falta).length){ await window._update(ref("permissoes"), falta); GT.perms = permsDe(await N.carregarPermissoes()); }
          }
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
