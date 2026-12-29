/* ══════════════════════════════════════════════════════════
   Inventário TI — permissões por aba
   As permissões vêm do painel geral (js/login.js: GT.MODULOS e GT.pode), que
   o administrador configura em Configurações › Permissões (por nível) e em
   Usuários › Acessos (por pessoa). A mudança vale na hora: o painel avisa e
   invAplicarPermissoes() roda de novo.
   - Aba sem "ver": some do menu e não abre nem chamada direto (as funções das
     abas são envolvidas aqui). Quem tentar cai na primeira aba liberada.
   - Aba sem "editar": abre, mas o módulo não grava nada a partir dela
     (invPodeGravar, chamado pelo inventario.html antes de cada gravação).
     O log (itLogs) continua gravando.
   O banco (database.rules.json) confere de novo: ler pede o módulo; gravar
   pede o "editar" de alguma aba; senhas e Acessos têm permissão própria.
   Carregado DEPOIS do inv_grupos.js, que também troca o showAccessesView.
   ══════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  // Aba → permissão, função que abre e botão do menu (inventario.html)
  var ABAS = [
    { k: 'inv_dashboard', fn: 'showUnitsView',        btn: 'btn-nav-units' },
    { k: 'inv_acessos',   fn: 'showAccessesView',     btn: 'btn-nav-accesses' },
    { k: 'inv_equip',     fn: 'showEquipamentosView', btn: 'btn-nav-equip' },
    { k: 'inv_estoque',   fn: 'showEstoqueView',      btn: 'btn-nav-estoque' },
    { k: 'inv_config',    fn: 'openSettings',         btn: 'btn-nav-settings' }
  ];
  var atual = 'inv_dashboard';   // aba aberta agora (decide se pode gravar)

  // GT do painel (o Inventário só roda dentro dele)
  function gt() {
    try { var g = window.parent !== window && window.parent.GT; return g && g.sessao && typeof g.pode === 'function' ? g : null; }
    catch (e) { return null; }
  }
  function pode(k, tipo) {
    var g = gt(); if (!g) return true;   // sem painel não há sessão: as regras do banco decidem
    return g.pode(k + '_' + tipo);
  }
  function primeira() { for (var i = 0; i < ABAS.length; i++) if (pode(ABAS[i].k, 'ver')) return ABAS[i]; return null; }
  function marcarMenu(a) {
    var b = document.getElementById(a.btn);
    if (b && typeof window.deativarNavs === 'function') { try { window.deativarNavs(b); } catch (e) {} }
  }

  // Envolve as funções das abas: sem "ver", vai para a primeira aba liberada
  ABAS.forEach(function (a) {
    var original = window[a.fn];
    if (typeof original !== 'function') return;
    window[a.fn] = function () {
      if (!pode(a.k, 'ver')) {
        var outra = primeira();
        if (outra && outra !== a) { marcarMenu(outra); return window[outra.fn](); }
        semAbas(); return;
      }
      atual = a.k;
      var r = original.apply(this, arguments);
      // Dentro do painel o endereço acompanha a tela (inventario.html: invAvisarCasca)
      if (typeof window.invAvisarCasca === 'function') window.invAvisarCasca();
      return r;
    };
  });
  // As rotas (inventario.html) perguntam se a aba pode ser vista
  window.invPodeVerAba = function (k) { return pode(k, 'ver'); };

  // Nenhuma aba liberada (módulo aberto, mas todas desligadas)
  function semAbas() {
    var app = document.getElementById('app');
    if (app) app.innerHTML = '<p style="padding:32px;color:#5b6884">Nenhuma aba do Inventário está liberada para você. Fale com o administrador do sistema.</p>';
  }

  // Esconde do menu o que não pode ver; se a aba aberta sumiu, troca de aba
  window.invAplicarPermissoes = function () {
    ABAS.forEach(function (a) {
      var b = document.getElementById(a.btn);
      if (b) b.classList.toggle('hidden', !pode(a.k, 'ver'));
    });
    if (!pode(atual, 'ver')) window.invAbrirAbaInicial();
    // Senhas dos guichês: liga ou desliga a leitura de itSenhas (js/inv_senhas.js)
    if (typeof window.invSenhasAplicar === 'function') window.invSenhasAplicar();
  };
  window.invAbrirAbaInicial = function () {
    var a = primeira();
    if (!a) { semAbas(); return; }
    marcarMenu(a);
    window[a.fn]();
  };

  /* Pode gravar? Recebe a referência do Firebase da gravação. O log do
     Inventário (itLogs) sempre grava: ele registra o que a pessoa fez. */
  var avisouEm = 0;
  window.invPodeGravar = function (ref) {
    var caminho = '';
    try { caminho = decodeURIComponent(new URL(ref.toString()).pathname).replace(/^\/+/, ''); } catch (e) {}
    if (/^itLogs(\/|$)/.test(caminho)) return true;
    if (pode(atual, 'editar')) return true;
    if (Date.now() - avisouEm > 4000) {
      avisouEm = Date.now();
      setTimeout(function () { alert('Você pode ver esta aba, mas não editar. Fale com o administrador do sistema se precisar mudar algo aqui.'); }, 0);
    }
    return false;
  };

  // Na abertura do módulo: aplica (o firebaseReady chega depois do boot do inv_script)
  document.addEventListener('firebaseReady', function () { setTimeout(window.invAplicarPermissoes, 0); });
})();
