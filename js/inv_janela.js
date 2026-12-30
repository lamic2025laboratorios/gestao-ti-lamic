/* ============================================================
   JANELAS (pop-ups) do Inventário — um componente só
   Visual: css/inv_style.css › JANELAS. Toda janela tem a mesma estrutura:

     .modal                         fundo escurecido (clique fora fecha)
       .modal-content.jan[.jan-p|.jan-m|.jan-g|.jan-xl]   role="dialog"
         header.jan-cab             faixa azul com gradiente, fixa no topo
           .jan-tit > h2 + p.jan-sub    título e subtítulo opcional
           .jan-topo                    extras opcionais (etiqueta, botão-link)
           button.jan-x                 fechar, sempre por último
         .jan-corpo                 rola sozinho
         .modal-actions             rodapé de ações (opcional, fora do corpo = fixo)

   - invJanela(opcoes): monta (ou remonta) uma janela pelo JS e abre.
   - invConfirmar(opcoes): janela "tem certeza?" (excluir grupo, excluir acessos).
   - invJanelaCab(opcoes): só o HTML do topo, igual ao das janelas fixas do HTML.
   - invJanelaTopo() / invFecharJanela(el): a janela de cima e como fechá-la
     (usados pelo Esc em js/inv_script.js e no inventario.html).
   - Comportamento de TODAS as .modal, fixas ou montadas: ao abrir o foco vai
     pro X; ao fechar volta pro botão que abriu; clique fora fecha só se o
     clique começou e terminou fora (arrastar seleção de texto não fecha).
     Mudou algum campo e não salvou? O X, o clique fora e o Esc perguntam antes
     (Salvar ou Cancelar, js/esc.js).
   A página de Configurações (.settings-page-mode) é página, não janela.
   ============================================================ */
