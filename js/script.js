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

  /* ══ ROTAS — cada tela com o próprio endereço (a parte depois do #) ══
       #areas · #dashboard · #configuracoes/{usuarios|permissoes|unidades}
       #perfil[/{sobre|atividade}/{id}] (sem id: o próprio perfil)
       #financeiro[/{calendario|solicitacoes|estoque|configuracoes}]
       #inventario[/{acessos|equipamentos|estoque}] · #inventario/unidade/{id}
       #inventario/configuracoes/{modelos/{tipo}|equipamentos|acessos|convenios|dados/{backup|logs}}
     Uma função só, App.rota, lê o endereço e desenha a tela: roda ao entrar
     (App._entrarNoSistema) e a cada troca de endereço (hashchange). O menu e
     o código só trocam o endereço (App.ir): clique, Voltar, Avançar, F5 e
     link colado seguem o mesmo caminho. Endereço vazio, desconhecido ou sem
     permissão vira outro com replace (sem passo no histórico).
     Sem login quem aparece é o login (login.js), seja qual for o endereço.
     A proteção dos dados é das regras do banco; a rota só decide o que
     mostrar. No endereço só vão ids que não revelam nada (o código interno
     da pessoa, o id da unidade) — nunca nome, e-mail ou senha.
     Financeiro e Inventário (iframes) não têm endereço próprio: o clique
     neles troca o endereço daqui, e cada um expõe window.GTRota
     ({norm, abrir, atual, nome, foco}) para a casca abrir a aba certa. */
  _ROTA_TAB: { dashboard: 'tab-home-dashboard', configuracoes: 'tab-home-config', financeiro: 'tab-financeiro', inventario: 'tab-inventario', perfil: 'tab-perfil' },
  TITULO: 'Gestão TI - LAMIC',   // título da aba do navegador: o mesmo em todas as telas
  // Nome de cada parte do endereço: vai no "Abrindo …" da tela de carregamento
  _ROTA_NOME: {
    areas: 'Escolha de área', dashboard: 'Dashboard', configuracoes: 'Configurações', usuarios: 'Usuários',
    permissoes: 'Permissões', unidades: 'Unidades', gerais: 'Gerais', padrao: 'Configurações padrão', setores: 'Setores',
    grupos: 'Grupos', gerenciar: 'Gerenciar', perfil: 'Perfil', sobre: 'Sobre', atividade: 'Atividade',
    financeiro: 'Financeiro', calendario: 'Calendário', solicitacoes: 'Solicitações', estoque: 'Estoque',
    inventario: 'Inventário TI', unidade: 'Unidade', acessos: 'Acessos', equipamentos: 'Equipamentos',
    modelos: 'Modelos', convenios: 'Convênios', dados: 'Dados', backup: 'Backup', logs: 'Logs',
    impressoras: 'Impressoras', etiquetadoras: 'Etiquetadoras', termicas: 'Térmicas', webcams: 'Webcams',
    leitores: 'Leitores', 'leitores-cartao': 'Leitores de Cartão', tvs: 'TVs', celulares: 'Celulares'
  },
  _rotaDesenhada: '',   // endereço da tela que está desenhada agora
  _modPronto: {},       // módulo (iframe) já montado e pronto para abrir uma aba
  _desenhando: false,   // a casca está abrindo uma aba no módulo (ele não precisa avisar)

  // Partes do endereço atual, já decodificadas; null se o endereço estiver quebrado
  _partes() {
    try { return location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent); }
    catch (e) { return null; }
  },
  _texto(partes) { return (partes || []).map(x => encodeURIComponent(x)).join('/'); },
  // Corrige o endereço sem criar página nova no histórico (mantém a marca de App._contarHistorico)
  _trocarEndereco(partes) {
    history.replaceState(history.state, '', location.pathname + location.search + '#' + App._texto(partes));
  },

  /* Quantas páginas do sistema há antes desta no histórico (App._gtN), para o
     ESC saber se tem "página anterior". Cada página do histórico leva a marca
     {gtD, gtN}: gtD é desta carga da página (F5 começa de novo do zero; as
     páginas de antes do F5 ficam como primeira tela, e o ESC não recarrega
     nada); gtN é a posição. Página nova (clique no menu, App.ir) = anterior + 1;
     Voltar/Avançar do navegador = a marca que a página já tem. */
  _docId: Math.random().toString(36).slice(2),
  _gtN: null,
  _contarHistorico() {
    const st = history.state && typeof history.state === 'object' ? history.state : {};
    if (st.gtD === App._docId && typeof st.gtN === 'number') { App._gtN = st.gtN; return; }
    App._gtN = (st.gtD == null && App._gtN != null) ? App._gtN + 1 : 0;
    try { history.replaceState(Object.assign({}, st, { gtD: App._docId, gtN: App._gtN }), ''); } catch (e) {}
  },

  /* ESC sem pop-up (casca, Financeiro e Inventário): volta para a página
     anterior do sistema. Sem página anterior (entrou direto por um endereço
     ou deu F5), sobe um nível: aba do módulo › início do módulo › tela
     inicial. Na tela inicial não faz nada: o ESC nunca sai do site. */
  escVoltar() {
    if (!GT.sessao) return;
    if (App._gtN > 0) { history.back(); return; }
    const atual = App._normalizar(App._partes()), txt = App._texto(atual);
    const inicial = App._normalizar(App._rotaInicial());
    let alvo = (atual[0] === 'financeiro' || atual[0] === 'inventario') && atual.length > 1 ? App._normalizar([atual[0]]) : inicial;
    if (App._texto(alvo) === txt) alvo = inicial;
    if (App._texto(alvo) === txt) return;   // já na tela inicial
    App._trocarEndereco(alvo);
    App.rota({ tela: true });
  },

  // Tela inicial: quem tem as duas áreas escolhe; quem tem só o Sistema vai ao Dashboard
  _rotaInicial() { const a = App._areas(); return a.sistema && !a.ambas ? ['dashboard'] : ['areas']; },

  // Endereço certo para o que foi pedido: corrige o desconhecido e o sem permissão
  _normalizar(p) {
    const a = App._areas();
    const min = s => String(s == null ? '' : s).toLowerCase();
    const tela = p && min(p[0]);
    if (tela === 'areas') return (a.ambas || !a.sistema) ? ['areas'] : ['dashboard'];
    if (!p || !a.sistema || !App._ROTA_TAB[tela]) return App._rotaInicial();
    if (tela === 'dashboard') return ['dashboard'];
    if (tela === 'configuracoes') {
      if (!App._cfgAbas().length) return ['dashboard'];
      return ['configuracoes', ...App._cfgEscolher(min(p[1]), min(p[2])).split('/')];
    }
    if (tela === 'perfil') {
      // Sem id, ou o perfil de outra pessoa sem poder ver usuários: o próprio perfil
      const eu = GT.sessao.uid, aba = min(p[1]) === 'atividade' ? 'atividade' : 'sobre';
      const alvo = p[2] ? String(p[2]) : eu;
      if (alvo === eu || !GT.pode('usuarios_ver')) return ['perfil', aba, eu];
      // Lista de usuários já chegou e a pessoa não existe: volta para a lista
      if (State._adminsChegaram && !(State.admins || {})[alvo]) return ['configuracoes', 'usuarios', 'grupos'];
      return ['perfil', aba, alvo];
    }
    // Financeiro e Inventário: o menu da casca decide se abre; o módulo, qual aba
    if (!App._podeVer(tela)) return ['dashboard'];
    const resto = p.slice(1).map((x, i) => (tela === 'inventario' && i === 1 && min(p[1]) === 'unidade') ? String(x) : min(x));
    const m = App._modulo(tela);
    let sub = resto;
    if (m) { try { sub = m.norm(resto) || []; } catch (e) { console.error('[rota] ' + tela, e); sub = []; } }
    return [tela, ...sub];
  },

  // Rotas do módulo já pronto (window.GTRota do iframe); null enquanto carrega
  _modulo(tela) {
    if (!App._modPronto[tela]) return null;
    try {
      const w = document.getElementById(tela === 'financeiro' ? 'if-financeiro' : 'if-inventario')?.contentWindow;
      return (w && w.GTRota) || null;
    } catch (e) { return null; }
  },
  _botaoDaTela(tela) { return document.querySelector(`.nav-item[data-tab="${App._ROTA_TAB[tela]}"]`); },

  /* Navegar: troca o endereço e deixa App.rota desenhar. A mesma tela de
     novo (clique no item já aberto) redesenha sem tela de carregamento. */
  ir(rota) {
    if (!GT.sessao) return;
    const p = Array.isArray(rota) ? rota : String(rota).split('/');
    const txt = App._texto(App._normalizar(p));
    if (txt === App._texto(App._partes())) { App.rota({ forcar: true }); return; }
    location.hash = txt;
  },

  /* A função de rotas. `tela`: veio de uma troca de endereço (mostra a
     tela leve); `forcar`: redesenha mesmo se a tela já é essa. */
  rota(opc = {}) {
    if (!GT.sessao) return;
    App._contarHistorico();
    const certa = App._normalizar(App._partes());
    const txt = App._texto(certa);
    if (txt !== App._texto(App._partes())) App._trocarEndereco(certa);
    const antes = App._rotaDesenhada;
    if (txt === antes && !opc.forcar) return;
    App._rotaDesenhada = txt;
    const desenhar = () => App._desenhar(certa);
    const antesP = antes ? antes.split('/').map(x => { try { return decodeURIComponent(x); } catch (e) { return x; } }) : [];
    // Tela leve (js/carregando.js) na troca dentro do painel. Não na entrada,
    // na escolha de área nem na 1ª abertura de um módulo (essa é a cheia).
    const leve = opc.tela && antes && certa[0] !== 'areas' && antesP[0] !== 'areas'
      && !App._primeiraVezModulo(App._botaoDaTela(certa[0])) && window.telaCarregandoAba;
    // Outra troca já no ar (cliques rápidos): desenha direto, a última vence
    if (leve && telaCarregandoAba(App._rotulo(certa, antesP), desenhar)) return;
    desenhar();
  },

  // Texto da tela leve: o primeiro pedaço do endereço que mudou dá o nome
  _rotulo(p, antes) {
    let i = 0; while (i < p.length && antes[i] === p[i]) i++;
    if (p[0] === 'configuracoes' && i === 1 && p[2]) i = 2;   // trocou de aba: o nome é o da sub-aba que abre
    if (i >= p.length) return rotuloAbrindo('Dashboard');   // voltou para o início do módulo
    if (p[0] === 'inventario' && p[1] === 'unidade' && i >= 1) {
      let nome = ''; try { nome = App._modulo('inventario')?.nome(p.slice(1)) || ''; } catch (e) {}
      return nome ? 'Abrindo ' + nome + '...' : rotuloAbrindo('Unidade');
    }
    return rotuloAbrindo(App._ROTA_NOME[p[i]] || App._ROTA_NOME[p[0]] || '');
  },

  _desenhar(p) {
    const tela = p[0];
    App._fecharJanelas();
    if (tela === 'areas') { App._desenharAreas(); App._depoisDaRota(p, true); return; }
    // Área do Sistema
    if (!document.getElementById('screen-admin')?.classList.contains('active')) {
      App.goTo('screen-admin');
      App._ligarListenersSistema();
      App.aplicarPermissoes();
    }
    if (tela === 'perfil') { App._desenharPerfil(p[2], p[1] === 'atividade' ? 'ativ' : 'sobre'); App._depoisDaRota(p, true); return; }
    if (tela === 'configuracoes') { App._cfgSecAtual = p[1] + '/' + p[2]; App._cfgUltima[p[1]] = App._cfgSecAtual; }
    const btn = App._botaoDaTela(tela);
    if (!btn) return;
    if (tela === 'financeiro' || tela === 'inventario') {
      // 1ª vez: tela cheia enquanto o módulo monta; ele avisa (App._moduloPronto) e aí abre a aba
      if (App._primeiraVezModulo(btn)) { App.abrirSecao(btn); App._depoisDaRota(p, false); return; }
      App._secaoDireto(btn, { rota: true });
      App._abrirNoModulo(tela, p.slice(1));
      return;
    }
    App._secaoDireto(btn, { rota: true });
    App._depoisDaRota(p, true);
  },

  /* Escolha de área. Vai direto para a de Solicitações quem só tem ela e,
     com "Automático: tela de Solicitações para o perfil Colaborador" ligado
     (Configurações › Gerais › Configurações padrão), quem tem o perfil
     Colaborador mesmo com as duas. "Trocar de área" lá dentro volta para cá. */
  _desenharAreas() {
    const a = App._areas();
    App._telaAreas();
    const colab = GT.sessao && GT.sessao.perfil === 'unidade' && GT.colaboradorDireto && GT.colaboradorDireto();
    if (a.solicitacoes && a.temUnidade && !App._voltouDaArea && (!a.sistema || colab)) App.abrirAreaCliente({ substituir: true });
  },

  // Janelas por cima (pop-ups) não têm endereço: trocar de tela fecha
  _fecharJanelas() {
    App.closeUserMenu?.();
    GT.fecharJanelas?.();   // janelas de Configurações (js/usuarios.js)
    document.querySelectorAll('.sx-modal:not([hidden])').forEach(m => { m.hidden = true; });
    document.querySelectorAll('.modal-overlay:not(.hidden)').forEach(m => m.classList.add('hidden'));
  },

  _abrirNoModulo(tela, sub) {
    const m = App._modulo(tela);
    if (!m) return;   // ainda montando: App._moduloPronto abre
    App._desenhando = true;
    try { m.abrir(sub); } catch (e) { console.error('[rota] ' + tela, e); }
    finally { App._desenhando = false; }
    App._acertarModulo(tela, true);
  },
  // O endereço segue o que o módulo mostra (aba sem permissão, unidade que não existe…)
  _acertarModulo(tela, foco) {
    const m = App._modulo(tela); if (!m) return;
    const p = App._partes(); if (!p || p[0] !== tela) return;
    let real = p;
    try { real = [tela, ...(m.atual() || [])]; } catch (e) {}
    if (App._texto(real) !== App._texto(p)) App._trocarEndereco(real);
    App._rotaDesenhada = App._texto(real);
    App._depoisDaRota(real, foco);
  },
  // Chamado pelo módulo quando termina de montar (1ª abertura)
  _moduloPronto(tela) {
    App._modPronto[tela] = true;
    const p = App._partes();
    if (!p || p[0] !== tela || !document.getElementById(App._ROTA_TAB[tela])?.classList.contains('active')) return;
    const certa = App._normalizar(p);
    if (App._texto(certa) !== App._texto(p)) App._trocarEndereco(certa);
    App._rotaDesenhada = App._texto(certa);
    App._abrirNoModulo(tela, certa.slice(1));
  },
  // Chamado pelo módulo quando ele mesmo troca de aba (permissão mudou, unidade apagada…)
  _moduloMudou(tela) {
    if (App._desenhando) return;
    App._acertarModulo(tela, false);
  },

  /* Depois de cada troca: item atual marcado no menu (aria-current), título
     da aba do navegador (fixo, "Gestão TI - LAMIC", em todas as telas: pedido
     de 29/12) e, com `foco`, página no topo e foco no título da tela nova. */
  _depoisDaRota(p, foco) {
    const tela = p[0];
    document.querySelectorAll('#main-sidebar .nav-item').forEach(b => b.removeAttribute('aria-current'));
    const btn = App._ROTA_TAB[tela] && tela !== 'perfil' ? App._botaoDaTela(tela) : null;
    if (btn) btn.setAttribute('aria-current', 'page');
    const sbEu = document.getElementById('sb-eu');
    if (sbEu) { if (tela === 'perfil' && GT.sessao && p[2] === GT.sessao.uid) sbEu.setAttribute('aria-current', 'page'); else sbEu.removeAttribute('aria-current'); }
    document.title = App.TITULO;
    const m = (tela === 'financeiro' || tela === 'inventario') ? App._modulo(tela) : null;
    if (m) { try { m.marcar && m.marcar(); } catch (e) {} }
    if (!foco) return;
    if (m) { try { m.foco(); } catch (e) {} return; }
    window.scrollTo(0, 0);
    document.querySelectorAll('.admin-main, .tab-panel.active').forEach(el => { el.scrollTop = 0; });
    const titulo = tela === 'areas' ? document.querySelector('#screen-unidade .unit-login-tagline')
      : document.querySelector('.tab-panel.active .tab-header h2');
    App._focarTitulo(titulo);
  },
  // Foco no título (sem rolar e sem contorno: o título não é um botão)
  _focarTitulo(el) {
    if (!el) return;
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.style.outline = 'none';
    try { el.focus({ preventScroll: true }); } catch (e) {}
  },

  /* ══ MENU PRINCIPAL ══
     Cada item abre um painel. Os módulos vivem em iframe e só
     carregam de verdade quando abertos pela primeira vez. */

  /* Clique no menu (index.html): troca o endereço; App.rota desenha com a
     tela leve (js/carregando.js). A 1ª abertura do Financeiro ou do
     Inventário segue com a tela cheia de abrirSecao. */
  clicarSecao(btn) {
    const tela = Object.keys(App._ROTA_TAB).find(k => App._ROTA_TAB[k] === btn?.dataset?.tab);
    if (tela) App.ir(tela);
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

  // `opc.rota`: quem chama é App.rota, que depois abre a aba certa no módulo
  _secaoDireto(btn, opc = {}) {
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
    } else if (!opc.rota) {
      // Já tinha carregado antes: a sidebar só troca visibilidade, o iframe
      // continua vivo com o que a pessoa deixou aberto lá dentro. Força o
      // módulo a reabrir sempre no Dashboard dele, mesmo saindo há pouco.
      // (Pela rota, quem escolhe a aba é o endereço: #financeiro abre o Dashboard.)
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

  // Volta ao Dashboard da casca (dos módulos, do Perfil e no ESC): pela rota, com a tela leve
  voltarAoMenu() { App.ir('dashboard'); },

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
        atorUid: (GT.sessao && GT.sessao.uid) || null,   // quem fez, mesmo se mudar de nome (Perfil › Atividade)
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
    document.getElementById('sb-mais')?.setAttribute('aria-expanded', String(!escondido));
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
    document.getElementById('sb-mais')?.setAttribute('aria-expanded', 'false');
  },
  // A bolinha da conta (menu lateral) abre o próprio perfil, como no sistema de Termos
  abrirMeuPerfil() {
    if (!GT.sessao) return;
    App.closeUserMenu();
    App.ir(['perfil', 'sobre', GT.sessao.uid]);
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

  // Depois do login (ou ao perder a Área do Sistema): a rota decide a tela.
  // Endereço vazio vai para a inicial (App._rotaInicial): quem tem as duas
  // áreas escolhe; quem tem só o Sistema vai ao Dashboard; quem tem só a de
  // Solicitações vai direto para ela. Link colado (ou F5) abre a tela dele.
  _entrarNoSistema() {
    App._pintarTrocarArea();
    App._rotaDesenhada = '';
    App.rota();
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

  // Card "Área do Sistema" da escolha de área: vai ao Dashboard pela rota
  abrirAreaSistema() {
    if (!GT.pode('area_sistema')) { App._telaAreas(); return; }
    App.ir('dashboard');
  },

  // Menu da conta: "Trocar de área" para quem tem as duas
  _pintarTrocarArea() { const b = document.getElementById('sb-trocar-area'); if (b) b.hidden = !App._areas().ambas; },
  trocarArea() { document.getElementById('sb-user-menu')?.classList.add('hidden'); App._voltouDaArea = true; App.ir('areas'); },

  // Tela de unidade: mostra no cartão a unidade da pessoa (vem do cadastro)
  _pintarUnidade() {
    const el = document.getElementById('uni-minha-unidade'); if (!el) return;
    const id = GT.sessao && GT.sessao.unidade;
    el.textContent = id ? ((State.units || {})[id] || 'Unidade') : 'Sem unidade definida — fale com o administrador';
  },

  /* Área de Solicitações (antiga Área do Cliente): a unidade vem do cadastro
     do usuário (Configurações › Usuários), não é escolhida aqui. */
  // `opc.substituir`: entrada direta (sem escolha) — a página nova toma o lugar
  // desta no histórico, senão o Voltar traria de volta para cá e ela abriria de novo
  abrirAreaCliente(opc = {}) {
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
      if (opc.substituir) location.replace('financeiro.html?modo=unidade');
      else window.location.href = 'financeiro.html?modo=unidade';
    }, true);
  },

  // Sair encerra a sessão no Firebase Auth (vale para os módulos também) e recarrega
  adminLogout() {
    // Limpa o endereço (#tela): Voltar depois de sair cai no login, sem dado nenhum
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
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
    const eu = document.getElementById('sb-eu');
    if (eu) eu.setAttribute('aria-label', 'Meu perfil: ' + nome + (s && GT.PERFIL_TXT[s.perfil] ? ', ' + GT.PERFIL_TXT[s.perfil] : ''));
  },
  // O próprio cadastro mudou (login.js ouve usuarios/{uid}): nome novo no menu, nos
  // próximos registros de atividade e no Perfil aberto
  _euMudou(p) {
    const s = GT.sessao; if (!s || !p) return;
    const nome = s.nome || s.email;
    if (State.adminUser && nome && State.adminUser !== nome) { State.adminUser = nome; LS.save('adminUser', nome); }
    App._pintarConta(s);
    GT.perfil?.repintar();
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
      // Configurações mostra a unidade de cada pessoa: redesenha o que está à vista
      App._cfgRepintar();
      App._pintarUnidade?.();
    });
    liga('unitSetores', v => {
      State.unitSetores = v || {};
      App._cfgRepintar();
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
    liga('activityLog', v => { State.activityLog = v || {}; GT.perfil?.logsMudaram(); });
    // Lista de usuários (usuarios/{uid}) para o perfil
    if (GT.pode('usuarios_ver')) liga('usuarios', v => {
      State.admins = {};
      Object.entries(v || {}).forEach(([uid, u]) => { State.admins[uid] = Object.assign({ uid }, u); });
      State._adminsChegaram = true;
      App._cfgRepintar();   // Configurações (Grupos, Gerenciar, equipes) acompanha na hora
      // Perfil aberto por link (ou F5) antes da lista chegar: desenha com os
      // dados; se a pessoa não existe, a rota volta para a lista de usuários
      if (document.getElementById('tab-perfil')?.classList.contains('active')) { GT.perfil?.repintar(); App.rota(); }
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

    // Troca de endereço (clique no menu, Voltar, Avançar, link): a rota desenha
    window.addEventListener('hashchange', () => App.rota({ tela: true }));

    // Clique fora fecha o menu da conta
    document.addEventListener('click', e => {
      if (!e.target.closest('.sidebar-account')) App.closeUserMenu();
    });

    // ESC em ordem, um por toque: menu da conta › lista aberta › pop-up (o aberto por último,
    // js/usuarios.js) › edição do Perfil › o que está aberto no módulo (Financeiro/Inventário)
    // › página anterior (App.escVoltar). Mudou algum campo? js/esc.js pergunta antes de fechar.
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;

      // Menu de conta na sidebar
      const userMenu = document.getElementById('sb-user-menu');
      if (userMenu && !userMenu.classList.contains('hidden')) { App.closeUserMenu(); return; }

      // Popovers com padrão .open (filtros, notificações do guia, etc.)
      const popoverAberto = document.querySelector('.open');
      if (popoverAberto) { document.querySelectorAll('.open').forEach(el => el.classList.remove('open')); return; }

      // Pop-up aberto (ou que acabou de fechar com este ESC, js/usuarios.js): o ESC é só dele
      if (e.defaultPrevented || document.querySelector('.modal-overlay:not(.hidden), .sx-modal:not([hidden])')) return;
      if (!GT.sessao) return;
      const tela = (App._partes() || [])[0];

      // Editando o Perfil: fecha a edição (mudou algo? pergunta Salvar/Cancelar)
      if (tela === 'perfil' && GT.perfil && GT.perfil.editando && GT.perfil.editando()) { e.preventDefault(); GT.perfil.esc(); return; }

      // Financeiro ou Inventário na tela: o ESC é dele (fecha o pop-up dele; sem pop-up, ele chama App.escVoltar)
      if ((tela === 'financeiro' || tela === 'inventario') && App._modPronto[tela]) {
        try {
          const w = document.getElementById(tela === 'financeiro' ? 'if-financeiro' : 'if-inventario')?.contentWindow, d = w && w.document;
          if (d && d.body) {
            e.preventDefault();
            const alvo = d.activeElement && d.activeElement !== d.documentElement ? d.activeElement : d.body;
            alvo.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
            return;
          }
        } catch (err) { console.error('[esc]', err); }
      }

      // Sem nada aberto: página anterior
      e.preventDefault();
      App.escVoltar();
    });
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
    // Configurações aberta: refaz abas e sub-abas (a que sumiu, a rota troca logo abaixo)
    if (document.getElementById('tab-home-config')?.classList.contains('active') && App._cfgAbas().includes(App._cfgSecAtual)) App.renderConfigAbas?.();
    [['if-financeiro', w => w.App?.aplicarPermissoesAbas?.()], ['if-inventario', w => w.invAplicarPermissoes?.()]].forEach(([id, fn]) => {
      try { const w = document.getElementById(id)?.contentWindow; if (w) fn(w); } catch (e) { console.error('[permissões] ' + id, e); }
    });
    // A tela aberta ficou sem permissão: a rota leva para uma liberada (replace)
    App.rota();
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
    // Estava numa aba que acabou de sumir: volta pro Dashboard. Pela rota
    // (App.rota em _permissoesMudaram) o endereço já vai junto; aqui só
    // quando a tela foi aberta direto, sem rota.
    if (escondeuAtiva && !App._rotaDesenhada) {
      const dash = document.querySelector('.nav-item[data-tab="tab-home-dashboard"]');
      if (dash) App.abrirSecao(dash);
    }
  },

  /* ══ CONFIGURAÇÕES — abas Gerais e Usuários, cada uma com as suas sub-abas
     (desenho do sistema de Termos). Endereço #configuracoes/{aba}/{sub-aba}.
     Gerais: js/cfg_gerais.js · Usuários: js/usuarios.js.
     Quem vê cada sub-aba:
       Configurações padrão e Permissões: só administrador
       Unidades e Setores: editar_cadastros
       Grupos e Gerenciar: usuarios_ver */
  _cfgSecAtual: 'usuarios/grupos',
  _cfgUltima: {},   // última sub-aba aberta de cada aba (o clique na aba volta para ela)
  _cfgAbas() {
    const a = [], adm = App._ehAdmin(), cad = GT.pode('editar_cadastros'), ver = GT.pode('usuarios_ver');
    if (adm) a.push('gerais/padrao');
    if (cad) a.push('gerais/unidades', 'gerais/setores');
    if (ver) a.push('usuarios/grupos', 'usuarios/gerenciar');
    if (adm) a.push('usuarios/permissoes');
    return a;
  },
  // Endereços de antes das sub-abas (#configuracoes/permissoes…) continuam valendo
  _CFG_ANTIGA: { usuarios: 'usuarios/grupos', permissoes: 'usuarios/permissoes', unidades: 'gerais/unidades', setores: 'gerais/setores',
    padrao: 'gerais/padrao', grupos: 'usuarios/grupos', gerenciar: 'usuarios/gerenciar' },
  // Sub-aba certa para o endereço pedido (sem permissão ou desconhecida: a mais próxima liberada)
  _cfgEscolher(aba, sub) {
    const subs = App._cfgAbas(), ok = k => !!k && subs.includes(k);
    if (ok(aba + '/' + sub)) return aba + '/' + sub;
    if (aba === 'gerais' || aba === 'usuarios') {
      if (ok(App._cfgUltima[aba])) return App._cfgUltima[aba];
      const daAba = subs.find(k => k.startsWith(aba + '/')); if (daAba) return daAba;
    } else if (ok(App._CFG_ANTIGA[aba])) return App._CFG_ANTIGA[aba];
    if (ok(App._cfgSecAtual)) return App._cfgSecAtual;
    return ok('usuarios/grupos') ? 'usuarios/grupos' : subs[0];
  },
  _CFG_TXT: {
    gerais: ['Gerais', 'Configurações padrão, unidades e setores do Gestão TI.'],
    usuarios: ['Usuários', 'Quem acessa o sistema e o que cada perfil pode fazer.']
  },
  _CFG_DICA: {
    'gerais/padrao': 'Vale para todo o sistema · só administrador', 'gerais/unidades': 'As unidades e a equipe de cada uma',
    'gerais/setores': 'Os setores de cada unidade', 'usuarios/grupos': 'Os usuários por perfil',
    'usuarios/gerenciar': 'Todos os usuários em lista', 'usuarios/permissoes': 'O que cada perfil pode fazer · só administrador'
  },
  renderConfigAbas() {
    const subs = App._cfgAbas();
    const sem = document.getElementById('cfg-sem-aba'); if (sem) sem.hidden = subs.length > 0;
    if (!subs.length) return;
    if (!subs.includes(App._cfgSecAtual)) App._cfgSecAtual = App._cfgEscolher('', '');
    App.cfgSecao(App._cfgSecAtual);
  },
  cfgSecao(sec) {
    const subs = App._cfgAbas();
    if (!sec || !subs.includes(sec)) return;
    const [aba, sub] = sec.split('/');
    App._cfgSecAtual = sec;
    document.querySelectorAll('#cfg-tabs button[data-aba]').forEach(b => {
      b.hidden = !subs.some(k => k.startsWith(b.dataset.aba + '/'));
      b.setAttribute('aria-selected', String(b.dataset.aba === aba));
    });
    document.querySelectorAll('#cfg-subs button[data-sub]').forEach(b => {
      b.hidden = !subs.includes(b.dataset.sub) || !b.dataset.sub.startsWith(aba + '/');
      if (b.dataset.sub === sec) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('#tab-home-config section[id^="cfg-sec-"]').forEach(x => { x.hidden = x.id !== 'cfg-sec-' + sub; });
    const txt = App._CFG_TXT[aba] || ['', ''];
    const t = document.getElementById('sxT'), tp = document.getElementById('sxTp'), d = document.getElementById('cfgDica');
    if (t) t.textContent = txt[0];
    if (tp) tp.textContent = txt[1];
    if (d) d.textContent = App._CFG_DICA[sec] || '';
    try { (aba === 'gerais' ? GT.cfgGerais : GT.cfgUsuarios)?.desenhar(sec); } catch (e) { console.error('[configurações] ' + sec, e); }
  },
  // Dados mudaram (usuários, unidades, setores): cada parte redesenha só o que está à vista
  _cfgRepintar() {
    try { GT.cfgUsuarios?.repintar(); } catch (e) { console.error('[configurações] usuários', e); }
    try { GT.cfgGerais?.repintar(); } catch (e) { console.error('[configurações] gerais', e); }
  },

  /* ── Página de perfil (desenho em js/perfil.js) ── */
  // Abre o Perfil de outra pessoa (vem da janela do usuário em Configurações): #perfil/sobre/{id}
  abrirPerfil(login) {
    if (!login) return;
    App.ir(['perfil', 'sobre', login]);
  },
  // Desenho do Perfil (App.rota). `aba`: "sobre" ou "ativ"
  _desenharPerfil(login, aba) {
    document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(x => x.classList.remove('active'));
    document.getElementById('tab-perfil').classList.add('active');
    document.querySelector('.admin-layout')?.classList.remove('hide-master-sidebar');
    try { GT.perfil?.desenhar(login, aba); } catch (e) { console.error('[perfil]', e); }
  },
  // Voltar (perfil de outra pessoa): para a lista de usuários
  perfilVoltar() {
    App.ir(GT.pode('usuarios_ver') ? 'configuracoes/usuarios/grupos' : 'dashboard');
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
