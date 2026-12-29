/* ══════════════════════════════════════════════════════════
   Gestão TI — casca do sistema
   Cuida do que é comum a todos os módulos: telas de entrada,
   login, menu principal e o carregamento de cada módulo.
   Os módulos em si (Financeiro, Inventário)
   têm cada um o seu próprio arquivo.
   ══════════════════════════════════════════════════════════ */

/* ── Armazenamento local ────────────────────────────────── */
const LS = {
  save(k, v) { try { localStorage.setItem('tic_' + k, JSON.stringify(v)); } catch (e) {} },
  load(k)    { try { const v = localStorage.getItem('tic_' + k); return v ? JSON.parse(v) : null; } catch (e) { return null; } },
  del(k)     { try { localStorage.removeItem('tic_' + k); } catch (e) {} }
};

/* ── Firebase (as globais vêm do <script type="module"> no HTML) ── */
const DB = {
  ref(p)          { return window._ref(window._db, p); },
  set(p, v)       { return window._set(DB.ref(p), v); },
  push(p, v)      { return window._push(DB.ref(p), v); },
  update(p, v)    { return window._update(DB.ref(p), v); },
  remove(p)       { return window._remove(DB.ref(p)); },
  get(p)          { return window._get(DB.ref(p)); },
  listen(p, cb)   { return window._onValue(DB.ref(p), s => cb(s.val())); }
};

/* ── Estado ─────────────────────────────────────────────── */
const State = {
  adminUser: null,
  currentUnit: null,
  units: {},
  unitSetores: {},
  admins: {},
  activityLog: {}
};

/* ── Aviso rápido na tela ───────────────────────────────── */
function toast(msg, tipo) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast' + (tipo === 'error' ? ' error' : '');
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 3000);
}