(function () {
    'use strict';

    const TAMANHOS = { p: 'jan-p', m: 'jan-m', g: 'jan-g', xl: 'jan-xl' };
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let seq = 0;

    /* Topo da janela. titulo/sub são texto (escapados aqui); extras é HTML
       montado pelo próprio código (etiqueta .jan-etq, botão .jan-link/.jan-acao);
       fechar é o onclick do X (texto) — sem ele, quem chama liga o clique. */
    function invJanelaCab(o) {
        o = o || {};
        return '<header class="jan-cab">'
            + '<div class="jan-tit"><h2' + (o.id ? ' id="' + esc(o.id) + '"' : '') + '>' + esc(o.titulo) + '</h2>'
            + '<p class="jan-sub"' + (o.subId ? ' id="' + esc(o.subId) + '"' : '') + '>' + esc(o.sub) + '</p></div>'
            + '<div class="jan-topo">' + (o.extras || '') + '</div>'
            + '<button type="button" class="jan-x" aria-label="Fechar" title="Fechar"'
            + (o.fechar ? ' onclick="' + esc(o.fechar) + '"' : '') + '></button>'
            + '</header>';
    }

    /* opcoes: { id, titulo, sub, extras, conteudo (HTML ou Node), acoes (HTML do rodapé),
                 tamanho: 'p'|'m'|'g'|'xl' (sem = padrão 680px), classe, corpoClasse,
                 fechar: texto do onclick ou função (sem = só esconde), abrir: false pra não abrir } */
    function invJanela(o) {
        o = o || {};
        const id = o.id || ('jan-' + (++seq));
        let m = document.getElementById(id);
        if (!m) {
            m = document.createElement('div');
            m.id = id;
            m.className = 'modal hidden';
            document.body.appendChild(m);
        }
        m.dataset.janEsc = 'x';   // Esc e clique fora = clicar no X (roda o fechar certo)
        const tid = id + '-titulo';
        const classes = ['modal-content', 'jan', TAMANHOS[o.tamanho] || '', o.classe || ''].filter(Boolean).join(' ');
        m.innerHTML = '<div class="' + escHTML(classes) + '" role="dialog" aria-modal="true" aria-labelledby="' + escHTML(tid) + '">'
            + invJanelaCab({ id: tid, titulo: o.titulo, sub: o.sub, extras: o.extras,
                             fechar: typeof o.fechar === 'string' ? o.fechar : '' })
            + '<div class="jan-corpo' + (escHTML(o.corpoClasse ? ' ' + o.corpoClasse : '')) + '"></div>'
            + (o.acoes ? '<div class="modal-actions">' + o.acoes + '</div>' : '')
            + '</div>';
        const corpo = m.querySelector('.jan-corpo');
        if (o.conteudo instanceof Node) corpo.appendChild(o.conteudo);
        else corpo.innerHTML = o.conteudo || '';
        // Conteúdo que termina nas ações: elas viram o rodapé fixo (não rolam junto)
        const ult = corpo.lastElementChild;
        if (!o.acoes && ult && ult.classList.contains('modal-actions')) corpo.after(ult);
        const x = m.querySelector('.jan-x');
        if (typeof o.fechar === 'function') x.addEventListener('click', o.fechar);
        else if (!o.fechar) x.addEventListener('click', () => m.classList.add('hidden'));
        if (o.abrir !== false) m.classList.remove('hidden');
        return m;
    }

    /* Pergunta "tem certeza?" antes de uma ação que não volta (excluir).
       opcoes: { id, titulo, sub, pergunta (HTML), aviso (HTML, caixa amarela), nota (texto),
                 botao ('Sim, excluir'), aoConfirmar }
       pergunta e aviso são HTML: quem chama escapa nomes e textos do usuário.
       A ação só roda no botão vermelho; Cancelar, X, Esc e clique fora só fecham. */
    function invConfirmar(o) {
        o = o || {};
        const m = invJanela({
            id: o.id || 'jan-confirmar', tamanho: 'p',
            titulo: o.titulo, sub: o.sub,
            conteudo: '<p class="jan-pergunta">' + (o.pergunta || '') + '</p>'
                + (o.aviso ? '<div class="jan-aviso"><i class="ph ph-warning"></i>' + o.aviso + '</div>' : '')
                + (o.nota ? '<p class="jan-pergunta-nota">' + esc(o.nota) + '</p>' : ''),
            acoes: '<button type="button" class="btn-secondary" data-cancelar>Cancelar</button>'
                 + '<button type="button" class="btn-danger" data-confirmar><i class="ph ph-trash"></i> '
                 + esc(o.botao || 'Sim, excluir') + '</button>'
        });
        m.querySelector('[data-cancelar]').onclick = () => m.classList.add('hidden');
        m.querySelector('[data-confirmar]').onclick = () => {
            m.classList.add('hidden');
            if (typeof o.aoConfirmar === 'function') o.aoConfirmar();
        };
        return m;
    }

    /* ── Pilha das janelas abertas (a de cima por último) ── */
    const pilha = [];
    const origem = new Map();   // janela -> botão que abriu
    const ehJanela = el => el.classList.contains('modal') && !el.classList.contains('settings-page-mode');
    const podeFocar = el => !!el && el !== document.body && el.isConnected && !el.disabled
        && !el.closest('.modal.hidden') && el.getClientRects().length > 0;

    function focarX(m) {
        // Dois quadros: deixa quem abriu terminar de montar (e pôr o foco num campo, se quiser)
        requestAnimationFrame(() => requestAnimationFrame(() => {
            if (m !== pilha[pilha.length - 1] || m.classList.contains('hidden')) return;
            if (m.contains(document.activeElement)) return;
            const x = m.querySelector('.jan-x');
            if (x) x.focus({ preventScroll: true });
        }));
    }

    function sincronizar() {
        const abertas = Array.from(document.querySelectorAll('.modal'))
            .filter(m => ehJanela(m) && !m.classList.contains('hidden'));
        const fechadas = pilha.filter(m => !abertas.includes(m));
        const novas = abertas.filter(m => !pilha.includes(m));
        if (!fechadas.length && !novas.length) return;

        // Fechou: o foco volta pra quem abriu (a de cima primeiro; quem abriu
        // pode estar numa janela que fechou junto — aí vale a de baixo)
        let volta = null;
        for (let i = fechadas.length - 1; i >= 0; i--) {
            const o = origem.get(fechadas[i]);
            if (!volta && podeFocar(o)) volta = o;
        }
        fechadas.forEach(m => { pilha.splice(pilha.indexOf(m), 1); origem.delete(m); });

        // Abriu: guarda quem abriu. Se uma janela trocou por outra (fechou uma e
        // abriu a próxima no mesmo clique), a nova herda o botão da que fechou.
        novas.forEach(m => {
            const a = document.activeElement;
            const o = (podeFocar(a) && !m.contains(a)) ? a : volta;
            if (o) origem.set(m, o);
            pilha.push(m);
        });
        if (novas.length) { focarX(pilha[pilha.length - 1]); return; }

        const topo = pilha[pilha.length - 1];
        if (volta && (!topo || topo.contains(volta))) volta.focus({ preventScroll: true });
        else if (topo && !topo.contains(document.activeElement)) focarX(topo);
    }

    function invJanelaTopo() {
        sincronizar();
        for (let i = pilha.length - 1; i >= 0; i--) {
            if (!pilha[i].classList.contains('hidden') && pilha[i].isConnected) return pilha[i];
        }
        return null;
    }

    /* Fecha UMA janela. As montadas pelo JS (e o zoom da imagem) fecham pelo
       próprio X, que sabe limpar o que abriu; as fixas do HTML só são escondidas,
       como o Esc sempre fez (o X delas às vezes chama closeModals, que fecha todas). */
    function invFecharJanela(m) {
        if (!m) return;
        const x = m.dataset.janEsc === 'x' ? m.querySelector('.jan-x') : null;
        if (x) x.click(); else m.classList.add('hidden');
    }

    function iniciar() {
        new MutationObserver(recs => {
            const mexeu = recs.some(r => r.type === 'attributes'
                ? r.target.classList && r.target.classList.contains('modal')
                : Array.prototype.some.call(r.removedNodes, n => n.nodeType === 1 && n.classList.contains('modal')));
            if (mexeu) sincronizar();
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
        sincronizar();

        // Clique fora: só fecha se o clique começou E terminou no fundo escurecido
        let inicio = null;
        document.addEventListener('pointerdown', e => { inicio = e.target; }, true);
        document.addEventListener('click', e => {
            const alvo = e.target, comecou = inicio;
            inicio = null;
            if (alvo !== comecou || !alvo.classList || !alvo.classList.contains('modal') || !ehJanela(alvo)) return;
            if (alvo.hasAttribute('onclick')) return;   // a janela já trata o clique no fundo (zoom da imagem)
            if (alvo !== invJanelaTopo()) return;
            invFecharJanela(alvo);
        });

        // O X e o clique fora perguntam igual ao Esc se a pessoa mudou algo e não
        // salvou (js/esc.js); o clique fora segue as mesmas regras de cima
        if (window.GTEsc && GTEsc.vigiar) GTEsc.vigiar({
            camada: '.modal:not(.settings-page-mode)',
            x: '.jan-x',
            fora: (m, comecou) => (m === comecou && ehJanela(m) && !m.hasAttribute('onclick') && m === invJanelaTopo())
                ? () => invFecharJanela(m) : null
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
    else iniciar();

    window.invJanela = invJanela;
    window.invConfirmar = invConfirmar;
    window.invJanelaCab = invJanelaCab;
    window.invJanelaTopo = invJanelaTopo;
    window.invFecharJanela = invFecharJanela;
})();
