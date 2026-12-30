/* ══════════════════════════════════════════════════════════
   ESC em ordem: o mesmo nas três páginas (casca index.html,
   financeiro.html e inventario.html). Injeta o próprio CSS e DOM,
   como o carregando.js, então não depende do estilo de cada página.

   Cada página continua decidindo O QUE o ESC fecha, sempre um por toque
   e do mais novo ao mais velho: menu ou lista aberta › pop-up aberto por
   último › … › sem nada aberto, a página anterior (App.escVoltar, em
   js/script.js). Este arquivo dá três coisas a elas:

   GTEsc.fechar(camada, fechar, botaoSalvar?)
     Fecha a camada (pop-up ou edição) chamando `fechar`. Mas, se a pessoa
     mudou algum campo e a camada tem botão de salvar, pergunta antes:
       · "Salvar" clica no botão de salvar da camada: as mesmas validações
         de sempre (faltando algo, a janela fica aberta mostrando o erro);
       · "Cancelar" fecha sem salvar;
       · ESC de novo (ou o X) fecha só o aviso: o que foi digitado fica.
     Sem `botaoSalvar`, procura na camada um botão visível que comece com
     Salvar, Registrar, Criar, Cadastrar, Atualizar ou Gravar. Sem botão
     de salvar (janela só de ver, filtro, relatório) fecha direto.

   GTEsc.mudou(camada): a pessoa mudou algum campo da camada?
     Cada campo guarda o valor que tinha no primeiro toque ou foco; mudou =
     algum está diferente disso agora (digitar e apagar = não mudou).
     Busca (type=search) e o que estiver dentro de [data-esc-ignora] não contam.

   GTEsc.pilha(seletor): as camadas visíveis que casam com o seletor, da
     aberta primeiro à aberta por último. Para quem não tem pilha própria
     (Financeiro); a casca e o Inventário já têm a delas.

   GTEsc.vigiar({ camada, x, fora }): o X e o clique fora perguntam igual
     ao ESC. camada = seletor do pop-up (o fundo escurecido); x = seletor do
     botão X dentro dele; fora(camada, ondeComecou) = a função que fecha esse
     pop-up no clique fora, ou nada se ali o clique fora não fecha. Só vale o
     clique da pessoa: o .click() do próprio código (o X que o ESC aperta,
     fechar depois de salvar) passa direto. "Cancelar" no aviso fecha pelo
     mesmo caminho de sempre (o X de antes, com o fechar dele).
   ══════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.GTEsc) return;

  var ORIG = '__gteOrig';
  var CAMADA = '.modal-overlay, .modal, .sx-modal';
  var SALVAR = /^(salvar|registrar|criar|cadastrar|atualizar|gravar)\b/i;

  /* ── O valor de antes de cada campo ── */
  function ehCampo(el) {
    if (!el || el.nodeType !== 1 || !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return false;
    if (/^(hidden|button|submit|reset|search|image)$/i.test(el.type || '')) return false;
    return !(el.closest && el.closest('[data-esc-ignora]'));
  }
  function valorDe(el) {
    var t = (el.type || '').toLowerCase();
    if (t === 'checkbox' || t === 'radio') return el.checked ? '1' : '0';
    if (t === 'file') return Array.prototype.map.call(el.files || [], function (f) { return f.name + ':' + f.size; }).join('|');
    if (el.multiple && el.selectedOptions) return Array.prototype.map.call(el.selectedOptions, function (o) { return o.value; }).join('|');
    return el.value;
  }
  function guardar(el) {
    if (!ehCampo(el)) return;
    // Rádio: o grupo todo, porque marcar um desmarca o outro
    if ((el.type || '').toLowerCase() === 'radio' && el.name) {
      var raiz = el.form || document;
      Array.prototype.forEach.call(raiz.querySelectorAll('input[type=radio]'), function (r) {
        if (r.name === el.name && !(ORIG in r)) r[ORIG] = valorDe(r);
      });
      return;
    }
    if (!(ORIG in el)) el[ORIG] = valorDe(el);
  }
  document.addEventListener('focusin', function (e) { guardar(e.target); }, true);
  document.addEventListener('pointerdown', function (e) {
    var t = e.target; if (!t || !t.closest) return;
    guardar(t);
    var l = t.closest('label'); if (l && l.control) guardar(l.control);
  }, true);

  function campos(raiz) { return raiz ? raiz.querySelectorAll('input, select, textarea') : []; }
  function mudou(raiz) {
    return Array.prototype.some.call(campos(raiz), function (el) {
      return (ORIG in el) && ehCampo(el) && valorDe(el) !== el[ORIG];
    });
  }
  // Fechou: a próxima vez que abrir começa do zero
  function esquecer(raiz) { Array.prototype.forEach.call(campos(raiz), function (el) { delete el[ORIG]; }); }

  function visivel(el) { return !!el && el.isConnected && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); }
  function aberta(el) { return !!el && el.isConnected && !el.hidden && !(el.classList && el.classList.contains('hidden')); }
  function textoDe(b) { return String(b.textContent || b.value || '').replace(/\s+/g, ' ').trim().replace(/^[^A-Za-zÀ-ú]+/, ''); }
  function botaoSalvar(raiz) {
    if (!raiz) return null;
    var marcado = raiz.querySelector('[data-esc-salvar]');
    if (marcado && visivel(marcado) && !marcado.disabled) return marcado;
    var bs = Array.prototype.filter.call(raiz.querySelectorAll('button, input[type=submit]'), function (b) {
      return visivel(b) && !b.disabled && SALVAR.test(textoDe(b));
    });
    return bs.length ? bs[bs.length - 1] : null;
  }

  /* ── Pilha: quem abriu por último ── */
  var pilha = [];
  function sincronizar(el) {
    var i = pilha.indexOf(el);
    if (aberta(el)) { if (i < 0) pilha.push(el); }
    else {
      if (i >= 0) pilha.splice(i, 1);
      esquecer(el);
    }
  }
  function olharNos(n) {
    if (!n || n.nodeType !== 1) return;
    if (n.matches(CAMADA)) sincronizar(n);
    Array.prototype.forEach.call(n.querySelectorAll(CAMADA), sincronizar);
  }
  function iniciar() {
    Array.prototype.forEach.call(document.querySelectorAll(CAMADA), function (el) { if (aberta(el)) pilha.push(el); });
    new MutationObserver(function (recs) {
      recs.forEach(function (r) {
        if (r.type === 'attributes') { if (r.target.matches && r.target.matches(CAMADA)) sincronizar(r.target); return; }
        Array.prototype.forEach.call(r.addedNodes, olharNos);
        if (r.removedNodes.length) pilha = pilha.filter(function (el) { return el.isConnected; });
      });
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });
  }
  if (document.body) iniciar(); else document.addEventListener('DOMContentLoaded', iniciar);

  function pilhaDe(seletor) {
    pilha = pilha.filter(function (el) { return el.isConnected; });
    // Visíveis que a pilha não viu abrir (abertas antes de começar) vêm primeiro
    var fora = Array.prototype.filter.call(document.querySelectorAll(seletor), function (el) { return aberta(el) && pilha.indexOf(el) < 0; });
    return fora.concat(pilha.filter(function (el) { return aberta(el) && el.matches(seletor); }));
  }

  /* ── O aviso "Alterações não salvas" ── */
  var ID = 'gte-aviso', aviso = null;
  var X = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  function estilo() {
    if (document.getElementById(ID + '-css')) return;
    var css = document.createElement('style');
    css.id = ID + '-css';
    // Igual às janelas do sistema (faixa azul no topo, como a confirmação .gt-jan.jan-p)
    css.textContent =
      '#' + ID + '{position:fixed;inset:0;z-index:2147482000;display:flex;align-items:center;justify-content:center;padding:20px;' +
        'background:rgba(10,16,28,.6);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);}' +
      '#' + ID + ' .gte-jan{display:flex;flex-direction:column;width:100%;max-width:470px;max-height:calc(100vh - 32px);overflow:hidden;' +
        'border-radius:14px;background:#fff;box-shadow:0 24px 60px rgba(11,26,58,.35);text-align:left;' +
        'font:400 16px/1.45 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#1B2433;}' +
      '#' + ID + ' .gte-cab{display:flex;align-items:center;gap:12px;padding:16px 16px 16px 22px;background:linear-gradient(120deg,#0B2A5B 0%,#1A4FA8 100%);color:#fff;}' +
      '#' + ID + ' .gte-cab h2{flex:1;min-width:0;margin:0;color:#fff;font:700 18px/1.3 Sora,Inter,sans-serif;}' +
      '#' + ID + ' .gte-x{flex:none;display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;border:0;border-radius:10px;' +
        'background:rgba(255,255,255,.12);color:#fff;cursor:pointer;}' +
      '#' + ID + ' .gte-x:hover{background:rgba(255,255,255,.24);}' +
      '#' + ID + ' .gte-x:focus-visible{outline:2px solid #fff;outline-offset:1px;}' +
      '#' + ID + ' .gte-corpo{padding:18px 20px 20px;background:#F5F7FC;}' +
      '#' + ID + ' .gte-txt{margin:0 0 6px;font-size:14.5px;line-height:1.5;color:#1B2433;}' +
      '#' + ID + ' .gte-dica{margin:0 0 14px;font-size:13px;line-height:1.45;color:#5C6B82;}' +
      '#' + ID + ' .gte-acoes{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;}' +
      '#' + ID + ' .gte-b{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:9px 18px;border:0;border-radius:10px;' +
        'background:#0B2A5B;color:#fff;font:600 14px/1.45 Inter,system-ui,sans-serif;cursor:pointer;}' +
      '#' + ID + ' .gte-b:hover{background:#123A78;}' +
      '#' + ID + ' .gte-b.sec{background:#fff;border:1px solid #D6DEEB;color:#0B2A5B;}' +
      '#' + ID + ' .gte-b.sec:hover{background:#EEF3FD;}' +
      '#' + ID + ' .gte-b:focus-visible{outline:2px solid #2F6FDB;outline-offset:2px;}' +
      '@media (max-width:600px){#' + ID + ' .gte-cab{padding:12px 10px 12px 14px;}#' + ID + ' .gte-corpo{padding:12px;}}' +
      '@media (forced-colors:active){#' + ID + ' .gte-jan{border:1px solid CanvasText;}#' + ID + ' .gte-b{border:1px solid ButtonText;}}';
    document.head.appendChild(css);
  }
  // Resolve com 'salvar', 'cancelar' ou null (voltou para a edição)
  function perguntar() {
    return new Promise(function (res) {
      estilo();
      var veu = document.createElement('div');
      veu.id = ID;
      veu.innerHTML = '<div class="gte-jan" role="alertdialog" aria-modal="true" aria-labelledby="gte-t" aria-describedby="gte-d">' +
        '<header class="gte-cab"><h2 id="gte-t">Alterações não salvas</h2>' +
        '<button type="button" class="gte-x" data-r="" title="Voltar para a edição" aria-label="Voltar para a edição">' + X + '</button></header>' +
        '<div class="gte-corpo"><p class="gte-txt" id="gte-d">Você mudou algo que ainda não foi salvo.</p>' +
        '<p class="gte-dica">“Salvar” grava e fecha. “Cancelar” fecha sem salvar. Esc volta para o que você estava fazendo.</p>' +
        '<div class="gte-acoes"><button type="button" class="gte-b sec" data-r="cancelar">Cancelar</button>' +
        '<button type="button" class="gte-b" data-r="salvar">Salvar</button></div></div></div>';
      var fim = function (r) {
        if (!aviso) return;
        aviso = null; veu.remove(); res(r || null);
      };
      var fora = false;   // só fecha se o clique começou e terminou no fundo
      veu.addEventListener('pointerdown', function (e) { fora = e.target === veu; });
      veu.addEventListener('click', function (e) {
        var b = e.target.closest('[data-r]');
        if (b) return fim(b.getAttribute('data-r'));
        if (fora && e.target === veu) fim(null);
      });
      document.body.appendChild(veu);
      aviso = { veu: veu, fim: fim };
      veu.querySelector('[data-r="salvar"]').focus();
    });
  }
  // Com o aviso no ar: ESC fecha só ele e nenhum outro ESC da página reage; Tab fica dentro dele
  window.addEventListener('keydown', function (e) {
    if (!aviso) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); aviso.fim(null); return; }
    if (e.key === 'Tab') {
      var bs = aviso.veu.querySelectorAll('button');
      var i = Array.prototype.indexOf.call(bs, document.activeElement);
      var prox = e.shiftKey ? (i <= 0 ? bs.length - 1 : i - 1) : (i < 0 || i === bs.length - 1 ? 0 : i + 1);
      e.preventDefault(); bs[prox].focus();
    }
  }, true);

  function fechar(camada, fecharFn, botao) {
    if (aviso) return;
    var b = botao === undefined ? botaoSalvar(camada) : botao;
    if (!b || !mudou(camada)) { fecharFn(); return; }
    var volta = document.activeElement;
    perguntar().then(function (r) {
      var voltar = function () { if (volta && volta.isConnected && typeof volta.focus === 'function') volta.focus(); };
      if (r === 'cancelar') { esquecer(camada); fecharFn(); return; }
      voltar();
      // Salvar: o botão de salvar da própria camada (validações dela; com erro, ela fica aberta)
      if (r === 'salvar' && b.isConnected && !b.disabled) b.click();
    });
  }

  /* ── O X e o clique fora: a mesma pergunta do ESC ── */
  function vigiar(o) {
    var inicio = null;   // onde o clique começou (clique fora que começou dentro não é "fora")
    window.addEventListener('pointerdown', function (e) { inicio = e.target; }, true);
    window.addEventListener('click', function (e) {
      var comecou = inicio; inicio = null;
      if (!e.isTrusted || aviso) return;
      var t = e.target; if (!t || t.nodeType !== 1 || !t.closest) return;
      var camada = null, fecharFn = null, bx = o.x ? t.closest(o.x) : null;
      if (bx) {
        camada = bx.closest(o.camada);
        fecharFn = function () { bx.click(); };
      } else if (o.fora && t.matches(o.camada)) {
        camada = t;
        fecharFn = o.fora(t, comecou);
      }
      if (!camada || !aberta(camada) || typeof fecharFn !== 'function') return;
      var sb = botaoSalvar(camada);
      if (!sb || !mudou(camada)) return;   // nada mudou: fecha como sempre
      e.preventDefault(); e.stopImmediatePropagation();
      fechar(camada, fecharFn, sb);
    }, true);
  }

  window.GTEsc = {
    fechar: fechar,
    mudou: mudou,
    pilha: pilhaDe,
    vigiar: vigiar,
    avisoAberto: function () { return !!aviso; }
  };
})();
