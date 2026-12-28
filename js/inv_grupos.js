/* ══════════════════════════════════════════════════════════════
   ACESSOS EM GRUPOS — tela "Gestão de Acessos Corporativos" (inventario.html)
   Estrutura do Diretório › Grupos do Google Admin (lista de grupos → grupo
   aberto), com a identidade visual do inventário. Só ARMAZENA: não gerencia
   nada no Google.

   Grupo = o antigo Setor/Categoria de Acessos. Nenhum dado foi movido:
     · grupos  → itCategoriasAcesso  ({ id, nome, cor, emailAdmin?, descricao? })
                 (criar/editar/excluir: abrirCategoriaAcesso / salvarCategoriaAcesso /
                  excluirCategoriaAcesso, em inv_script.js — os mesmos de Configurações)
     · acessos → itAccesses, como sempre; cada acesso aponta pro grupo pelo
                 NOME (acc.categoria). Sem grupo, ou com grupo que não existe
                 mais, aparece em "Outros" — nada some.
   Editar/excluir um acesso usa o popup e as funções de sempre
   (openAccessModal / saveAccess / deleteAccess).
   ══════════════════════════════════════════════════════════════ */

const GP_COM_SEM   = { com: 'Com', sem: 'Sem' };
const GP_ESPECIAIS = ['links', 'atendimento unilab'];   // grupos com layout de link (igual ao de antes)

let gpAtualId = null;   // id do grupo aberto (null = lista de grupos)
let gpBusca   = '';     // texto da busca do cabeçalho (todos os grupos)
let gpAbaAtual = 'grupos';   // opção marcada na barra lilás: 'grupos' | 'avulso'
let _gpMoverIds = [];
const _gpTab    = {};   // estado de cada tabela (filtros, ordem, página, seleção)
const _gpTabCfg = {};   // id da tabela → função que devolve a config atual

/* ── helpers ─────────────────────────────────────────────────── */
const _gpEsc  = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const _gpNorm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const _gpMesmoNome = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();   // mesma regra do semearCategoriasAcesso

function _gpGrupos()     { return (typeof categoriasAcesso !== 'undefined' && Array.isArray(categoriasAcesso) ? categoriasAcesso : []).filter(c => c && c.id); }
function _gpGrupoPorId(id) { return id ? _gpGrupos().find(c => c.id === id) || null : null; }
function _gpAcessos()    { return typeof globalAccessData !== 'undefined' && Array.isArray(globalAccessData) ? globalAccessData : []; }
function _gpAcc(id)      { return _gpAcessos().find(a => String(a.id) === String(id)) || null; }
function _gpEhOutros(g)  { return _gpMesmoNome(g && g.nome, 'Outros'); }
function _gpEspecial(g)  { return !!g && GP_ESPECIAIS.includes(String(g.nome || '').toLowerCase()); }

// Grupo de um acesso: o cadastrado com o mesmo nome; sem grupo/grupo apagado → "Outros"
function _gpGrupoDoAcesso(a) {
    const gs = _gpGrupos();
    return gs.find(g => _gpMesmoNome(g.nome, a.categoria || 'Outros')) || gs.find(_gpEhOutros) || null;
}
function _gpAcessosDoGrupo(g) {
    if (!g) return [];
    return _gpAcessos().filter(a => { const x = _gpGrupoDoAcesso(a); return x && x.id === g.id; });
}

function _gpCor(g) { return (g && g.cor) || '#334155'; }
function _gpClarear(hex, pct) { return typeof _clarearCor === 'function' ? _clarearCor(hex, pct) : hex; }
const _gpUrlOk = u => /^https?:\/\//i.test(String(u || '').trim());