const App = {

  /* ══ NAVEGAÇÃO ENTRE TELAS ══ */
  goTo(screenId) {
    // Só troca de tela se o destino existir — senão esconderia todas e deixaria
    // a página em branco silenciosamente (o `?.` sozinho não evitava isso).
    const alvo = document.getElementById(screenId);
    if (!alvo) { console.error('[goTo] tela inexistente nesta casca:', screenId); return; }
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    alvo.classList.add('active');
  },

  /* ══ MENU PRINCIPAL ══
     Cada item abre um painel. Os módulos vivem em iframe e só
     carregam de verdade quando abertos pela primeira vez. */

  /* Clique no menu (index.html): troca de seção com a tela leve
     (js/carregando.js), como no sistema de Termos. A 1ª abertura do
     Financeiro ou do Inventário segue com a tela cheia de abrirSecao. */
  clicarSecao(btn) {
    if (App._primeiraVezModulo(btn) || !window.telaCarregandoAba) { App.abrirSecao(btn); return; }
    const painel = document.getElementById(btn?.dataset?.tab || '');
    // Só é a atual se o painel também estiver na tela (o Perfil não marca o menu)
    const atual = btn.classList.contains('active') && painel?.classList.contains('active');
    if (atual) { App._secaoDireto(btn); return; }
    telaCarregandoAba(rotuloAbrindo(btn.dataset.tip), () => App._secaoDireto(btn));
  },

  // Módulo cujo iframe ainda não carregou (data-src ainda no lugar)
  _primeiraVezModulo(btn) {
    const alvo = btn?.dataset?.tab;
    if (alvo !== 'tab-financeiro' && alvo !== 'tab-inventario') return false;
    return !!document.getElementById(alvo)?.querySelector('iframe[data-src]');
  },

  /* Abrir um módulo pela 1ª vez carrega um sistema inteiro dentro do
     iframe. A tela cheia cobre essa montagem — sem ela, aparece o esqueleto
     do módulo se armando. Depois disso o iframe fica vivo e a troca é a
     leve (clicarSecao). `_secaoDireto` é o caminho de quem já está com o
     overlay no ar. */
  abrirSecao(btn) {
    if (App._primeiraVezModulo(btn) && !App._pulaLoadingSecao) {
      const nome = btn.dataset.tip;
      const rotulo = nome ? (window.rotuloAbrindo ? rotuloAbrindo(nome) : 'Abrindo ' + nome + '...') : 'Abrindo...';
      App._loadingModulo(rotulo, () => {
        App._pulaLoadingSecao = true;
        try { App.abrirSecao(btn); } finally { App._pulaLoadingSecao = false; }
      });
      return;
    }
    App._secaoDireto(btn);
  },

  _secaoDireto(btn) {
    // Sem permissão não abre, nem chamado direto (o botão já some do menu)
    if (btn?.dataset?.perm && !App._podeVer(btn.dataset.perm)) return;
    if (btn?.dataset?.tab === 'tab-home-config' && !App._cfgAbas().length) return;
    document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');

    const alvo = btn.dataset.tab;
    if (!alvo) return;
    const painel = document.getElementById(alvo);
    painel?.classList.add('active');
    LS.save('secao', alvo);

    // O iframe do módulo só carrega na primeira vez que a seção abre —
    // assim o boot dele já encontra login/unidade certos no localStorage,
    // em vez de rodar cedo demais com dado de sessão anterior.
    const iframe = painel?.querySelector('iframe[data-src]');
    if (iframe) {
      iframe.src = iframe.dataset.src; iframe.removeAttribute('data-src');
    } else {
      // Já tinha carregado antes: a sidebar só troca visibilidade, o iframe
      // continua vivo com o que a pessoa deixou aberto lá dentro. Força o
      // módulo a reabrir sempre no Dashboard dele, mesmo saindo há pouco.
      const iframeVivo = painel?.querySelector('iframe');
      if (iframeVivo) App._forcarDashboardModulo(alvo, iframeVivo);
    }

    // Cada seção monta o próprio conteúdo. Isolado: erro numa não
    // pode deixar as outras em branco.
    const _run = (nome, fn) => { try { fn(); } catch (e) { console.error('[abrirSecao] ' + nome, e); } };
    if (alvo === 'tab-home-config') _run('renderConfigAbas', () => App.renderConfigAbas?.());

    // Financeiro e Inventário ocupam a tela inteira (eles têm menu próprio)
    const layout = document.querySelector('.admin-layout');
    if (layout) {
      const telaCheia = alvo === 'tab-inventario' || alvo === 'tab-financeiro';
      layout.classList.toggle('hide-master-sidebar', telaCheia);
    }
    App.resetIdle();
  },

  // Volta ao Dashboard da casca (dos módulos, do Perfil e no ESC) com a tela leve
  voltarAoMenu() {
    const ir = () => {
      const layout = document.querySelector('.admin-layout');
      layout?.classList.remove('hide-master-sidebar');
      const btn = document.querySelector('.nav-item[data-tab="tab-home-dashboard"]');
      if (btn) App.abrirSecao(btn);
    };
    // Outra troca já no ar: volta direto, sem esperar por ela
    if (!(window.telaCarregandoAba && telaCarregandoAba(rotuloAbrindo('Dashboard'), ir))) ir();
  },

  // Financeiro/Inventário rodam em iframe que só carrega uma vez (a sidebar
  // só troca visibilidade depois disso). Sem isso, reabrir o módulo mostra
  // a última aba interna que a pessoa deixou aberta, em vez do Dashboard.
  _forcarDashboardModulo(alvo, iframeEl) {
    try {
      const w = iframeEl.contentWindow; if (!w || !w.document) return;
      // Abre a primeira aba liberada para a pessoa (normalmente o Dashboard)
      if (alvo === 'tab-financeiro' && w.App && typeof w.App.abrirAbaInicial === 'function') {
        w.App.abrirAbaInicial();
      } else if (alvo === 'tab-inventario' && typeof w.invAbrirAbaInicial === 'function') {
        w.invAbrirAbaInicial();
      }
    } catch (e) { console.error('[_forcarDashboardModulo] ' + alvo, e); }
  },

  toggleSidebar() {
    const sb   = document.getElementById('main-sidebar');
    const main = document.querySelector('.admin-main');
    if (!sb) return;
    sb.classList.toggle('sb-collapsed');
    main?.classList.toggle('main-expanded', sb.classList.contains('sb-collapsed'));
  },

  /* ══ BASE COMPARTILHADA ══
     Mesmo comportamento das versões do módulo financeiro, para o
     visual não divergir. */

  // Ícones do sistema (SVG, nunca emoji)
  _svg(name) {
    const p = {
      pencil: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>',
      lock:   '<rect x="3" y="11" width="18" height="10" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>',
      hour:   '<path d="M6 2h12M6 22h12M8 2c0 3.6 3.6 5 4 8M16 2c0 3.6-3.6 5-4 8M8 22c0-3.6 3.6-5 4-8M16 22c0-3.6-3.6-5-4-8"/>',
      check:  '<path d="M20 6L9 17l-5-5"/>',
      x:      '<path d="M18 6L6 18M6 6l12 12"/>',
      trash:  '<path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6"/>',
      eye:    '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
      alert:  '<path d="M10.3 3.6L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.6a2 2 0 00-3.4 0z"/><path d="M12 9v4M12 17h.01"/>'
    }[name] || '';
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15">${p}</svg>`;
  },

  // Registro de auditoria — nunca deixa a ação principal quebrar
  async _logActivity(modulo, acao, detalhe = '', extra = null) {
    try {
      const isAdmin = !!State.adminUser;
      const unitName = !isAdmin ? (State.units?.[State.currentUnit] || null) : null;
      const ator = isAdmin ? State.adminUser : (unitName || 'Unidade');
      await DB.push('activityLog', {
        ts: new Date().toISOString(),
        ator, atorTipo: isAdmin ? 'admin' : 'unidade', unitName,
        modulo, acao, detalhe,
        ...(extra || {})
      });
    } catch (e) { console.error('[_logActivity] erro', e); }
  },

  // Abre/fecha um popover ancorado num botão; clique fora fecha
  _togglePopover(popId, btnId) {
    const pop = document.getElementById(popId);
    const btn = document.getElementById(btnId);
    if (!pop) return;
    const abrir = !pop.classList.contains('open');
    pop.classList.toggle('open', abrir);
    btn?.classList.toggle('active', abrir);
    if (!abrir) return;
    const foraFecha = e => {
      if (!pop.contains(e.target) && e.target !== btn && !btn?.contains(e.target)) {
        pop.classList.remove('open');
        btn?.classList.remove('active');
        document.removeEventListener('click', foraFecha);
      }
    };
    setTimeout(() => document.addEventListener('click', foraFecha), 0);
  },

  // Compatibilidade: quem chama adminTab(btn) para trocar de aba
  // cai no abrirSecao desta casca.
  adminTab(btn) { App.abrirSecao(btn); },

  /* ══ MENU DA CONTA ══
     O menu é position:fixed (assim escapa do recorte da sidebar),
     então a posição precisa ser calculada aqui: logo acima do card,
     alinhado pela esquerda. */
  toggleUserMenu(ev) {
    if (ev) ev.stopPropagation();
    const m = document.getElementById('sb-user-menu'); if (!m) return;
    const escondido = m.classList.toggle('hidden');
    const card = document.querySelector('.sidebar-user');
    if (card) card.classList.toggle('open', !escondido);
    if (!escondido && card) {
      const r = card.getBoundingClientRect();
      m.style.left   = r.left + 'px';
      m.style.width  = Math.max(r.width, 190) + 'px';
      m.style.bottom = (window.innerHeight - r.top + 8) + 'px';
    }
  },
  closeUserMenu() {
    document.getElementById('sb-user-menu')?.classList.add('hidden');
    document.querySelector('.sidebar-user')?.classList.remove('open');
  },

  /* Tela de carregamento: fica no ar o tempo que a entrada levar, com um
     mínimo de 2s. Com os dados já em memória o login é instantâneo e a tela
     dava só um piscão — o mínimo existe para ela ser vista. Vale só quando o
     login dá certo; erro de senha responde na hora. */
  LOADING_MIN_MS: 2000,
  _loadingInicio: 0,

  _loading(ligado, msg) {
    const box = document.getElementById('login-loading');
    if (!box) return;
    const txt = document.getElementById('login-loading-txt');
    if (txt && msg) txt.textContent = msg;
    if (ligado) App._loadingInicio = Date.now();
    box.classList.toggle('hidden', !ligado);
  },

  // Fecha a tela de carregamento só depois de cumprido o tempo mínimo
  async _fecharLoading() {
    const falta = App.LOADING_MIN_MS - (Date.now() - (App._loadingInicio || 0));
    if (falta > 0) await new Promise(r => setTimeout(r, falta));
    App._loading(false);
  },

  /* Mesma tela de carregamento, na versão azul cheia: entrar num módulo,
     sair do sistema e voltar ao menu principal. `depois` roda com o overlay
     no ar, então a troca de tela acontece por trás dele.
     `manter` deixa o overlay até a página trocar (quando o destino é outro
     endereço, e não uma aba desta mesma página). */
  MODULO_LOADING_MS: 1000,

  _loadingModulo(rotulo, depois, manter) {
    const box = document.getElementById('login-loading');
    if (!box) { depois?.(); return; }
    const txt = document.getElementById('login-loading-txt');
    if (txt) txt.textContent = rotulo;
    box.classList.add('mod');
    box.classList.remove('hidden');
    setTimeout(() => {
      try { depois?.(); }
      catch (e) { console.error('[_loadingModulo] ' + rotulo, e); }
      finally {
        if (!manter) { box.classList.add('hidden'); box.classList.remove('mod'); }
      }
    }, App.MODULO_LOADING_MS);
  },

  /* ══ ENTRADA NO SISTEMA ══
     O login é feito pelo login.js (Firebase Auth, mesmo sistema do Supervisão).
     Quando a pessoa entra com um nível liberado, ele chama App.aoEntrar(sessao)
     com {uid, nome, email, perfil, unidade}. */
  aoEntrar(s) {
    State.adminUser = s.nome || s.email;
    State.uid = s.uid;
    // Os módulos (Financeiro, Inventário) leem daqui o nome de quem está usando
    LS.save('adminUser', State.adminUser);
    App._pintarConta(s);
    App.initListeners();
    // Voltou da Área de Solicitações pelo "Trocar de área": mostra a escolha
    try { App._voltouDaArea = sessionStorage.getItem('tic_trocarArea') === '1'; sessionStorage.removeItem('tic_trocarArea'); } catch (e) {}
    // Permissão mudou (tabela do nível ou acessos da pessoa): ajusta na hora
    if (GT.aoMudarPermissoes && !App._ouvePerms) { App._ouvePerms = true; GT.aoMudarPermissoes.push(() => App._permissoesMudaram()); }
    GT.montarUsuarios?.();
    App._entrarNoSistema();
    App.startIdleWatch();
    App.resetIdle();
  },

  /* ══ ÁREAS ══
     Depois do login a pessoa vai para a Área do Sistema (este painel), para a
     Área de Solicitações (financeiro.html?modo=unidade) ou escolhe entre as
     duas. Quem libera é o administrador, em Configurações › Permissões (por
     nível ou por pessoa). A de Solicitações só vale com a unidade definida no
     cadastro (é para ela que vão os pedidos). */
  _areas() {
    const sol = GT.pode('area_solicitacoes'), uni = !!(GT.sessao && GT.sessao.unidade);
    return { sistema: GT.pode('area_sistema'), solicitacoes: sol, temUnidade: uni, ambas: GT.pode('area_sistema') && sol && uni };
  },
  // Está fora do painel (escolha de área ou só Solicitações)?
  _ehTelaUnidade() { return !!GT.sessao && !document.getElementById('screen-admin')?.classList.contains('active'); },

  _entrarNoSistema() {
    const a = App._areas();
    App._pintarTrocarArea();
    if (a.ambas) { App._telaAreas(); return; }
    if (a.sistema) { App.abrirAreaSistema(); return; }
    // Só a Área de Solicitações: abre direto (sem unidade, mostra o aviso)
    if (a.solicitacoes && a.temUnidade && !App._voltouDaArea) { App._telaAreas(); App.abrirAreaCliente(); return; }
    App._telaAreas();
  },

  // Tela de escolha: um card por área liberada
  _telaAreas() {
    const a = App._areas();
    App.goTo('screen-unidade');
    const cs = document.getElementById('uni-card-sistema'), cl = document.getElementById('uni-card-solicitacoes');
    if (cs) cs.hidden = !a.sistema;
    if (cl) { cl.hidden = !a.solicitacoes; cl.disabled = a.solicitacoes && !a.temUnidade; }
    const cards = document.getElementById('uni-cards');
    if (cards) cards.className = 'uni-cards ' + (a.sistema && a.solicitacoes ? 'uni-cards-2' : 'uni-cards-1');
    const sem = document.getElementById('uni-sem-area'); if (sem) sem.hidden = a.sistema || a.solicitacoes;
    App._pintarUnidade();
  },

  abrirAreaSistema() {
    if (!GT.pode('area_sistema')) { App._telaAreas(); return; }
    App.goTo('screen-admin');
    App._ligarListenersSistema();
    App.aplicarPermissoes();
    const btn = document.querySelector('.nav-item[data-tab="tab-home-dashboard"]');
    if (btn) App.abrirSecao(btn);
  },

  // Menu da conta: "Trocar de área" para quem tem as duas
  _pintarTrocarArea() { const b = document.getElementById('sb-trocar-area'); if (b) b.hidden = !App._areas().ambas; },
  trocarArea() { document.getElementById('sb-user-menu')?.classList.add('hidden'); App._voltouDaArea = true; App._telaAreas(); },

  // Tela de unidade: mostra no cartão a unidade da pessoa (vem do cadastro)
  _pintarUnidade() {
    const el = document.getElementById('uni-minha-unidade'); if (!el) return;
    const id = GT.sessao && GT.sessao.unidade;
    el.textContent = id ? ((State.units || {})[id] || 'Unidade') : 'Sem unidade definida — fale com o administrador';
  },

  /* Área de Solicitações (antiga Área do Cliente): a unidade vem do cadastro
     do usuário (Configurações › Usuários), não é escolhida aqui. */
  abrirAreaCliente() {
    if (!GT.pode('area_solicitacoes')) { App._telaAreas(); return; }
    const unidade = GT.sessao && GT.sessao.unidade;
    if (!unidade) {
      toast('Seu usuário ainda não tem unidade definida. Fale com o administrador.', 'error');
      return;
    }
    // Quem tem as duas áreas ganha o botão "Trocar de área" lá dentro
    try { sessionStorage.setItem('tic_duasAreas', App._areas().ambas ? '1' : '0'); } catch (e) {}
    // A unidade vai no mesmo lugar que o módulo financeiro já lê
    State.currentUnit = unidade;
    LS.save('currentUnit', unidade);
    App._logActivity?.('Tela de Unidade', 'Abriu a Área de Solicitações', (State.units || {})[unidade] || '');
    App._loadingModulo('Abrindo Área de Solicitações...', () => {
      window.location.href = 'financeiro.html?modo=unidade';
    }, true);
  },

  // Sair encerra a sessão no Firebase Auth (vale para os módulos também) e recarrega
  adminLogout() {
    App._loadingModulo('Saindo...', async () => {
      LS.del('adminUser');
      LS.del('secao');
      try { await GT.nuvem.sair(); } catch (e) { console.error('[logout]', e); }
      location.reload();
    }, true);
  },

  _pintarConta(s) {
    const nome = (s && (s.nome || s.email)) || 'Usuário';
    const el = document.getElementById('sad-avatar-letter');
    const nm = document.getElementById('sad-name-text');
    const rl = document.querySelector('.sidebar-user .sad-role');
    if (el) el.textContent = (nome.trim()[0] || '?').toUpperCase();
    if (nm) nm.textContent = nome;
    if (rl) rl.textContent = (s && GT.PERFIL_TXT[s.perfil]) || '';
  },

  /* ══ LOGOUT POR INATIVIDADE ══ */
  _IDLE_MS: 60 * 60 * 1000,
  _idleTimer: null,
  _idleTick: null,
  _idleDeadline: 0,

  resetIdle() {
    if (!State.adminUser) return;
    clearTimeout(App._idleTimer);
    App._idleDeadline = Date.now() + App._IDLE_MS;
    App._idleTimer = setTimeout(() => App.idleLogout(), App._IDLE_MS);
    App._updateIdleChip();
  },

  _updateIdleChip() {
    const el = document.getElementById('idle-timer');
    if (!el) return;
    const resta = Math.max(0, App._idleDeadline - Date.now());
    const m = Math.floor(resta / 60000);
    const s = Math.floor((resta % 60000) / 1000);
    el.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  },

  idleLogout() {
    toast('Sessão encerrada por inatividade.');
    App.adminLogout();
  },

  startIdleWatch() {
    ['click', 'keydown', 'mousemove', 'scroll'].forEach(ev =>
      document.addEventListener(ev, () => App.resetIdle(), { passive: true }));
    clearInterval(App._idleTick);
    App._idleTick = setInterval(() => App._updateIdleChip(), 1000);
  },

  /* ══ DADOS ══ */
  initListeners() {
    const liga = (caminho, cb) => {
      try { DB.listen(caminho, cb); }
      catch (e) { console.error('[listener] ' + caminho, e); }
    };
    liga('units',  v => {
      State.units = v || {};
      // A aba Usuários mostra a unidade de cada pessoa: atualiza o select
      if (document.querySelector('.tab-panel.active')?.id === 'tab-home-config') GT.listarUsuarios?.();
      App._pintarUnidade?.();
    });
    liga('unitSetores', v => {
      State.unitSetores = v || {};
      if (document.querySelector('.tab-panel.active')?.id === 'tab-home-config') App.renderHomeConfig?.();
    });
    App._ligarListenersSistema();
  },

  /* O resto só com a Área do Sistema (e cada um com a permissão do que lê):
     o banco recusa para quem não pode, e um "sem permissão" no console a cada
     login não ajuda ninguém. Liga uma vez; se a permissão chegar depois
     (administrador liberou), liga na hora. */
  _ligados: {},
  _ligarListenersSistema() {
    if (!GT.sessao) return;
    const liga = (caminho, cb) => {
      if (App._ligados[caminho]) return;
      try { App._ligados[caminho] = DB.listen(caminho, cb) || true; }
      catch (e) { console.error('[listener] ' + caminho, e); }
    };
    if (!GT.pode('area_sistema')) return;
    liga('activityLog', v => { State.activityLog = v || {}; });
    // Lista de usuários (usuarios/{uid}) para o perfil
    if (GT.pode('usuarios_ver')) liga('usuarios', v => {
      State.admins = {};
      Object.entries(v || {}).forEach(([uid, u]) => { State.admins[uid] = Object.assign({ uid }, u); });
    });
    // Badge de solicitações pendentes no botão Financeiro
    if (GT.pode('ver_financeiro')) liga('requests', v => {
      const n = Object.values(v || {}).filter(r => r && r.status === 'Solicitado').length;
      const el = document.getElementById('nav-badge-pending');
      if (el) { el.textContent = n; el.style.display = n ? '' : 'none'; }
    });
  },

  /* ══ ARRANQUE ══ */
  init() {
    // A sessão (Firebase Auth) é restaurada pelo login.js, que chama
    // App.aoEntrar quando a pessoa entra com um nível liberado.
    const unidade = LS.load('currentUnit');
    if (unidade) State.currentUnit = unidade;

    // Clique fora fecha o menu da conta
    document.addEventListener('click', e => {
      if (!e.target.closest('.sidebar-account')) App.closeUserMenu();
    });

    // ESC em cascata: passo 1 fecha o pop-up aberto; passo 2 sai da guia atual (volta pro Dashboard);
    // passo 3, sem pop-up nem guia aberta, garante que está no Dashboard (menu principal)
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;

      // Menu de conta na sidebar
      const userMenu = document.getElementById('sb-user-menu');
      if (userMenu && !userMenu.classList.contains('hidden')) { App.closeUserMenu(); return; }

      // Popovers com padrão .open (filtros, notificações do guia, etc.)
      const popoverAberto = document.querySelector('.open');
      if (popoverAberto) { document.querySelectorAll('.open').forEach(el => el.classList.remove('open')); return; }

      const antes = document.querySelector('.tab-panel.active')?.id;
      // Pop-up aberto (ou que acabou de fechar com este ESC, js/usuarios.js): o ESC é só dele
      if (e.defaultPrevented || document.querySelector('.modal-overlay:not(.hidden), .sx-modal:not([hidden])')) return;

      // Sem pop-up nem guia aberta: volta para o Dashboard
      if (antes && antes !== 'tab-home-dashboard') App.voltarAoMenu();
    });
  },

  /* ══════════════════════════════════════════════════════════
     CONFIGURAÇÕES DA HOME — unidades e setores
     (Usuários e Permissões ficam no usuarios.js).
     ══════════════════════════════════════════════════════════ */
  _hcUnidadeSel: null,  // unidade aberta na coluna de setores
  _hcSetorSeedEmAndamento: new Set(),  // trava anti-corrida do seed de "Própria Unidade"

  renderHomeConfig() {

    // ── Unidades
    const unidades = App._hcUnidades();
    const boxU = document.getElementById('hc-list-unidades');
    if (boxU) {
      boxU.innerHTML = unidades.length ? unidades.map(u => `
        <div class="settings-list-item ${u.id === App._hcUnidadeSel ? 'hc-sel' : ''}" style="cursor:pointer"
             onclick="App.hcAbrirUnidade('${escJSAttr(u.id)}')">
          <span><strong>${escHTML(u.nome)}</strong>
            <span style="color:var(--ink-400);font-size:.76rem">${escHTML(App._hcSetores(u.id).length)} setor(es)</span>
          </span>
          <span style="display:flex;gap:4px">
            <button class="btn-ico" title="Renomear" onclick="event.stopPropagation();App.hcRenUnidade('${escJSAttr(u.id)}')">${App._svg('pencil')}</button>
            <button class="btn-ico btn-ico-del" title="Apagar" onclick="event.stopPropagation();App.hcDelUnidade('${escJSAttr(u.id)}')">${App._svg('trash')}</button>
          </span>
        </div>`).join('')
        : '<div style="color:var(--gray-500);font-size:.85rem;padding:8px">Nenhuma unidade cadastrada. Adicione abaixo.</div>';
    }

    // ── Setores da unidade selecionada
    const boxSet   = document.getElementById('hc-list-setores');
    const descSet  = document.getElementById('hc-setor-desc');
    const addRowSet = document.getElementById('hc-add-setor-row');
    const uSel = unidades.find(x => x.id === App._hcUnidadeSel);
    if (!uSel) {
      if (boxSet)  boxSet.innerHTML = '<div style="color:var(--gray-500);font-size:.85rem;padding:8px">Selecione uma unidade ao lado.</div>';
      if (descSet) descSet.textContent = 'Selecione uma unidade ao lado para gerenciar os setores dela.';
      if (addRowSet) addRowSet.style.display = 'none';
    } else {
      if (descSet) descSet.innerHTML = `Setores de <strong>${escHTML(uSel.nome)}</strong>`;
      if (addRowSet) addRowSet.style.display = 'flex';
      const setores = App._hcSetores(uSel.id);
      if (boxSet) {
        boxSet.innerHTML = setores.length ? setores.map(s => `
          <div class="settings-list-item">
            <span><strong>${escHTML(s.nome)}</strong></span>
            <span style="display:flex;gap:4px">
              <button class="btn-ico" title="Renomear" onclick="App.hcRenSetor('${escJSAttr(uSel.id)}','${escJSAttr(s.id)}')">${App._svg('pencil')}</button>
              <button class="btn-ico btn-ico-del" title="Apagar" onclick="App.hcDelSetor('${escJSAttr(uSel.id)}','${escJSAttr(s.id)}')">${App._svg('trash')}</button>
            </span>
          </div>`).join('')
          : '<div style="color:var(--gray-500);font-size:.85rem;padding:8px">Nenhum setor nesta unidade.</div>';
      }
    }

  },

  /* ── UNIDADES + SETORES ──────────────────────────────────────
     Migrado de Financeiro → Configurações (Home). O nó `units` no
     Firebase continua exatamente igual (id → nome), só a tela de
     gerenciar mudou de lugar — Financeiro segue lendo `units` normal.
     Setores vivem num nó novo e independente (`unitSetores/{unitId}/{setorId}`),
     então nada que já existia foi alterado, só adicionado. Toda unidade
     ganha um setor padrão "Própria Unidade" (criado na hora do cadastro,
     ou de forma preguiçosa/travada por _hcSetorSeedEmAndamento pra unidades
     antigas que ainda não têm nenhum). ── */
  _hcUnidades() {
    return Object.entries(State.units || {})
      .map(([id, nome]) => ({ id, nome }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
  },

  _hcSetores(unitId) {
    const raw = (State.unitSetores || {})[unitId] || {};
    const lista = Object.entries(raw)
      .map(([id, nome]) => ({ id, nome }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
    // Unidade sem nenhum setor ainda: cria "Própria Unidade" com chave fixa ('padrao'),
    // não com push (chave aleatória) — um set() na mesma chave nunca duplica, mesmo que
    // Home (casca) e Financeiro (iframe à parte, com seu próprio guard em memória) tentem
    // semear o mesmo instante quase junto: os dois só escrevem a mesma chave, sem duplicar.
    if (!lista.length && unitId && State.units?.[unitId] && !App._hcSetorSeedEmAndamento.has(unitId)) {
      App._hcSetorSeedEmAndamento.add(unitId);
      Promise.resolve(DB.set(`unitSetores/${unitId}/padrao`, 'Própria Unidade'))
        .then(() => App._hcSetorSeedEmAndamento.delete(unitId), () => App._hcSetorSeedEmAndamento.delete(unitId));
    }
    return lista;
  },

  hcAbrirUnidade(id) { App._hcUnidadeSel = id; App.renderHomeConfig(); },

  hcAddUnidade() {
    const inp = document.getElementById('hc-nova-unidade');
    const nome = (inp?.value || '').trim();
    if (!nome) { toast('Informe o nome da unidade.', 'error'); return; }
    if (App._hcUnidades().some(u => u.nome.toLowerCase() === nome.toLowerCase())) { toast('Já existe uma unidade com esse nome.', 'error'); return; }
    // Só cria a unidade aqui — o setor "Própria Unidade" nasce sozinho pelo
    // seed preguiçoso de _hcSetores() no próximo render (evita duas escritas
    // paralelas de setor criando "Própria Unidade" em duplicidade).
    DB.push('units', nome).then(() => {
      if (inp) inp.value = '';
      toast('✓ Unidade cadastrada.');
      App._logActivity?.('Home', 'Unidade cadastrada', nome);
      App.renderHomeConfig();
    }).catch(() => toast('Erro ao salvar.', 'error'));
  },

  hcRenUnidade(id) {
    const u = App._hcUnidades().find(x => x.id === id); if (!u) return;
    const novo = prompt('Renomear unidade para:', u.nome);
    if (novo === null) return;
    const nome = novo.trim();
    if (!nome || nome === u.nome) return;
    DB.set(`units/${id}`, nome).then(() => {
      toast('✓ Unidade renomeada.');
      App._logActivity?.('Home', 'Unidade renomeada', `${u.nome} → ${nome}`);
      App.renderHomeConfig();
    }).catch(() => toast('Erro ao renomear.', 'error'));
  },

  hcDelUnidade(id) {
    const u = App._hcUnidades().find(x => x.id === id); if (!u) return;
    if (!confirm(`Apagar a unidade "${u.nome}"?\nOs setores cadastrados dela também serão removidos.`)) return;
    Promise.all([DB.remove(`units/${id}`), DB.remove(`unitSetores/${id}`)]).then(() => {
      if (App._hcUnidadeSel === id) App._hcUnidadeSel = null;
      toast('Unidade apagada.');
      App._logActivity?.('Home', 'Unidade apagada', u.nome);
      App.renderHomeConfig();
    }).catch(() => toast('Erro ao apagar.', 'error'));
  },

  hcAddSetor() {
    const u = App._hcUnidades().find(x => x.id === App._hcUnidadeSel); if (!u) return;
    const inp = document.getElementById('hc-novo-setor');
    const nome = (inp?.value || '').trim();
    if (!nome) { toast('Informe o nome do setor.', 'error'); return; }
    if (App._hcSetores(u.id).some(s => s.nome.toLowerCase() === nome.toLowerCase())) { toast('Esse setor já existe nessa unidade.', 'error'); return; }
    DB.push(`unitSetores/${u.id}`, nome).then(() => {
      if (inp) inp.value = '';
      toast('✓ Setor cadastrado.');
      App._logActivity?.('Home', 'Setor cadastrado', `${u.nome} › ${nome}`);
    }).catch(() => toast('Erro ao salvar.', 'error'));
  },

  hcRenSetor(unitId, setorId) {
    const u = App._hcUnidades().find(x => x.id === unitId); if (!u) return;
    const s = App._hcSetores(unitId).find(x => x.id === setorId); if (!s) return;
    const novo = prompt('Renomear setor para:', s.nome);
    if (novo === null) return;
    const nome = novo.trim();
    if (!nome || nome === s.nome) return;
    DB.set(`unitSetores/${unitId}/${setorId}`, nome).then(() => {
      toast('✓ Setor renomeado.');
      App._logActivity?.('Home', 'Setor renomeado', `${u.nome}: ${s.nome} → ${nome}`);
    }).catch(() => toast('Erro ao renomear.', 'error'));
  },

  hcDelSetor(unitId, setorId) {
    const u = App._hcUnidades().find(x => x.id === unitId); if (!u) return;
    const setores = App._hcSetores(unitId);
    const s = setores.find(x => x.id === setorId); if (!s) return;
    if (setores.length <= 1) { toast('A unidade precisa ter ao menos um setor.', 'error'); return; }
    if (!confirm(`Apagar o setor "${s.nome}"?\nSolicitações antigas que usaram esse setor mantêm o nome salvo, só some da lista de opções.`)) return;
    DB.remove(`unitSetores/${unitId}/${setorId}`).then(() => {
      toast('Setor apagado.');
      App._logActivity?.('Home', 'Setor apagado', `${u.nome} › ${s.nome}`);
    }).catch(() => toast('Erro ao apagar.', 'error'));
  },

  /* ══ PERMISSÕES ══
     Vêm do nível da pessoa (usuarios/{uid}.perfil) e da tabela de
     Configurações › Permissões (permissoes/{nível}/{função}) — GT.pode(),
     no login.js. Administrador pode tudo. */
  // data-perm do menu → função da tabela de permissões
  _PERM_MODULO: { financeiro: 'ver_financeiro', inventario: 'ver_inventario' },
  _ehAdmin() { return !!(GT.sessao && GT.sessao.perfil === 'admin'); },
  // Módulo aparece com a permissão dele E pelo menos uma aba liberada
  _podeVer(modulo) {
    const f = App._PERM_MODULO[modulo] || modulo;
    if (!GT.pode(f)) return false;
    const m = (GT.MODULOS || []).find(x => x.perm === f);
    return !m || m.abas.some(a => !a.semAba && GT.pode(a.k + '_ver'));   // semAba (senhas) não é aba do menu
  },

  /* O administrador mudou alguma permissão (vale na hora, sem novo login):
     menu do painel, abas de Configurações e abas dos módulos já abertos. */
  _permissoesMudaram() {
    if (!GT.sessao) return;
    App._pintarTrocarArea();
    // Fora do painel (escolha de área): refaz os cards
    if (App._ehTelaUnidade()) { App._telaAreas(); return; }
    // Perdeu a Área do Sistema enquanto estava no painel: vai para o que sobrou
    if (!GT.pode('area_sistema')) { App._voltouDaArea = true; App._entrarNoSistema(); return; }
    App._ligarListenersSistema();
    App.aplicarPermissoes();
    const abas = App._cfgAbas();
    document.querySelectorAll('#cfg-tabs button[data-sec]').forEach(b => { b.hidden = !abas.includes(b.dataset.sec); });
    if (App._cfgSecAtual && !abas.includes(App._cfgSecAtual) && document.getElementById('tab-home-config')?.classList.contains('active')) App.renderConfigAbas?.();
    [['if-financeiro', w => w.App?.aplicarPermissoesAbas?.()], ['if-inventario', w => w.invAplicarPermissoes?.()]].forEach(([id, fn]) => {
      try { const w = document.getElementById(id)?.contentWindow; if (w) fn(w); } catch (e) { console.error('[permissões] ' + id, e); }
    });
  },

  /* Esconde do menu o que o usuário logado não pode ver. O botão marcado com
     data-perm some da sidebar quando a função está desligada — e, se estiver
     aberto na hora, cai pro Dashboard. O Dashboard não tem data-perm (é a tela
     de todo mundo); Configurações aparece se a pessoa tem alguma aba lá dentro. */
  aplicarPermissoes() {
    if (!GT.sessao) return;
    let escondeuAtiva = false;
    document.querySelectorAll('.nav-item[data-perm]').forEach(btn => {
      const pode = App._podeVer(btn.dataset.perm);
      btn.classList.toggle('hidden', !pode);
      if (!pode && btn.classList.contains('active')) escondeuAtiva = true;
    });
    const cfgBtn = document.querySelector('.nav-item[data-tab="tab-home-config"]');
    if (cfgBtn) {
      const podeCfg = App._cfgAbas().length > 0;
      cfgBtn.classList.toggle('hidden', !podeCfg);
      if (!podeCfg && cfgBtn.classList.contains('active')) escondeuAtiva = true;
    }
    // Estava numa aba que acabou de sumir: volta pro Dashboard
    if (escondeuAtiva) {
      const dash = document.querySelector('.nav-item[data-tab="tab-home-dashboard"]');
      if (dash) App.abrirSecao(dash);
    }
  },

  /* ══ CONFIGURAÇÕES — abas (mesmo visual do Supervisão) ══
     Usuários e Permissões: usuarios.js · Unidades: funções hc* abaixo. */
  _cfgSecAtual: 'usuarios',
  _cfgAbas() {
    const a = [];
    if (GT.pode('usuarios_ver')) a.push('usuarios');
    if (App._ehAdmin()) a.push('permissoes');
    if (GT.pode('editar_cadastros')) a.push('unidades');
    return a;
  },
  renderConfigAbas() {
    const abas = App._cfgAbas();
    document.querySelectorAll('#cfg-tabs button[data-sec]').forEach(b => { b.hidden = !abas.includes(b.dataset.sec); });
    const sem = document.getElementById('cfg-sem-aba'); if (sem) sem.hidden = abas.length > 0;
    if (!abas.includes(App._cfgSecAtual)) App._cfgSecAtual = abas[0] || '';
    App.cfgSecao(App._cfgSecAtual);
  },
  cfgSecao(sec) {
    if (sec && !App._cfgAbas().includes(sec)) return;
    App._cfgSecAtual = sec;
    document.querySelectorAll('#cfg-tabs button[data-sec]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.sec === sec)));
    ['usuarios', 'permissoes', 'unidades'].forEach(s => {
      const p = document.getElementById('cfg-sec-' + s); if (p) p.hidden = s !== sec;
    });
    if (sec === 'usuarios') GT.listarUsuarios?.();
    if (sec === 'permissoes') GT.tabelaPerms?.();
    if (sec === 'unidades') App.renderHomeConfig?.();
  },

  /* ── Página de perfil ── */
  _perfilLogin: null,
  _perfilAba: 'sobre',

  // Abre o Perfil com a tela leve (vem do card do usuário em Configurações)
  abrirPerfil(login) {
    if (!login) return;
    const ir = () => {
      App._perfilLogin = login;
      App._perfilAba = 'sobre';
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(x => x.classList.remove('active'));
      document.getElementById('tab-perfil').classList.add('active');
      document.querySelectorAll('.perfil-nav-item').forEach(b => b.classList.toggle('active', b.dataset.aba === 'sobre'));
      App.perfilRender();
    };
    if (window.telaCarregandoAba) telaCarregandoAba(rotuloAbrindo('Perfil'), ir); else ir();
  },

  perfilVoltar() {
    App.voltarAoMenu();
  },

  perfilAba(aba, btn) {
    App._perfilAba = aba;
    document.querySelectorAll('.perfil-nav-item').forEach(b => b.classList.remove('active'));
    btn?.classList.add('active');
    App.perfilRender();
  },

  // Junta tudo que o usuário produziu na base (usuarios/{uid} + activityLog)
  perfilRender() {
    const uid = App._perfilLogin; if (!uid) return;
    const e = GT.esc;
    const dados = (State.admins || {})[uid] || {};
    const nome = dados.nome || dados.email || '—';
    const fmtD = v => v ? new Date(v).toLocaleDateString('pt-BR') : '—';

    document.getElementById('perfil-titulo').textContent = nome;
    document.getElementById('perfil-avatar').textContent = (nome.trim()[0] || '?').toUpperCase();
    document.getElementById('perfil-nome').textContent = nome;
    document.getElementById('perfil-user').textContent = dados.email || '';
    document.getElementById('perfil-stats').innerHTML =
      '<div><span>Membro desde:</span> <b>' + escHTML(fmtD(dados.criado_em)) + '</b></div>' +
      '<div><span>Unidade:</span> <b>' + e((dados.unidade && (State.units || {})[dados.unidade]) || '—') + '</b></div>' +
      '<div><span>Nível:</span> <b>' + e(App._perfilRotulo(dados)) + '</b></div>';

    const box = document.getElementById('perfil-conteudo');
    if (App._perfilAba === 'sobre') box.innerHTML = App._perfilHtmlSobre(dados);
    if (App._perfilAba === 'ativ')  box.innerHTML = App._perfilHtmlAtiv(dados);
  },

  // Rótulo do nível de acesso (usuarios/{uid}.perfil)
  _perfilRotulo(dados) { return GT.PERFIL_TXT[dados.perfil] || dados.perfil || '—'; },

  _perfilHtmlSobre(dados) {
    const e = GT.esc;
    const linha = (rot, val) => val
      ? '<div class="perfil-linha"><span>' + escHTML(rot) + '</span><b>' + e(val) + '</b></div>' : '';
    return '<h2 class="perfil-h2">Sobre</h2>' +
      (dados.sobre
        ? '<p class="perfil-txt">' + e(dados.sobre) + '</p>'
        : '<p class="perfil-txt vazio">Este usuário ainda não preencheu o perfil.</p>') +
      '<div class="perfil-dados">' +
        linha('E-mail', dados.email) +
        linha('Telefone', dados.tel) +
        linha('Unidade', dados.unidade && (State.units || {})[dados.unidade]) +
        linha('Nível', App._perfilRotulo(dados)) +
      '</div>';
  },

  _perfilHtmlAtiv(dados) {
    const e = GT.esc;
    const logs = Object.values(State.activityLog || {})
      .filter(l => l.ator && l.ator === dados.nome)
      .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
      .slice(0, 60)
      .map(l =>
        '<div class="perfil-ativ">' +
          '<span class="perfil-ativ-ico acao">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>' +
          '</span>' +
          '<span class="perfil-ativ-txt">' +
            '<strong>' + e(l.acao || '—') + '</strong>' +
            '<small>' + e(l.modulo || '') + (l.detalhe ? ' · ' + e(l.detalhe) : '') + '</small>' +
            '<small class="perfil-ativ-data">' + (escHTML(l.ts ? new Date(l.ts).toLocaleString('pt-BR') : '')) + '</small>' +
          '</span>' +
        '</div>').join('');

    return '<h2 class="perfil-h2">Atividade</h2>' +
      '<div class="perfil-ativ-box">' +
        (logs || '<p class="perfil-txt vazio">Nenhuma ação registrada.</p>') +
      '</div>';
  },

};

window.App = App;
// Expostos para os iframes filhos (financeiro/inventario) lerem quem está logado:
// `const` não cria propriedade em window, então a ponte precisa ser explícita.
window.State = State;
window.DB = DB;

/* Mensagens vindas dos módulos em iframe */
window.addEventListener('message', function(ev) {
  if (ev.data === 'fecharFinanceiro' || ev.data === 'fecharInventario') {
    App.voltarAoMenu();
  }
  // Sair pelo menu de um módulo encerra a sessão aqui também
  if (ev.data === 'sairDoSistema') App.adminLogout();
});

document.addEventListener('DOMContentLoaded', () => {
  App.init();
  // O login (login.js) liga os dados depois que a pessoa entra: App.aoEntrar → initListeners
});
