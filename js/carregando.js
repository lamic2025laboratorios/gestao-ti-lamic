/* ══════════════════════════════════════════════════════════
   Tela de carregamento para páginas que trocam de endereço
   (Relatórios, Financeiro em modo unidade).
   A casca (index.html) tem a sua própria, em style.css; esta é a
   mesma tela azul cheia para quem navega para outra página. Injeta o
   próprio CSS e DOM, então não depende do estilo de cada módulo.

   telaCarregando(rotulo, depois, ms)
     · mostra a tela com o texto `rotulo`;
     · roda `depois` passados `ms` (padrão 1000) — o overlay fica no ar
       até o navegador trocar de página.

   Tem também a versão leve (azul transparente por cima da tela, com
   desfoque), igual à do sistema de Termos: é a da troca de aba ou de
   opção dentro da mesma página — telaCarregandoAba e trocarAba, abaixo.
   A casca (index.html) também carrega este arquivo, só para a leve.
   ══════════════════════════════════════════════════════════ */
(function () {
  var ID = 'tic-carregando';

  function montar() {
    var box = document.getElementById(ID);
    if (box) return box;

    var css = document.createElement('style');
    css.textContent =
      '#' + ID + '{position:fixed;inset:0;z-index:2147483000;display:none;align-items:center;justify-content:center;' +
        'background:linear-gradient(135deg,#0b1f3d 0%,#14315c 55%,#1d4478 100%);}' +
      '#' + ID + '.on{display:flex;}' +
      '#' + ID + ' .tic-c-box{display:flex;flex-direction:column;align-items:center;gap:16px;}' +
      // Selo: ícone da LAMIC num círculo branco, com a roda girando em volta
      '#' + ID + ' .tic-c-selo{position:relative;width:132px;height:132px;display:flex;align-items:center;justify-content:center;}' +
      '#' + ID + ' .tic-c-logo{display:block;width:96px;height:96px;padding:14px;box-sizing:border-box;border-radius:50%;' +
        'background:#fff;object-fit:contain;box-shadow:0 6px 22px rgba(0,0,0,.25);}' +
      '#' + ID + ' .tic-c-spin{width:46px;height:46px;border-radius:50%;border:3px solid rgba(255,255,255,.18);' +
        'border-top-color:#4a90d9;animation:ticCGira .7s linear infinite;}' +
      '#' + ID + ' .tic-c-selo .tic-c-spin{position:absolute;inset:0;width:auto;height:auto;border-color:rgba(255,255,255,.22);border-top-color:#fff;}' +
      '#' + ID + ' .tic-c-txt{font:600 .9rem Inter,system-ui,sans-serif;color:#e6eefb;letter-spacing:.02em;}' +
      // Leve: azul transparente com desfoque, a tela de trás aparece; selo menor
      '#' + ID + '.leve{background:rgba(11,42,91,.55);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);}' +
      '#' + ID + '.leve .tic-c-selo{width:96px;height:96px;}' +
      '#' + ID + '.leve .tic-c-selo .tic-c-spin{animation-duration:1s;}' +
      '#' + ID + '.leve .tic-c-logo{width:76px;height:76px;padding:9px;animation:ticCPulsa 1.6s ease-in-out infinite;}' +
      '#' + ID + '.leve .tic-c-txt{color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.4);}' +
      '@keyframes ticCGira{to{transform:rotate(360deg);}}' +
      '@keyframes ticCPulsa{50%{transform:scale(.94);}}' +
      '@media (prefers-reduced-motion:reduce){#' + ID + ' .tic-c-spin{animation-duration:2s;}#' + ID + ' .tic-c-logo{animation:none;}}';
    document.head.appendChild(css);

    box = document.createElement('div');
    box.id = ID;
    box.innerHTML = '<div class="tic-c-box">' +
      '<div class="tic-c-selo"><div class="tic-c-spin"></div>' +
      '<img class="tic-c-logo" src="img/icon-512.png" alt="LAMIC" width="96" height="96" onerror="this.style.display=\'none\'"></div>' +
      '<div class="tic-c-txt"></div></div>';
    document.body.appendChild(box);
    return box;
  }

  /* telaCarregandoAba(rotulo, depois, ms) — a tela leve
       · para troca de aba ou de opção DENTRO da mesma página;
       · abre a tela e roda `depois` logo em seguida: a tela nova já se
         desenha por trás, desfocada;
       · fecha passado o mínimo `ms` (padrão 350ms), para não piscar;
       · clique repetido enquanto a tela está no ar é ignorado
         (devolve false; true quando a tela abriu). */
  var _abaEmCurso = false;
  window.telaCarregandoAba = function (rotulo, depois, ms) {
    if (_abaEmCurso) return false;
    _abaEmCurso = true;
    var box = montar();
    box.querySelector('.tic-c-txt').textContent = rotulo || 'Carregando...';
    box.classList.add('on', 'leve');
    var inicio = Date.now(), minimo = ms == null ? 350 : ms, rodou = false;
    var rodar = function () {
      if (rodou) return;
      rodou = true;
      try { if (depois) depois(); }
      catch (e) { console.error('[telaCarregandoAba] ' + rotulo, e); }
      finally {
        // Se a tela cheia entrou no meio (troca de página), ela fica no ar
        setTimeout(function () { if (box.classList.contains('leve')) box.classList.remove('on', 'leve'); _abaEmCurso = false; },
          Math.max(0, minimo - (Date.now() - inicio)));
      }
    };
    // Espera o navegador pintar a tela antes de trocar (dois quadros); o
    // relógio garante a troca mesmo com a aba do navegador escondida.
    requestAnimationFrame(function () { requestAnimationFrame(rodar); });
    setTimeout(rodar, 120);
    return true;
  };

  /* Texto da tela: "Abrindo o Dashboard...". As seções do menu levam o
     artigo; as opções (Usuários, Impressoras...) vão sem, como no Termos. */
  var ARTIGO = { 'Dashboard': 'o', 'Configurações': 'as', 'Financeiro': 'o', 'Inventário TI': 'o',
    'Calendário': 'o', 'Solicitações': 'as', 'Estoque': 'o', 'Acessos': 'os', 'Equipamentos': 'os', 'Perfil': 'o' };
  window.rotuloAbrindo = function (nome) {
    nome = String(nome || '').replace(/\s+/g, ' ').trim();
    return 'Abrindo ' + (ARTIGO[nome] ? ARTIGO[nome] + ' ' : '') + nome + '...';
  };

  /* trocarAba(btn, abrir, rotulo) — clique numa aba ou opção
       · `abrir` roda com a tela leve no ar; o texto vem de `rotulo` ou,
         sem ele, do data-tip ou do texto do botão;
       · se o botão já é o atual (.active, aria-current ou aria-selected),
         roda direto, sem tela: nada muda de tela. */
  window.trocarAba = function (btn, abrir, rotulo) {
    var atual = !!btn && (btn.classList.contains('active') ||
      btn.getAttribute('aria-current') === 'page' || btn.getAttribute('aria-selected') === 'true');
    if (atual) { abrir(); return; }
    var nome = rotulo || (btn && (btn.dataset.tip || btn.textContent)) || '';
    window.telaCarregandoAba(window.rotuloAbrindo(nome), abrir);
  };

  window.telaCarregando = function (rotulo, depois, ms) {
    var box = montar();
    box.querySelector('.tic-c-txt').textContent = rotulo || 'Carregando...';
    box.classList.remove('leve');
    box.classList.add('on');
    setTimeout(function () {
      try { if (depois) depois(); }
      catch (e) { console.error('[telaCarregando] ' + rotulo, e); box.classList.remove('on'); }
    }, ms == null ? 1000 : ms);
  };
})();