/* ── células do acesso (mesmo conteúdo da tabela antiga, com escape) ── */
// Rótulo fora da seleção e valor num <span> próprio: clique duplo copia só o dado
function _gpCampo(rotulo, valor, email) {
    if (!valor || !String(valor).trim()) return '';
    // E-mail: só quebra a linha antes do @ (o <wbr> não entra no texto copiado)
    const txt = email ? _gpEsc(valor).replace(/@/g, "<wbr>@") : _gpEsc(valor);
    return `<div class="gp-campo"><strong class="no-select">${escHTML(rotulo)}:</strong><span class="acc-val">${txt}</span></div>`;
}
function _gpTagSel(ativo, rotulo) {
    return `<span class="gp-sel-tag ${ativo ? 'on' : 'off'}"><i class="ph ${ativo ? 'ph-check-circle' : 'ph-x-circle'}"></i> ${ativo ? 'COM' : 'SEM'} ${escHTML(rotulo)}</span>`;
}
function _gpCelResp(a) {
    return `<strong class="gp-acc-resp">${_gpEsc(a.setor || '—')}</strong>${a.funcao ? `<div class="acc-funcao-badge">${_gpEsc(a.funcao)}</div>` : ''}`;
}
function _gpCelDepto(a)  { return (_gpCampo('Depto', a.depto) + _gpCampo('Contato', a.contato)) || '<span class="gp-nada">—</span>'; }
function _gpCelEmails(a) {
    const corp  = _gpCampo('Corp', a.emailCorp, true) + _gpCampo('Senha Cpanel', a.passCpanel);
    const redir = _gpCampo('Redir', a.emailRedir, true) + _gpCampo('Senha Gmail', a.passGmail);
    return (corp ? `<div class="gp-campo-bloco">${corp}</div>` : '') + (redir ? `<div class="gp-campo-bloco">${redir}</div>` : '') || '<span class="gp-nada">—</span>';
}
function _gpCelSeg(a) {
    const drive = a.linkDrive && _gpUrlOk(a.linkDrive)
        ? `<a class="gp-drive" href="${_gpEsc(a.linkDrive.trim())}" target="_blank" rel="noopener"><i class="ph ph-link"></i> Ver senha no Drive</a>`
        : (a.linkDrive ? _gpCampo('Drive', a.linkDrive) : '<span class="gp-nada">Sem link do Drive</span>');
    return `<div class="gp-sel-tags">${_gpTagSel(!!a.assinatura, 'ASSINATURA')}${_gpTagSel(!!a.twoFA, '2FA')}</div>${drive}`;
}
// Grupos "Links" e "Atendimento UNILAB": o link é o principal
function _gpCelLink(a, g) {
    if (!a.linkDrive) return '<span class="gp-nada">Sem link</span>';
    if (!_gpUrlOk(a.linkDrive)) return _gpCampo('Link', a.linkDrive);
    const unilab = String(g && g.nome || '').toLowerCase() === 'atendimento unilab';
    return `<a class="gp-link-btn${unilab ? ' unilab' : ''}" href="${_gpEsc(a.linkDrive.trim())}" target="_blank" rel="noopener"><i class="ph ph-link"></i> ${unilab ? 'UNILAB' : 'ACESSAR'}</a>`;
}
function _gpCelAcoes(a) {
    const info = a.informacao && String(a.informacao).trim()
        ? `<span class="acc-info-btn" onclick="event.stopPropagation();this.classList.toggle('open')" title="Pra que serve"><i class="ph ph-info"></i><span class="acc-info-tip">${_gpEsc(a.informacao)}</span></span>`
        : '';
    return `<div class="gp-acoes">
        <button type="button" class="btn-icon" data-gp-copiar="${_gpEsc(a.id)}" title="Copiar dados do acesso" aria-label="Copiar dados do acesso de ${_gpEsc(a.setor || '')}"><i class="ph ph-copy"></i></button>
        <button type="button" class="btn-icon" data-gp-editar="${_gpEsc(a.id)}" title="Editar acesso" aria-label="Editar acesso de ${_gpEsc(a.setor || '')}"><i class="ph ph-pencil-simple"></i></button>
        <button type="button" class="btn-icon btn-delete" data-gp-excluir="${_gpEsc(a.id)}" title="Excluir acesso" aria-label="Excluir acesso de ${_gpEsc(a.setor || '')}"><i class="ph ph-trash"></i></button>
        ${info}
    </div>`;
}
function _gpChipGrupo(g) {
    if (!g) return '<span class="gp-nada">—</span>';
    return `<button type="button" class="gp-grupo-chip" data-gp-abrir="${_gpEsc(g.id)}" style="--gp-cor:${_gpEsc(_gpCor(g))}"><span class="gp-dot"></span>${_gpEsc(g.nome)}</button>`;
}

// Filtros comuns às tabelas de acessos
const _gpTemDrive = a => !!(a.linkDrive && String(a.linkDrive).trim());
const GP_FILTROS_ACESSO = [
    { key: 'resp',   rotulo: 'Responsável',  valor: a => `${a.setor || ''} ${a.funcao || ''}` },
    { key: 'email',  rotulo: 'E-mail',       valor: a => `${a.emailCorp || ''} ${a.emailRedir || ''}` },
    { key: 'depto',  rotulo: 'Departamento', valor: a => `${a.depto || ''} ${a.contato || ''}` },
    { key: 'assin',  rotulo: 'Assinatura', opcoes: GP_COM_SEM, valor: a => a.assinatura ? 'com' : 'sem' },
    { key: '2fa',    rotulo: '2FA',        opcoes: GP_COM_SEM, valor: a => a.twoFA ? 'com' : 'sem' },
    { key: 'drive',  rotulo: 'Link Drive', opcoes: GP_COM_SEM, valor: a => _gpTemDrive(a) ? 'com' : 'sem' }
];
const GP_MASSA_ACESSO = [
    { rotulo: 'Mover para outro grupo', icone: 'ph-arrows-left-right', fn: ids => gpMoverAbrir(ids) },
    { rotulo: 'Excluir acessos',        icone: 'ph-trash', perigo: true, fn: ids => gpExcluirAcessos(ids) }
];
// Texto do botão "Copiar" (pra colar no WhatsApp, e-mail, Teams...):
// mesmo modelo sempre, em blocos; campo vazio aparece como "—".
// Acesso de Sites ("Links", "Atendimento UNILAB") não tem Gmail nem cPanel:
// copia nome, usuário, senha e link — os mesmos campos da tabela de Sites.
function _gpTextoAcesso(a) {
    const v = x => String(x ?? '').trim() || '—';
    const linha = '━━━━━━━━━━━━━━━━━━━━';
    if (_gpEspecial(_gpGrupoDoAcesso(a))) return [
        'DADOS DE ACESSO',
        linha,
        `Nome: ${v(a.setor)}`,
        `Usuário: ${v(a.emailCorp)}`,
        `Senha: ${v(a.passCpanel)}`,
        `Link: ${v(a.linkDrive)}`,
        linha
    ].join('\n');
    return [
        'DADOS DE ACESSO',
        linha,
        `Nome: ${v(a.setor)}`,
        `Depto: ${v(a.depto)}`,
        '',
        'GMAIL',
        `Redir: ${v(a.emailRedir)}`,
        `Senha Gmail: ${v(a.passGmail)}`,
        '',
        'E-MAIL CORPORATIVO',
        `Corp: ${v(a.emailCorp)}`,
        `Senha Cpanel: ${v(a.passCpanel)}`,
        linha
    ].join('\n');
}

