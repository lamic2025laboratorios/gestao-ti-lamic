/* ══════════════════════════════════════════════════════════
   Gestão TI — casca do sistema
   Cuida do que é comum a todos os módulos: telas de entrada,
   login, menu principal e o carregamento de cada módulo.
   Os módulos em si (Financeiro, Inventário, Gerador, Relatórios)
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
  admins: {}, cargos: {},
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
  /* Abrir um módulo carrega um sistema inteiro dentro do iframe. A tela de
     carregamento cobre essa montagem — sem ela, aparece o esqueleto do
     módulo se armando. Só na primeira vez que o botão é clicado a fundo:
     `_secaoDireto` é o caminho de quem já está com o overlay no ar. */
  abrirSecao(btn) {
    const alvoBtn = btn?.dataset?.tab;
    const ehModulo = alvoBtn === 'tab-financeiro' || alvoBtn === 'tab-inventario' || alvoBtn === 'tab-gerador-pdf';
    if (ehModulo && !App._pulaLoadingSecao) {
      const rotulo = btn.dataset.tip ? 'Abrindo ' + btn.dataset.tip + '...' : 'Abrindo...';
      App._loadingModulo(rotulo, () => {
        App._pulaLoadingSecao = true;
        try { App.abrirSecao(btn); } finally { App._pulaLoadingSecao = false; }
      });
      return;
    }
    App._secaoDireto(btn);
  },

  _secaoDireto(btn) {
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
    if (alvo === 'tab-home-config') _run('renderHomeConfig', () => App.renderHomeConfig?.());

    // Inventário e Gerador ocupam a tela inteira (eles têm menu próprio)
    const layout = document.querySelector('.admin-layout');
    if (layout) {
      const telaCheia = alvo === 'tab-inventario' || alvo === 'tab-gerador-pdf' || alvo === 'tab-financeiro';
      layout.classList.toggle('hide-master-sidebar', telaCheia);
    }
    App.resetIdle();
  },

  // Relatórios é outra página, não um iframe: o overlay fica no ar até o
  // navegador trocar de endereço.
  irParaRelatorios() {
    App._loadingModulo('Abrindo Relatórios...', () => {
      window.location.href = 'relatorios.html';
    }, true);
  },

  voltarAoMenu() {
    App._loadingModulo('Voltando ao menu...', () => {
      const layout = document.querySelector('.admin-layout');
      layout?.classList.remove('hide-master-sidebar');
      const btn = document.querySelector('.nav-item[data-tab="tab-home-dashboard"]');
      if (btn) App.abrirSecao(btn);
    });
  },

  // Financeiro/Inventário rodam em iframe que só carrega uma vez (a sidebar
  // só troca visibilidade depois disso). Sem isso, reabrir o módulo mostra
  // a última aba interna que a pessoa deixou aberta, em vez do Dashboard.
  _forcarDashboardModulo(alvo, iframeEl) {
    try {
      const w = iframeEl.contentWindow; if (!w || !w.document) return;
      if (alvo === 'tab-financeiro' && w.App && typeof w.App.adminTab === 'function') {
        const btnDash = w.document.querySelector('.nav-item[data-tab="tab-dashboard"]');
        if (btnDash) w.App.adminTab(btnDash);
      } else if (alvo === 'tab-inventario' && typeof w.showUnitsView === 'function') {
        w.showUnitsView();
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

  /* Cartões de usuário nas Configurações da Home.
     admins/{login} aceita os dois formatos: senha em texto puro
     (cadastro antigo) ou objeto com nome, telefone, e-mail e sobre. */
  renderAdminsCards() {
    const wrap = document.getElementById('admin-cards-grid-home');
    if (!wrap) return;
    const admins = State.admins || {};
    const logins = Object.keys(admins).sort((a, b) => a.localeCompare(b));
    if (!logins.length) {
      wrap.innerHTML = '<p class="mgmt-empty">Nenhum usuário cadastrado.</p>';
      return;
    }
    // Pendentes primeiro: são os que pedem uma decisão do administrador
    logins.sort((a, b) => {
      const pa = App._statusDe(a) === 'pendente' ? 0 : 1;
      const pb = App._statusDe(b) === 'pendente' ? 0 : 1;
      return pa - pb || a.localeCompare(b);
    });
    wrap.innerHTML = logins.map(login => {
      const rec  = admins[login];
      const dados = (rec && typeof rec === 'object') ? rec : {};
      const nome = dados.nome || login;
      const eu   = login === State.adminUser;
      const status = App._statusDe(login);

      // Cadastro pendente: card avermelhado e clicável, que abre a decisão
      // de autorizar ou negar. Negado fica marcado, mas sem destaque.
      if (status === 'pendente') {
        return '<button class="admin-card admin-card-pendente" ' +
          'onclick="App.abrirAprovacao(\'' + login + '\')" title="Clique para autorizar ou negar">' +
          '<span class="admin-card-av">' + (nome[0] || '?').toUpperCase() + '</span>' +
          '<span class="admin-card-info">' +
            '<span class="admin-card-nome">' + nome + '</span>' +
            '<span class="admin-card-login">@' + login + '</span>' +
            '<span class="admin-card-sub"><strong>Aguardando aprovação</strong></span>' +
          '</span>' +
          '<span class="admin-card-acts">' + App._svg('alert') + '</span>' +
        '</button>';
      }

      return '<div class="admin-card' + (status === 'negado' ? ' admin-card-negado' : '') + '">' +
        '<button class="admin-card-av" onclick="App.abrirPerfil(\'' + login + '\')" title="Ver perfil">' +
          (nome[0] || '?').toUpperCase() + '</button>' +
        '<div class="admin-card-info">' +
          '<div class="admin-card-nome">' + nome + (eu ? ' <span class="admin-card-eu">você</span>' : '') + '</div>' +
          '<div class="admin-card-login">@' + login + (dados.cargo ? ' · ' + dados.cargo : '') + '</div>' +
          (status === 'negado' ? '<div class="admin-card-sub"><strong>Cadastro negado</strong></div>'
            : App._ehAdmin(login) ? '<div class="admin-card-sub"><strong>Administrador</strong></div>'
                               : (dados.email ? '<div class="admin-card-sub">' + dados.email + '</div>' : '')) +
        '</div>' +
        '<span class="admin-card-acts">' +
          (status === 'negado'
            ? '<button class="btn-ico" title="Rever decisão" onclick="App.abrirAprovacao(\'' + login + '\')">' + App._svg('alert') + '</button>'
            : '') +
          '<button class="btn-ico" title="Editar" onclick="App.abrirNovoUsuario(\'' + login + '\')">' + App._svg('pencil') + '</button>' +
        '</span>' +
      '</div>';
    }).join('');
  },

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


  /* ══ LOGIN ADMINISTRATIVO ══
     Todo usuário vive no Firebase (nó admins). Não há mais senha nenhuma
     escrita aqui: quem não estiver cadastrado no banco não entra. */

  // Rate limiting: 5 tentativas erradas seguidas travam o login por 30 min.
  // A contagem é por usuário digitado e fica no navegador — é freio contra
  // tentativa e erro na tela, não segurança de servidor (ver aviso no README
  // da autenticação: sem Firebase Rules, o console ainda passa por cima).
  LOGIN_MAX_TENTATIVAS: 5,
  LOGIN_BLOQUEIO_MIN: 30,

  _chaveTent(user) { return 'tent_' + String(user || '').toLowerCase(); },

  // Quantos minutos ainda faltam do bloqueio (0 = liberado)
  _bloqueioRestante(user) {
    const t = LS.load(App._chaveTent(user));
    if (!t || !t.ate) return 0;
    const faltam = t.ate - Date.now();
    if (faltam <= 0) { LS.del(App._chaveTent(user)); return 0; }
    return Math.ceil(faltam / 60000);
  },

  _registrarFalha(user) {
    const chave = App._chaveTent(user);
    const t = LS.load(chave) || { n: 0 };
    t.n = (t.n || 0) + 1;
    if (t.n >= App.LOGIN_MAX_TENTATIVAS) t.ate = Date.now() + App.LOGIN_BLOQUEIO_MIN * 60000;
    LS.save(chave, t);
    return t;
  },

  _limparFalhas(user) { LS.del(App._chaveTent(user)); },

  /* ── Sessão ──
     "Lembrar de mim" marcado: a sessão fica guardada e vale por 60 minutos,
     então dar F5 nesse intervalo entra direto. Desmarcado, nada é guardado —
     qualquer recarga volta para o login. */
  SESSAO_MIN: 60,

  /* O login vai para o localStorage nos dois casos, porque os módulos em
     iframe (Financeiro, Inventário, Gerador) leem `adminUser` de lá para
     saber quem está usando o sistema — não gravar deixaria todos eles sem
     sessão. Quem decide se a sessão sobrevive a um F5 é `sessaoAte`:
     com "lembrar", 60 minutos; sem, zero, e o init limpa na volta. */
  _salvarSessao(login, lembrar) {
    LS.save('adminUser', login);
    LS.save('sessaoAte', lembrar ? Date.now() + App.SESSAO_MIN * 60000 : 0);
  },

  // Devolve o login da sessão ainda válida, ou null (e limpa o que venceu)
  _sessaoValida() {
    const login = LS.load('adminUser');
    if (!login) return null;
    const ate = LS.load('sessaoAte');
    // 0 = sessão sem "lembrar" (não sobrevive à recarga).
    // Ausente = sessão de antes deste controle: também pede login de novo.
    if (!ate || Date.now() > ate) {
      LS.del('adminUser'); LS.del('sessaoAte'); LS.del('secao');
      return null;
    }
    return login;
  },

  // Mensagem única da tela de login (troca o texto do balão de erro)
  _erroLogin(msg) {
    const err = document.getElementById('login-error');
    if (!err) return;
    const alvo = err.querySelector('.login-error-txt');
    if (alvo) alvo.textContent = msg;
    err.classList.remove('hidden');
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

  /* Espera o nó admins chegar do Firebase. Antes disso não dá para conferir
     senha nenhuma — e era o que fazia o login dizer "tente de novo" quando
     a conexão estava lenta. Agora ele espera. */
  _esperarAdmins(timeoutMs) {
    if (Object.keys(State.admins || {}).length) return Promise.resolve(true);
    return new Promise(resolve => {
      const inicio = Date.now();
      const iv = setInterval(() => {
        if (Object.keys(State.admins || {}).length) { clearInterval(iv); resolve(true); }
        else if (Date.now() - inicio > (timeoutMs || 15000)) { clearInterval(iv); resolve(false); }
      }, 120);
    });
  },

  async adminLogin() {
    const user = document.getElementById('admin-user')?.value.trim();
    const pass = document.getElementById('admin-pass')?.value;
    const err  = document.getElementById('login-error');
    if (!user) { App._erroLogin('Informe o usuário.'); return; }

    // Passo 1: o bloqueio vale antes de qualquer checagem de senha
    const preso = App._bloqueioRestante(user);
    if (preso) {
      App._erroLogin('Muitas tentativas. Tente de novo em ' + preso + ' min.');
      return;
    }

    // Passo 2: os usuários vêm todos do Firebase. Se ainda não chegaram,
    // espera — com a tela de carregamento no ar — em vez de tratar como
    // senha errada e ainda gastar tentativa do bloqueio.
    App._loading(true, 'Entrando...');
    const carregou = await App._esperarAdmins(15000);
    if (!carregou) {
      App._loading(false);
      App._erroLogin('Não foi possível falar com o banco de dados. Verifique a conexão.');
      return;
    }

    const rec = State.admins[user];
    // Aceita os dois formatos: senha em texto puro (antigo) e objeto com .pass
    const senhaOk = typeof rec === 'string' ? rec === pass : (rec && rec.pass === pass);
    if (!senhaOk) {
      App._loading(false);
      const t = App._registrarFalha(user);
      if (t.ate) {
        App._erroLogin('Muitas tentativas. Login bloqueado por ' + App.LOGIN_BLOQUEIO_MIN + ' min.');
      } else {
        const restam = App.LOGIN_MAX_TENTATIVAS - t.n;
        App._erroLogin('Usuário ou senha incorretos.' +
          (restam <= 2 ? ' Restam ' + restam + ' tentativa(s).' : ''));
      }
      return;
    }

    // Passo 3: senha certa, mas o cadastro pode ainda não estar liberado
    const status = App._statusDe(user);
    if (status === 'pendente' || status === 'negado') {
      App._loading(false);
      App._limparFalhas(user);
      App._erroLogin(status === 'pendente'
        ? 'Cadastro aguardando aprovação do ' + App.MASTER_LOGIN + '.'
        : 'Seu cadastro foi negado. Entre em contato com o ' + App.MASTER_LOGIN + '.');
      return;
    }

    App._limparFalhas(user);
    err?.classList.add('hidden');
    State.adminUser = user;
    App._salvarSessao(user, !!document.getElementById('login-lembrar')?.checked);
    App._pintarConta(user);
    try {
      // Quem tem "Tela de Unidade" vai para os dois cards; os demais seguem
      // como sempre, no painel de gestão abrindo pelo Dashboard.
      App._entrarNoSistema(user);
      App.resetIdle();
    } finally {
      // A tela de destino é montada atrás do overlay, que sai ao completar o
      // tempo mínimo. O finally garante que um erro na montagem não deixe o
      // overlay preso por cima do sistema.
      App._fecharLoading();
    }
  },

  /* ══ TELA DE UNIDADE ══
     Quem tem a caixa "Tela de Unidade" marcada no cadastro não entra no
     painel de gestão: cai na tela dos dois cards. É o valor cru do
     cadastro, não App._podeVer — para um administrador o _podeVer devolve
     true em tudo, e aí todo admin seria mandado para cá. */
  _ehTelaUnidade(login) {
    const p = App._permsDe(login);
    return !!(p && p.telaUnidade);
  },

  // Entrada do sistema depois do login (e da sessão restaurada)
  _entrarNoSistema(login) {
    if (App._ehTelaUnidade(login)) {
      App.goTo('screen-unidade');
      return;
    }
    App.goTo('screen-admin');
    App.aplicarPermissoes();
    const btn = document.querySelector('.nav-item[data-tab="tab-home-dashboard"]');
    if (btn) App.abrirSecao(btn);
  },

  /* Sessão restaurada decide a rota antes de as permissões chegarem do
     Firebase, então quem é de "Tela de Unidade" aterrissa por um instante no
     painel. Quando o nó admins chega, corrige — uma vez só, e apenas se a
     pessoa ainda está na tela em que foi posta, para não puxar o tapete de
     quem já começou a navegar. */
  _rotearSessao() {
    if (App._rotaCorrigida || !State.adminUser) return;
    if (!Object.keys(State.admins || {}).length) return;
    App._rotaCorrigida = true;
    if (!App._ehTelaUnidade(State.adminUser)) return;
    if (document.getElementById('screen-admin')?.classList.contains('active')) {
      App.goTo('screen-unidade');
    }
  },

  // Destino depois que a unidade for escolhida. Hoje só existe 'compra'
  // (o card do Contador de Paciente foi retirado), mas o seletor continua
  // parametrizado para quando entrar outro card aqui.
  _destinoUnidade: 'compra',

  abrirPickerUnidade(destino) {
    App._destinoUnidade = destino || 'compra';
    const txt = document.getElementById('uni-destino-txt');
    if (txt) txt.textContent = 'Escolha a unidade para abrir a solicitação de compra.';

    App._popularSelectUnidades();
    document.getElementById('uni-selected-info')?.classList.add('hidden');
    const btn = document.getElementById('uni-confirmar');
    if (btn) btn.disabled = true;
    document.getElementById('uni-picker-modal')?.classList.remove('hidden');
  },

  /* As unidades são as mesmas do resto do sistema (nó units do Firebase).
     Se ainda não chegaram quando o pop-up abre, a lista sai vazia — por isso
     o listener de units chama isto de novo com o pop-up aberto. */
  _popularSelectUnidades() {
    const sel = document.getElementById('uni-select');
    if (!sel) return;
    const anterior = sel.value;
    const unidades = Object.entries(State.units || {})
      .map(([id, nome]) => ({ id, nome: String(nome || '') }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
    sel.innerHTML = (unidades.length
        ? '<option value="">Escolha sua unidade</option>'
        : '<option value="">Carregando unidades...</option>') +
      unidades.map(u => '<option value="' + u.id + '">' + u.nome + '</option>').join('');
    sel.value = anterior && unidades.some(u => u.id === anterior) ? anterior : '';
    App.onPickerUnidadeChange();
  },

  fecharPickerUnidade() {
    document.getElementById('uni-picker-modal')?.classList.add('hidden');
  },

  onPickerUnidadeChange() {
    const sel = document.getElementById('uni-select');
    const info = document.getElementById('uni-selected-info');
    const txt = document.getElementById('uni-selected-txt');
    const btn = document.getElementById('uni-confirmar');
    const ok = !!(sel && sel.value);
    if (btn) btn.disabled = !ok;
    if (!info) return;
    info.classList.toggle('hidden', !ok);
    if (ok && txt) txt.textContent = State.units?.[sel.value] || '—';
  },

  confirmarUnidade() {
    const sel = document.getElementById('uni-select');
    const unidade = sel && sel.value;
    if (!unidade) return;
    const nomeUnidade = State.units?.[unidade] || '';

    // A unidade escolhida vai no mesmo lugar que o resto do sistema já lê
    State.currentUnit = unidade;
    LS.save('currentUnit', unidade);
    App.fecharPickerUnidade();

    // Solicitar Compra TI: é o screen-request do módulo financeiro. O ?modo
    // na URL diz ao módulo para abrir direto o formulário da unidade, em vez
    // do painel de gestão (ele já faz isso para quem entra sem login).
    App._logActivity?.('Tela de Unidade', 'Abriu Solicitar Compra TI', nomeUnidade);
    window.location.href = 'financeiro.html?modo=unidade';
  },

  abrirEsqueciSenha()  { document.getElementById('esqueci-modal')?.classList.remove('hidden'); },
  fecharEsqueciSenha() { document.getElementById('esqueci-modal')?.classList.add('hidden'); },

  /* ══ AUTOCADASTRO ══
     Quem não tem conta se cadastra pela tela de login. O registro nasce
     com status "pendente" e sem permissão nenhuma: até um administrador
     autorizar, a senha está certa mas o login não passa. */
  abrirAutoCadastro() {
    ['cad-nome', 'cad-login', 'cad-pass', 'cad-email', 'cad-tel']
      .forEach(id => { const e = document.getElementById(id); if (e) e.value = ''; });
    document.getElementById('cad-modal')?.classList.remove('hidden');
  },

  fecharAutoCadastro() {
    document.getElementById('cad-modal')?.classList.add('hidden');
  },

  enviarAutoCadastro() {
    const val = id => (document.getElementById(id)?.value || '').trim();
    const nome  = val('cad-nome');
    const login = val('cad-login');
    const pass  = document.getElementById('cad-pass')?.value || '';
    if (!nome)  { toast('Informe o nome completo.', 'error'); return; }
    if (!login) { toast('Informe o usuário.', 'error'); return; }
    if (!pass)  { toast('Informe a senha.', 'error'); return; }
    if ((State.admins || {})[login]) { toast('Já existe um usuário com esse login.', 'error'); return; }
    const donoDoNome = App._loginComNome(nome);
    if (donoDoNome) { toast('Já existe um usuário com esse nome.', 'error'); return; }
    if (App._loginComEmail(val('cad-email'))) { toast('Já existe um usuário com esse e-mail.', 'error'); return; }

    DB.set('admins/' + login, {
      nome, pass,
      tel: val('cad-tel'), email: val('cad-email'), cargo: '',
      status: 'pendente',
      // Nasce sem enxergar nada: quem aprova é que decide o que liberar.
      perms: { admin: false, master: false, financeiro: false, inventario: false,
               relatorios: false, gerador: false, telaUnidade: false },
      criadoEm: new Date().toISOString()
    }).then(() => {
      App.fecharAutoCadastro();
      toast('✓ Cadastro enviado. Aguarde a liberação do administrador.');
      App._logActivity?.('Login', 'Cadastro solicitado', nome + ' (' + login + ')');
    }).catch(() => toast('Erro ao enviar o cadastro.', 'error'));
  },

  /* ══ APROVAÇÃO DE CADASTRO ══
     O card do pendente fica destacado em vermelho na lista de usuários e
     abre este pop-up, onde o administrador autoriza ou nega. */
  abrirAprovacao(login) {
    const rec = (State.admins || {})[login];
    if (!rec || typeof rec !== 'object') return;
    if (!App._ehAdmin(State.adminUser)) { toast('Sem permissão para aprovar cadastros.', 'error'); return; }
    App._aprovLogin = login;
    const t = (id, txt) => { const e = document.getElementById(id); if (e) e.textContent = txt; };
    t('aprov-nome', rec.nome || login);
    t('aprov-login', '@' + login);
    t('aprov-email', rec.email || '—');
    t('aprov-tel', rec.tel || '—');
    t('aprov-data', rec.criadoEm ? new Date(rec.criadoEm).toLocaleString('pt-BR') : '—');
    document.getElementById('aprov-modal')?.classList.remove('hidden');
  },

  fecharAprovacao() {
    document.getElementById('aprov-modal')?.classList.add('hidden');
    App._aprovLogin = null;
  },

  // decisao: 'ativo' libera o acesso · 'negado' barra o login com aviso
  decidirCadastro(decisao) {
    const login = App._aprovLogin; if (!login) return;
    if (!App._ehAdmin(State.adminUser)) { toast('Sem permissão para aprovar cadastros.', 'error'); return; }
    DB.set('admins/' + login + '/status', decisao).then(() => {
      App.fecharAprovacao();
      toast(decisao === 'ativo' ? '✓ Cadastro autorizado.' : 'Cadastro negado.');
      App._logActivity?.('Configurações',
        decisao === 'ativo' ? 'Cadastro autorizado' : 'Cadastro negado', login);
      App.renderAdminsCards?.();
    }).catch(() => toast('Erro ao salvar a decisão.', 'error'));
  },

  adminLogout() {
    App._loadingModulo('Saindo...', () => {
      State.adminUser = null;
      LS.del('adminUser');
      LS.del('sessaoAte');
      LS.del('secao');
      App.goTo('screen-home');
    });
  },

  _pintarConta(user) {
    const el = document.getElementById('sad-avatar-letter');
    const nm = document.getElementById('sad-name-text');
    if (el) el.textContent = (user?.[0] || 'A').toUpperCase();
    if (nm) nm.textContent = user || 'Admin';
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
      // Pop-up de unidade aberto antes de os dados chegarem: preenche agora
      if (!document.getElementById('uni-picker-modal')?.classList.contains('hidden')) {
        App._popularSelectUnidades?.();
      }
    });
    liga('unitSetores', v => {
      State.unitSetores = v || {};
      if (document.querySelector('.tab-panel.active')?.id === 'tab-home-config') App.renderHomeConfig?.();
    });
    liga('admins', v => {
      State.admins = v || {};
      App._migrarMaster();
      App._validarSessao();
      App._rotearSessao();
      App.renderAdminsCards?.();
      App.aplicarPermissoes?.();
    });
    liga('cargos', v => { State.cargos = v || {}; App.renderHomeConfig?.(); });
    liga('activityLog', v => { State.activityLog = v || {}; });

    // Badge de solicitações pendentes no botão Financeiro
    liga('requests', v => {
      const n = Object.values(v || {}).filter(r => r && r.status === 'Solicitado').length;
      const el = document.getElementById('nav-badge-pending');
      if (el) { el.textContent = n; el.style.display = n ? '' : 'none'; }
    });
  },

  /* ══ ARRANQUE ══ */
  init() {
    // Sessão salva: entra direto no painel — o menu principal é sempre
    // o Dashboard (nunca a última seção aberta antes de sair)
    // Só entra direto se "Lembrar de mim" guardou a sessão e ela ainda vale
    const user = App._sessaoValida();
    if (user) {
      State.adminUser = user;
      App._pintarConta(user);
      // As permissões vivem no Firebase e ainda não chegaram: entra pelo
      // painel e o listener de admins corrige a rota se for caso de
      // "Tela de Unidade" (ver App._rotearSessao).
      App._entrarNoSistema(user);
      App.startIdleWatch();
      App.resetIdle();
    }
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
      if (document.querySelector('.modal-overlay:not(.hidden)')) return;

      // Sem pop-up nem guia aberta: volta para o Dashboard
      if (antes && antes !== 'tab-home-dashboard') App.voltarAoMenu();
    });
  },

  /* ══════════════════════════════════════════════════════════
     CONFIGURAÇÕES DA HOME — usuários, cargos, unidades e setores.
     ══════════════════════════════════════════════════════════ */
  _hcUnidadeSel: null,  // unidade aberta na coluna de setores
  _hcSetorSeedEmAndamento: new Set(),  // trava anti-corrida do seed de "Própria Unidade"

  renderHomeConfig() {
    App.renderAdminsCards?.();

    // ── Cargos
    const boxC = document.getElementById('hc-list-cargos');
    if (boxC) {
      const cargos = App._hcCargos();
      const usoC = n => Object.values(State.admins || {})
        .filter(r => r && typeof r === 'object' && r.cargo === n).length;
      boxC.innerHTML = cargos.length ? cargos.map(c => `
        <div class="settings-list-item">
          <span><strong>${c.nome}</strong>
            <span style="color:var(--ink-400);font-size:.76rem">${usoC(c.nome)} usuário(s)</span>
          </span>
          <span style="display:flex;gap:4px">
            <button class="btn-ico" title="Renomear" onclick="App.hcRenCargo('${c.id}')">${App._svg('pencil')}</button>
            <button class="btn-ico btn-ico-del" title="Apagar" onclick="App.hcDelCargo('${c.id}')">${App._svg('trash')}</button>
          </span>
        </div>`).join('')
        : '<div style="color:var(--gray-500);font-size:.85rem;padding:8px">Nenhum cargo cadastrado. Adicione abaixo.</div>';
    }

    // ── Unidades
    const unidades = App._hcUnidades();
    const boxU = document.getElementById('hc-list-unidades');
    if (boxU) {
      boxU.innerHTML = unidades.length ? unidades.map(u => `
        <div class="settings-list-item ${u.id === App._hcUnidadeSel ? 'hc-sel' : ''}" style="cursor:pointer"
             onclick="App.hcAbrirUnidade('${u.id}')">
          <span><strong>${u.nome}</strong>
            <span style="color:var(--ink-400);font-size:.76rem">${App._hcSetores(u.id).length} setor(es)</span>
          </span>
          <span style="display:flex;gap:4px">
            <button class="btn-ico" title="Renomear" onclick="event.stopPropagation();App.hcRenUnidade('${u.id}')">${App._svg('pencil')}</button>
            <button class="btn-ico btn-ico-del" title="Apagar" onclick="event.stopPropagation();App.hcDelUnidade('${u.id}')">${App._svg('trash')}</button>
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
      if (descSet) descSet.innerHTML = `Setores de <strong>${uSel.nome}</strong>`;
      if (addRowSet) addRowSet.style.display = 'flex';
      const setores = App._hcSetores(uSel.id);
      if (boxSet) {
        boxSet.innerHTML = setores.length ? setores.map(s => `
          <div class="settings-list-item">
            <span><strong>${s.nome}</strong></span>
            <span style="display:flex;gap:4px">
              <button class="btn-ico" title="Renomear" onclick="App.hcRenSetor('${uSel.id}','${s.id}')">${App._svg('pencil')}</button>
              <button class="btn-ico btn-ico-del" title="Apagar" onclick="App.hcDelSetor('${uSel.id}','${s.id}')">${App._svg('trash')}</button>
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

  /* ══════════════════════════════════════════════════════════
     CONFIGURAÇÕES — alternador de seção
     Só troca qual bloco fica visível; o conteúdo de cada um é o
     mesmo de antes, nada foi movido de lugar nem recalculado.
     ══════════════════════════════════════════════════════════ */
  /* ── PERMISSÕES (leitura) ─────────────────────────────────────
     Fonte única de "o que esse usuário pode ver". Trata os 3
     formatos que existem em admins/{login}:
       · string  → cadastro antigo (só a senha): admin total;
       · objeto sem perms → cadastro antes das permissões: admin total
         (não tira acesso de quem já usava o sistema);
       · objeto com perms → manda o que está marcado.
     Módulos: financeiro | inventario | relatorios | gerador | telaUnidade */
  // Nome do login do dono do sistema. É só um rótulo (usado nas mensagens e
  // como semente da migração abaixo): a senha e os poderes dele moram no
  // Firebase, em admins/ADM, como os de qualquer outro usuário.
  MASTER_LOGIN: 'ADM',

  /* Quem é o dono do sistema vem do banco (perms.master), não do código.
     Antes bastava o login chamar-se ADM — e havia uma senha fixa aqui, que
     entrava mesmo sem cadastro nenhum. Agora, sem registro no Firebase,
     ninguém entra. */
  _ehMaster(login) {
    const rec = (State.admins || {})[login];
    return !!(rec && typeof rec === 'object' && rec.perms && rec.perms.master);
  },

  _permsDe(login) {
    const rec = (State.admins || {})[login];
    if (!rec) return null;
    if (typeof rec === 'string') return { admin: true };
    if (!rec.perms || typeof rec.perms !== 'object') return { admin: true };
    // O master manda em tudo, mesmo que alguma caixa esteja desmarcada
    if (rec.perms.master) return { ...rec.perms, admin: true };
    return rec.perms;
  },

  /* Passagem única: antes, "ser o dono do sistema" era o login chamar-se ADM
     (regra no código). Agora é a marca perms.master no banco — então o
     cadastro que já existe precisa recebê-la uma vez. Só grava se faltar, e
     só no ADM; depois disso o código apenas lê. */
  _migrarMaster() {
    if (App._masterMigrado) return;
    const login = App.MASTER_LOGIN;
    const rec = (State.admins || {})[login];
    if (!rec || typeof rec !== 'object') return;   // sem cadastro, nada a fazer
    App._masterMigrado = true;
    if (rec.perms && rec.perms.master) return;     // já migrado
    DB.update('admins/' + login + '/perms', { master: true, admin: true })
      .catch(() => { App._masterMigrado = false; });
  },

  /* Status do cadastro: ativo | pendente | negado.
     Quem foi cadastrado antes deste campo existir não tem o dado — e é gente
     que já usava o sistema, então conta como ativo. */
  _statusDe(login) {
    const rec = (State.admins || {})[login];
    if (!rec || typeof rec !== 'object') return 'ativo';
    return rec.status || 'ativo';
  },

  /* A sessão fica salva no navegador, mas quem manda é o banco: se a conta
     foi apagada, negada ou ainda está pendente, a sessão cai na hora. Sem
     isso, negar alguém só teria efeito no próximo login. */
  _validarSessao() {
    const login = State.adminUser;
    if (!login || !Object.keys(State.admins || {}).length) return;
    if (!State.admins[login]) {
      toast('Seu usuário foi removido do sistema.', 'error');
      App.adminLogout();
      return;
    }
    const st = App._statusDe(login);
    if (st !== 'ativo') {
      toast(st === 'negado' ? 'Seu cadastro foi negado.' : 'Seu cadastro está aguardando aprovação.', 'error');
      App.adminLogout();
    }
  },

  /* Nome já usado por outra conta? Devolve o login de quem o usa (ou null).
     Compara sem acento e sem caixa: "José Silva" e "jose silva" são o mesmo
     nome para efeito de duplicidade. `exceto` é o login que está sendo
     editado — ele não conflita consigo mesmo. */
  _loginComNome(nome, exceto) {
    // ̀-ͯ = marcas de acento soltas depois do normalize('NFD')
    const ACENTOS = new RegExp('[\\u0300-\\u036f]', 'g');
    const norm = s => String(s || '').trim().toLowerCase()
      .normalize('NFD').replace(ACENTOS, '').replace(/\s+/g, ' ');
    const alvo = norm(nome);
    if (!alvo) return null;
    return Object.keys(State.admins || {}).find(l => {
      if (l === exceto) return false;
      const r = (State.admins || {})[l];
      const n = (r && typeof r === 'object') ? r.nome : l;
      return norm(n) === alvo;
    }) || null;
  },

  /* Mesmo critério para o e-mail: duas contas com o mesmo e-mail impedem
     saber a quem mandar uma redefinição de senha. E-mail em branco não
     conta como repetido — o campo é opcional. */
  _loginComEmail(email, exceto) {
    const alvo = String(email || '').trim().toLowerCase();
    if (!alvo) return null;
    return Object.keys(State.admins || {}).find(l => {
      if (l === exceto) return false;
      const r = (State.admins || {})[l];
      if (!r || typeof r !== 'object') return false;
      return String(r.email || '').trim().toLowerCase() === alvo;
    }) || null;
  },

  _ehAdmin(login) { return !!App._permsDe(login)?.admin; },

  // Pode ver um módulo? Admin vê tudo; os demais, só o que está marcado.
  _podeVer(modulo, login) {
    const p = App._permsDe(login || State.adminUser);
    if (!p) return false;
    return !!(p.admin || p[modulo]);
  },

  /* Esconde do menu o que o usuário logado não pode ver. O botão marcado com
     data-perm some da sidebar quando a caixa correspondente está desmarcada —
     e, se estiver aberto na hora, cai pro Dashboard. O Dashboard não tem
     data-perm (é a tela de todo mundo) e Configurações tem regra própria
     logo abaixo. Toda aba nova é só marcar com data-perm="chave" e
     acrescentar a caixinha no cadastro de usuário. */
  aplicarPermissoes() {
    // Antes de o nó admins chegar, ninguém tem permissão nenhuma — aplicar
    // agora esconderia o menu inteiro por um instante. O listener de admins
    // chama esta função de novo assim que os dados chegam.
    if (!State.admins || !Object.keys(State.admins).length) return;
    let escondeuAtiva = false;
    document.querySelectorAll('.nav-item[data-perm]').forEach(btn => {
      const pode = App._podeVer(btn.dataset.perm);
      btn.classList.toggle('hidden', !pode);
      if (!pode && btn.classList.contains('active')) escondeuAtiva = true;
    });

    // Configurações não é caixinha selecionável: é de administrador (e do
    // ADM), sempre. É de lá que saem usuários, permissões, cargos e unidades
    // — deixar à mostra pra usuário comum abriria justamente o que as
    // permissões acabaram de fechar.
    const cfgBtn = document.querySelector('.nav-item[data-tab="tab-home-config"]');
    if (cfgBtn) {
      const podeCfg = App._ehAdmin(State.adminUser);
      cfgBtn.classList.toggle('hidden', !podeCfg);
      if (!podeCfg && cfgBtn.classList.contains('active')) escondeuAtiva = true;
    }
    // Estava numa aba que acabou de sumir: volta pro Dashboard
    if (escondeuAtiva) {
      const dash = document.querySelector('.nav-item[data-tab="tab-home-dashboard"]');
      if (dash) App.abrirSecao(dash);
    }
  },

  _cfgSecAtual: 'usuarios',
  cfgSecao(sec, btn) {
    App._cfgSecAtual = sec;
    document.querySelectorAll('.cfg-secao').forEach(b => b.classList.toggle('active', b === btn || b.dataset.sec === sec));
    ['usuarios', 'cargos', 'unidades'].forEach(s => {
      document.getElementById('cfg-sec-' + s)?.classList.toggle('hidden', s !== sec);
    });
  },

  /* ── CARGOS ───────────────────────────────────────────────────
     cargos/{id} = "Analista de TI" — mesmo formato de units (id do
     push → nome), usado só como rótulo no cadastro de usuário. */
  _hcCargos() {
    return Object.entries(State.cargos || {})
      .map(([id, nome]) => ({ id, nome: String(nome || '') }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
  },

  hcAddCargo() {
    const inp = document.getElementById('hc-novo-cargo');
    const nome = (inp?.value || '').trim();
    if (!nome) { toast('Informe o nome do cargo.', 'error'); return; }
    if (App._hcCargos().some(c => c.nome.toLowerCase() === nome.toLowerCase())) { toast('Já existe um cargo com esse nome.', 'error'); return; }
    DB.push('cargos', nome).then(() => {
      if (inp) inp.value = '';
      toast('✓ Cargo cadastrado.');
      App._logActivity?.('Configurações', 'Cargo cadastrado', nome);
      App.renderHomeConfig();
    }).catch(() => toast('Erro ao salvar.', 'error'));
  },

  hcRenCargo(id) {
    const c = App._hcCargos().find(x => x.id === id); if (!c) return;
    const novo = prompt('Renomear cargo para:', c.nome);
    if (novo === null) return;
    const nome = novo.trim();
    if (!nome) { toast('Informe o nome do cargo.', 'error'); return; }
    if (App._hcCargos().some(x => x.id !== id && x.nome.toLowerCase() === nome.toLowerCase())) { toast('Já existe um cargo com esse nome.', 'error'); return; }
    DB.set('cargos/' + id, nome).then(() => {
      toast('✓ Cargo renomeado.');
      App._logActivity?.('Configurações', 'Cargo renomeado', c.nome + ' → ' + nome);
      App.renderHomeConfig();
    }).catch(() => toast('Erro ao salvar.', 'error'));
  },

  hcDelCargo(id) {
    const c = App._hcCargos().find(x => x.id === id); if (!c) return;
    // Avisa antes se algum usuário está usando esse cargo (não bloqueia:
    // o cargo é rótulo, o usuário continua existindo sem ele).
    const emUso = Object.values(State.admins || {})
      .filter(r => r && typeof r === 'object' && r.cargo === c.nome).length;
    const aviso = emUso
      ? `O cargo "${c.nome}" está em ${emUso} usuário(s). Apagar mesmo assim? Eles ficam sem cargo.`
      : `Apagar o cargo "${c.nome}"?`;
    if (!confirm(aviso)) return;
    DB.remove('cargos/' + id).then(() => {
      toast('Cargo apagado.');
      App._logActivity?.('Configurações', 'Cargo apagado', c.nome);
      App.renderHomeConfig();
    }).catch(() => toast('Erro ao apagar.', 'error'));
  },

  /* ══════════════════════════════════════════════════════════
     USUÁRIOS — cadastro completo e página de perfil
     admins/{login} = { nome, pass, tel, email, sobre, criadoEm }
     ══════════════════════════════════════════════════════════ */
  abrirNovoUsuario(login) {
    const rec = login ? (State.admins || {})[login] : null;
    const dados = (rec && typeof rec === 'object') ? rec : {};
    document.getElementById('usr-modal-title').textContent = login ? 'Editar usuário' : 'Cadastrar novo usuário';
    document.getElementById('usr-edit-login').value = login || '';
    const v = (id, val) => { const e = document.getElementById(id); if (e) e.value = val || ''; };
    v('usr-nome', dados.nome); v('usr-tel', dados.tel); v('usr-email', dados.email);
    v('usr-login', login || ''); v('usr-pass', typeof rec === 'string' ? rec : (dados.pass || ''));

    // Cargo: lista o que está cadastrado em Configurações → Cargos. Se o
    // usuário tem um cargo que foi apagado de lá, ele entra na lista mesmo
    // assim (marcado), pra edição não apagar o dado sem querer.
    const selCargo = document.getElementById('usr-cargo');
    if (selCargo) {
      const cargos = App._hcCargos().map(c => c.nome);
      const atual = dados.cargo || '';
      if (atual && !cargos.includes(atual)) cargos.push(atual + '');
      selCargo.innerHTML = '<option value="">— Selecione —</option>' +
        cargos.map(n => `<option value="${n}">${n}</option>`).join('');
      selCargo.value = atual;
    }

    // Permissões (perms). Usuário antigo, sem o campo, entra com tudo
    // desmarcado — quem já era admin de verdade continua marcado por
    // App._ehAdmin, que trata o formato antigo.
    const p = (dados.perms && typeof dados.perms === 'object') ? dados.perms : {};
    const chk = (id, val) => { const e = document.getElementById(id); if (e) e.checked = !!val; };
    chk('usr-perm-admin', p.admin);
    chk('usr-perm-financeiro', p.financeiro);
    chk('usr-perm-inventario', p.inventario);
    chk('usr-perm-relatorios', p.relatorios);
    chk('usr-perm-gerador', p.gerador);
    chk('usr-perm-tela-unidade', p.telaUnidade);
    App.usrToggleAdmin(document.getElementById('usr-perm-admin'));

    /* Quem mexe em Administrador é só o dono do sistema. Um admin comum não
       promove nem rebaixa ninguém — sem isso, qualquer um se marcaria admin
       e teria o sistema inteiro. */
    const souMaster = App._ehMaster(State.adminUser);
    const editandoMaster = !!login && App._ehMaster(login);
    const chkAdmin = document.getElementById('usr-perm-admin');
    if (chkAdmin) {
      // O próprio ADM é sempre administrador: fica marcado e sem como tirar,
      // nem por ele mesmo — desmarcar ali trancaria o dono para fora.
      if (editandoMaster) chkAdmin.checked = true;
      chkAdmin.disabled = !souMaster || editandoMaster;
      const cx = chkAdmin.closest('.usr-perm');
      cx?.classList.toggle('bloqueado', chkAdmin.disabled);
      cx?.setAttribute('title', editandoMaster
        ? 'O ' + App.MASTER_LOGIN + ' é sempre administrador.'
        : (souMaster ? '' : 'Só o usuário ' + App.MASTER_LOGIN + ' pode definir administradores.'));
    }

    /* O ADM tem acesso a tudo por definição — as caixas de módulo ficam
       marcadas e travadas. A única que ele escolhe é a Tela de Unidade, que
       não é permissão de acesso e sim por onde ele entra. */
    ['usr-perm-financeiro', 'usr-perm-inventario', 'usr-perm-relatorios', 'usr-perm-gerador']
      .forEach(id => {
        const e = document.getElementById(id); if (!e) return;
        if (editandoMaster) e.checked = true;
        e.disabled = editandoMaster;
        e.closest('.usr-perm')?.classList.toggle('bloqueado', editandoMaster);
      });
    App.usrToggleAdmin(chkAdmin);

    // O login identifica o usuário no sistema: fica travado depois de criado
    const loginEl = document.getElementById('usr-login');
    if (loginEl) { loginEl.disabled = !!login; loginEl.classList.toggle('campo-travado', !!login); }
    document.getElementById('usr-btn-excluir').style.display = login ? '' : 'none';
    document.getElementById('usr-modal').classList.remove('hidden');
  },

  // Administrador marcado = acesso a tudo, então as caixas por módulo ficam
  // esmaecidas e sem efeito (o valor delas continua salvo, só não vale nada
  // enquanto admin estiver ligado — desmarcando, volta tudo como estava).
  usrToggleAdmin(el) {
    const grid = document.getElementById('usr-perm-grid');
    if (grid) grid.classList.toggle('desativado', !!(el && el.checked));
  },

  // Telefone no formato (xx) x xxxx-xxxx enquanto digita
  mascaraTel(el) {
    let v = String(el.value || '').replace(/\D/g, '').slice(0, 11);
    let saida = '';
    if (v.length) saida = '(' + v.slice(0, 2);
    if (v.length >= 3) saida += ') ' + v.slice(2, 3);
    if (v.length >= 4) saida += ' ' + v.slice(3, 7);
    if (v.length >= 8) saida += '-' + v.slice(7, 11);
    el.value = saida;
  },

  // Olhinho do campo de senha
  verSenha(id, btn) {
    const el = document.getElementById(id); if (!el) return;
    const mostrando = el.type === 'text';
    el.type = mostrando ? 'password' : 'text';
    btn.classList.toggle('on', !mostrando);
    btn.title = mostrando ? 'Mostrar senha' : 'Ocultar senha';
  },

  salvarUsuario() {
    const editando = document.getElementById('usr-edit-login').value;
    const nome  = document.getElementById('usr-nome').value.trim();
    const login = (editando || document.getElementById('usr-login').value).trim();
    const pass  = document.getElementById('usr-pass').value;
    if (!nome)  { toast('Informe o nome completo.', 'error'); return; }
    if (!login) { toast('Informe o usuário (login).', 'error'); return; }
    if (!pass)  { toast('Informe a senha.', 'error'); return; }
    if (!editando && (State.admins || {})[login]) { toast('Já existe um usuário com esse login.', 'error'); return; }
    // Nome é único no sistema (o mesmo nome em duas contas confunde quem
    // aprova cadastro e quem lê o log de atividade)
    const donoDoNome = App._loginComNome(nome, editando || login);
    if (donoDoNome) { toast('Já existe um usuário com esse nome (@' + donoDoNome + ').', 'error'); return; }
    const email = document.getElementById('usr-email').value.trim();
    const donoDoEmail = App._loginComEmail(email, editando || login);
    if (donoDoEmail) { toast('Já existe um usuário com esse e-mail (@' + donoDoEmail + ').', 'error'); return; }

    const anterior = (State.admins || {})[login];
    const souMaster = App._ehMaster(State.adminUser);
    // Editar um administrador (ou o próprio ADM) é privilégio do dono do
    // sistema. Sem esta trava, um usuário comum reescrevia o admin — inclusive
    // a senha dele — e assumia o sistema.
    if (editando && !souMaster && (App._ehMaster(login) || App._ehAdmin(login))) {
      toast('Só o usuário ' + App.MASTER_LOGIN + ' pode editar um administrador.', 'error');
      return;
    }
    // Campo desabilitado só trava a tela; a gravação repete a regra, senão
    // bastava reabilitar a caixa pelo inspetor para se promover.
    const alvoEhMaster = App._ehMaster(login);
    const on = id => !!document.getElementById(id)?.checked;
    // O ADM é administrador e tem todos os módulos, sempre — só a Tela de
    // Unidade é escolha dele.
    const onPerm = id => alvoEhMaster ? true : on(id);
    const dados = {
      nome, pass,
      tel:   document.getElementById('usr-tel').value.trim(),
      email,
      cargo: document.getElementById('usr-cargo')?.value || '',
      // Cadastrado aqui pelo administrador já nasce liberado; editando, o
      // status que a pessoa tinha (inclusive pendente/negado) é preservado.
      status: (anterior && anterior.status) || 'ativo',
      // O que esse usuário enxerga. admin=true libera tudo e faz as demais
      // caixas serem ignoradas na leitura (App._podeVer).
      perms: {
        // A caixa vem desabilitada pra quem não é o dono do sistema; aqui o
        // valor anterior é preservado, pra um POST manipulado não promover.
        admin:       alvoEhMaster ? true
                     : souMaster  ? on('usr-perm-admin')
                                  : !!(anterior && anterior.perms && anterior.perms.admin),
        // Master não é caixinha de formulário: só se ganha pelo banco, e
        // quem já tem nunca perde por uma edição de cadastro.
        master:      !!(anterior && anterior.perms && anterior.perms.master),
        financeiro:  onPerm('usr-perm-financeiro'),
        inventario:  onPerm('usr-perm-inventario'),
        relatorios:  onPerm('usr-perm-relatorios'),
        gerador:     onPerm('usr-perm-gerador'),
        telaUnidade: on('usr-perm-tela-unidade')
      },
      criadoEm: (anterior && anterior.criadoEm) || new Date().toISOString()
    };
    DB.set('admins/' + login, dados).then(() => {
      toast(editando ? '✓ Usuário atualizado.' : '✓ Usuário cadastrado.');
      App._logActivity?.('Configurações', editando ? 'Usuário editado' : 'Usuário cadastrado', nome + ' (' + login + ')');
      document.getElementById('usr-modal').classList.add('hidden');
      App.renderAdminsCards?.();
    }).catch(() => toast('Erro ao salvar.', 'error'));
  },

  excluirUsuario() {
    const login = document.getElementById('usr-edit-login').value; if (!login) return;
    if (login === State.adminUser) { toast('Não é possível remover o usuário atual.', 'error'); return; }
    // O dono do sistema não pode ser apagado por ninguém.
    if (App._ehMaster(login)) { toast('O usuário ' + App.MASTER_LOGIN + ' não pode ser removido.', 'error'); return; }
    // Administrador só é removido pelo dono do sistema — um admin comum não
    // apaga outro admin (era o furo: qualquer usuário apagava qualquer um).
    if (App._ehAdmin(login) && !App._ehMaster(State.adminUser)) {
      toast('Só o usuário ' + App.MASTER_LOGIN + ' pode remover um administrador.', 'error');
      return;
    }
    if (!confirm('Excluir o usuário "' + login + '"?')) return;
    DB.remove('admins/' + login).then(() => {
      toast('Usuário removido.');
      App._logActivity?.('Configurações', 'Usuário removido', login);
      document.getElementById('usr-modal').classList.add('hidden');
      App.renderAdminsCards?.();
    });
  },

  /* ── Página de perfil ── */
  _perfilLogin: null,
  _perfilAba: 'sobre',

  abrirPerfil(login) {
    if (!login) return;
    App._perfilLogin = login;
    App._perfilAba = 'sobre';
    document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(x => x.classList.remove('active'));
    document.getElementById('tab-perfil').classList.add('active');
    document.querySelectorAll('.perfil-nav-item').forEach(b => b.classList.toggle('active', b.dataset.aba === 'sobre'));
    App.perfilRender();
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

  // Junta tudo que o usuário produziu na base
  perfilRender() {
    const login = App._perfilLogin; if (!login) return;
    const rec = (State.admins || {})[login];
    const dados = (rec && typeof rec === 'object') ? rec : {};
    const nome = dados.nome || login;
    const fmtD = v => v ? new Date(v).toLocaleDateString('pt-BR') : '—';

    document.getElementById('perfil-titulo').textContent = nome;
    document.getElementById('perfil-avatar').textContent = (nome[0] || '?').toUpperCase();
    document.getElementById('perfil-nome').textContent = nome;
    document.getElementById('perfil-user').textContent = '@' + login;
    document.getElementById('perfil-stats').innerHTML =
      '<div><span>Membro desde:</span> <b>' + fmtD(dados.criadoEm) + '</b></div>' +
      '<div><span>Cargo:</span> <b>' + (dados.cargo || '—') + '</b></div>' +
      '<div><span>Perfil:</span> <b>' + App._perfilRotulo(login) + '</b></div>';

    const box = document.getElementById('perfil-conteudo');
    if (App._perfilAba === 'sobre') box.innerHTML = App._perfilHtmlSobre(login, dados);
    if (App._perfilAba === 'ativ')  box.innerHTML = App._perfilHtmlAtiv(login);
  },

  // Rótulo do tipo de acesso, lido das permissões do cadastro
  _perfilRotulo(login) {
    if (App._ehMaster(login)) return 'Master';
    return App._ehAdmin(login) ? 'Administrador' : 'Usuário';
  },

  _perfilHtmlSobre(login, dados) {
    const linha = (rot, val) => val
      ? '<div class="perfil-linha"><span>' + rot + '</span><b>' + val + '</b></div>' : '';
    return '<h2 class="perfil-h2">Sobre</h2>' +
      (dados.sobre
        ? '<p class="perfil-txt">' + dados.sobre + '</p>'
        : '<p class="perfil-txt vazio">Este usuário ainda não preencheu o perfil.</p>') +
      '<div class="perfil-dados">' +
        linha('Usuário', '@' + login) +
        linha('E-mail', dados.email) +
        linha('Telefone', dados.tel) +
        linha('Cargo', dados.cargo) +
        linha('Permissão', App._perfilRotulo(login)) +
      '</div>' +
      (State.adminUser
        ? '<button class="btn-secondary" style="margin-top:16px" onclick="App.abrirNovoUsuario(\'' + login + '\')">Editar dados</button>' : '');
  },

  _perfilHtmlAtiv(login) {
    const logs = Object.values(State.activityLog || {})
      .filter(l => l.ator === login || l.user === login)
      .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
      .slice(0, 60)
      .map(l =>
        '<div class="perfil-ativ">' +
          '<span class="perfil-ativ-ico acao">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>' +
          '</span>' +
          '<span class="perfil-ativ-txt">' +
            '<strong>' + (l.acao || '—') + '</strong>' +
            '<small>' + (l.modulo || '') + (l.detalhe ? ' · ' + l.detalhe : '') + '</small>' +
            '<small class="perfil-ativ-data">' + (l.ts ? new Date(l.ts).toLocaleString('pt-BR') : '') + '</small>' +
          '</span>' +
        '</div>').join('');

    return '<h2 class="perfil-h2">Atividade</h2>' +
      '<div class="perfil-ativ-box">' +
        (logs || '<p class="perfil-txt vazio">Nenhuma ação registrada.</p>') +
      '</div>';
  },

};

window.App = App;
// Expostos para os iframes filhos (inventario/gerador) lerem quem está logado:
// `const` não cria propriedade em window, então a ponte precisa ser explícita.
window.State = State;
window.DB = DB;


window.App = App;
// Os módulos em iframe leem daqui quem está logado
window.State = State;
window.DB = DB;

/* Mensagens vindas dos módulos em iframe */
window.addEventListener('message', function(ev) {
  if (ev.data === 'fecharFinanceiro' || ev.data === 'fecharInventario' || ev.data === 'fecharGeradorPDF') {
    App.voltarAoMenu();
  }
  // Sair pelo menu de um módulo encerra a sessão aqui também
  if (ev.data === 'sairDoSistema') App.adminLogout();
});

document.addEventListener('DOMContentLoaded', () => {
  App.init();
  const boot = () => App.initListeners();
  if (window._firebaseReady) boot();
  else document.addEventListener('firebaseReady', boot);
});
