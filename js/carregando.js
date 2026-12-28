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
      '@keyframes ticCGira{to{transform:rotate(360deg);}}' +
      '@media (prefers-reduced-motion:reduce){#' + ID + ' .tic-c-spin{animation-duration:2s;}}';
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

  /* telaCarregandoAba(rotulo, depois, ms)
       · para troca de aba DENTRO da mesma página: roda `depois` por trás
         da tela (padrão 600ms) e fecha a tela em seguida.
       · clique repetido enquanto a tela está no ar é ignorado. */
  var _abaEmCurso = false;
  window.telaCarregandoAba = function (rotulo, depois, ms) {
    if (_abaEmCurso) return;
    _abaEmCurso = true;
    var box = montar();
    box.querySelector('.tic-c-txt').textContent = rotulo || 'Carregando...';
    box.classList.add('on');
    setTimeout(function () {
      try { if (depois) depois(); }
      catch (e) { console.error('[telaCarregandoAba] ' + rotulo, e); }
      finally { box.classList.remove('on'); _abaEmCurso = false; }
    }, ms == null ? 600 : ms);
  };

  window.telaCarregando = function (rotulo, depois, ms) {
    var box = montar();
    box.querySelector('.tic-c-txt').textContent = rotulo || 'Carregando...';
    box.classList.add('on');
    setTimeout(function () {
      try { if (depois) depois(); }
      catch (e) { console.error('[telaCarregando] ' + rotulo, e); box.classList.remove('on'); }
    }, ms == null ? 1000 : ms);
  };
})();