// Botões de copiar/editar/excluir de cada linha
function _gpLigarAcoes(box) {
    box.querySelectorAll('[data-gp-copiar]').forEach(b => b.onclick = () => { const a = _gpAcc(b.dataset.gpCopiar); if (a) copyValue(_gpTextoAcesso(a)); });
    box.querySelectorAll('[data-gp-editar]').forEach(b => b.onclick = () => { const a = _gpAcc(b.dataset.gpEditar); if (a) openAccessModal(a.id); });
    box.querySelectorAll('[data-gp-excluir]').forEach(b => b.onclick = () => { const a = _gpAcc(b.dataset.gpExcluir); if (a) deleteAccess(a.id); });
}

/* ══ Ligação com o inv_script.js ══ */
// Acessos ou grupos mudaram (Firebase, salvar, excluir): a tela acompanha
(function () {
    const orig = window.renderAccesses;
    if (typeof orig !== 'function') return;
    window.renderAccesses = function () {
        const r = orig.apply(this, arguments);
        gpRender();
        return r;
    };
})();

// Abrir "Acessos" no menu volta pra lista de grupos
(function () {
    const orig = window.showAccessesView;
    if (typeof orig !== 'function') return;
    window.showAccessesView = function () {
        gpAtualId = null;
        gpAbaAtual = 'grupos';
        gpBusca = '';
        const inp = document.getElementById('gp-busca-input'); if (inp) inp.value = '';
        return orig.apply(this, arguments);
    };
})();

// Popup do acesso: o campo "Grupo" lista os grupos cadastrados (antes era fixo)
(function () {
    const orig = window.openAccessModal;
    if (typeof orig !== 'function') return;
    window.openAccessModal = function (id = null) {
        const acc = id != null ? _gpAcc(id) : null;
        const g = acc ? _gpGrupoDoAcesso(acc) : (window._gpGrupoNovoAcesso ? _gpGrupoPorId(window._gpGrupoNovoAcesso) : null);
        const alvo = g ? g.nome : (acc && acc.categoria) || '';
        _gpPreencherSelectGrupos(alvo);
        const r = orig.call(this, acc ? acc.id : id);
        const sel = document.getElementById('acc-categoria');
        if (sel) {
            const op = [...sel.options].find(o => _gpMesmoNome(o.value, alvo));
            if (op) sel.value = op.value;
            else if (!sel.value && sel.options.length) sel.value = sel.options[0].value;
        }
        window._gpGrupoNovoAcesso = null;
        if (typeof toggleAccessFields === 'function') toggleAccessFields();
        return r;
    };
})();

function _gpPreencherSelectGrupos(alvo) {
    const sel = document.getElementById('acc-categoria');
    const gs = _gpGrupos();
    if (!sel || !gs.length) return;   // grupos ainda não carregaram: ficam as opções fixas do HTML
    const nomes = gs.map(g => g.nome);
    if (alvo && !nomes.some(n => _gpMesmoNome(n, alvo))) nomes.push(alvo);
    sel.innerHTML = nomes.map(n => `<option value="${_gpEsc(n)}">${_gpEsc(n)}</option>`).join('');
}

// Chamado pelo salvarCategoriaAcesso quando um grupo novo é criado
function gpAposCriarGrupo(id) {
    const view = document.getElementById('accesses-view');
    if (view && !view.classList.contains('hidden')) gpAbrir(id);
}

/* ══ Tela ══ */
// Texto ao lado das opções da barra lilás (como a dica das Configurações)
const GP_DICAS = {
    grupos:  'E-mails organizados por grupo.',
    sites:   'Links e sistemas usados no dia a dia.',
    avulso:  'E-mails que não pertencem a nenhum grupo.',
    busca:   'Busca em todos os grupos.'
};
// Opção da barra → bloco e tabela de cada uma
const GP_ABAS = {
    grupos: { bloco: 'gp-lista',  tabela: 'gp-tab-grupos' },
    sites:  { bloco: 'gp-sites',  tabela: 'gp-tab-sites' },
    avulso: { bloco: 'gp-avulso', tabela: 'gp-tab-avulso' }
};

function gpRender() {
    const painel = document.getElementById('gp-painel');
    if (!painel) return;
    if (gpAtualId && !_gpGrupoPorId(gpAtualId)) gpAtualId = null;   // grupo excluído
    // O que aparece dentro do painel: busca > grupo aberto > opção da barra
    const tela = gpBusca.trim() ? 'busca' : gpAtualId ? 'detalhe' : gpAbaAtual;
    const blocos = { grupos: 'gp-lista', sites: 'gp-sites', avulso: 'gp-avulso', busca: 'gp-busca', detalhe: 'gp-detalhe' };
    Object.entries(blocos).forEach(([k, id]) => document.getElementById(id)?.classList.toggle('hidden', k !== tela));
    // Grupo aberto conta como a opção de onde veio (Grupos ou Sites); na busca nenhuma fica marcada
    const marcada = tela === 'detalhe' ? gpAbaAtual : tela;
    painel.querySelectorAll('[data-gp-aba]').forEach(b => {
        if (b.dataset.gpAba === marcada) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    const dica = document.getElementById('gp-seg-dica'); if (dica) dica.textContent = GP_DICAS[tela] || '';
    // Dentro do grupo somem o título e a barra; o caminho "Grupos › nome" é quem volta
    document.getElementById('gp-painel-topo')?.classList.toggle('hidden', tela === 'detalhe');
    if (tela === 'busca') _gpTabela('gp-tab-busca');
    else if (tela === 'detalhe') _gpRenderDetalhe();
    else _gpTabela(GP_ABAS[tela].tabela);
}

// Barra lilás: Grupos | Sites | Avulso
function gpAba(nome) {
    gpAbaAtual = GP_ABAS[nome] ? nome : 'grupos';
    gpAtualId = null;
    gpLimparBusca(true);
    gpRender();
}

function gpAbrir(id) {
    const g = _gpGrupoPorId(id);
    if (!g) return;
    if (gpAtualId !== id) delete _gpTab['gp-tab-acessos'];
    gpAtualId = id;
    gpAbaAtual = _gpEspecial(g) ? 'sites' : 'grupos';   // "Links" e "Atendimento UNILAB" moram em Sites
    gpLimparBusca(true);
    gpRender();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    document.getElementById('app')?.scrollTo?.({ top: 0, behavior: 'smooth' });
}
function gpVoltarLista() { gpAtualId = null; gpRender(); }

function gpBuscar(txt) {
    gpBusca = String(txt || '');
    _gpEstado('gp-tab-busca').pagina = 1;
    gpRender();
}
function gpLimparBusca(semRender) {
    gpBusca = '';
    const inp = document.getElementById('gp-busca-input'); if (inp) inp.value = '';
    if (!semRender) gpRender();
}

function gpNovoAcesso() {
    window._gpGrupoNovoAcesso = gpAtualId;
    openAccessModal();
}
function gpEditarGrupo()  { if (gpAtualId) abrirCategoriaAcesso(gpAtualId); }
function gpExcluirGrupo() { if (gpAtualId) excluirCategoriaAcesso(gpAtualId); }

/* ══ Lista de grupos (Grupos) e de sites (Sites) ══
   Mesma tabela; Sites = grupos com layout de link (GP_ESPECIAIS: "Links" e
   "Atendimento UNILAB"), Grupos = todos os outros. Nenhum dado muda de lugar. */
function _gpCfgLista(soSites) {
    const nomeTxt = soSites ? 'sites' : 'grupos';
    return {
        linhas: _gpGrupos().filter(g => _gpEspecial(g) === soSites).map(g => ({ ...g, _id: g.id, _n: _gpAcessosDoGrupo(g).length })),
        colunas: [
            { key: 'nome', rotulo: soSites ? 'Nome do site' : 'Nome do grupo', sort: g => g.nome || '',
              render: g => `<span class="gp-nome-cel" style="--gp-cor:${_gpEsc(_gpCor(g))}"><span class="gp-dot"></span><button type="button" class="gp-nome-link" data-gp-abrir="${_gpEsc(g.id)}">${_gpEsc(g.nome || '(sem nome)')}</button></span>` },
            { key: 'admin', rotulo: 'E-mail do administrador', sort: g => g.emailAdmin || '', render: g => g.emailAdmin ? `<span class="gp-mono">${_gpEsc(g.emailAdmin)}</span>` : '<span class="gp-nada">—</span>' },
            { key: 'n', rotulo: 'Acessos', cls: 'gp-col-num', sort: g => g._n, render: g => `<span class="gp-num">${escHTML(g._n)}</span>` },
            { key: 'desc', rotulo: 'Descrição', cls: 'gp-col-desc', render: g => g.descricao ? `<span class="gp-desc-cel">${_gpEsc(g.descricao)}</span>` : '<span class="gp-nada">—</span>' },
            { key: '_ir', rotulo: '', cls: 'gp-col-ir', render: () => '<i class="ph ph-caret-right"></i>' }
        ],
        filtros: [
            { key: 'nome',  rotulo: soSites ? 'Nome do site' : 'Nome do grupo', valor: g => g.nome },
            { key: 'admin', rotulo: 'E-mail do administrador', valor: g => g.emailAdmin },
            { key: 'desc',  rotulo: 'Descrição',               valor: g => g.descricao }
        ],
        aoClicar: id => gpAbrir(id),
        aoContar: (n, tot, filtrando) => {
            const s = document.getElementById(soSites ? 'gp-sites-sub' : 'gp-lista-sub');
            if (s) s.textContent = filtrando ? `Mostrando ${n} de ${tot} ${nomeTxt}` : `Mostrando todos os ${nomeTxt} (${tot})`;
        },
        vazio: soSites ? 'Nenhum site cadastrado.' : 'Nenhum grupo cadastrado ainda. Use "Criar grupo".',
        vazioIcone: soSites ? 'ph-link' : 'ph-users-three'
    };
}
_gpTabCfg['gp-tab-grupos'] = () => _gpCfgLista(false);
_gpTabCfg['gp-tab-sites']  = () => _gpCfgLista(true);

/* ══ Grupo aberto ══ */
_gpTabCfg['gp-tab-acessos'] = () => {
    const g = _gpGrupoPorId(gpAtualId);
    const colunas = _gpEspecial(g)
        ? [
            { key: 'resp',  rotulo: 'Responsável / Função', sort: a => a.setor || '', render: _gpCelResp },
            { key: 'depto', rotulo: 'Setor', sort: a => a.depto || '', render: a => a.depto ? `<strong class="gp-acc-resp">${_gpEsc(a.depto)}</strong>` : '<span class="gp-nada">—</span>' },
            { key: 'user',  rotulo: 'Usuário & Senha', render: a => (_gpCampo('Usuário', a.emailCorp) + _gpCampo('Senha', a.passCpanel)) || '<span class="gp-nada">—</span>' },
            { key: 'link',  rotulo: 'Link', render: a => _gpCelLink(a, g) },
            { key: '_acoes', rotulo: 'Ações', cls: 'gp-col-acoes', render: _gpCelAcoes }
          ]
        : [
            { key: 'resp',   rotulo: 'Responsável / Função',   sort: a => a.setor || '', render: _gpCelResp },
            { key: 'depto',  rotulo: 'Departamento / Contato', sort: a => a.depto || '', render: _gpCelDepto },
            { key: 'emails', rotulo: 'E-mails / Senhas', render: _gpCelEmails },
            { key: 'seg',    rotulo: 'Segurança & Drive', render: _gpCelSeg },
            { key: '_acoes', rotulo: 'Ações', cls: 'gp-col-acoes', render: _gpCelAcoes }
          ];
    return {
        linhas: _gpAcessosDoGrupo(g).map(a => ({ ...a, _id: String(a.id) })),
        colunas,
        filtros: GP_FILTROS_ACESSO,
        massa: GP_MASSA_ACESSO,
        aoContar: (n, tot, filtrando) => {
            const s = document.getElementById('gp-acc-sub');
            if (s) s.textContent = filtrando ? `Mostrando ${n} de ${tot} acessos` : `Mostrando todos os acessos (${tot})`;
        },
        vazio: 'Nenhum acesso neste grupo ainda. Use "Adicionar acesso".',
        vazioIcone: 'ph-key',
        depois: _gpLigarAcoes
    };
};

function _gpRenderDetalhe() {
    const g = _gpGrupoPorId(gpAtualId); if (!g) { gpVoltarLista(); return; }
    const cor = _gpCor(g);
    document.getElementById('gp-crumb-raiz').textContent = _gpEspecial(g) ? 'Sites' : 'Grupos';
    document.getElementById('gp-crumb-nome').textContent = g.nome || '(sem nome)';
    document.getElementById('gp-det-nome').textContent   = g.nome || '(sem nome)';
    document.getElementById('gp-det-email').textContent  = g.emailAdmin ? 'Administrador: ' + g.emailAdmin : 'Sem administrador cadastrado';
    const desc = document.getElementById('gp-det-desc');
    desc.textContent = g.descricao || '';
    desc.classList.toggle('hidden', !g.descricao);
    const box = document.querySelector('#gp-detalhe .gp-side-head .eqd-header-icon-box');
    if (box) { box.style.background = cor; box.style.borderColor = _gpClarear(cor, 20); }

    const accs = _gpAcessosDoGrupo(g);
    const n = f => accs.filter(f).length;
    document.getElementById('gp-det-resumo').innerHTML = [
        ['ph-key',          accs.length,             'acesso' + (accs.length !== 1 ? 's' : '')],
        ['ph-shield-check', n(a => a.twoFA),         'com 2FA'],
        ['ph-signature',    n(a => a.assinatura),    'com assinatura'],
        ['ph-link',         n(_gpTemDrive),          'com link do Drive']
    ].map(([ico, v, t]) => `<div class="gp-resumo-item"><i class="ph ${escHTML(ico)}"></i><b>${escHTML(v)}</b> ${escHTML(t)}</div>`).join('');
    // "Outros" guarda os acessos sem grupo: não pode ser excluído
    document.getElementById('gp-det-excluir').classList.toggle('hidden', _gpEhOutros(g));
    _gpTabela('gp-tab-acessos');
}

/* ══ Busca em todos os grupos ══ */
_gpTabCfg['gp-tab-busca'] = () => {
    const q = _gpNorm(gpBusca);
    // Não procura em senhas
    const texto = a => _gpNorm([a.setor, a.funcao, a.depto, a.contato, a.emailCorp, a.emailRedir, a.categoria, a.informacao, a.linkDrive].join(' '));
    const opcoesGrupo = Object.fromEntries(_gpGrupos().map(g => [g.id, g.nome]));
    return {
        linhas: _gpAcessos().filter(a => !q || texto(a).includes(q)).map(a => ({ ...a, _id: String(a.id), _g: _gpGrupoDoAcesso(a) })),
        colunas: [
            { key: 'grupo',  rotulo: 'Grupo', sort: a => (a._g && a._g.nome) || '', render: a => _gpChipGrupo(a._g) },
            { key: 'resp',   rotulo: 'Responsável / Função', sort: a => a.setor || '', render: _gpCelResp },
            { key: 'depto',  rotulo: 'Departamento / Contato', sort: a => a.depto || '', render: _gpCelDepto },
            { key: 'emails', rotulo: 'E-mails / Senhas', render: _gpCelEmails },
            { key: 'seg',    rotulo: 'Segurança & Drive', render: _gpCelSeg },
            { key: '_acoes', rotulo: 'Ações', cls: 'gp-col-acoes', render: _gpCelAcoes }
        ],
        filtros: [{ key: 'grupo', rotulo: 'Grupo', opcoes: opcoesGrupo, valor: a => a._g ? a._g.id : '' }, ...GP_FILTROS_ACESSO],
        massa: GP_MASSA_ACESSO,
        aoContar: (n) => {
            const s = document.getElementById('gp-busca-sub');
            if (s) s.textContent = `${n} acesso${n !== 1 ? 's' : ''} encontrado${n !== 1 ? 's' : ''} para "${gpBusca.trim()}"`;
        },
        vazio: 'Nenhum acesso encontrado.',
        vazioIcone: 'ph-magnifying-glass',
        depois: _gpLigarAcoes
    };
};

/* ══ Avulso: e-mails que não pertencem a nenhum grupo ══ */
// Sem grupo, com grupo que não existe mais ou em "Outros" — os mesmos que o
// grupo "Outros" mostra (mesma regra do _gpGrupoDoAcesso)
function _gpSemGrupo(a) { const g = _gpGrupoDoAcesso(a); return !g || _gpEhOutros(g); }

_gpTabCfg['gp-tab-avulso'] = () => ({
    linhas: _gpAcessos().filter(_gpSemGrupo).map(a => ({ ...a, _id: String(a.id) })),
    colunas: [
        { key: 'resp',   rotulo: 'Responsável / Função',   sort: a => a.setor || '', render: _gpCelResp },
        { key: 'depto',  rotulo: 'Departamento / Contato', sort: a => a.depto || '', render: _gpCelDepto },
        { key: 'emails', rotulo: 'E-mails / Senhas', render: _gpCelEmails },
        { key: 'seg',    rotulo: 'Segurança & Drive', render: _gpCelSeg },
        { key: '_acoes', rotulo: 'Ações', cls: 'gp-col-acoes', render: _gpCelAcoes }
    ],
    filtros: GP_FILTROS_ACESSO,
    massa: GP_MASSA_ACESSO,
    aoContar: (n, tot, filtrando) => {
        const s = document.getElementById('gp-avulso-sub');
        if (s) s.textContent = filtrando ? `Mostrando ${n} de ${tot} e-mails sem grupo` : `Mostrando todos os e-mails sem grupo (${tot})`;
    },
    vazio: 'Nenhum e-mail sem grupo: todos estão em algum grupo.',
    vazioIcone: 'ph-envelope-simple',
    depois: _gpLigarAcoes
});

/* ══ Mover / excluir vários ══ */
function gpMoverAbrir(ids) {
    if (!ids.length) return;
    _gpMoverIds = ids.map(String);
    const atual = _gpGrupoPorId(gpAtualId);
    const sel = document.getElementById('gp-mover-destino');
    sel.innerHTML = _gpGrupos().filter(g => !atual || g.id !== atual.id)
        .map(g => `<option value="${_gpEsc(g.id)}">${_gpEsc(g.nome)}</option>`).join('');
    document.getElementById('gp-mover-sub').textContent = `${ids.length} acesso${ids.length !== 1 ? 's' : ''} selecionado${ids.length !== 1 ? 's' : ''}`;
    document.getElementById('gp-mover-modal').classList.remove('hidden');
}

function gpConfirmarMover() {
    const destino = _gpGrupoPorId(document.getElementById('gp-mover-destino').value);
    if (!destino) return;
    let n = 0;
    _gpAcessos().forEach(a => { if (_gpMoverIds.includes(String(a.id))) { a.categoria = destino.nome; n++; } });
    _gpLimparSelecoes(_gpMoverIds);
    closeModals();
    if (n) { DB.set('itAccesses', globalAccessData); renderAccesses(); }
}

function gpExcluirAcessos(ids) {
    if (!ids.length) return;
    // Pergunta num pop-up do sistema (antes era o confirm() do navegador)
    const n = ids.length, um = n === 1;
    invConfirmar({
        id: 'gp-excluir-modal',
        titulo: um ? 'Excluir acesso' : 'Excluir acessos',
        sub: 'Essa ação não pode ser desfeita.',
        pergunta: `Tem certeza que deseja excluir <b>${escHTML(n)} acesso${um ? '' : 's'}</b> selecionado${um ? '' : 's'}?`,
        nota: um ? 'O acesso é apagado de vez, junto com os e-mails e as senhas dele.'
                 : 'Eles são apagados de vez, junto com os e-mails e as senhas.',
        aoConfirmar: () => {
            const apagar = new Set(ids.map(String));
            globalAccessData = _gpAcessos().filter(a => !apagar.has(String(a.id)));
            _gpLimparSelecoes(ids);
            DB.set('itAccesses', globalAccessData);
            renderAccesses();
        }
    });
}

function _gpLimparSelecoes(ids) {
    Object.values(_gpTab).forEach(st => ids.forEach(id => st.sel.delete(String(id))));
}

/* ══ Tabela genérica: filtros em chips, ordenação, seleção, ações em massa,
   paginação. Usada na lista de grupos, no Avulso, no grupo aberto e na busca.
   Os filtros ficam no cabeçalho do cartão: [data-gp-filtros-de="<id da tabela>"] ══ */
function _gpEstado(id) {
    return _gpTab[id] || (_gpTab[id] = { filtros: [], sort: null, pagina: 1, porPagina: 20, sel: new Set(), menu: false });
}

function _gpTabela(id) {
    const box = document.getElementById(id); if (!box || !_gpTabCfg[id]) return;
    box.innerHTML = '<div data-gp-corpo></div>';
    _gpRenderFiltros(id);
    _gpRenderCorpo(id);
}

function _gpRenderFiltros(id) {
    const box = document.querySelector(`[data-gp-filtros-de="${id}"]`); if (!box) return;
    const cfg = _gpTabCfg[id](), st = _gpEstado(id);
    const usados = new Set(st.filtros.map(f => f.campo));
    const livres = cfg.filtros.filter(f => !usados.has(f.key));

    const chips = st.filtros.map((f, i) => {
        const def = cfg.filtros.find(x => x.key === f.campo); if (!def) return '';
        const ctl = def.opcoes
            ? `<select data-gp-fi="${escHTML(i)}" aria-label="${_gpEsc(def.rotulo)}">${['', ...Object.keys(def.opcoes)].map(k =>
                  `<option value="${_gpEsc(k)}"${k === f.valor ? ' selected' : ''}>${k ? _gpEsc(def.opcoes[k]) : 'Qualquer'}</option>`).join('')}</select>`
            : `<input type="text" data-gp-fi="${escHTML(i)}" value="${_gpEsc(f.valor)}" placeholder="contém..." aria-label="${_gpEsc(def.rotulo)}">`;
        return `<span class="gp-fchip"><b>${_gpEsc(def.rotulo)}:</b>${ctl}<button type="button" class="gp-fchip-x" data-gp-fx="${escHTML(i)}" aria-label="Remover filtro ${_gpEsc(def.rotulo)}"><i class="ph ph-x"></i></button></span>`;
    }).join('');
    const add = livres.length
        ? `<span class="gp-fadd-wrap"><button type="button" class="gp-fadd" data-gp-fadd aria-expanded="${escHTML(st.menu)}"><i class="ph ph-plus"></i> Adicionar um filtro</button>${
            st.menu ? `<div class="gp-fmenu">${livres.map(f => `<button type="button" data-gp-fnovo="${_gpEsc(f.key)}">${_gpEsc(f.rotulo)}</button>`).join('')}</div>` : ''}</span>`
        : '';
    const limpar = st.filtros.length ? '<button type="button" class="gp-flimpar" data-gp-flimpar>Limpar filtros</button>' : '';
    box.innerHTML = limpar + add + chips;   // "Limpar filtros" à esquerda do "Adicionar um filtro"; cada filtro novo entra à direita

    box.querySelectorAll('[data-gp-fi]').forEach(el => {
        el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
            st.filtros[+el.dataset.gpFi].valor = el.value; st.pagina = 1; _gpRenderCorpo(id);
        });
    });
    box.querySelectorAll('[data-gp-fx]').forEach(b => b.onclick = () => {
        st.filtros.splice(+b.dataset.gpFx, 1); st.pagina = 1; _gpRenderFiltros(id); _gpRenderCorpo(id);
    });
    const bAdd = box.querySelector('[data-gp-fadd]');
    if (bAdd) bAdd.onclick = e => { e.stopPropagation(); st.menu = !st.menu; _gpRenderFiltros(id); };
    box.querySelectorAll('[data-gp-fnovo]').forEach(b => b.onclick = e => {
        e.stopPropagation();
        st.filtros.push({ campo: b.dataset.gpFnovo, valor: '' }); st.menu = false;
        _gpRenderFiltros(id);
        box.querySelector(`[data-gp-fi="${st.filtros.length - 1}"]`)?.focus();
    });
    const bLimpar = box.querySelector('[data-gp-flimpar]');
    if (bLimpar) bLimpar.onclick = () => { st.filtros = []; st.pagina = 1; _gpRenderFiltros(id); _gpRenderCorpo(id); };
}

// Fecha o menu "Adicionar um filtro" ao clicar fora ou apertar Esc
function _gpFecharMenus() {
    Object.keys(_gpTab).forEach(id => { if (_gpTab[id].menu) { _gpTab[id].menu = false; _gpRenderFiltros(id); } });
}
document.addEventListener('click', e => { if (!e.target.closest('.gp-fadd-wrap')) _gpFecharMenus(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') _gpFecharMenus(); });

function _gpFiltrar(cfg, st, linhas) {
    return linhas.filter(l => st.filtros.every(f => {
        if (!f.valor) return true;
        const def = cfg.filtros.find(x => x.key === f.campo); if (!def) return true;
        const v = def.valor(l);
        if (def.opcoes) return Array.isArray(v) ? v.includes(f.valor) : v === f.valor;
        return _gpNorm(v).includes(_gpNorm(f.valor));
    }));
}

function _gpRenderCorpo(id) {
    const box = document.querySelector(`#${id} [data-gp-corpo]`); if (!box) return;
    const cfg = _gpTabCfg[id](), st = _gpEstado(id);
    const filtrando = st.filtros.some(f => f.valor);

    let linhas = _gpFiltrar(cfg, st, cfg.linhas);
    const col = st.sort && cfg.colunas.find(c => c.key === st.sort.key && c.sort);
    if (col) {
        linhas = linhas.slice().sort((a, b) => {
            const x = col.sort(a), y = col.sort(b);
            const r = typeof x === 'number' && typeof y === 'number' ? x - y
                : String(x ?? '').localeCompare(String(y ?? ''), 'pt-BR', { sensitivity: 'base', numeric: true });
            return st.sort.dir === 'desc' ? -r : r;
        });
    }
    // seleção: só o que ainda existe
    const existentes = new Set(cfg.linhas.map(l => l._id));
    [...st.sel].forEach(s => { if (!existentes.has(s)) st.sel.delete(s); });

    const total = linhas.length;
    const paginas = Math.max(1, Math.ceil(total / st.porPagina));
    if (st.pagina > paginas) st.pagina = paginas;
    if (st.pagina < 1) st.pagina = 1;
    const ini = (st.pagina - 1) * st.porPagina;
    const pagina = linhas.slice(ini, ini + st.porPagina);
    const comSel = !!(cfg.massa && cfg.massa.length);
    const todosPag = pagina.length > 0 && pagina.every(l => st.sel.has(l._id));
    const algunsPag = pagina.some(l => st.sel.has(l._id));
    if (cfg.aoContar) cfg.aoContar(total, cfg.linhas.length, filtrando);

    const th = cfg.colunas.map(c => {
        if (!c.sort) return `<th class="${escHTML(c.cls || '')}">${_gpEsc(c.rotulo)}</th>`;
        const ativo = st.sort && st.sort.key === c.key;
        const seta = ativo ? (st.sort.dir === 'asc' ? 'ph-arrow-up' : 'ph-arrow-down') : 'ph-arrows-down-up';
        return `<th class="${escHTML(c.cls || '')}" aria-sort="${ativo ? (st.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="gp-th-sort${ativo ? ' on' : ''}" data-gp-sort="${escHTML(c.key)}">${_gpEsc(c.rotulo)} <i class="ph ${seta}"></i></button></th>`;
    }).join('');

    const nCols = cfg.colunas.length + (comSel ? 1 : 0);
    const corpo = pagina.length
        ? pagina.map(l => `<tr data-gp-row="${_gpEsc(l._id)}" class="${cfg.aoClicar ? 'gp-clicavel' : ''}${st.sel.has(l._id) ? ' gp-sel' : ''}">${
              comSel ? `<td class="gp-col-chk"><input type="checkbox" class="gp-chk" data-gp-chk="${_gpEsc(l._id)}"${st.sel.has(l._id) ? ' checked' : ''} aria-label="Selecionar"></td>` : ''}${
              cfg.colunas.map(c => `<td class="${escHTML(c.cls || '')}">${c.render(l)}</td>`).join('')}</tr>`).join('')
        : `<tr class="gp-vazio-tr"><td colspan="${escHTML(nCols)}"><div class="gp-vazio"><i class="ph ${escHTML(filtrando ? 'ph-magnifying-glass' : (cfg.vazioIcone || 'ph-tray'))}"></i><span>${
              filtrando ? 'Nada encontrado com esses filtros.' : _gpEsc(cfg.vazio || 'Nada por aqui ainda.')}</span></div></td></tr>`;

    const nSel = st.sel.size;
    const massa = comSel && nSel
        ? `<div class="gp-massa"><span><b>${escHTML(nSel)}</b> selecionado${nSel > 1 ? 's' : ''}</span>${
              cfg.massa.map((m, i) => `<button type="button" class="gp-massa-btn${m.perigo ? ' danger' : ''}" data-gp-massa="${escHTML(i)}"><i class="ph ${escHTML(m.icone)}"></i> ${_gpEsc(m.rotulo)}</button>`).join('')
          }<button type="button" class="gp-massa-x" data-gp-massa-limpar>Desmarcar</button></div>`
        : '';

    const pag = `<div class="gp-pag">
        <label class="gp-pag-por">Linhas por página
            <select data-gp-por>${[10, 20, 50, 100].map(n => `<option value="${escHTML(n)}"${n === st.porPagina ? ' selected' : ''}>${escHTML(n)}</option>`).join('')}</select>
        </label>
        <span class="gp-pag-info">${escHTML(total ? `${ini + 1}–${Math.min(ini + st.porPagina, total)} de ${total}` : '0 de 0')}</span>
        <span class="gp-pag-pg">Página ${escHTML(st.pagina)} de ${escHTML(paginas)}</span>
        <div class="gp-pag-nav">
            <button type="button" data-gp-pg="1"${st.pagina <= 1 ? ' disabled' : ''} aria-label="Primeira página"><i class="ph ph-caret-line-left"></i></button>
            <button type="button" data-gp-pg="${st.pagina - 1}"${st.pagina <= 1 ? ' disabled' : ''} aria-label="Página anterior"><i class="ph ph-caret-left"></i></button>
            <button type="button" data-gp-pg="${escHTML(st.pagina + 1)}"${st.pagina >= paginas ? ' disabled' : ''} aria-label="Próxima página"><i class="ph ph-caret-right"></i></button>
        </div>
    </div>`;

    box.innerHTML = `${massa}<div class="gp-table-wrap"><table class="gp-table"><thead><tr>${
        comSel ? `<th class="gp-col-chk"><input type="checkbox" class="gp-chk" data-gp-chk-todos${todosPag ? ' checked' : ''} aria-label="Selecionar todos da página"></th>` : ''
    }${th}</tr></thead><tbody>${corpo}</tbody></table></div>${pag}`;

    const todos = box.querySelector('[data-gp-chk-todos]');
    if (todos) {
        todos.indeterminate = algunsPag && !todosPag;
        todos.onchange = () => { pagina.forEach(l => todos.checked ? st.sel.add(l._id) : st.sel.delete(l._id)); _gpRenderCorpo(id); };
    }
    box.querySelectorAll('[data-gp-sort]').forEach(b => b.onclick = () => {
        const k = b.dataset.gpSort;
        st.sort = st.sort && st.sort.key === k ? { key: k, dir: st.sort.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: 'asc' };
        _gpRenderCorpo(id);
    });
    box.querySelectorAll('[data-gp-chk]').forEach(ch => {
        ch.onclick = e => e.stopPropagation();
        ch.onchange = () => { if (ch.checked) st.sel.add(ch.dataset.gpChk); else st.sel.delete(ch.dataset.gpChk); _gpRenderCorpo(id); };
    });
    box.querySelectorAll('[data-gp-massa]').forEach(b => b.onclick = () => cfg.massa[+b.dataset.gpMassa].fn([...st.sel]));
    const bLimpa = box.querySelector('[data-gp-massa-limpar]');
    if (bLimpa) bLimpa.onclick = () => { st.sel.clear(); _gpRenderCorpo(id); };
    box.querySelector('[data-gp-por]').onchange = e => { st.porPagina = +e.target.value; st.pagina = 1; _gpRenderCorpo(id); };
    box.querySelectorAll('[data-gp-pg]').forEach(b => b.onclick = () => { st.pagina = +b.dataset.gpPg; _gpRenderCorpo(id); });
    box.querySelectorAll('[data-gp-abrir]').forEach(b => b.onclick = e => { e.stopPropagation(); gpAbrir(b.dataset.gpAbrir); });
    if (cfg.aoClicar) {
        box.querySelectorAll('tr[data-gp-row]').forEach(tr => tr.onclick = e => {
            if (e.target.closest('button, a, input, select, label')) return;
            cfg.aoClicar(tr.dataset.gpRow);
        });
    }
    if (cfg.depois) cfg.depois(box);
}
