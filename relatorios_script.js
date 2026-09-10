/* ============================================================
   LAMIC — Dashboard de Atendimento  |  script.js
   ============================================================ */

'use strict';

console.log('%cLAMIC Dashboard — relatorios_script.js v5 carregado ✓', 'color:#2563eb;font-weight:bold;');

// ── Constantes ────────────────────────────────────────────────
const MESES_PT  = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho',
                   'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
const MESES_ABR = ['Jan','Fev','Mar','Abr','Mai','Jun',
                   'Jul','Ago','Set','Out','Nov','Dez'];

const STORAGE_KEY    = 'lamic_v4';      // legacy (migrado para CC)
const STORAGE_KEY_CC = 'lamic_cc_v4';
const STORAGE_KEY_IA = 'lamic_ia_v1';
const FB_PATH        = 'relatorios_lamic'; // raiz no Firebase

// Tipo de dashboard ativo: 'cc' | 'ia'
let dashTipo = 'cc';

// Dados em memória (mantidos em sync com Firebase)
let periodos_cc = [];
let periodos_ia = [];

// ── Firebase helpers ───────────────────────────────────────────
// Marca se o Firebase já respondeu pela primeira vez em cada tipo. Antes
// dessa resposta, "não tenho períodos" significa apenas "ainda não chegou"
// — nunca "não existe nada lá".
const _fbJaRespondeu = { cc: false, ia: false };

function _fbSave(tipo, data) {
    if (!window._db || !window._ref || !window._set) return;
    const lista = data || [];

    // Trava de segurança: _set substitui o nó INTEIRO. Gravar uma lista
    // vazia antes de saber o que já existe no servidor apagaria os dados de
    // todo mundo — foi exatamente o que acontecia ao abrir o sistema num PC
    // novo, onde o array ainda estava vazio esperando a resposta.
    if (!lista.length && !_fbJaRespondeu[tipo]) {
        console.warn('[Firebase] Gravação vazia de "' + tipo + '" bloqueada — os dados ainda não carregaram.');
        return;
    }

    const r   = window._ref(window._db, FB_PATH + '/' + tipo);
    const obj = {};
    lista.forEach(p => { if (p && p.id) obj[p.id] = p; });
    window._set(r, obj).catch(e => console.warn('[Firebase] Erro ao salvar:', e));
}

function _fbListen(tipo) {
    if (!window._db || !window._ref || !window._onValue) return;
    const r = window._ref(window._db, FB_PATH + '/' + tipo);
    window._onValue(r, snap => {
        const val = snap.val();
        const arr = val ? Object.values(val).filter(Boolean) : [];
        _fbJaRespondeu[tipo] = true;   // a partir daqui, vazio é vazio de verdade
        // Cache local (fallback offline)
        try { localStorage.setItem(tipo === 'ia' ? STORAGE_KEY_IA : STORAGE_KEY_CC, JSON.stringify(arr)); } catch(e) {}
        // Atualiza arrays globais
        if (tipo === 'cc') { periodos_cc = arr; if (dashTipo === 'cc') periodos = arr; }
        else               { periodos_ia = arr; if (dashTipo === 'ia') periodos = arr; }
        // Re-renderiza
        if (document.getElementById('tabela-cc-body')) renderSpreadsheet();
        const dashSec = document.getElementById('dashboard');
        if (dashTipo === tipo && dashSec && dashSec.classList.contains('active')) {
            atualizarFiltroSelects();
            renderDashboard();
        }
    });
}

function _fbInitListeners() {
    _fbListen('cc');
    _fbListen('ia');
    _migrarFinanceiroAntigo();
    _fbListenFinanceiro('cc');
    _fbListenFinanceiro('ia');
}

// Migração única: a Projeção Financeira nasceu com 1 nó só (relatorios_lamic/
// financeiro) antes de virar CC/IA separados. Se ainda tiver algo salvo lá
// (ex.: a cotação/modo da API que já foi configurado) e financeiro_cc ainda
// não existir, copia pra financeiro_cc — não sobrescreve nada, não apaga o
// nó antigo, só evita perder o que já tinha sido configurado.
function _migrarFinanceiroAntigo() {
    if (!window._db || !window._ref || !window._get || !window._set) return;
    const rOld = window._ref(window._db, FB_PATH + '/financeiro');
    window._get(rOld).then(snapOld => {
        const old = snapOld.val();
        if (!old) return;
        const rNewCC = window._ref(window._db, FB_PATH + '/financeiro_cc');
        window._get(rNewCC).then(snapNew => {
            if (snapNew.val()) return;   // financeiro_cc já tem dado — não mexe
            window._set(rNewCC, old).catch(e => console.warn('[Firebase] Erro ao migrar financeiro antigo:', e));
        }).catch(() => {});
    }).catch(() => {});
}

// ============================================================
// PROJEÇÃO FINANCEIRA — Faturamento x Meta + Projeção de Custo API
// ============================================================
// Dados SEPARADOS por CC/IA (mesmo padrão de periodos_cc/periodos_ia),
// guardados em relatorios_lamic/financeiro_cc e /financeiro_ia:
//   valores: { <tipo>: { 'AAAA-MM': número } }   — faturamento, exames, ou
//            qualquer tipo personalizado criado junto de uma meta.
//   metas:   { <id>: {...} }                     — ver novaMetaForm()/salvarMetaFin().
//   apiCost: { modoAtivo, dolarCotacao, precoPorMsgBRL, antigo: {'AAAA-MM': US$} }
// financeiroData é um PONTEIRO pro objeto do tipo ativo (troca junto do
// dashTipo, igual "periodos"); _financeiroTipoAtivo diz pra qual dos dois nós
// do Firebase as próximas escritas (_fbSet*) vão — normalmente igual a
// dashTipo, mas o painel de Metas em "Inserir Dados" pode apontar pro outro
// tipo mesmo com o dashboard mostrando o outro (os dois cards CC/IA de lá
// ficam visíveis ao mesmo tempo, sem depender de qual dashboard está aberto).
// vinculos: { <slot>: <id da meta> } — qual meta está ANEXADA a cada card/
// gráfico (slot = 'faturamento' | 'apicost' | 'eficiencia'). Controlado
// explicitamente pelo botão Metas de cada card (anexarMeta/desanexarMeta);
// sem vínculo salvo ainda, os gráficos caem no fallback de conveniência
// (meta mais recente do tipo esperado — ver _metaDoSlot).
function _novoFinanceiroVazio() {
    return { valores: {}, metas: {}, vinculos: {}, apiCost: { modoAtivo: 'antigo', dolarCotacao: 5.40, precoPorMsgBRL: 0.035, pctEmpresa: 50, antigo: {} } };
}
let financeiroData_cc  = _novoFinanceiroVazio();
let financeiroData_ia  = _novoFinanceiroVazio();
let financeiroData     = financeiroData_cc;   // ponteiro pro tipo ativo do dashboard
let _financeiroTipoAtivo = 'cc';              // pra onde os _fbSet* miram agora

function _fbListenFinanceiro(tipo) {
    if (!window._db || !window._ref || !window._onValue) return;
    const r = window._ref(window._db, FB_PATH + '/financeiro_' + tipo);
    window._onValue(r, snap => {
        const val = snap.val() || {};
        const alvo = (tipo === 'ia') ? financeiroData_ia : financeiroData_cc;
        alvo.valores  = val.valores  || {};
        alvo.metas    = val.metas    || {};
        alvo.vinculos = val.vinculos || {};
        alvo.apiCost = Object.assign(
            { modoAtivo: 'antigo', dolarCotacao: 5.40, precoPorMsgBRL: 0.035, pctEmpresa: 50, antigo: {} },
            val.apiCost || {}
        );
        // Só reflete nos botões/telas se o tipo que chegou é o que está sendo visto agora
        if (dashTipo === tipo) {
            const btnAntigo = document.getElementById('api-modo-antigo');
            const btnNovo   = document.getElementById('api-modo-novo');
            if (btnAntigo && btnNovo) {
                btnAntigo.classList.toggle('active', alvo.apiCost.modoAtivo !== 'novo');
                btnNovo.classList.toggle('active', alvo.apiCost.modoAtivo === 'novo');
            }
            const dashSec = document.getElementById('dashboard');
            if (dashSec && dashSec.classList.contains('active')) renderProjecaoFinanceira();
        }
        // Painel de Metas em "Inserir Dados" (os 2 cards ficam visíveis sempre,
        // independente do dashboard ativo) — atualiza o painel desse tipo se existir.
        if (typeof renderMetasEntradaTab === 'function') renderMetasEntradaTab(tipo);
    });
}

function _anoMesKey(ano, mes) { return `${ano}-${String(mes).padStart(2, '0')}`; }

function _valorNoMes(tipo, ano, mes) {
    // "mensagens" não é lançado manualmente aqui — vem direto do período
    // (mesmo campo "Total de Mensagens" já preenchido no CC/IA) - meta de
    // reduzir volume trocado usa o dado que já existe, sem duplicar entrada.
    // Lê do array do tipo FINANCEIRO ativo no momento (não necessariamente o
    // dashTipo do dashboard — pode ser o tipo aberto no painel de Metas).
    if (tipo === 'mensagens') {
        const src = (_financeiroTipoAtivo === 'ia') ? periodos_ia : periodos_cc;
        const p = src.find(pp => pp.tipo === 'mes' && pp.ano === ano && pp.mes === mes);
        return (p && p.mensagens) ? parseFloat(p.mensagens) : null;
    }
    const v = (financeiroData.valores[tipo] || {})[_anoMesKey(ano, mes)];
    return (v == null) ? null : parseFloat(v);
}

function _fbSetValor(tipo, ano, mes, valor) {
    financeiroData.valores[tipo] = financeiroData.valores[tipo] || {};
    financeiroData.valores[tipo][_anoMesKey(ano, mes)] = valor;
    if (!window._db || !window._ref || !window._set) return;
    window._set(window._ref(window._db, `${FB_PATH}/financeiro_${_financeiroTipoAtivo}/valores/${tipo}/${_anoMesKey(ano, mes)}`), valor)
        .catch(e => console.warn('[Firebase] Erro ao salvar valor:', e));
}

function _fbRemoveValor(tipo, ano, mes) {
    if (financeiroData.valores[tipo]) delete financeiroData.valores[tipo][_anoMesKey(ano, mes)];
    if (!window._db || !window._ref || !window._remove) return;
    window._remove(window._ref(window._db, `${FB_PATH}/financeiro_${_financeiroTipoAtivo}/valores/${tipo}/${_anoMesKey(ano, mes)}`))
        .catch(e => console.warn('[Firebase] Erro ao remover valor:', e));
}

function _fbSetMeta(meta) {
    if (!window._db || !window._ref || !window._set) return;
    window._set(window._ref(window._db, `${FB_PATH}/financeiro_${_financeiroTipoAtivo}/metas/${meta.id}`), meta)
        .catch(e => console.warn('[Firebase] Erro ao salvar meta:', e));
}

function _fbRemoveMeta(id) {
    if (!window._db || !window._ref || !window._remove) return;
    window._remove(window._ref(window._db, `${FB_PATH}/financeiro_${_financeiroTipoAtivo}/metas/${id}`))
        .catch(e => console.warn('[Firebase] Erro ao remover meta:', e));
}

// Anexa (ou remove, com metaId null) a meta atrelada a um slot (card/gráfico).
function _fbSetVinculo(slot, metaId) {
    financeiroData.vinculos = financeiroData.vinculos || {};
    if (metaId) financeiroData.vinculos[slot] = metaId; else delete financeiroData.vinculos[slot];
    if (!window._db || !window._ref || !window._set) return;
    window._set(window._ref(window._db, `${FB_PATH}/financeiro_${_financeiroTipoAtivo}/vinculos/${slot}`), metaId || null)
        .catch(e => console.warn('[Firebase] Erro ao salvar vínculo de meta:', e));
}

// Meta anexada a um slot. Sem vínculo salvo ainda, cai no fallback de
// conveniência (meta mais recente do tipo esperado) pra quem nunca usou o
// botão Anexar — nada quebra pra quem já tinha meta cadastrada antes disso.
function _metaDoSlot(slot, tipoFallback) {
    const id = financeiroData.vinculos && financeiroData.vinculos[slot];
    if (id && financeiroData.metas[id]) return financeiroData.metas[id];
    return tipoFallback ? _metaAtivaDoTipo(tipoFallback) : null;
}

function _fbSetApiCost(partial) {
    if (!window._db || !window._ref || !window._set) return;
    Object.assign(financeiroData.apiCost, partial);
    window._set(window._ref(window._db, `${FB_PATH}/financeiro_${_financeiroTipoAtivo}/apiCost`), financeiroData.apiCost)
        .catch(e => console.warn('[Firebase] Erro ao salvar apiCost:', e));
}

function _fbSetApiCostAntigo(ano, mes, valorUSD) {
    if (!window._db || !window._ref || !window._set) return;
    window._set(window._ref(window._db, `${FB_PATH}/financeiro_${_financeiroTipoAtivo}/apiCost/antigo/${_anoMesKey(ano, mes)}`), valorUSD)
        .catch(e => console.warn('[Firebase] Erro ao salvar gasto API:', e));
}

// Todos os tipos de meta conhecidos (faturamento/exames sempre aparecem, mesmo
// sem meta cadastrada ainda — pra já poder lançar valor neles).
function _tiposDeMetaConhecidos() {
    const set = new Set(['faturamento', 'exames']);
    Object.values(financeiroData.metas || {}).forEach(m => { if (m.tipo) set.add(m.tipo); });
    return [...set];
}

function _labelTipoMeta(tipo) {
    if (tipo === 'faturamento') return 'Faturamento';
    if (tipo === 'exames') return 'Exames';
    if (tipo === 'mensagens') return 'Mensagens';
    const m = Object.values(financeiroData.metas || {}).find(m => m.tipo === tipo);
    return m ? (m.tipoLabel || m.nome || tipo) : tipo;
}

// Cor padrão da linha de meta no gráfico, por tipo — usada quando a meta
// ainda não tem cor própria salva (metas antigas) ou como sugestão ao criar.
function _corPadraoTipoMeta(tipo) {
    if (tipo === 'faturamento') return '#059669';
    if (tipo === 'mensagens')   return '#dc2626';
    if (tipo === 'exames')      return '#7c3aed';
    return '#2563eb';
}

// Meta ATIVA de um tipo (assume 1 meta ativa por tipo — a mais recente cadastrada)
function _metaAtivaDoTipo(tipo) {
    const lista = Object.values(financeiroData.metas || {})
        .filter(m => m.tipo === tipo && m.ativa !== false)
        .sort((a, b) => (b.criadoEm || 0) - (a.criadoEm || 0));
    return lista[0] || null;
}

// Valor de base (referência) pra meta em % — mês anterior, mesmo mês do ano
// passado, ou um valor manual fixo.
function _valorBaseMeta(meta, ano, mes) {
    if (!meta) return null;
    if (meta.baseRef === 'manual') return (meta.valorBaseManual != null) ? parseFloat(meta.valorBaseManual) : null;
    if (meta.baseRef === 'mesmo_mes_ano_passado') return _valorNoMes(meta.tipo, ano - 1, mes);
    let am = mes - 1, ay = ano;
    if (am < 1) { am = 12; ay--; }
    return _valorNoMes(meta.tipo, ay, am);
}

// Alvo da meta para um mês específico — encadeia o auto-incremento: anda mês a
// mês desde a criação da meta, e cada vez que o realizado bateu o alvo daquele
// mês, o próximo alvo fica ainda mais exigente na MESMA direção
// (aumentar → sobe mais; diminuir → cai mais), autoIncrementoPct% sozinho.
function _metaAlvoParaMes(meta, ano, mes) {
    if (!meta) return null;
    const dir = meta.direcao === 'diminuir' ? 'diminuir' : 'aumentar';
    const alvoBase = (ay, am) => {
        if (meta.modoAlvo === 'percentual') {
            const base = _valorBaseMeta(meta, ay, am);
            if (base == null) return null;
            const pct = (parseFloat(meta.valorAlvo) || 0) / 100;
            return dir === 'diminuir' ? base * (1 - pct) : base * (1 + pct);
        }
        return parseFloat(meta.valorAlvo) || 0;
    };
    const inc = parseFloat(meta.autoIncrementoPct) || 0;
    if (!inc) return alvoBase(ano, mes);

    const criado = meta.criadoEm ? new Date(meta.criadoEm) : new Date();
    let ay = criado.getFullYear(), am = criado.getMonth() + 1;
    let alvoAtual = alvoBase(ay, am);
    if (alvoAtual == null) return null;
    let guard = 0;
    while ((ay < ano || (ay === ano && am < mes)) && guard < 600) {
        const realizado = _valorNoMes(meta.tipo, ay, am);
        const bateu = realizado != null && alvoAtual != null &&
            (dir === 'diminuir' ? realizado <= alvoAtual : realizado >= alvoAtual);
        if (bateu) {
            alvoAtual = dir === 'diminuir' ? alvoAtual * (1 - inc / 100) : alvoAtual * (1 + inc / 100);
        }
        am++; if (am > 12) { am = 1; ay++; }
        guard++;
    }
    return alvoAtual;
}

// Status da meta num mês: 'batida' · 'perto' (>=85% do caminho) · 'falta' · 'sem-dado'.
// Metas "diminuir" (ex.: reduzir mensagens) invertem a lógica — bate quando o
// realizado fica IGUAL OU ABAIXO do alvo, e o % mede o quanto da redução
// necessária (base → alvo) já foi percorrido.
function _metaStatus(meta, ano, mes) {
    if (!meta) return { status: 'sem-dado', pct: null, alvo: null, atual: null };
    const dir   = meta.direcao === 'diminuir' ? 'diminuir' : 'aumentar';
    const alvo  = _metaAlvoParaMes(meta, ano, mes);
    const atual = _valorNoMes(meta.tipo, ano, mes);
    if (alvo == null || atual == null) return { status: 'sem-dado', pct: null, alvo, atual };

    let pct, status;
    if (dir === 'diminuir') {
        const base = _valorBaseMeta(meta, ano, mes);
        if (base != null && base > alvo) {
            pct = ((base - atual) / (base - alvo)) * 100;
        } else {
            pct = atual > 0 ? (alvo / atual) * 100 : (atual <= alvo ? 100 : 0);
        }
        status = atual <= alvo ? 'batida' : pct >= 85 ? 'perto' : 'falta';
    } else {
        pct = alvo > 0 ? (atual / alvo) * 100 : 0;
        status = pct >= 100 ? 'batida' : pct >= 85 ? 'perto' : 'falta';
    }
    return { status, pct, alvo, atual };
}

// Eficiência financeira = faturamento ÷ eficiência (msgs/atendimento). Quanto
// MENOR o msgs/atendimento (mais eficiente no atendimento) e MAIOR o
// faturamento, MAIOR a eficiência financeira.
function _eficienciaFinanceira(p, faturamento) {
    const ef = calcEficiencia(p);
    if (!ef.hasData || faturamento == null) return null;
    return faturamento / ef.index;
}

function fBRL(v) {
    if (v == null || isNaN(v)) return '—';
    return 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ── Custo com a API oficial (Meta/WhatsApp) ─────────────────────
function _custoApiAntigo(ano, mes) {
    const usd = (financeiroData.apiCost.antigo || {})[_anoMesKey(ano, mes)];
    if (usd == null) return null;
    return parseFloat(usd) * (financeiroData.apiCost.dolarCotacao || 0);
}

// Estimativa do modelo novo (vigente a partir de 01/10/2026, confirmado pela
// documentação oficial da Meta — cobrança POR MENSAGEM, não mais por
// conversa/template. O valor final por mensagem só é publicado pela Meta até
// 01/09/2026 — R$0,035 aqui é o valor preliminar informado, editável a
// qualquer momento).
// Só é cobrada a mensagem de atendimento ENVIADA PELA EMPRESA (a recebida do
// cliente nunca é cobrada, nem hoje nem no modelo novo). Como a planilha só
// tem o total de mensagens trocadas (sem separar quem enviou), usa um %
// configurável do total como proxy de "mensagens da empresa" — 50% por
// padrão (conversa tende a ir e voltar), ajustável em "＋ Gasto US$"
// conforme o padrão real de conversa da equipe.
function _custoApiNovoEstimado(p) {
    if (!p || !p.mensagens) return null;
    const pct = (financeiroData.apiCost.pctEmpresa != null ? financeiroData.apiCost.pctEmpresa : 50) / 100;
    return p.mensagens * pct * (financeiroData.apiCost.precoPorMsgBRL || 0.035);
}

// ── Render: os 2 cards da Projeção Financeira ───────────────────
function renderProjecaoFinanceira() {
    // Ressincroniza defensivamente com o dashTipo atual — o painel de Metas em
    // "Inserir Dados" pode ter apontado financeiroData pro OUTRO tipo por
    // último; o dashboard sempre precisa refletir o tipo que está na tela.
    financeiroData = (dashTipo === 'ia') ? financeiroData_ia : financeiroData_cc;
    _financeiroTipoAtivo = dashTipo;
    chartFaturamento();
    chartApiCost();
}

function chartFaturamento() {
    destroyChart('faturamento');
    const ctx = getCtx('chart-faturamento');
    const badge = document.getElementById('fat-status-badge');
    if (!ctx) return;

    const ano   = filtro.ano || new Date().getFullYear();
    const meses = getPeriodsForMesComparacao(ano);
    const meta  = _metaDoSlot('faturamento', 'faturamento');

    const labels   = meses.map(item => MESES_ABR[item.mes - 1]);
    const fatData  = meses.map(item => _valorNoMes('faturamento', ano, item.mes));
    const metaData = meses.map(item => meta ? _metaAlvoParaMes(meta, ano, item.mes) : null);

    const barColors = meses.map((item, i) => {
        const v = fatData[i], m = metaData[i];
        if (v == null || m == null) return '#94a3b8';
        if (v >= m) return '#059669';
        if (v >= m * 0.85) return '#d97706';
        return '#dc2626';
    });

    const st = meta ? _metaStatus(meta, filtro.ano, filtro.mes) : { status: 'sem-dado', pct: null };
    if (badge) {
        badge.className = 'proj-fin-status st-' + (st.status === 'sem-dado' ? 'semdado' : st.status);
        badge.textContent = !meta ? 'Nenhuma meta cadastrada'
            : st.status === 'sem-dado' ? 'Sem dado no período'
            : st.status === 'batida' ? `Meta batida (${st.pct.toFixed(0)}%)`
            : st.status === 'perto'  ? `Perto de bater (${st.pct.toFixed(0)}%)`
            : `Falta bater (${st.pct.toFixed(0)}%)`;
    }

    charts['faturamento'] = new Chart(ctx, {
        data: {
            labels,
            datasets: [
                { type: 'bar',  label: 'Faturamento', data: fatData,  backgroundColor: barColors, borderRadius: 6, borderSkipped: false, order: 2 },
                { type: 'line', label: 'Meta',         data: metaData, borderColor: '#2563eb', borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHitRadius: 0, fill: false, spanGaps: true, order: 1 }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: true, labels: { color: '#475569', font: { size: 11 }, boxWidth: 14 } },
                tooltip: { callbacks: { label: ctx => ctx.raw == null ? ` ${ctx.dataset.label}: sem dado` : ` ${ctx.dataset.label}: ${fBRL(ctx.raw)}` } }
            },
            scales: {
                y: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b', callback: v => fBRL(v) }, beginAtZero: true },
                x: { grid: { display: false }, ticks: { color: '#475569' } }
            }
        }
    });
}

function chartApiCost() {
    destroyChart('apicost');
    const ctx = getCtx('chart-apicost');
    if (!ctx) return;

    const ano   = filtro.ano || new Date().getFullYear();
    const meses = getPeriodsForMesComparacao(ano);
    const labels     = meses.map(item => MESES_ABR[item.mes - 1]);
    const antigoData = meses.map(item => _custoApiAntigo(ano, item.mes));
    const novoData   = meses.map(item => _custoApiNovoEstimado(item.p));

    charts['apicost'] = new Chart(ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [
                { label: 'Modelo Antigo (real)', data: antigoData, backgroundColor: 'rgba(37,99,235,0.75)', borderRadius: 5 },
                { label: 'Modelo Novo (estimado, a partir de out/2026)', data: novoData, backgroundColor: 'rgba(217,119,6,0.75)', borderRadius: 5 }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: true, labels: { color: '#475569', font: { size: 10 }, boxWidth: 12 } },
                tooltip: { callbacks: { label: ctx => ctx.raw == null ? ` ${ctx.dataset.label}: sem dado` : ` ${ctx.dataset.label}: ${fBRL(ctx.raw)}` } }
            },
            scales: {
                y: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b', callback: v => fBRL(v) }, beginAtZero: true },
                x: { grid: { display: false }, ticks: { color: '#475569' } }
            }
        }
    });
}

function setApiModo(modo) {
    _fbSetApiCost({ modoAtivo: modo });
    const btnA = document.getElementById('api-modo-antigo'), btnN = document.getElementById('api-modo-novo');
    if (btnA) btnA.classList.toggle('active', modo !== 'novo');
    if (btnN) btnN.classList.toggle('active', modo === 'novo');
    // se o pop-up de auditoria da API estiver aberto, atualiza ele na hora
    // (sem esperar o round-trip do Firebase) — inclusive os botões de lá.
    const modal = document.getElementById('audit-apicost-modal');
    if (modal && modal.style.display !== 'none') {
        financeiroData.apiCost.modoAtivo = modo;
        _atualizarAuditApiCabecalho();
    }
}

// ── Modal: Metas (lista + formulário de nova/editar) ────────────
// Aberto a partir do botão "Metas" de um card do dashboard — sempre o tipo
// (CC/IA) que está sendo visto na hora. Cadastro em si fica em "Inserir
// Dados"; aqui é onde se ANEXA uma meta já cadastrada àquele card/gráfico
// específico (slot: 'faturamento' | 'apicost' | 'eficiencia'), sem opção de
// criar/editar/excluir por aqui.
let _metaModalSlot = null;
function abrirMetaModal(slot) {
    financeiroData = (dashTipo === 'ia') ? financeiroData_ia : financeiroData_cc;
    _financeiroTipoAtivo = dashTipo;
    _metaModalSlot = slot || null;
    renderListaMetas(true);
    document.getElementById('mf-form-card').style.display  = 'none';
    document.getElementById('mf-lista-card').style.display = '';
    document.getElementById('meta-modal-fin').style.display = 'flex';
}

// Aberto a partir da aba "Metas" de um dos cards (CC/IA) em Inserir Dados —
// aqui sim é onde se cadastra/edita/exclui, tipo explícito, independe de
// qual dashboard estiver ativo (nunca em modo "anexar").
function abrirMetaModalEntrada(tipo) {
    financeiroData = (tipo === 'ia') ? financeiroData_ia : financeiroData_cc;
    _financeiroTipoAtivo = tipo;
    _metaModalSlot = null;
    renderListaMetas(false);
    document.getElementById('mf-form-card').style.display  = 'none';
    document.getElementById('mf-lista-card').style.display = '';
    document.getElementById('meta-modal-fin').style.display = 'flex';
}

// Anexa/desanexa a meta de um slot — chamado pelos botões da lista quando o
// modal foi aberto a partir de um card do dashboard (_metaModalSlot setado).
function anexarMeta(slot, metaId) {
    _fbSetVinculo(slot, metaId);
    renderListaMetas(true);
    const dashSec = document.getElementById('dashboard');
    if (dashSec && dashSec.classList.contains('active')) renderProjecaoFinanceira();
}
function desanexarMeta(slot) {
    _fbSetVinculo(slot, null);
    renderListaMetas(true);
    const dashSec = document.getElementById('dashboard');
    if (dashSec && dashSec.classList.contains('active')) renderProjecaoFinanceira();
}

// Lista dentro do MODAL (#mf-lista) — sempre reflete o tipo ativo no momento
// (setado por abrirMetaModal/abrirMetaModalEntrada logo antes de chamar aqui).
// somenteLeitura: esconde "+ Nova Meta" e os botões Editar/Excluir — usado
// quando o modal foi aberto a partir do dashboard (só consulta/anexa).
function renderListaMetas(somenteLeitura) {
    _renderMetasListInto('mf-lista', _financeiroTipoAtivo, !!somenteLeitura, _metaModalSlot);
    const novaBtn = document.getElementById('mf-nova-meta-btn');
    const hint    = document.getElementById('mf-lista-hint');
    const titulo  = document.getElementById('mf-lista-titulo');
    if (novaBtn) novaBtn.style.display = somenteLeitura ? 'none' : '';
    if (hint) {
        hint.style.display = somenteLeitura ? '' : 'none';
        hint.innerHTML = _metaModalSlot
            ? 'Clique em <strong>Anexar</strong> pra vincular uma meta a este gráfico. Cadastro de novas metas fica em <strong>Inserir Dados</strong> → aba <strong>Metas</strong>.'
            : 'As metas são cadastradas em <strong>Inserir Dados</strong> → aba <strong>Metas</strong> do card CC ou IA. Aqui é só consulta.';
    }
    if (titulo) titulo.textContent = _metaModalSlot
        ? `Anexar meta — ${(_financeiroTipoAtivo || 'cc').toUpperCase()}`
        : `Metas cadastradas — ${(_financeiroTipoAtivo || 'cc').toUpperCase()}`;
}

// Painel INLINE de Metas dentro de cada card de Inserir Dados — só troca o
// ponteiro global pelo tempo da própria renderização (síncrona) e devolve
// como estava, pra não bagunçar o que o dashboard ou o modal estejam usando.
// Aqui sempre com CRUD completo (é o lugar de cadastro).
function renderMetasEntradaTab(tipo) {
    const container = document.getElementById('metas-lista-' + tipo);
    if (!container) return;
    const prevData = financeiroData, prevTipo = _financeiroTipoAtivo;
    financeiroData = (tipo === 'ia') ? financeiroData_ia : financeiroData_cc;
    _financeiroTipoAtivo = tipo;
    _renderMetasListInto('metas-lista-' + tipo, tipo, false);
    financeiroData = prevData;
    _financeiroTipoAtivo = prevTipo;
}

// Renderiza a lista de metas de financeiroData (já apontado pro tipo certo
// por quem chamou) dentro de containerId; os botões Editar/Excluir carregam
// o tipo explícito, pra funcionar mesmo clicados fora de uma sessão já aberta
// (ex.: direto do painel inline, sem passar por abrirMetaModal*).
// slot: quando setado (aberto a partir de um card do dashboard), troca os
// botões Editar/Excluir por Anexar/Remover, vinculando a meta àquele slot.
function _renderMetasListInto(containerId, tipo, somenteLeitura, slot) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const metas = Object.values(financeiroData.metas || {}).sort((a, b) => (b.criadoEm || 0) - (a.criadoEm || 0));
    if (!metas.length) {
        el.innerHTML = '<div class="empty-state" style="padding:14px;"><div class="empty-state-text">Nenhuma meta cadastrada</div></div>';
        return;
    }
    const anexadaId = slot ? (financeiroData.vinculos && financeiroData.vinculos[slot]) : null;
    el.innerHTML = metas.map(m => {
        const st = _metaStatus(m, filtro.ano, filtro.mes);
        const pctTxt = st.pct != null ? st.pct.toFixed(0) + '%' : '—';
        const sinal = m.direcao === 'diminuir' ? '-' : '+';
        const alvoTxt = m.modoAlvo === 'percentual' ? `${sinal}${m.valorAlvo}%` : (m.tipo === 'exames' || m.tipo === 'mensagens' ? fNum(m.valorAlvo) : fBRL(m.valorAlvo));
        const anexada = slot && anexadaId === m.id;
        let acoes;
        if (slot) {
            acoes = anexada
                ? `<div class="meta-list-actions"><span class="meta-anexada-tag">✓ Anexada</span><button class="btn-secondary" style="padding:4px 8px;font-size:.72rem;" onclick="desanexarMeta('${slot}')">Remover</button></div>`
                : `<div class="meta-list-actions"><button class="btn-primary" style="padding:4px 10px;font-size:.72rem;" onclick="anexarMeta('${slot}','${m.id}')">Anexar</button></div>`;
        } else {
            acoes = somenteLeitura ? '' : `
            <div class="meta-list-actions">
                <button class="btn-secondary" style="padding:4px 8px;font-size:.72rem;" onclick="editarMeta('${m.id}','${tipo}')">Editar</button>
                <button class="btn-secondary" style="padding:4px 8px;font-size:.72rem;color:#dc2626;" onclick="excluirMeta('${m.id}','${tipo}')">Excluir</button>
            </div>`;
        }
        const cor = m.cor || _corPadraoTipoMeta(m.tipo);
        return `<div class="meta-list-item${anexada ? ' meta-list-item-anexada' : ''}">
            <div class="meta-list-info">
                <strong><span class="meta-cor-dot" style="background:${escAttr(cor)}"></span>${escHtml(m.nome)}</strong>
                <span>${escHtml(_labelTipoMeta(m.tipo))} · ${m.periodicidade === 'anual' ? 'Anual' : 'Mensal'} · alvo ${alvoTxt}${m.autoIncrementoPct ? ' · auto +' + m.autoIncrementoPct + '%' : ''}</span>
            </div>
            <span class="proj-fin-status st-${st.status === 'sem-dado' ? 'semdado' : st.status}" style="margin:0;">${pctTxt}</span>
            ${acoes}
        </div>`;
    }).join('');
}

// Toggle Dados/Metas de um card (CC ou IA) em Inserir Dados.
function setEntradaView(tipo, view) {
    document.getElementById('ev-' + tipo + '-dados').classList.toggle('active', view === 'dados');
    document.getElementById('ev-' + tipo + '-metas').classList.toggle('active', view === 'metas');
    document.getElementById('entrada-dados-' + tipo).style.display = view === 'dados' ? '' : 'none';
    document.getElementById('entrada-metas-' + tipo).style.display = view === 'metas' ? '' : 'none';
    if (view === 'metas') renderMetasEntradaTab(tipo);
}

function novaMetaForm() {
    document.getElementById('mf-form-titulo').textContent = 'Nova Meta';
    document.getElementById('mf-id').value = '';
    document.getElementById('mf-tipo').value = 'faturamento';
    document.getElementById('mf-tipo-custom-group').style.display = 'none';
    document.getElementById('mf-tipo-custom').value = '';
    document.getElementById('mf-nome').value = 'Meta de Faturamento';
    document.getElementById('mf-cor').value = _corPadraoTipoMeta('faturamento');
    document.getElementById('mf-periodicidade').value = 'mensal';
    document.getElementById('mf-direcao').value = 'aumentar';
    document.getElementById('mf-modo').value = 'valor';
    document.getElementById('mf-valor').value = '';
    document.getElementById('mf-base').value = 'mes_anterior';
    document.getElementById('mf-base-manual').value = '';
    document.getElementById('mf-autoinc').value = '';
    onMetaModoChange();
    document.getElementById('mf-lista-card').style.display = 'none';
    document.getElementById('mf-form-card').style.display  = '';
}

function cancelarMetaForm() {
    document.getElementById('mf-form-card').style.display  = 'none';
    document.getElementById('mf-lista-card').style.display = '';
    renderListaMetas();
}

// tipo é opcional: só é preciso quando chamado FORA de uma sessão de modal já
// aberta (ex.: direto do painel inline de Metas em Inserir Dados) — garante
// que financeiroData aponta pro tipo certo antes de ler a meta, e abre o
// modal (que nesse caso ainda está fechado).
function editarMeta(id, tipo) {
    if (tipo) { financeiroData = (tipo === 'ia') ? financeiroData_ia : financeiroData_cc; _financeiroTipoAtivo = tipo; }
    const m = financeiroData.metas[id]; if (!m) return;
    const tipoConhecido = (m.tipo === 'faturamento' || m.tipo === 'exames' || m.tipo === 'mensagens');
    document.getElementById('mf-form-titulo').textContent = 'Editar Meta';
    document.getElementById('mf-id').value = id;
    document.getElementById('mf-tipo').value = tipoConhecido ? m.tipo : '__novo__';
    document.getElementById('mf-tipo-custom-group').style.display = tipoConhecido ? 'none' : '';
    document.getElementById('mf-tipo-custom').value = tipoConhecido ? '' : m.tipo;
    document.getElementById('mf-nome').value = m.nome || '';
    document.getElementById('mf-cor').value = m.cor || _corPadraoTipoMeta(m.tipo);
    document.getElementById('mf-periodicidade').value = m.periodicidade || 'mensal';
    document.getElementById('mf-direcao').value = m.direcao === 'diminuir' ? 'diminuir' : 'aumentar';
    document.getElementById('mf-modo').value = m.modoAlvo || 'valor';
    document.getElementById('mf-valor').value = (m.valorAlvo != null) ? m.valorAlvo : '';
    document.getElementById('mf-base').value = m.baseRef || 'mes_anterior';
    document.getElementById('mf-base-manual').value = (m.valorBaseManual != null) ? m.valorBaseManual : '';
    document.getElementById('mf-autoinc').value = (m.autoIncrementoPct != null) ? m.autoIncrementoPct : '';
    onMetaModoChange();
    document.getElementById('mf-lista-card').style.display = 'none';
    document.getElementById('mf-form-card').style.display  = '';
    document.getElementById('meta-modal-fin').style.display = 'flex';
}

function excluirMeta(id, tipo) {
    if (tipo) { financeiroData = (tipo === 'ia') ? financeiroData_ia : financeiroData_cc; _financeiroTipoAtivo = tipo; }
    if (!confirm('Excluir esta meta? Essa ação não pode ser desfeita.')) return;
    _fbRemoveMeta(id);
    setTimeout(() => { renderListaMetas(); if (tipo) renderMetasEntradaTab(tipo); }, 200);
}

function onMetaTipoChange() {
    const v = document.getElementById('mf-tipo').value;
    document.getElementById('mf-tipo-custom-group').style.display = (v === '__novo__') ? '' : 'none';
    const nomeEl = document.getElementById('mf-nome');
    if (v === 'faturamento' && !nomeEl.value) nomeEl.value = 'Meta de Faturamento';
    if (v === 'exames' && !nomeEl.value) nomeEl.value = 'Meta de Exames';
    if (v === 'mensagens') {
        if (!nomeEl.value) nomeEl.value = 'Meta de Redução de Mensagens';
        document.getElementById('mf-direcao').value = 'diminuir';   // mensagens é sempre pra reduzir
    }
    document.getElementById('mf-cor').value = _corPadraoTipoMeta(v === '__novo__' ? 'personalizado' : v);
    onMetaModoChange();
}

function onMetaModoChange() {
    const isPct = document.getElementById('mf-modo').value === 'percentual';
    const isDiminuir = document.getElementById('mf-direcao').value === 'diminuir';
    const unidade = document.getElementById('mf-tipo').value === 'mensagens' ? 'mensagens' : 'R$ ou nº';
    document.getElementById('mf-valor-label').textContent = isPct
        ? `Valor alvo (% de ${isDiminuir ? 'redução' : 'crescimento'})`
        : `Valor alvo (${unidade})`;
    document.getElementById('mf-base-group').style.display = isPct ? '' : 'none';
    onMetaBaseChange();
}

function onMetaBaseChange() {
    const isPct = document.getElementById('mf-modo').value === 'percentual';
    const base  = isPct ? document.getElementById('mf-base').value : null;
    document.getElementById('mf-base-manual-group').style.display = (base === 'manual') ? '' : 'none';
}

// Slug simples (sem acento/espaço) pro tipo de meta personalizado
function _slugTipo(s) {
    // ̀-ͯ = faixa Unicode dos acentos combinantes (depois do normalize
    // NFD, "ç"/"ã" viram letra + acento separados; isso tira só o acento).
    const semAcento = String(s || '').trim().toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '');
    return semAcento.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'personalizado';
}

function salvarMetaFin() {
    let tipo = document.getElementById('mf-tipo').value;
    if (tipo === '__novo__') {
        const custom = document.getElementById('mf-tipo-custom').value;
        if (!custom || !custom.trim()) { alert('Informe o nome do novo tipo de meta.'); return; }
        tipo = _slugTipo(custom);
    }
    const nome = (document.getElementById('mf-nome').value || '').trim();
    if (!nome) { alert('Dê um nome para a meta.'); return; }
    const valor = parseFloat(document.getElementById('mf-valor').value);
    if (isNaN(valor)) { alert('Informe o valor alvo.'); return; }

    const id = document.getElementById('mf-id').value || gerarId();
    const existente = financeiroData.metas[id];
    const autoIncStr = document.getElementById('mf-autoinc').value;
    const baseManualStr = document.getElementById('mf-base-manual').value;

    const meta = {
        id, tipo, nome,
        cor: document.getElementById('mf-cor').value || _corPadraoTipoMeta(tipo),
        periodicidade: document.getElementById('mf-periodicidade').value,
        direcao: document.getElementById('mf-direcao').value === 'diminuir' ? 'diminuir' : 'aumentar',
        modoAlvo: document.getElementById('mf-modo').value,
        valorAlvo: valor,
        baseRef: document.getElementById('mf-base').value,
        valorBaseManual: baseManualStr ? parseFloat(baseManualStr) : null,
        autoIncrementoPct: autoIncStr ? parseFloat(autoIncStr) : null,
        ativa: true,
        criadoEm: existente ? existente.criadoEm : Date.now(),
        atualizadoEm: Date.now()
    };
    _fbSetMeta(meta);
    cancelarMetaForm();
}

// ── Modal: Valores lançados (faturamento/exames/tipo personalizado) ─
// Lista tudo que já foi lançado do tipo escolhido, com Editar/Excluir por
// linha, mais um botão pra lançar um novo mês. Aberto a partir do "＋
// Faturamento" do card Faturamento x Meta (tipoPreSel = 'faturamento').
function abrirValorModal(tipoPreSel) {
    const sel = document.getElementById('vf-tipo');
    const tipos = _tiposDeMetaConhecidos();
    sel.innerHTML = tipos.map(t => `<option value="${escAttr(t)}">${escHtml(_labelTipoMeta(t))}</option>`).join('');
    sel.value = tipoPreSel && tipos.includes(tipoPreSel) ? tipoPreSel : tipos[0];
    sel.onchange = _renderListaValoresFin;

    _renderListaValoresFin();
    document.getElementById('vf-lista-card').style.display = '';
    document.getElementById('vf-form-card').style.display  = 'none';
    document.getElementById('valor-modal-title').textContent = _labelTipoMeta(sel.value);
    document.getElementById('valor-modal-fin').style.display = 'flex';
}

// Todos os valores já lançados de um tipo, mais recente primeiro.
function _listaValoresDoTipo(tipo) {
    const obj = financeiroData.valores[tipo] || {};
    return Object.keys(obj).map(k => {
        const [ano, mes] = k.split('-').map(Number);
        return { ano, mes, valor: parseFloat(obj[k]) };
    }).sort((a, b) => (b.ano - a.ano) || (b.mes - a.mes));
}

function _renderListaValoresFin() {
    const tipo = document.getElementById('vf-tipo').value;
    const el = document.getElementById('vf-lista');
    const lista = _listaValoresDoTipo(tipo);
    const isQtd = (tipo === 'exames');
    document.getElementById('vf-lista-titulo').textContent = `Valores lançados — ${_labelTipoMeta(tipo)}`;
    document.getElementById('valor-modal-title').textContent = _labelTipoMeta(tipo);
    if (!lista.length) {
        el.innerHTML = '<div class="empty-state" style="padding:14px;"><div class="empty-state-text">Nenhum valor lançado ainda</div></div>';
        return;
    }
    el.innerHTML = lista.map(item => `<div class="meta-list-item">
        <div class="meta-list-info">
            <strong>${MESES_PT[item.mes - 1]}/${item.ano}</strong>
            <span>${isQtd ? fNum(item.valor) : fBRL(item.valor)}</span>
        </div>
        <div class="meta-list-actions">
            <button class="btn-secondary" style="padding:4px 8px;font-size:.72rem;" onclick="editarValorFin('${escAttr(tipo)}',${item.ano},${item.mes})">Editar</button>
            <button class="btn-secondary" style="padding:4px 8px;font-size:.72rem;color:#dc2626;" onclick="excluirValorFin('${escAttr(tipo)}',${item.ano},${item.mes})">Excluir</button>
        </div>
    </div>`).join('');
}

function novoValorForm() {
    const tipo = document.getElementById('vf-tipo').value;
    document.getElementById('vf-form-titulo').textContent = `Novo valor — ${_labelTipoMeta(tipo)}`;
    document.getElementById('vf-edit-key').value = '';
    const anoEl = document.getElementById('vf-ano'), mesEl = document.getElementById('vf-mes');
    anoEl.value = filtro.ano || new Date().getFullYear(); anoEl.disabled = false;
    mesEl.value = filtro.mes || (new Date().getMonth() + 1); mesEl.disabled = false;
    document.getElementById('vf-valor').value = '';
    document.getElementById('vf-valor-label').textContent = (tipo === 'exames') ? 'Valor (quantidade)' : 'Valor (R$)';
    document.getElementById('vf-lista-card').style.display = 'none';
    document.getElementById('vf-form-card').style.display  = '';
}

// Ano/mês ficam travados na edição — trocar o mês de um valor já lançado é,
// na prática, lançar em outro lugar; edição aqui é só o valor mesmo.
function editarValorFin(tipo, ano, mes) {
    document.getElementById('vf-tipo').value = tipo;
    document.getElementById('vf-form-titulo').textContent = `Editar valor — ${_labelTipoMeta(tipo)}`;
    document.getElementById('vf-edit-key').value = _anoMesKey(ano, mes);
    const anoEl = document.getElementById('vf-ano'), mesEl = document.getElementById('vf-mes');
    anoEl.value = ano; anoEl.disabled = true;
    mesEl.value = mes; mesEl.disabled = true;
    document.getElementById('vf-valor').value = _valorNoMes(tipo, ano, mes);
    document.getElementById('vf-valor-label').textContent = (tipo === 'exames') ? 'Valor (quantidade)' : 'Valor (R$)';
    document.getElementById('vf-lista-card').style.display = 'none';
    document.getElementById('vf-form-card').style.display  = '';
}

function cancelarValorForm() {
    document.getElementById('vf-form-card').style.display  = 'none';
    document.getElementById('vf-lista-card').style.display = '';
    _renderListaValoresFin();
}

function excluirValorFin(tipo, ano, mes) {
    if (!confirm(`Excluir o valor de ${MESES_PT[mes - 1]}/${ano}? Essa ação não pode ser desfeita.`)) return;
    _fbRemoveValor(tipo, ano, mes);
    _renderListaValoresFin();
    const dashSec = document.getElementById('dashboard');
    if (dashSec && dashSec.classList.contains('active')) renderProjecaoFinanceira();
}

function salvarValorFin() {
    const tipo  = document.getElementById('vf-tipo').value;
    const ano   = parseInt(document.getElementById('vf-ano').value);
    const mes   = parseInt(document.getElementById('vf-mes').value);
    const valor = parseFloat(document.getElementById('vf-valor').value);
    if (!ano || !mes || isNaN(valor)) { alert('Preencha ano, mês e valor.'); return; }
    _fbSetValor(tipo, ano, mes, valor);
    cancelarValorForm();
    const dashSec = document.getElementById('dashboard');
    if (dashSec && dashSec.classList.contains('active')) renderProjecaoFinanceira();
}

// ── Modal: Lançar Gasto com API — modelo antigo (US$) ───────────
function abrirValorApiModal() {
    const anoEl = document.getElementById('va-ano'), mesEl = document.getElementById('va-mes');
    anoEl.value = filtro.ano || new Date().getFullYear();
    mesEl.value = filtro.mes || (new Date().getMonth() + 1);
    document.getElementById('va-cotacao').value    = financeiroData.apiCost.dolarCotacao || 5.40;
    document.getElementById('va-preco-msg').value  = financeiroData.apiCost.precoPorMsgBRL != null ? financeiroData.apiCost.precoPorMsgBRL : 0.035;
    document.getElementById('va-pct-empresa').value = financeiroData.apiCost.pctEmpresa != null ? financeiroData.apiCost.pctEmpresa : 50;

    const refresh = () => {
        const a = parseInt(anoEl.value) || 0, m = parseInt(mesEl.value) || 0;
        const usd = (financeiroData.apiCost.antigo || {})[_anoMesKey(a, m)];
        document.getElementById('va-usd').value = (usd != null) ? usd : '';
    };
    anoEl.oninput = refresh; mesEl.onchange = refresh;
    refresh();

    document.getElementById('valor-api-modal').style.display = 'flex';
}

function salvarValorApi() {
    const ano        = parseInt(document.getElementById('va-ano').value);
    const mes        = parseInt(document.getElementById('va-mes').value);
    const usd        = parseFloat(document.getElementById('va-usd').value);
    const cotacao    = parseFloat(document.getElementById('va-cotacao').value);
    const precoMsg   = parseFloat(document.getElementById('va-preco-msg').value);
    const pctEmpresa = parseFloat(document.getElementById('va-pct-empresa').value);
    if (!ano || !mes || isNaN(usd)) { alert('Preencha ano, mês e valor gasto.'); return; }
    _fbSetApiCostAntigo(ano, mes, usd);
    const cfg = {};
    if (!isNaN(cotacao) && cotacao > 0) cfg.dolarCotacao = cotacao;
    if (!isNaN(precoMsg) && precoMsg >= 0) cfg.precoPorMsgBRL = precoMsg;
    if (!isNaN(pctEmpresa) && pctEmpresa >= 0 && pctEmpresa <= 100) cfg.pctEmpresa = pctEmpresa;
    if (Object.keys(cfg).length) _fbSetApiCost(cfg);
    fecharModalGenerico('valor-api-modal');
}

// ── Pop-ups de auditoria (mesma estética do "Tintas Compradas") ─
function abrirAuditFaturamento() {
    const p    = getPeriodoAtual();
    const ano  = filtro.ano, mes = filtro.mes;
    const meta = _metaDoSlot('faturamento', 'faturamento');
    const st   = meta ? _metaStatus(meta, ano, mes) : { status: 'sem-dado', pct: null, alvo: null, atual: null };
    const atual = _valorNoMes('faturamento', ano, mes);
    let amAnt = mes - 1, ayAnt = ano; if (amAnt < 1) { amAnt = 12; ayAnt--; }
    const anterior = _valorNoMes('faturamento', ayAnt, amAnt);

    document.getElementById('audit-fat-sub').textContent = meta
        ? `${meta.nome} · ${MESES_PT[mes - 1]}/${ano}`
        : `${MESES_PT[mes - 1]}/${ano} · nenhuma meta cadastrada ainda`;
    const tagEl = document.getElementById('audit-fat-tag');
    tagEl.textContent = st.status === 'batida' ? 'META BATIDA' : st.status === 'perto' ? 'PERTO DE BATER' : st.status === 'falta' ? 'FALTA BATER' : 'SEM DADO';
    tagEl.className = 'audit-side-tag st-' + st.status;
    document.getElementById('audit-fat-big').textContent = fBRL(atual);
    document.getElementById('audit-fat-meta').textContent = st.alvo != null ? fBRL(st.alvo) : '—';
    document.getElementById('audit-fat-pct').textContent = st.pct != null ? st.pct.toFixed(1) + '%' : '—';
    document.getElementById('audit-fat-ant').textContent = anterior != null ? fBRL(anterior) : '—';
    document.getElementById('audit-fat-autoinc').textContent = (meta && meta.autoIncrementoPct) ? `+${meta.autoIncrementoPct}% ao bater` : 'Não configurado';

    const ef = calcEficiencia(p);
    document.getElementById('audit-fat-ef').textContent = ef.hasData ? fNum(ef.index, 1) + ' msgs/atend.' : '—';
    const effin = _eficienciaFinanceira(p, atual);
    document.getElementById('audit-fat-effin').textContent = (effin != null) ? fBRL(effin) + ' /msg-atend.' : '—';

    const meses = getPeriodsForMesComparacao(ano);
    const fatSerie = meses.map(item => _valorNoMes('faturamento', ano, item.mes));
    const validos  = fatSerie.filter(v => v != null);
    const media    = validos.length ? validos.reduce((a, b) => a + b, 0) / validos.length : null;
    document.getElementById('audit-fat-media').textContent = media != null ? fBRL(media) : '—';
    const trend = _calcTrendLine(fatSerie);
    const trendValidos = trend.filter(v => v != null);
    document.getElementById('audit-fat-tend').textContent = (trendValidos.length >= 2)
        ? (trendValidos[trendValidos.length - 1] >= trendValidos[0] ? '▲ Em alta' : '▼ Em queda') : '—';
    const batidos = meta ? meses.filter(item => _metaStatus(meta, ano, item.mes).status === 'batida').length : null;
    document.getElementById('audit-fat-batidos').textContent = (batidos != null) ? `${batidos}/${meses.length}` : '—';

    _renderAuditFatChart(ano, meses, fatSerie, meta);
    document.getElementById('audit-faturamento-modal').style.display = 'flex';
}

function _renderAuditFatChart(ano, meses, fatSerie, meta) {
    destroyChart('auditFat');
    const ctx = getCtx('audit-fat-chart');
    if (!ctx) return;
    const labels    = meses.map(item => MESES_ABR[item.mes - 1]);
    const metaSerie = meses.map(item => meta ? _metaAlvoParaMes(meta, ano, item.mes) : null);
    const metaCor   = meta ? (meta.cor || _corPadraoTipoMeta(meta.tipo)) : '#059669';
    const trend = _calcTrendLine(fatSerie);
    const avg   = _calcAvgLine(fatSerie);
    charts['auditFat'] = new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [
                { label: 'Faturamento', data: fatSerie,  borderColor: '#2563eb', backgroundColor: 'rgba(37,99,235,0.08)', fill: true,  tension: .3, spanGaps: true, pointRadius: 4 },
                { label: meta ? `Meta — ${meta.nome}` : 'Meta', data: metaSerie, borderColor: metaCor, borderDash: [6, 4], borderWidth: 2, pointRadius: 0, fill: false, spanGaps: true },
                { label: 'Tendência',   data: trend,     borderColor: '#d97706', borderDash: [7, 4], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true },
                { label: 'Média',       data: avg,       borderColor: '#8b5cf6', borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { labels: { color: '#475569', font: { size: 10 }, boxWidth: 12 } },
                tooltip: { callbacks: { label: ctx => ctx.raw == null ? ` ${ctx.dataset.label}: sem dado` : ` ${ctx.dataset.label}: ${fBRL(ctx.raw)}` } }
            },
            scales: {
                y: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b', callback: v => fBRL(v) }, beginAtZero: true },
                x: { grid: { display: false }, ticks: { color: '#475569' } }
            }
        }
    });
}

// Mês/ano que o pop-up de Custo API está exibindo — navegável com as setas
// do próprio cabeçalho, independente do filtro geral do dashboard.
let _auditApiAno = null, _auditApiMes = null;
// Visão do gráfico: 'total' (todos os meses com dado, qualquer ano) · 'anual'
// (os 12 meses de _auditApiAno) · 'mensal' (só o mês escolhido nas setas).
let _auditApiVisao = 'anual';

// Período de um mês específico (independe do filtro geral aplicado) — mesma
// busca que getPeriodsForMesComparacao já faz mês a mês.
function _periodoDoMes(ano, mes) {
    return periodos.find(p => p.tipo === 'mes' && p.ano === ano && p.mes === mes) || null;
}

function abrirAuditApiCost() {
    _auditApiAno = filtro.ano || new Date().getFullYear();
    _auditApiMes = filtro.mes || (new Date().getMonth() + 1);
    _renderAuditApiPopup();
    document.getElementById('audit-apicost-modal').style.display = 'flex';
}

// Setas do cabeçalho do pop-up — troca o mês exibido sem mexer no filtro
// geral do dashboard, com virada de ano nas pontas (jan ↔ dez).
function auditApiMudarMes(delta) {
    _auditApiMes += delta;
    if (_auditApiMes < 1)  { _auditApiMes = 12; _auditApiAno--; }
    if (_auditApiMes > 12) { _auditApiMes = 1;  _auditApiAno++; }
    _renderAuditApiPopup();
}

// Troca Total / Anual / Mensal — só muda o recorte do gráfico (e das médias,
// que acompanham o mesmo recorte); o mês de referência do painel lateral e
// da caixa de meta continua sendo o das setas, sempre.
function setAuditApiVisao(v) {
    _auditApiVisao = v;
    ['total', 'anual', 'mensal'].forEach(k => {
        const b = document.getElementById('audit-api-visao-' + k);
        if (b) b.classList.toggle('active', k === v);
    });
    _renderAuditApiPopup();
}

// Lista de meses ({ano, mes, p}) que o gráfico vai plotar, de acordo com a
// visão escolhida.
function _listaMesesParaVisao() {
    if (_auditApiVisao === 'total') {
        return periodos.filter(p => p.tipo === 'mes')
            .sort((a, b) => (a.ano - b.ano) || (a.mes - b.mes))
            .map(p => ({ ano: p.ano, mes: p.mes, p }));
    }
    if (_auditApiVisao === 'mensal') {
        return [{ ano: _auditApiAno, mes: _auditApiMes, p: _periodoDoMes(_auditApiAno, _auditApiMes) }];
    }
    return getPeriodsForMesComparacao(_auditApiAno).map(item => ({ ano: _auditApiAno, mes: item.mes, p: item.p }));
}

function _renderAuditApiPopup() {
    const ano = _auditApiAno, mes = _auditApiMes;
    const p = _periodoDoMes(ano, mes);
    const antigo = _custoApiAntigo(ano, mes);
    const novo   = _custoApiNovoEstimado(p);

    document.getElementById('audit-api-mes-lbl').textContent = `${MESES_ABR[mes - 1]}/${ano}`;
    _atualizarAuditApiCabecalho();
    document.getElementById('audit-api-antigo').textContent = antigo != null ? fBRL(antigo) : '—';
    document.getElementById('audit-api-novo').textContent = novo != null ? fBRL(novo) : '—';
    const dif = (antigo != null && novo != null) ? (novo - antigo) : null;
    document.getElementById('audit-api-dif').textContent = dif != null ? (dif >= 0 ? '+' : '') + fBRL(dif) : '—';
    document.getElementById('audit-api-preco').textContent = 'R$ ' + String(financeiroData.apiCost.precoPorMsgBRL || 0.035).replace('.', ',') + '/msg';
    document.getElementById('audit-api-pct').textContent = (financeiroData.apiCost.pctEmpresa != null ? financeiroData.apiCost.pctEmpresa : 50) + '%';
    document.getElementById('audit-api-cotacao').textContent = financeiroData.apiCost.dolarCotacao ? 'R$ ' + Number(financeiroData.apiCost.dolarCotacao).toFixed(2) : '—';

    const lista = _listaMesesParaVisao();
    const antigoSerie = lista.map(item => _custoApiAntigo(item.ano, item.mes));
    const novoSerie   = lista.map(item => _custoApiNovoEstimado(item.p));
    const mediaDe = serie => { const v = serie.filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const mediaNovo = mediaDe(novoSerie), mediaAntigo = mediaDe(antigoSerie);
    document.getElementById('audit-api-media').textContent = mediaNovo != null ? fBRL(mediaNovo) : '—';
    document.getElementById('audit-api-media-antigo').textContent = mediaAntigo != null ? fBRL(mediaAntigo) : '—';

    _renderAuditApiGoalBox(ano, mes);
    _renderAuditApiChart(lista);
}

// Só a etiqueta/valor "ativo" (e o estado dos botões novo/antigo de dentro do
// próprio pop-up) — separado pra poder ser chamado de novo ao trocar de
// modelo pelo toggle sem re-renderizar o gráfico inteiro.
function _atualizarAuditApiCabecalho() {
    const ano = _auditApiAno, mes = _auditApiMes;
    const p = _periodoDoMes(ano, mes);
    const antigo = _custoApiAntigo(ano, mes);
    const novo   = _custoApiNovoEstimado(p);
    const modo   = financeiroData.apiCost.modoAtivo;
    const ativo  = modo === 'novo' ? novo : antigo;

    document.getElementById('audit-api-sub').textContent = `${MESES_PT[mes - 1]}/${ano} · modelo ${modo === 'novo' ? 'novo (estimado)' : 'antigo'} selecionado`;
    document.getElementById('audit-api-tag').textContent = modo === 'novo' ? 'MODELO NOVO (ESTIMADO)' : 'MODELO ANTIGO (REAL)';
    document.getElementById('audit-api-big').textContent = ativo != null ? fBRL(ativo) : '—';

    const abtnA = document.getElementById('audit-api-modo-antigo'), abtnN = document.getElementById('audit-api-modo-novo');
    if (abtnA) abtnA.classList.toggle('active', modo !== 'novo');
    if (abtnN) abtnN.classList.toggle('active', modo === 'novo');
}

// Bloco separado dentro do pop-up de custo da API: meta de reduzir o volume de
// mensagens trocadas (menos mensagem = menos cobrança no modelo novo). Some
// se não houver nenhuma meta desse tipo cadastrada.
function _renderAuditApiGoalBox(ano, mes) {
    const box = document.getElementById('audit-api-goal-box');
    if (!box) return;
    const meta = _metaDoSlot('apicost', 'mensagens');
    if (!meta) { box.style.display = 'none'; return; }

    const st = _metaStatus(meta, ano, mes);
    box.style.display = '';
    document.getElementById('audit-api-goal-nome').textContent = meta.nome || 'Meta de Redução de Mensagens';
    const statusEl = document.getElementById('audit-api-goal-status');
    statusEl.className = 'proj-fin-status st-' + (st.status === 'sem-dado' ? 'semdado' : st.status);
    statusEl.textContent = st.status === 'batida' ? 'Meta batida' : st.status === 'perto' ? 'Perto de bater' : st.status === 'falta' ? 'Falta bater' : 'Sem dado no mês';
    document.getElementById('audit-api-goal-atual').textContent = st.atual != null ? fNum(st.atual) + ' msgs' : '—';
    document.getElementById('audit-api-goal-alvo').textContent = st.alvo != null ? fNum(Math.round(st.alvo)) + ' msgs' : '—';
    const pctClamp = st.pct != null ? Math.max(0, Math.min(100, st.pct)) : 0;
    document.getElementById('audit-api-goal-pct').textContent = st.pct != null ? pctClamp.toFixed(0) + '%' : '—';
    document.getElementById('audit-api-goal-bar').style.width = pctClamp + '%';
}

function _renderAuditApiChart(lista) {
    destroyChart('auditApi');
    const ctx = getCtx('audit-api-chart');
    if (!ctx) return;
    // Na visão "total" (todos os meses, qualquer ano) o rótulo leva o ano
    // junto pra não confundir mês repetido de anos diferentes.
    const multiAno    = _auditApiVisao === 'total';
    const labels      = lista.map(item => multiAno ? `${MESES_ABR[item.mes - 1]}/${String(item.ano).slice(2)}` : MESES_ABR[item.mes - 1]);
    const antigoSerie = lista.map(item => _custoApiAntigo(item.ano, item.mes));
    const novoSerie   = lista.map(item => _custoApiNovoEstimado(item.p));
    const avgAntigo = _calcAvgLine(antigoSerie);
    const avgNovo   = _calcAvgLine(novoSerie);

    // Linha de meta (tipo "mensagens" — reduzir volume trocado), num eixo à
    // parte porque é contada em mensagens, não em R$. Cor vem do cadastro
    // da própria meta (Inserir Dados → Metas).
    const metaMsg   = _metaDoSlot('apicost', 'mensagens');
    const metaSerie = metaMsg ? lista.map(item => _metaAlvoParaMes(metaMsg, item.ano, item.mes)) : null;
    const metaCor   = metaMsg ? (metaMsg.cor || _corPadraoTipoMeta('mensagens')) : null;

    const datasets = [
        { type: 'bar',  label: 'Modelo Antigo (real)',   data: antigoSerie, backgroundColor: 'rgba(37,99,235,0.7)', borderRadius: 5, order: 4, yAxisID: 'y' },
        { type: 'bar',  label: 'Modelo Novo (estimado)', data: novoSerie,   backgroundColor: 'rgba(217,119,6,0.7)', borderRadius: 5, order: 4, yAxisID: 'y' },
        { type: 'line', label: 'Média (antigo)', data: avgAntigo, borderColor: '#1e40af', borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true, order: 2, yAxisID: 'y' },
        { type: 'line', label: 'Média (novo)',   data: avgNovo,   borderColor: '#b45309', borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true, order: 2, yAxisID: 'y' }
    ];
    if (metaSerie) {
        datasets.push({ type: 'line', label: `Meta — ${metaMsg.nome}`, data: metaSerie, borderColor: metaCor, borderDash: [6, 4], borderWidth: 2, pointRadius: 0, fill: false, spanGaps: true, order: 1, yAxisID: 'y1' });
    }

    charts['auditApi'] = new Chart(ctx, {
        data: { labels, datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { labels: { color: '#475569', font: { size: 10 }, boxWidth: 12 } },
                tooltip: {
                    callbacks: {
                        label: ctx => {
                            if (ctx.raw == null) return ` ${ctx.dataset.label}: sem dado`;
                            return ctx.dataset.yAxisID === 'y1' ? ` ${ctx.dataset.label}: ${fNum(ctx.raw)} msgs` : ` ${ctx.dataset.label}: ${fBRL(ctx.raw)}`;
                        }
                    }
                }
            },
            scales: {
                y:  { position: 'left',  grid: { color: '#e2e8f0' }, ticks: { color: '#64748b', callback: v => fBRL(v) }, beginAtZero: true },
                y1: { position: 'right', display: !!metaSerie, grid: { display: false }, ticks: { color: '#64748b' }, beginAtZero: true, title: { display: !!metaSerie, text: 'Mensagens (meta)', color: '#94a3b8', font: { size: 9 } } },
                x:  { grid: { display: false }, ticks: { color: '#475569' } }
            }
        }
    });
}

// ── Pop-up de auditoria: dashboard mensal do Atendente ──────────
// Clique num atendente do ranking "Avaliação por Atendente" abre este
// pop-up (mesma estética "Tintas Compradas") com o histórico mês a mês
// de avaliações enviadas/respondidas/não respondidas dele no ano filtrado.
function abrirAuditAtendente(nome) {
    const ano = filtro.ano || new Date().getFullYear();
    const meses = getPeriodsForMesComparacao(ano);
    const porMes = meses.map(item => (item.p.atendentes || []).find(a => a.nome === nome) || null);

    const atFiltro = (getPeriodoAtual()?.atendentes || []).find(a => a.nome === nome) || null;
    const env = atFiltro?.avalEnviadas || 0;
    const resp = atFiltro?.avalRespondidas || 0;
    const naoResp = Math.max(0, env - resp);
    const pctAtual = env ? Math.round(resp / env * 100) : null;

    document.getElementById('audit-at-nome').textContent = nome;
    document.getElementById('audit-at-sub').textContent = `${MESES_PT[(filtro.mes || 1) - 1]}/${ano}`;
    const tagEl = document.getElementById('audit-at-tag');
    tagEl.textContent = !atFiltro ? 'SEM DADO NO MÊS' : pctAtual >= 80 ? 'BOA RESPOSTA' : pctAtual >= 50 ? 'RESPOSTA MEDIANA' : 'RESPOSTA BAIXA';
    tagEl.className = 'audit-side-tag' + (!atFiltro ? '' : pctAtual >= 80 ? ' st-batida' : pctAtual >= 50 ? ' st-perto' : ' st-falta');
    document.getElementById('audit-at-big').textContent = pctAtual != null ? pctAtual + '%' : '—';
    document.getElementById('audit-at-atend').textContent = atFiltro ? fNum(atFiltro.atendimentos) : '—';
    document.getElementById('audit-at-aval').textContent = atFiltro ? fAval(atFiltro.avaliacao) : '—';
    document.getElementById('audit-at-env').textContent = fNum(env);
    document.getElementById('audit-at-resp').textContent = fNum(resp);
    document.getElementById('audit-at-naoresp').textContent = fNum(naoResp);

    const pctSerie = porMes.map(at => (at && at.avalEnviadas) ? +(at.avalRespondidas / at.avalEnviadas * 100).toFixed(1) : null);
    const validos = pctSerie.filter(v => v != null);
    const media = validos.length ? validos.reduce((a, b) => a + b, 0) / validos.length : null;
    document.getElementById('audit-at-media').textContent = media != null ? media.toFixed(1) + '%' : '—';
    const trend = _calcTrendLine(pctSerie);
    const trendValidos = trend.filter(v => v != null);
    document.getElementById('audit-at-tend').textContent = (trendValidos.length >= 2)
        ? (trendValidos[trendValidos.length - 1] >= trendValidos[0] ? '▲ Melhorando' : '▼ Piorando') : '—';
    let melhorIdx = -1, melhorVal = -1;
    pctSerie.forEach((v, i) => { if (v != null && v > melhorVal) { melhorVal = v; melhorIdx = i; } });
    document.getElementById('audit-at-melhor').textContent = melhorIdx >= 0 ? `${MESES_ABR[meses[melhorIdx].mes - 1]} (${melhorVal.toFixed(0)}%)` : '—';

    _renderAuditAtendenteChart(meses, porMes, pctSerie);
    document.getElementById('audit-atendente-modal').style.display = 'flex';
}

function _renderAuditAtendenteChart(meses, porMes, pctSerie) {
    destroyChart('auditAt');
    const ctx = getCtx('audit-at-chart');
    if (!ctx) return;
    const labels      = meses.map(item => MESES_ABR[item.mes - 1]);
    const envData     = porMes.map(at => at ? at.avalEnviadas : null);
    const respData    = porMes.map(at => at ? at.avalRespondidas : null);
    const naoRespData = porMes.map(at => at ? Math.max(0, (at.avalEnviadas || 0) - (at.avalRespondidas || 0)) : null);
    const trend = _calcTrendLine(pctSerie);
    const avg   = _calcAvgLine(pctSerie);

    charts['auditAt'] = new Chart(ctx, {
        data: {
            labels,
            datasets: [
                { type: 'bar',  label: 'Enviadas',         data: envData,     backgroundColor: 'rgba(100,116,139,0.55)', borderRadius: 4, order: 4, yAxisID: 'y' },
                { type: 'bar',  label: 'Respondidas',      data: respData,    backgroundColor: 'rgba(5,150,105,0.75)',   borderRadius: 4, order: 4, yAxisID: 'y' },
                { type: 'bar',  label: 'Não respondidas',  data: naoRespData, backgroundColor: 'rgba(220,38,38,0.7)',    borderRadius: 4, order: 4, yAxisID: 'y' },
                { type: 'line', label: 'Taxa de resposta (%)', data: pctSerie, borderColor: '#2563eb', borderWidth: 2, pointRadius: 4, fill: false, spanGaps: true, order: 1, yAxisID: 'y1' },
                { type: 'line', label: 'Tendência', data: trend, borderColor: '#d97706', borderDash: [7, 4], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true, order: 2, yAxisID: 'y1' },
                { type: 'line', label: 'Média',     data: avg,   borderColor: '#8b5cf6', borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true, order: 3, yAxisID: 'y1' }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { labels: { color: '#475569', font: { size: 9 }, boxWidth: 10 } },
                tooltip: {
                    callbacks: {
                        label: ctx => {
                            if (ctx.raw == null) return ` ${ctx.dataset.label}: sem dado`;
                            return ctx.dataset.yAxisID === 'y1' ? ` ${ctx.dataset.label}: ${ctx.raw}%` : ` ${ctx.dataset.label}: ${fNum(ctx.raw)}`;
                        }
                    }
                }
            },
            scales: {
                y:  { position: 'left',  grid: { color: '#e2e8f0' }, ticks: { color: '#64748b' }, beginAtZero: true, title: { display: true, text: 'Avaliações', color: '#94a3b8', font: { size: 9 } } },
                y1: { position: 'right', grid: { display: false },   ticks: { color: '#2563eb' },  min: 0, max: 100,   title: { display: true, text: '% resposta',  color: '#94a3b8', font: { size: 9 } } },
                x:  { grid: { display: false }, ticks: { color: '#475569' } }
            }
        }
    });
}

// ── Fechamento genérico de modal (usado pelos pop-ups novos) ────
function fecharModalGenerico(id) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
}
function modalOverlayClickGenerico(e, id) {
    if (e.target === document.getElementById(id)) fecharModalGenerico(id);
}

// ── Planilha base (linhas cruas) no Firebase ────────────────────
// Guarda o arquivo importado (linhas) para permitir REPROCESSAR sem re-anexar
// sempre que o código ganhar campos novos.
function _fbSaveRaw(tipo, linhas, nome) {
    if (!window._db || !window._ref || !window._set) return;
    const r = window._ref(window._db, FB_PATH + '/' + tipo + '_raw');
    window._set(r, { rows: linhas, nome: nome || '', ts: Date.now() })
        .catch(e => console.warn('[Firebase] Erro ao salvar planilha base:', e));
}
function _fbLoadRaw(tipo) {
    return new Promise((resolve, reject) => {
        if (!window._db || !window._ref || !window._get) return reject(new Error('Firebase indisponível'));
        window._get(window._ref(window._db, FB_PATH + '/' + tipo + '_raw'))
            .then(snap => resolve(snap.val())).catch(reject);
    });
}
// Firebase pode devolver arrays como objetos {0:..,1:..}; normaliza para matriz.
function _coerceLinhas(rows) {
    const arr = Array.isArray(rows) ? rows : Object.values(rows || {});
    return arr.map(r => Array.isArray(r) ? r : Object.values(r || {}));
}

// ── Heatmap (dia × faixa de 2h, 06h–24h, incluindo domingo) ────
const _HEAT_DIAS   = ['Sáb','Sex','Qui','Qua','Ter','Seg','Dom']; // ordem de exibição (topo→base)
const _HEAT_FAIXAS = ['06-08','08-10','10-12','12-14','14-16','16-18','18-20','20-22','22-24'];
const _DOW_HEAT    = { 0:'Dom', 1:'Seg', 2:'Ter', 3:'Qua', 4:'Qui', 5:'Sex', 6:'Sáb' };
// Hora cheia → faixa de 2h do heatmap (só das 06h às 24h; antes disso não conta).
function _faixaHeat(h) {
    if (h < 6 || h >= 24) return null;
    const ini = Math.floor(h / 2) * 2;          // 6,8,10,...,22
    return String(ini).padStart(2,'0') + '-' + String(ini + 2).padStart(2,'0');
}
function _heatVazio() {
    const h = {};
    for (const d of _HEAT_DIAS) {
        h[d] = {};
        for (const f of _HEAT_FAIXAS) h[d][f] = 0;
    }
    return h;
}
// Legado: usado só pelos gráficos "por dia da semana" (Seg–Sáb) — mantido intacto.
const _DIAS_ORD   = ['Seg','Ter','Qua','Qui','Sex','Sab'];
const _FAIXAS_ORD = ['07-09','09-11','11-13','13-15','15-17','17-19'];

// ── Estado Global ─────────────────────────────────────────────
let periodos         = [];
let editandoId       = null;
let filtro           = {
    tipo:     'mes',                       // 'mes' (1 mês) | 'range' (vários meses) — derivado do intervalo
    ano:      new Date().getFullYear(),    // representativo (mês do "Até") p/ comparação/chart
    mes:      new Date().getMonth() + 1,
    quinzena: 1,
    de:       null,                        // 'YYYY-MM-DD'
    ate:      null                         // 'YYYY-MM-DD'
};

// Chave comparável ano*100+mes a partir de uma data 'YYYY-MM-DD'
function _mesKeyFromDate(str) {
    if (!str) return null;
    const [y, m] = str.split('-').map(Number);
    if (!y || !m) return null;
    return y * 100 + m;
}
let atendentesForm   = [];
let charts           = {};

// ── Seed ──────────────────────────────────────────────────────
const SEED = [];

// ============================================================
// UTILITÁRIOS
// ============================================================

function gerarId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function gerarNome(tipo, ano, mes, quinzena) {
    if (tipo === 'ano')      return `Ano ${ano}`;
    if (tipo === 'mes')      return `${MESES_PT[mes - 1]} ${ano}`;
    if (tipo === 'quinzena') return `${quinzena === 1 ? '1ª' : '2ª'} Quinzena – ${MESES_ABR[mes - 1]}/${ano}`;
    return `Período ${ano}`;
}

function fNum(n, dec = 0) {
    if (n == null || isNaN(n)) return '0';
    return Number(n).toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fAval(n) {
    if (n == null || isNaN(n)) return '—';
    return Number(n).toFixed(1) + '/5.0';
}

function escHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function escAttr(s) { return escHtml(s); }

function posClass(i) {
    if (i === 0) return 'gold';
    if (i === 1) return 'silver';
    if (i === 2) return 'bronze';
    return '';
}

// ============================================================
// INICIALIZAÇÃO
// ============================================================

document.addEventListener('DOMContentLoaded', init);

function init() {
    // Badge: puxar nome do admin logado via localStorage (chave salva por script.js com prefixo 'tic_')
    try {
        const raw       = localStorage.getItem('tic_adminUser');
        const adminUser = raw ? JSON.parse(raw) : null;
        if (adminUser) {
            const avatarEl = document.getElementById('sad-avatar-letter');
            const nameEl   = document.getElementById('sad-name-text');
            if (avatarEl) avatarEl.textContent = adminUser[0].toUpperCase();
            if (nameEl)   nameEl.textContent   = adminUser;
        }
    } catch(e) {}

    // Inicia listeners Firebase (atualiza dados em tempo real)
    if (window._firebaseReady) {
        _fbInitListeners();
    } else {
        document.addEventListener('firebaseReady', _fbInitListeners);
    }

    carregarStorage();

    // Aqui havia uma "semeadura" que, ao encontrar a lista vazia, gravava
    // SEED (que é um array vazio) no Firebase. Como _fbSave usa set, isso
    // apagava o nó inteiro sempre que o sistema era aberto num PC onde a
    // resposta do Firebase ainda não tinha chegado — era o motivo dos dados
    // sumirem ao trocar de máquina. Removida: não plantava nada, só destruía.

    // Data no header (elemento opcional — pode ter sido removido do HTML)
    const now    = new Date();
    const hdEl   = document.getElementById('header-date');
    if (hdEl) hdEl.textContent =
        now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });

    // Modal: ano default
    document.getElementById('m-ano').value = now.getFullYear();

    // Filtro: definir mês atual se houver dados
    const anosDisponiveis = [...new Set(periodos.map(p => p.ano))].sort((a,b) => b - a);
    filtro.ano = anosDisponiveis[0] || now.getFullYear();
    filtro.mes = now.getMonth() + 1;

    // Checar se existe período para o mês atual; se não, pegar o mais recente
    const temAtual = periodos.some(p => p.tipo === 'mes' && p.ano === filtro.ano && p.mes === filtro.mes);
    if (!temAtual) {
        const mesesDisponiveis = periodos
            .filter(p => p.tipo === 'mes' && p.ano === filtro.ano)
            .map(p => p.mes)
            .sort((a,b) => b - a);
        if (mesesDisponiveis.length) filtro.mes = mesesDisponiveis[0];
    }

    atualizarFiltroSelects();
    renderDashboard();
    renderSpreadsheet();
    carregarNomeAdmin();
    relStartIdleWatch();
    relResetIdle();
}

// ── Sessão: auto-logout por inatividade (60 min) + contagem regressiva ──
// Mesmo padrão do módulo Financeiro (.idle-chip/.idle-timer), replicado aqui
// porque esse módulo ainda não tinha logout automático nenhum.
const _REL_IDLE_MS = 60 * 60 * 1000;
let _relIdleTimer = null;
let _relIdleTick  = null;
let _relIdleDeadline = 0;

function relResetIdle() {
    clearTimeout(_relIdleTimer);
    _relIdleDeadline = Date.now() + _REL_IDLE_MS;
    _relIdleTimer = setTimeout(relIdleLogout, _REL_IDLE_MS);
    if (!_relIdleTick) _relIdleTick = setInterval(_relUpdateIdleChip, 1000);
    _relUpdateIdleChip();
}

function _relUpdateIdleChip() {
    let ms = _relIdleDeadline - Date.now(); if (ms < 0) ms = 0;
    const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
    const txt = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    document.querySelectorAll('.idle-timer').forEach(el => { el.textContent = txt; });
    document.querySelectorAll('.idle-chip').forEach(chip => chip.classList.toggle('idle-timer-warn', ms <= 60000));
}

function relIdleLogout() {
    relLogout();
}

function relStartIdleWatch() {
    ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'].forEach(ev =>
        document.addEventListener(ev, relResetIdle, { passive: true }));
}

function carregarNomeAdmin() {
    try {
        const raw = localStorage.getItem('tic_adminUser');
        if (!raw) return;
        const nome = JSON.parse(raw);
        if (typeof nome !== 'string' || !nome) return;
        const avatarEl = document.getElementById('sad-avatar-letter');
        const nomeEl   = document.getElementById('sad-name-text');
        if (avatarEl) avatarEl.textContent = nome[0].toUpperCase();
        if (nomeEl)   nomeEl.textContent   = nome;
    } catch (e) {}
}

// ============================================================
// SIDEBAR / NAV
// ============================================================

function toggleSidebar() {
    const sb  = document.getElementById('sidebar');
    const mc  = document.getElementById('main-content');
    sb.classList.toggle('sb-collapsed');
    if (sb.classList.contains('sb-collapsed')) {
        mc.style.marginLeft = '62px';
    } else {
        mc.style.marginLeft = 'var(--sw)';
    }
}

// ── Alternar entre Dashboard CC e Dashboard IA ────────────────
function setDashTipo(tipo) {
    salvarStorage();
    dashTipo = tipo;
    carregarStorage();

    // Ativa section dashboard
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(l => l.classList.remove('active'));
    const sec = document.getElementById('dashboard');
    if (sec) sec.classList.add('active');
    const nav = document.getElementById('nav-dashboard-' + tipo);
    if (nav) nav.classList.add('active');

    // Atualiza badge no topo
    const badge = document.getElementById('dash-tipo-badge');
    if (badge) {
        badge.textContent = tipo.toUpperCase();
        badge.className   = 'dash-tipo-badge badge-' + tipo;
    }

    atualizarFiltroSelects();
    renderDashboard();
}

// ── Abrir modal para o tipo correto (CC ou IA) ────────────────
function abrirModalTipo(tipo, id) {
    if (dashTipo !== tipo) {
        salvarStorage();
        dashTipo = tipo;
        carregarStorage();
    }
    abrirModal(id);
}

// ── Importar XLSX para o tipo correto ─────────────────────────
function importarXLSXTipo(event, tipo) {
    if (dashTipo !== tipo) {
        salvarStorage();
        dashTipo = tipo;
        carregarStorage();
    }
    importarRelatorioXLSX(event);
}

// ── Backup / Restauração dos dados ──────────────────────────────
// Baixa um .json com CC, IA e as planilhas base (raw) do Firebase.
function baixarBackup() {
    Promise.all([
        _fbLoadRaw('cc').catch(() => null),
        _fbLoadRaw('ia').catch(() => null)
    ]).then(([ccRaw, iaRaw]) => {
        const dados = {
            app: 'lamic-relatorios', versao: 1, ts: new Date().toISOString(),
            cc: periodos_cc || [], ia: periodos_ia || [],
            cc_raw: ccRaw || null, ia_raw: iaRaw || null
        };
        const blob = new Blob([JSON.stringify(dados)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `backup-lamic-relatorios-${new Date().toISOString().slice(0,10)}.json`;
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
    }).catch(e => { console.error(e); alert('Erro ao gerar o backup.'); });
}

// Restaura um backup .json → grava CC, IA e as bases de volta no Firebase.
function restaurarBackup(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    if (!confirm('Restaurar vai SUBSTITUIR os dados atuais (CC e IA) pelos do arquivo de backup.\n\nDeseja continuar?')) {
        event.target.value = ''; return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const d = JSON.parse(e.target.result);
            if (d.app && d.app !== 'lamic-relatorios') {
                if (!confirm('Este arquivo não parece ser um backup deste sistema. Restaurar mesmo assim?')) { event.target.value=''; return; }
            }
            if (Array.isArray(d.cc)) _fbSave('cc', d.cc);
            if (Array.isArray(d.ia)) _fbSave('ia', d.ia);
            if (d.cc_raw && d.cc_raw.rows) _fbSaveRaw('cc', d.cc_raw.rows, d.cc_raw.nome);
            if (d.ia_raw && d.ia_raw.rows) _fbSaveRaw('ia', d.ia_raw.rows, d.ia_raw.nome);
            alert('Backup restaurado. Os dados vão recarregar do Firebase.');
        } catch (err) {
            console.error(err); alert('Arquivo de backup inválido.');
        } finally { event.target.value = ''; }
    };
    reader.readAsText(file);
}

// Reprocessa a planilha base salva no Firebase para o tipo (cc/ia).
function reprocessarBaseTipo(tipo) {
    if (dashTipo !== tipo) {
        salvarStorage();
        dashTipo = tipo;
        carregarStorage();
    }
    reprocessarBase();
}

// ── Exportar CSV para o tipo correto ──────────────────────────
function exportarCSVTipo(tipo) {
    if (dashTipo !== tipo) {
        salvarStorage();
        dashTipo = tipo;
        carregarStorage();
    }
    exportarCSV();
}

// ── Retorna array em memória do tipo (Firebase mantém em sync) ─
function _carregarPeriodosTipo(tipo) {
    return tipo === 'ia' ? periodos_ia : periodos_cc;
}

function showSection(id) {
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(l => l.classList.remove('active'));
    const sec = document.getElementById(id);
    if (sec) sec.classList.add('active');
    const nav = document.getElementById('nav-' + id);
    if (nav) nav.classList.add('active');

    if (id === 'dashboard') {
        setTimeout(renderDashboard, 80);
    }
    if (id === 'entrada') {
        renderSpreadsheet();
    }
}

// ============================================================
// FILTRO
// ============================================================

// Define os limites (min/max) dos inputs de data e um intervalo default.
// Default = mês mais recente com dados (De = 1º dia, Até = último dia).
function atualizarFiltroSelects() {
    const fDe  = document.getElementById('f-de');
    const fAte = document.getElementById('f-ate');
    if (!fDe || !fAte) return;

    const meses = periodos.filter(p => p.tipo === 'mes')
        .map(p => p.ano * 100 + p.mes).sort((a, b) => a - b);

    // Limites (min/max) conforme os dados do tipo atual — não travam o valor,
    // só ajudam o seletor. (Não usados quando não há dados.)
    if (meses.length) {
        const minK = meses[0], maxK = meses[meses.length - 1];
        const maxAno = Math.floor(maxK/100), maxMes = maxK % 100;
        fDe.min = fAte.min = `${Math.floor(minK/100)}-${String(minK%100).padStart(2,'0')}-01`;
        fDe.max = fAte.max = `${maxAno}-${String(maxMes).padStart(2,'0')}-${String(new Date(maxAno, maxMes, 0).getDate()).padStart(2,'0')}`;
    } else {
        fDe.removeAttribute('min'); fDe.removeAttribute('max');
        fAte.removeAttribute('min'); fAte.removeAttribute('max');
    }

    // PERÍODO PERSISTE: se já há um filtro escolhido, mantém — mesmo trocando de
    // aba/dashboard ou se o tipo atual não tiver dados. Só define default quando
    // ainda não há filtro nenhum.
    if (filtro.de && filtro.ate) {
        fDe.value = filtro.de; fAte.value = filtro.ate;
    } else if (meses.length) {
        const maxK = meses[meses.length - 1];
        const maxAno = Math.floor(maxK/100), maxMes = maxK % 100;
        fDe.value  = `${maxAno}-${String(maxMes).padStart(2,'0')}-01`;
        fAte.value = `${maxAno}-${String(maxMes).padStart(2,'0')}-${String(new Date(maxAno, maxMes, 0).getDate()).padStart(2,'0')}`;
    } else {
        const now = new Date(), y = now.getFullYear(), m = now.getMonth() + 1;
        fDe.value  = `${y}-${String(m).padStart(2,'0')}-01`;
        fAte.value = `${y}-${String(m).padStart(2,'0')}-${String(new Date(y, m, 0).getDate()).padStart(2,'0')}`;
    }
    _syncFiltroFromInputs();
}

// Lê os inputs, garante De ≤ Até, e deriva tipo/ano/mes representativos.
function _syncFiltroFromInputs() {
    const fDe  = document.getElementById('f-de');
    const fAte = document.getElementById('f-ate');
    if (!fDe || !fAte) return;
    let de = fDe.value, ate = fAte.value;
    if (de && ate && de > ate) { const t = de; de = ate; ate = t; fDe.value = de; fAte.value = ate; }
    filtro.de = de || null;
    filtro.ate = ate || null;

    const deK  = _mesKeyFromDate(de);
    const ateK = _mesKeyFromDate(ate) || deK;
    if (ateK) { filtro.ano = Math.floor(ateK / 100); filtro.mes = ateK % 100; }
    // 'mes' só quando o intervalo é exatamente 1 mês calendário inteiro (1º → último dia);
    // qualquer recorte por dia vira 'range' (sem comparação "mês anterior").
    let mesInteiro = false;
    if (de && ate && deK === ateK && de.endsWith('-01')) {
        const [y, m] = ate.split('-').map(Number);
        mesInteiro = (Number(ate.split('-')[2]) === new Date(y, m, 0).getDate());
    }
    filtro.tipo = mesInteiro ? 'mes' : 'range';
}

function aplicarFiltro() {
    _syncFiltroFromInputs();
    renderDashboard();
}

// Seleciona todo o histórico disponível de uma vez.
function filtroPeriodoTudo() {
    const fDe = document.getElementById('f-de');
    const fAte = document.getElementById('f-ate');
    if (fDe && fAte && fDe.min && fAte.max) {
        fDe.value = fDe.min; fAte.value = fAte.max;
        aplicarFiltro();
    }
}

// Limpa o filtro → volta ao padrão (mês mais recente com dados).
function limparFiltroPeriodo() {
    filtro.de = null;
    filtro.ate = null;
    atualizarFiltroSelects();   // reaplica o default (último mês)
    renderDashboard();
}

// ============================================================
// OBTENÇÃO DE PERÍODOS
// ============================================================

function _fmtDataBR(str) {
    if (!str) return '';
    const [y, m, d] = str.split('-');
    return `${d}/${m}/${y}`;
}

// Retorna o período a exibir, respeitando o intervalo [de, ate] em nível de DIA.
// - Mês totalmente dentro do range  → usa o período mensal inteiro (mantém "mensagens").
// - Mês parcialmente dentro         → soma só os dias (byDay) dentro do range.
function getPeriodoAtual() {
    const de = filtro.de, ate = filtro.ate;
    if (!de || !ate) return null;

    const contribs = [];
    for (const p of periodos) {
        if (p.tipo !== 'mes') continue;
        const mm = String(p.mes).padStart(2, '0');
        const ultimoDia = new Date(p.ano, p.mes, 0).getDate();
        const mesIni = `${p.ano}-${mm}-01`;
        const mesFim = `${p.ano}-${mm}-${String(ultimoDia).padStart(2, '0')}`;
        if (mesFim < de || mesIni > ate) continue;                 // não intersecta

        if ((de <= mesIni && ate >= mesFim) || !p.byDay) {
            contribs.push(p);                                       // mês inteiro
        } else {
            for (const [dataStr, dObj] of Object.entries(p.byDay)) {
                if (dataStr >= de && dataStr <= ate) contribs.push(dObj);
            }
        }
    }

    if (!contribs.length) return null;
    if (contribs.length === 1 && contribs[0].tipo === 'mes') return contribs[0];

    const ateK = _mesKeyFromDate(ate);
    const nome = (de === ate) ? _fmtDataBR(de) : `${_fmtDataBR(de)} – ${_fmtDataBR(ate)}`;
    return agregarLista(contribs, { tipo: (de === ate ? 'dia' : 'range'), ano: Math.floor(ateK / 100), nome });
}

function agregarAno(ano) {
    const lista = periodos.filter(p => p.ano === ano);
    return agregarLista(lista, { tipo: 'ano', ano, nome: `Ano ${ano}` });
}

// Agrega uma lista de períodos mensais num único período sintético.
function agregarLista(lista, meta) {
    if (!lista || !lista.length) return null;
    const ano = meta.ano;

    const base = {
        tipo: meta.tipo, ano, mes: null, quinzena: null,
        nome: meta.nome,
        total: 0, contatos: 0, mensagens: 0,
        avaliacao: 0, silenciosos: 0, concluidos: 0, clienteEncerrou: 0, aberto: 0,
        avalEnviadas: 0, avalRespondidas: 0, avalPendentes: 0,
        avalEnviadas: 0,
        resultados: 0, coleta: 0, atendente: 0, info: 0,
        orcamentos: 0, reclamacoes: 0, vacinas: 0,
        dias: { Seg:0, Ter:0, Qua:0, Qui:0, Sex:0, Sab:0 },
        horarios: { '07-09':0, '09-11':0, '11-13':0, '13-15':0, '15-17':0, '17-19':0 },
        heat: _heatVazio(),
        canais: { whatsapp:0, instagram:0, outros:0 },
        motivosCanal: { whatsapp: _motivosVazio(), instagram: _motivosVazio(), outros: _motivosVazio() },
        atendentes: []
    };

    let totalPesoPeriodo = 0;
    let somaAvaliacao    = 0;

    // Para agregar atendentes: mapa nome → {atendimentos, somaAval, peso}
    const atMap = {};

    for (const p of lista) {
        base.total       += p.total       || 0;
        base.contatos    += p.contatos    || 0;
        base.mensagens   += p.mensagens   || 0;
        base.silenciosos += p.silenciosos || 0;
        base.concluidos  += p.concluidos  || 0;
        base.clienteEncerrou += p.clienteEncerrou || 0;
        base.aberto      += p.aberto      || 0;
        base.avalEnviadas    += p.avalEnviadas    || 0;
        base.avalRespondidas += p.avalRespondidas || 0;
        base.avalPendentes   += p.avalPendentes   || 0;
        base.resultados  += p.resultados  || 0;
        base.coleta      += p.coleta      || 0;
        base.atendente   += p.atendente   || 0;
        base.info        += p.info        || 0;
        base.orcamentos  += p.orcamentos  || 0;
        base.reclamacoes += p.reclamacoes || 0;
        base.vacinas     += p.vacinas     || 0;

        // dias
        for (const d of Object.keys(base.dias)) {
            base.dias[d] += (p.dias?.[d] || 0);
        }
        // horários
        for (const h of Object.keys(base.horarios)) {
            base.horarios[h] += (p.horarios?.[h] || 0);
        }
        // canais (WhatsApp / Instagram / Outros)
        if (p.canais) {
            base.canais.whatsapp  += p.canais.whatsapp  || 0;
            base.canais.instagram += p.canais.instagram || 0;
            base.canais.outros    += p.canais.outros    || 0;
        }
        // motivos por canal
        if (p.motivosCanal) {
            for (const ch of ['whatsapp', 'instagram', 'outros']) {
                const src = p.motivosCanal[ch]; if (!src) continue;
                for (const k of Object.keys(base.motivosCanal[ch])) base.motivosCanal[ch][k] += src[k] || 0;
            }
        }
        // heatmap dia × faixa de 2h
        if (p.heat) {
            for (const d of _HEAT_DIAS) {
                for (const f of _HEAT_FAIXAS) {
                    base.heat[d][f] += (p.heat?.[d]?.[f] || 0);
                }
            }
        }
        // avaliação ponderada pelo total de atendimentos
        const peso = p.total || 1;
        somaAvaliacao    += (p.avaliacao || 0) * peso;
        totalPesoPeriodo += peso;

        // atendentes: média ponderada pelo Nº DE AVALIAÇÕES quando existir; senão
        // cai no fallback ponderado por atendimentos (dado antigo sem 'avaliacoes').
        if (p.atendentes) {
            for (const at of p.atendentes) {
                if (!atMap[at.nome]) atMap[at.nome] = { atendimentos: 0, somaQ: 0, qtdAval: 0, somaA: 0, pesoA: 0, env: 0, resp: 0 };
                const q = at.avaliacoes || 0;
                const a = at.atendimentos || 0;
                atMap[at.nome].atendimentos += a;
                atMap[at.nome].somaQ        += (at.avaliacao || 0) * q;   // por nº avaliações
                atMap[at.nome].qtdAval      += q;
                atMap[at.nome].somaA        += (at.avaliacao || 0) * a;   // fallback por atendimentos
                atMap[at.nome].pesoA        += a;
                atMap[at.nome].env          += at.avalEnviadas || 0;
                atMap[at.nome].resp         += at.avalRespondidas || 0;
            }
        }
    }

    base.avaliacao = totalPesoPeriodo ? somaAvaliacao / totalPesoPeriodo : 0;
    base.atendentes = Object.entries(atMap).map(([nome, v]) => ({
        nome,
        atendimentos: v.atendimentos,
        avaliacoes:   v.qtdAval,
        avalEnviadas: v.env, avalRespondidas: v.resp,
        avaliacao:    v.qtdAval ? +(v.somaQ / v.qtdAval).toFixed(2)
                     : v.pesoA  ? +(v.somaA / v.pesoA).toFixed(2)
                     : 0
    }));

    return base;
}

function getPeriodoAnterior() {
    if (filtro.tipo !== 'mes') return null; // só mês único tem "anterior"

    const sorted = [...periodos]
        .filter(p => p.tipo === 'mes')
        .sort((a, b) => (a.ano !== b.ano) ? a.ano - b.ano : a.mes - b.mes);

    const idx = sorted.findIndex(p => p.ano === filtro.ano && p.mes === filtro.mes);
    if (idx <= 0) return null;
    return sorted[idx - 1];
}

function getPeriodsForMesComparacao(ano) {
    // Retorna os meses mensais do ano selecionado, em ordem
    const result = [];
    for (let m = 1; m <= 12; m++) {
        const pMes = periodos.find(p => p.tipo === 'mes' && p.ano === ano && p.mes === m);
        if (pMes) result.push({ mes: m, p: pMes });
    }
    return result;
}

// ============================================================
// EFICIÊNCIA
// ============================================================

function calcEficiencia(p) {
    // Eficiência = MENSAGENS por atendimento (quanto MENOR, melhor — menos msgs
    // gastas por atendimento = mais eficiente/barato, já que paga-se por mensagem).
    if (!p || !p.total || !p.mensagens) return { index: null, hasData: false };
    const index = p.mensagens / p.total;
    return { index, hasData: true };
}

function calcMelhora(atual, anterior) {
    if (!anterior || !atual) return null;
    if (!anterior.total) return null;
    const diff = ((atual.total - anterior.total) / anterior.total) * 100;
    const sinal = diff >= 0 ? '▲' : '▼';
    return { diff, sinal, texto: `${sinal} ${Math.abs(diff).toFixed(1)}% vs mês anterior` };
}

// ============================================================
// RENDER DASHBOARD
// ============================================================

function renderDashboard() {
    const p = getPeriodoAtual();
    const semDados = document.getElementById('sem-dados-aviso');

    if (!p) {
        semDados.style.display = '';
        atualizarKPIs(null);
        renderRankings(null);
        const heatEl = document.getElementById('heat-horario');
        if (heatEl) heatEl.innerHTML = '';
        // Limpar todos os charts (exceto Projeção Financeira — depende do ANO
        // filtrado, não do período exato sem CC, então continua útil mostrar)
        Object.keys(charts).forEach(k => { if (k !== 'faturamento' && k !== 'apicost') destroyChart(k); });
        renderProjecaoFinanceira();
        return;
    }

    semDados.style.display = 'none';
    atualizarKPIs(p);
    renderRankings(p);
    renderCharts(p);
    renderProjecaoFinanceira();

    // Label comparação
    document.getElementById('comp-ano-label').textContent = filtro.ano;
}

function atualizarKPIs(p) {
    const anterior = getPeriodoAnterior();

    if (!p) {
        ['kpi-total','kpi-aberto','kpi-avaliacao','kpi-eficiencia'].forEach(id => {
            const el = document.getElementById(id); if (el) el.textContent = '—';
        });
        ['kpi-total-sub','kpi-aberto-sub','kpi-avaliacao-sub','kpi-eficiencia-sub'].forEach(id => {
            const el = document.getElementById(id); if (!el) return;
            el.textContent = '—'; el.className = 'kpi-sub';
        });
        return;
    }

    const emAberto = p.aberto || 0;   // literal status "Aberto" na planilha (não mais derivado por subtração)

    // Total de Atendimentos
    document.getElementById('kpi-total').textContent = fNum(p.total);
    const subTotal = document.getElementById('kpi-total-sub');
    if (anterior && filtro.tipo === 'mes') {
        const m = calcMelhora(p, anterior);
        if (m) { subTotal.textContent = m.texto; subTotal.className = 'kpi-sub ' + (m.diff >= 0 ? 'up' : 'down'); }
        else  { subTotal.textContent = 'Sem mês anterior'; subTotal.className = 'kpi-sub'; }
    } else {
        subTotal.textContent = filtro.tipo !== 'mes' ? 'Total do período agregado' : 'Sem mês anterior';
        subTotal.className = 'kpi-sub';
    }

    // Atendimentos em Aberto (status Aberto — aguardando finalização)
    document.getElementById('kpi-aberto').textContent = fNum(emAberto);
    const subAberto = document.getElementById('kpi-aberto-sub');
    if (p.total > 0) {
        const pct = ((emAberto / p.total) * 100).toFixed(1);
        subAberto.textContent = `${pct}% aguardando finalização`;
        subAberto.className = 'kpi-sub ' + (emAberto > 0 ? 'warn' : 'up');
    } else {
        subAberto.textContent = '—'; subAberto.className = 'kpi-sub';
    }

    // Eficiência (mensagens por atendimento — MENOR = melhor)
    const ef = calcEficiencia(p);
    const elEf  = document.getElementById('kpi-eficiencia');
    const subEf = document.getElementById('kpi-eficiencia-sub');
    if (!ef.hasData) {
        elEf.textContent = '—';
        subEf.textContent = '⚠ Informe o total de mensagens';
        subEf.className = 'kpi-sub warn';
    } else {
        elEf.textContent = fNum(ef.index, 1);
        if (anterior && filtro.tipo === 'mes') {
            const efAnt = calcEficiencia(anterior);
            if (efAnt.hasData) {
                const diff = ((ef.index - efAnt.index) / efAnt.index) * 100;   // <0 = menos msgs/atend = melhorou
                if (diff <= 0) { subEf.textContent = `▼ ${Math.abs(diff).toFixed(1)}% mais eficiente`; subEf.className = 'kpi-sub up'; }
                else           { subEf.textContent = `▲ ${diff.toFixed(1)}% menos eficiente`;          subEf.className = 'kpi-sub down'; }
            } else { subEf.textContent = 'msgs por atendimento'; subEf.className = 'kpi-sub'; }
        } else {
            subEf.textContent = 'msgs por atendimento (menor = melhor)';
            subEf.className = 'kpi-sub';
        }
    }

    // Avaliação Média
    document.getElementById('kpi-avaliacao').textContent = fAval(p.avaliacao);
    const subAval = document.getElementById('kpi-avaliacao-sub');
    const avalNum = parseFloat(p.avaliacao) || 0;
    let avalClasse = '', avalLabel = '';
    if (avalNum >= 4.5)      { avalClasse = 'up';   avalLabel = '⭐ Excelente'; }
    else if (avalNum >= 3.5) { avalClasse = 'warn'; avalLabel = '👍 Boa'; }
    else                     { avalClasse = 'down'; avalLabel = '⚠ Precisa melhorar'; }
    if (p.avalRespondidas != null || p.avalPendentes != null) {
        avalLabel += ` · ${fNum(p.avalRespondidas || 0)} resp. / ${fNum(p.avalPendentes || 0)} pend.`;
    }
    subAval.textContent = avalLabel;
    subAval.className   = 'kpi-sub ' + avalClasse;
}

function renderRankings(p) {
    const rvEl = document.getElementById('rank-volume');
    const raEl = document.getElementById('rank-avaliacao');

    if (!p || !p.atendentes || !p.atendentes.length) {
        const vazio = '<div class="empty-state" style="padding:16px;"><div class="empty-state-text">Sem dados de atendentes</div></div>';
        if (rvEl) rvEl.innerHTML = vazio;
        if (raEl) raEl.innerHTML = vazio;
        return;
    }

    // Ranking por VOLUME de atendimentos
    const porVolume = [...p.atendentes].sort((a,b) => b.atendimentos - a.atendimentos);
    if (rvEl) rvEl.innerHTML = porVolume.map((at, i) => `
        <div class="rank-item">
            <div class="rank-pos ${posClass(i)}">${i+1}</div>
            <div class="rank-name">${escHtml(at.nome)}</div>
            <div class="rank-val">${fNum(at.atendimentos)} atend.</div>
        </div>
    `).join('');

    // Ranking de QUALIDADE: score composto (média bayesiana × volume). Assim quem
    // atende mais pessoas sobe mesmo com menos avaliações, e 1 nota ruim entre
    // muitas não derruba a posição.
    const porQualidade = [...p.atendentes]
        .map(at => ({ ...at, score: _scoreQualidade(at) }))
        .sort((a,b) => b.score - a.score);
    if (raEl) {
        raEl.innerHTML = porQualidade.map((at, i) => {
            const v = at.avaliacao || 0;
            const cls = v >= 4 ? 'aval-verde' : v >= 3 ? 'aval-amarela' : 'aval-vermelha';
            const pct = Math.max(0, Math.min(100, (v / 5) * 100));
            const nAval = at.avaliacoes || 0;
            return `
            <div class="rank-item rank-aval-item" data-nome="${escHtml(at.nome)}" title="Clique para abrir o dashboard mensal deste atendente">
                <div class="rank-pos ${posClass(i)}">${i+1}</div>
                <div class="rank-aval-main">
                    <div class="rank-aval-top">
                        <span class="rank-name">${escHtml(at.nome)}</span>
                        <span class="aval-badge ${cls}">${fAval(v)}</span>
                    </div>
                    <div class="aval-bar"><div class="aval-bar-fill ${cls}" style="width:${pct}%;"></div></div>
                    <div class="rank-aval-sub">${fNum(at.atendimentos)} atend. · ${fNum(nAval)} avaliaç${nAval===1?'ão':'ões'}</div>
                </div>
            </div>`;
        }).join('');
        // Liga o clique uma única vez (delegação no container, sobrevive ao re-render)
        if (!raEl._avalBound) {
            raEl._avalBound = true;
            raEl.addEventListener('click', (e) => {
                const item = e.target.closest('.rank-aval-item');
                if (item && item.dataset.nome != null) abrirAuditAtendente(item.dataset.nome);
            });
        }
    }
}

// Card "Resposta às Avaliações" — SEMPRE geral (soma todos os atendentes).
// Gauge 0–100% da taxa de resposta do período filtrado + contagem de
// enviadas/respondidas/não respondidas + evolução mês a mês no ano (com média).
function renderAvalResumo(p) {
    destroyChart('avalGauge');
    const ctx = getCtx('chart-aval-gauge');
    const resumoEl = document.getElementById('aval-resumo');
    const pctEl = document.getElementById('aval-gauge-pct');
    const tituloEl = document.getElementById('aval-resumo-titulo');
    if (!p) return;

    const enviadas    = p.avalEnviadas || 0;
    const respondidas = p.avalRespondidas || 0;
    const naoResp = Math.max(0, enviadas - respondidas);
    const pct     = enviadas ? Math.round(respondidas / enviadas * 100) : 0;

    if (tituloEl) tituloEl.textContent = 'Geral · todos os atendentes';
    if (pctEl) pctEl.textContent = pct + '%';

    if (ctx) {
        charts['avalGauge'] = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Respondidas', 'Não respondidas'],
                datasets: [{ data: [respondidas, naoResp], backgroundColor: ['#059669', '#e2e8f0'], borderWidth: 0 }]
            },
            options: {
                responsive: true, maintainAspectRatio: false, cutout: '78%',
                rotation: -90, circumference: 360,
                plugins: {
                    legend: { display: false },
                    tooltip: { callbacks: { label: ctx => ` ${ctx.label}: ${fNum(ctx.raw)}` } }
                }
            }
        });
    }

    if (resumoEl) resumoEl.innerHTML = `
        <div class="aval-res-row"><span class="aval-det-dot" style="background:#64748b"></span>Avaliações enviadas <strong>${fNum(enviadas)}</strong></div>
        <div class="aval-res-row"><span class="aval-det-dot" style="background:#059669"></span>Respondida <strong>${fNum(respondidas)}</strong></div>
        <div class="aval-res-row"><span class="aval-det-dot" style="background:#dc2626"></span>Avaliação não respondida <strong>${fNum(naoResp)}</strong></div>`;

    _renderAvalEvolucaoChart();
}

// Evolução da taxa de resposta (%) mês a mês no ano filtrado, com linha de média.
function _renderAvalEvolucaoChart() {
    destroyChart('avalEvolucao');
    const ctx = getCtx('chart-aval-evolucao');
    if (!ctx) return;
    const ano = filtro.ano || new Date().getFullYear();
    const meses = getPeriodsForMesComparacao(ano);
    const labels = meses.map(item => MESES_ABR[item.mes - 1]);
    const serie = meses.map(item => {
        const env = item.p.avalEnviadas || 0;
        if (!env) return null;
        return +((item.p.avalRespondidas || 0) / env * 100).toFixed(1);
    });
    const avg = _calcAvgLine(serie);

    charts['avalEvolucao'] = new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [
                { label: '% respondida', data: serie, borderColor: '#059669', backgroundColor: 'rgba(5,150,105,0.08)', fill: true, tension: .3, spanGaps: true, pointRadius: 3 },
                { label: 'Média', data: avg, borderColor: '#8b5cf6', borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0, fill: false, spanGaps: true }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: true, labels: { color: '#475569', font: { size: 9 }, boxWidth: 10 } },
                tooltip: { callbacks: { label: ctx => ctx.raw == null ? ` ${ctx.dataset.label}: sem dado` : ` ${ctx.dataset.label}: ${ctx.raw}%` } }
            },
            scales: {
                y: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b', font: { size: 9 } }, min: 0, max: 100 },
                x: { grid: { display: false }, ticks: { color: '#475569', font: { size: 9 } } }
            }
        }
    });
}

// Score de qualidade do atendente. Combina:
//  • média bayesiana da nota — poucas avaliações puxam para um prior neutro,
//    então 1 nota ruim isolada não desqualifica a % de qualidade;
//  • fator de volume (log dos atendimentos) — quem atendeu mais pessoas sobe.
const _QUAL_PRIOR = 4.5;   // nota "neutra" quando há poucas avaliações
const _QUAL_C     = 20;    // peso do prior (nº de avaliações "virtuais")
function _scoreQualidade(at) {
    const q   = at.avaliacoes || 0;
    const avg = at.avaliacao  || 0;
    const notaAj   = (_QUAL_C * _QUAL_PRIOR + q * avg) / (_QUAL_C + q);
    const volBoost = Math.log10(1 + (at.atendimentos || 0));
    return notaAj * volBoost;
}

// Ao passar o mouse sobre o "i", ancora o popover à esquerda ou à direita
// conforme o espaço até a borda da tela (evita corte).
document.addEventListener('mouseover', (e) => {
    const w = e.target.closest && e.target.closest('.info-wrap');
    if (!w) return;
    const r = w.getBoundingClientRect();
    w.classList.toggle('info-right', (window.innerWidth - r.left) < 270);
});

// Abre/fecha o popover de informação do card (clique — útil no toque).
function toggleInfo(ev, btn) {
    ev.stopPropagation();
    const abrir = !btn.classList.contains('info-open');
    document.querySelectorAll('.info-btn.info-open').forEach(b => b.classList.remove('info-open'));
    if (abrir) {
        const wrap = btn.parentElement;
        // ancora à direita se o card estiver perto da borda direita da tela
        const r = wrap.getBoundingClientRect();
        wrap.classList.toggle('info-right', (window.innerWidth - r.left) < 270);
        btn.classList.add('info-open');
        const fechar = (e) => {
            if (!wrap.contains(e.target)) { btn.classList.remove('info-open'); document.removeEventListener('click', fechar); }
        };
        setTimeout(() => document.addEventListener('click', fechar), 0);
    }
}

// ============================================================
// CHARTS
// ============================================================

function renderCharts(p) {
    chartDadosGerais(p);
    chartBuscam(p);
    chartDias(p);
    renderHeatmap(p);
    chartCanais(p);
    chartClientes(p);
    renderAvalResumo(p);
    // Sempre aberto — antes só renderizava com o card expandido (toggleComparacao)
    chartComparacao(filtro.ano);
}

function chartCanais(p) {
    destroyChart('canais');
    const ctx = getCtx('chart-canais');
    const legEl = document.getElementById('canais-legenda');
    if (!ctx || !p) return;

    const c = p.canais || { whatsapp:0, instagram:0, outros:0 };
    const itens = [
        { nome: 'WhatsApp',  v: c.whatsapp  || 0, cor: '#25D366' },
        { nome: 'Instagram', v: c.instagram || 0, cor: '#E1306C' },
        { nome: 'Outros',    v: c.outros    || 0, cor: '#94a3b8' }
    ].filter(x => x.v > 0);
    const soma = itens.reduce((a, b) => a + b.v, 0);

    if (!soma) {
        if (legEl) legEl.innerHTML = '<div class="canais-vazio">Sem coluna <strong>Conexão</strong> na planilha.<br>Reimporte um relatório que tenha essa coluna (WhatsApp / Instagram).</div>';
        return;
    }

    charts['canais'] = new Chart(ctx, {
        type: 'pie',
        data: {
            labels: itens.map(x => x.nome),
            datasets: [{ data: itens.map(x => x.v), backgroundColor: itens.map(x => x.cor), borderWidth: 2, borderColor: '#fff', hoverOffset: 6 }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: ctx => ` ${ctx.label}: ${fNum(ctx.raw)} (${((ctx.raw/soma)*100).toFixed(1)}%)` } }
            }
        }
    });

    if (legEl) legEl.innerHTML = itens.map(x => `
        <div class="canal-leg-item">
            <span class="canal-leg-dot" style="background:${x.cor}"></span>
            <span class="canal-leg-nome">${x.nome}</span>
            <span class="canal-leg-val">${fNum(x.v)} <em>(${((x.v/soma)*100).toFixed(1)}%)</em></span>
        </div>`).join('');
}

function destroyChart(key) {
    if (charts[key]) {
        charts[key].destroy();
        charts[key] = null;
    }
}

function getCtx(id) {
    return document.getElementById(id)?.getContext('2d');
}

function chartDadosGerais(p) {
    destroyChart('geral');
    const ctx = getCtx('chart-geral');
    if (!ctx || !p) return;

    const concluidos = p.concluidos || 0;
    const emAberto   = p.aberto || 0;
    const mensagens  = p.mensagens || 0;

    charts['geral'] = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: ['Concluídos', 'Em Aberto', 'Mensagens ÷ 100'],
            datasets: [{
                label: 'Valor',
                data: [concluidos, emAberto, Math.round(mensagens / 100)],
                backgroundColor: ['rgba(5,150,105,0.85)', 'rgba(217,119,6,0.85)', 'rgba(37,99,235,0.8)'],
                borderRadius: 6,
                borderSkipped: false
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: ctx => {
                            if (ctx.label === 'Mensagens ÷ 100') return ` ${fNum(ctx.raw * 100)} mensagens`;
                            return ` ${fNum(ctx.raw)} atendimentos`;
                        }
                    }
                }
            },
            scales: {
                x: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b' }, beginAtZero: true },
                y: { grid: { display: false }, ticks: { color: '#475569', font: { weight: '600' } } }
            }
        }
    });
}

function chartComparacao(ano) {
    destroyChart('comp');
    const ctx = getCtx('chart-comp');
    if (!ctx) return;

    const lista = getPeriodsForMesComparacao(ano);
    const resumoEl = document.getElementById('comp-resumo');
    if (!lista.length) { if (resumoEl) resumoEl.textContent = ''; return; }

    // Índice de eficiência por mês (atend. por mil msgs); null quando não há mensagens
    const efData = lista.map(item => {
        const ef = calcEficiencia(item.p);
        return ef.hasData ? parseFloat(ef.index.toFixed(1)) : null;
    });

    // Cor de cada ponto: MENOR msgs/atend = melhorou (verde); maior = piorou (vermelho)
    let ultimoValido = null;
    const pointColors = efData.map(v => {
        if (v == null) return '#94a3b8';
        let cor = '#2563eb';
        if (ultimoValido != null) cor = v <= ultimoValido ? '#059669' : '#dc2626';
        ultimoValido = v;
        return cor;
    });

    // Resumo evolução/regressão (primeiro vs último mês com dados) — queda = melhora
    if (resumoEl) {
        const validos = efData.filter(v => v != null);
        if (validos.length >= 2) {
            const ini = validos[0], fim = validos[validos.length - 1];
            const diff = ((fim - ini) / ini) * 100;
            resumoEl.textContent = diff <= 0
                ? `▼ ${Math.abs(diff).toFixed(1)}% mais eficiente no período`
                : `▲ ${diff.toFixed(1)}% menos eficiente no período`;
            resumoEl.style.color = diff <= 0 ? '#059669' : '#dc2626';
        } else {
            resumoEl.textContent = 'Informe as mensagens dos meses para comparar';
            resumoEl.style.color = '#94a3b8';
        }
    }

    // Linha de tendência (regressão linear sobre os meses com dado) e linha de
    // média (valor médio dos meses com dado) — mesmo período/eixo do gráfico.
    const trendData = _calcTrendLine(efData);
    const avgData   = _calcAvgLine(efData);

    // Meta (cadastrada em Inserir Dados, tipo "mensagens" — reduzir o volume
    // trocado). O alvo é em nº de mensagens; aqui é convertido pro mesmo eixo
    // do gráfico (msgs/atendimento) dividindo pelos atendimentos reais do mês,
    // pra já mostrar em que nível de eficiência aquela meta colocaria o mês.
    const metaMsg  = _metaDoSlot('eficiencia', 'mensagens');
    const metaData = metaMsg ? lista.map(item => {
        const alvoMsgs = _metaAlvoParaMes(metaMsg, ano, item.mes);
        if (alvoMsgs == null || !item.p || !item.p.total) return null;
        return +(alvoMsgs / item.p.total).toFixed(2);
    }) : null;
    const metaCor = metaMsg ? (metaMsg.cor || _corPadraoTipoMeta('mensagens')) : null;

    const datasets = [
        {
            label: 'Eficiência (msgs/atendimento)',
            data: efData,
            borderColor: '#2563eb',
            backgroundColor: 'rgba(37,99,235,0.08)',
            pointBackgroundColor: pointColors,
            pointBorderColor: pointColors,
            pointRadius: 5,
            pointHoverRadius: 7,
            tension: 0.35,
            fill: true,
            spanGaps: true,
            order: 1
        },
        {
            label: 'Tendência',
            data: trendData,
            borderColor: '#d97706',
            borderDash: [7, 4],
            borderWidth: 2,
            pointRadius: 0,
            pointHitRadius: 0,
            fill: false,
            tension: 0,
            spanGaps: true,
            order: 2
        },
        {
            label: 'Média',
            data: avgData,
            borderColor: '#8b5cf6',
            borderDash: [2, 3],
            borderWidth: 1.5,
            pointRadius: 0,
            pointHitRadius: 0,
            fill: false,
            tension: 0,
            spanGaps: true,
            order: 3
        }
    ];
    if (metaData) {
        datasets.push({
            label: `Meta — ${metaMsg.nome}`,
            data: metaData,
            borderColor: metaCor,
            borderDash: [3, 3],
            borderWidth: 2,
            pointRadius: 0,
            pointHitRadius: 0,
            fill: false,
            tension: 0,
            spanGaps: true,
            order: 0
        });
    }

    charts['comp'] = new Chart(ctx, {
        type: 'line',
        data: {
            labels: lista.map(item => MESES_ABR[item.mes - 1]),
            datasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { labels: { color: '#475569', font: { size: 11 } } },
                tooltip: {
                    callbacks: {
                        label: ctx => {
                            if (ctx.raw == null) return ` ${ctx.dataset.label}: sem dados`;
                            return ` ${ctx.dataset.label}: ${ctx.raw} msgs por atendimento`;
                        }
                    }
                }
            },
            scales: {
                y: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b' }, beginAtZero: true,
                     title: { display: true, text: 'Msgs/atendimento (menor = melhor)', color: '#94a3b8', font: { size: 10 } } },
                x: { grid: { display: false }, ticks: { color: '#475569' } }
            }
        }
    });
}

// Regressão linear simples (y = a + b·x) sobre os pontos não-nulos de um array;
// devolve um array do mesmo tamanho, com null nas posições sem dado (spanGaps
// cuida do visual). Usada nas linhas de "Tendência" dos gráficos de linha.
function _calcTrendLine(vals) {
    const pts = vals.map((v, i) => v == null ? null : [i, v]).filter(Boolean);
    if (pts.length < 2) return vals.map(() => null);
    const n = pts.length;
    const sumX  = pts.reduce((s, [x])    => s + x, 0);
    const sumY  = pts.reduce((s, [, y])  => s + y, 0);
    const sumXY = pts.reduce((s, [x, y]) => s + x * y, 0);
    const sumX2 = pts.reduce((s, [x])    => s + x * x, 0);
    const denom = n * sumX2 - sumX * sumX;
    if (!denom) return vals.map(() => null);
    const b = (n * sumXY - sumX * sumY) / denom;
    const a = (sumY - b * sumX) / n;
    return vals.map((v, i) => v == null ? null : +(a + b * i).toFixed(2));
}

// Linha de média — mesmo valor (a média dos pontos com dado) repetido em toda
// a extensão do eixo X, só null onde o próprio ponto não tem dado.
function _calcAvgLine(vals) {
    const nums = vals.filter(v => v != null);
    if (!nums.length) return vals.map(() => null);
    const avg = nums.reduce((s, v) => s + v, 0) / nums.length;
    return vals.map(v => v == null ? null : +avg.toFixed(2));
}

// Canal selecionado no card "Por Que Buscam" ('todos' | 'whatsapp' | 'instagram')
let buscamCanal = 'todos';
const _BUSCAM_CANAIS = ['todos', 'whatsapp', 'instagram'];
const _BUSCAM_CANAL_LBL = { todos: 'Todos os canais', whatsapp: 'WhatsApp', instagram: 'Instagram' };

function ciclarBuscamCanal(dir) {
    const i = _BUSCAM_CANAIS.indexOf(buscamCanal);
    buscamCanal = _BUSCAM_CANAIS[(i + dir + _BUSCAM_CANAIS.length) % _BUSCAM_CANAIS.length];
    chartBuscam(getPeriodoAtual());   // respeita o filtro atual
}

function chartBuscam(p) {
    destroyChart('buscam');
    const ctx = getCtx('chart-buscam');
    const lblEl = document.getElementById('buscam-canal-label');
    if (lblEl) lblEl.textContent = _BUSCAM_CANAL_LBL[buscamCanal];
    _renderBuscamGrowthChart();   // independe de "p" (varre o ano inteiro) — roda mesmo sem período atual
    if (!ctx || !p) return;

    const labels = ['Resultados', 'Coleta Dom.', 'Falar Atend.', 'Info Gerais', 'Orçamentos', 'Reclamações', 'Vacinas'];
    const colors = ['#3b82f6', '#06b6d4', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#ec4899'];

    // Fonte dos dados conforme o canal selecionado
    let cats, totalCanal;
    if (buscamCanal === 'todos') {
        cats = [p.resultados, p.coleta, p.atendente, p.info, p.orcamentos, p.reclamacoes, p.vacinas].map(v => v || 0);
        totalCanal = p.total || 0;
    } else {
        const m = p.motivosCanal?.[buscamCanal] || {};
        cats = [m.resultados, m.coleta, m.atendente, m.info, m.orcamentos, m.reclamacoes, m.vacinas].map(v => v || 0);
        totalCanal = p.canais?.[buscamCanal] || 0;
    }
    const data = cats.slice();

    // Fatia "Sem fila (paciente)" = total do canal − categorias (fecha a soma).
    const somaCat = data.reduce((a, b) => a + b, 0);
    const outros  = Math.max(0, totalCanal - somaCat);
    if (outros > 0) { labels.push('Sem fila (paciente)'); data.push(outros); colors.push('#94a3b8'); }

    charts['buscam'] = new Chart(ctx, {
        type: 'pie',
        data: {
            labels,
            datasets: [{ data, backgroundColor: colors, borderWidth: 2, borderColor: '#fff', hoverOffset: 6 }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'right',
                    labels: {
                        color: '#475569', font: { size: 11 }, padding: 8, boxWidth: 12,
                        // Mostra quantidade + % ao lado de cada categoria (sempre visível)
                        generateLabels: (chart) => {
                            const d = chart.data.datasets[0].data;
                            const tot = d.reduce((a, b) => a + b, 0) || 1;
                            return chart.data.labels.map((lab, i) => ({
                                text: `${lab}: ${fNum(d[i] || 0)} (${((d[i] || 0) / tot * 100).toFixed(1)}%)`,
                                fillStyle: colors[i], strokeStyle: colors[i], lineWidth: 0, index: i,
                                hidden: !chart.getDataVisibility(i)   // risca + some ao clicar
                            }));
                        }
                    }
                },
                tooltip: {
                    callbacks: {
                        label: ctx => ` ${ctx.label}: ${fNum(ctx.raw)} (${((ctx.raw / data.reduce((a,b)=>a+b,0))*100).toFixed(1)}%)`
                    }
                }
            }
        }
    });
}

// Crescimento de atendimento por canal (Conexão), mês a mês no ano filtrado —
// interativo com o mesmo seletor de canal do gráfico de pizza acima ("Todos"
// mostra WhatsApp em verde + Instagram em vermelho + Outros se houver dado;
// um canal específico mostra só a linha dele), com linha de média.
function _renderBuscamGrowthChart() {
    destroyChart('buscamGrowth');
    const ctx = getCtx('chart-buscam-growth');
    if (!ctx) return;

    const ano   = filtro.ano || new Date().getFullYear();
    const meses = getPeriodsForMesComparacao(ano);
    const labels = meses.map(item => MESES_ABR[item.mes - 1]);

    const seriesDef = [];
    if (buscamCanal === 'todos') {
        seriesDef.push({ key: 'whatsapp', label: 'WhatsApp', color: '#25D366' });
        seriesDef.push({ key: 'instagram', label: 'Instagram', color: '#dc2626' });
        if (meses.some(item => (item.p.canais?.outros || 0) > 0)) {
            seriesDef.push({ key: 'outros', label: 'Outros', color: '#94a3b8' });
        }
    } else if (buscamCanal === 'whatsapp') {
        seriesDef.push({ key: 'whatsapp', label: 'WhatsApp', color: '#25D366' });
    } else if (buscamCanal === 'instagram') {
        seriesDef.push({ key: 'instagram', label: 'Instagram', color: '#dc2626' });
    }

    // Coluna (barra) por canal — não linha; a média de cada série é que vem
    // sobreposta em linha, igual ao padrão dos outros gráficos de coluna.
    const datasets = seriesDef.map(def => ({
        type: 'bar',
        label: def.label,
        data: meses.map(item => item.p.canais?.[def.key] ?? 0),
        backgroundColor: def.color + 'cc',
        borderRadius: 5,
        order: 2
    }));

    // 1 linha de média por série visível (mesma cor da barra, tracejada) — assim
    // dá pra comparar cada canal com a própria média, não só uma média geral.
    seriesDef.forEach((def, i) => {
        datasets.push({
            type: 'line',
            label: `Média ${def.label}`,
            data: _calcAvgLine(datasets[i].data),
            borderColor: def.color,
            borderDash: [6, 4], borderWidth: 1.5,
            pointRadius: 0, pointHitRadius: 0, fill: false, spanGaps: true,
            order: 1
        });
    });

    charts['buscamGrowth'] = new Chart(ctx, {
        data: { labels, datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: true, labels: { color: '#475569', font: { size: 9 }, boxWidth: 10 } },
                tooltip: { callbacks: { label: ctx => ctx.raw == null ? ` ${ctx.dataset.label}: sem dado` : ` ${ctx.dataset.label}: ${fNum(ctx.raw)} atend.` } }
            },
            scales: {
                y: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b', font: { size: 9 } }, beginAtZero: true },
                x: { grid: { display: false }, ticks: { color: '#475569', font: { size: 9 } } }
            }
        }
    });
}

function chartDias(p) {
    destroyChart('dias');
    const ctx = getCtx('chart-dias');
    if (!ctx || !p) return;

    const dias  = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
    const vals  = dias.map(d => p.dias?.[d] || 0);
    const maxV  = Math.max(...vals);
    // Cores sólidas: dia de maior fluxo em âmbar, demais em azul. Só destaca se houver dado.
    const cores  = vals.map(v => (maxV > 0 && v === maxV) ? '#d97706' : '#2563eb');
    const bordas = vals.map(v => (maxV > 0 && v === maxV) ? '#b45309' : '#1d4ed8');
    const soma  = vals.reduce((a, b) => a + b, 0);
    const media = soma ? soma / vals.length : 0;

    charts['dias'] = new Chart(ctx, {
        data: {
            labels: dias,
            datasets: [
                {
                    type: 'bar',
                    label: 'Atendimentos',
                    data: vals,
                    backgroundColor: cores,
                    borderColor: bordas,
                    borderWidth: 1,
                    borderRadius: 6,
                    borderSkipped: false,
                    order: 2
                },
                {
                    type: 'line',
                    label: 'Média',
                    data: dias.map(() => +media.toFixed(1)),
                    borderColor: '#8b5cf6',
                    borderDash: [7, 4],
                    borderWidth: 2,
                    pointRadius: 0,
                    pointHitRadius: 0,
                    fill: false,
                    tension: 0,
                    order: 1
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: true, labels: { color: '#475569', font: { size: 11 }, boxWidth: 14 } },
                tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ${fNum(ctx.raw, ctx.dataset.label === 'Média' ? 1 : 0)}` } }
            },
            scales: {
                y: { grid: { color: '#e2e8f0' }, ticks: { color: '#64748b' }, beginAtZero: true },
                x: { grid: { display: false }, ticks: { color: '#475569', font: { weight: '600' } } }
            }
        }
    });
}

// Faixas fixas de volume (independem do máximo do período — mesma contagem vira
// sempre a mesma cor, comparável entre dias/horas/meses).
const _HEAT_BANDS = [
    { min: 0,  max: 5,        rgb: [58, 169, 129], label: '0-5'   },
    { min: 6,  max: 15,       rgb: [140, 193, 82], label: '6-15'  },
    { min: 16, max: 30,       rgb: [240, 164, 78], label: '16-30' },
    { min: 31, max: 60,       rgb: [239, 125, 87], label: '31-60' },
    { min: 61, max: Infinity, rgb: [226, 64, 46],  label: '61+'   }
];
function _heatBand(v) {
    return _HEAT_BANDS.find(b => v >= b.min && v <= b.max) || _HEAT_BANDS[_HEAT_BANDS.length - 1];
}

function renderHeatmap(p) {
    const wrap = document.getElementById('heat-horario');
    if (!wrap) return;
    if (!p) { wrap.innerHTML = ''; return; }

    const faixas = _HEAT_FAIXAS;
    const faixaLabel = f => f.replace('-', 'h–') + 'h';
    const linhas = _HEAT_DIAS.map(d => ({
        rotulo: d,
        valores: faixas.map(f => p.heat?.[d]?.[f] || 0)
    }));

    const cell = (v, dia, faixa) => {
        const [r, g, b] = _heatBand(v).rgb;
        const lum = (0.299 * r + 0.587 * g + 0.114 * b);
        const cor = lum > 150 ? '#1e293b' : '#fff';
        return `<div class="heat-cell" style="background:rgb(${r},${g},${b});color:${cor};" title="${dia} ${faixaLabel(faixa)} — ${fNum(v)} atendimento${v===1?'':'s'}">${v ? fNum(v) : ''}</div>`;
    };

    // Legenda (índice de faixas) no topo
    let html = '<div class="heat-legend heat-legend-bands heat-legend-top">';
    _HEAT_BANDS.forEach(b => {
        html += `<span class="heat-legend-item"><span class="heat-legend-swatch" style="background:rgb(${b.rgb.join(',')})"></span>${b.label}</span>`;
    });
    html += '</div>';

    // Grade: 1 col de rótulo + 9 colunas de faixa de 2h
    html += '<div class="heat-scroll"><div class="heat-grid heat-grid-hora" style="grid-template-columns: 46px repeat(' + faixas.length + ', minmax(40px,1fr));">';
    html += '<div class="heat-corner"></div>';
    faixas.forEach(f => { html += `<div class="heat-colhead">${faixaLabel(f)}</div>`; });
    linhas.forEach(l => {
        html += `<div class="heat-rowhead">${l.rotulo}</div>`;
        l.valores.forEach((v, i) => { html += cell(v, l.rotulo, faixas[i]); });
    });
    html += '</div></div>';

    wrap.innerHTML = html;
}

function chartClientes(p) {
    destroyChart('clientes');
    const ctx = getCtx('chart-clientes');
    if (!ctx || !p) return;

    const concluidos  = p.concluidos  || 0;
    const silenciosos = p.silenciosos || 0;
    const cliente     = p.clienteEncerrou || 0;
    const emAberto    = p.aberto || 0;

    charts['clientes'] = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: ['Resolvidos', 'Silenciosos', 'Em andamento', 'Cliente encerrou'],
            datasets: [{
                data: [concluidos, silenciosos, emAberto, cliente],
                backgroundColor: ['rgba(5,150,105,0.8)', 'rgba(220,38,38,0.8)', 'rgba(217,119,6,0.8)', 'rgba(100,116,139,0.85)'],
                borderWidth: 2,
                borderColor: '#fff',
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '55%',
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: { color: '#475569', font: { size: 11 }, padding: 14, boxWidth: 12 }
                },
                tooltip: {
                    callbacks: {
                        label: ctx => {
                            const total = ctx.dataset.data.reduce((a,b) => a+b, 0) || 1;
                            return ` ${ctx.label}: ${fNum(ctx.raw)} (${((ctx.raw/total)*100).toFixed(1)}%)`;
                        }
                    }
                }
            }
        }
    });
}

// ============================================================
// MODAL
// ============================================================

function abrirModal(id) {
    editandoId = id;
    const modal = document.getElementById('modal');
    const title = document.getElementById('modal-title');
    modal.style.display = 'flex';

    // Grava o tipo (cc/ia) no campo oculto — assim salvarPeriodo sabe onde salvar
    const tipoEl = document.getElementById('m-dash-tipo');
    const badge  = document.getElementById('modal-tipo-badge');
    if (tipoEl) tipoEl.value = dashTipo;
    if (badge) {
        badge.textContent = dashTipo.toUpperCase();
        badge.className   = 'entry-tipo-badge badge-' + dashTipo;
    }

    // Usa o array correto para encontrar o período ao editar
    const listaAtual = dashTipo === 'ia' ? periodos_ia : periodos_cc;

    if (id) {
        const p = listaAtual.find(x => x.id === id);
        if (p) {
            title.textContent = 'Editar Período';
            preencherModal(p);
        }
    } else {
        title.textContent = 'Inserir Período';
        limparFormModal();
    }
}

function fecharModal() {
    document.getElementById('modal').style.display = 'none';
    editandoId = null;
    limparFormModal();
}

function modalOverlayClick(e) {
    if (e.target === document.getElementById('modal')) fecharModal();
}

function limparFormModal() {
    const ano = new Date().getFullYear();
    const mes = new Date().getMonth() + 1;

    document.getElementById('m-tipo').value     = 'mes';
    document.getElementById('m-ano').value      = ano;
    document.getElementById('m-mes').value      = mes;

    const numIds = ['m-total','m-mensagens','m-avaliacao','m-silenciosos','m-concluidos',
        'm-resultados','m-coleta','m-atendente','m-info','m-orcamentos','m-reclamacoes','m-vacinas',
        'm-seg','m-ter','m-qua','m-qui','m-sex','m-sab',
        'm-h07','m-h09','m-h11','m-h13','m-h15','m-h17'];
    numIds.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });

    atendentesForm = [];
    renderAtendentesInputs();
    onModalTipoChange();
}

function preencherModal(p) {
    document.getElementById('m-tipo').value     = p.tipo || 'mes';
    document.getElementById('m-ano').value      = p.ano  || new Date().getFullYear();
    document.getElementById('m-mes').value      = p.mes  || 1;

    document.getElementById('m-total').value      = p.total      || '';
    document.getElementById('m-mensagens').value  = p.mensagens  || '';
    document.getElementById('m-avaliacao').value  = p.avaliacao  || '';
    document.getElementById('m-silenciosos').value= p.silenciosos|| '';
    document.getElementById('m-concluidos').value = p.concluidos || '';

    document.getElementById('m-resultados').value = p.resultados || '';
    document.getElementById('m-coleta').value     = p.coleta     || '';
    document.getElementById('m-atendente').value  = p.atendente  || '';
    document.getElementById('m-info').value       = p.info       || '';
    document.getElementById('m-orcamentos').value = p.orcamentos || '';
    document.getElementById('m-reclamacoes').value= p.reclamacoes|| '';
    document.getElementById('m-vacinas').value    = p.vacinas    || '';

    document.getElementById('m-seg').value = p.dias?.Seg || '';
    document.getElementById('m-ter').value = p.dias?.Ter || '';
    document.getElementById('m-qua').value = p.dias?.Qua || '';
    document.getElementById('m-qui').value = p.dias?.Qui || '';
    document.getElementById('m-sex').value = p.dias?.Sex || '';
    document.getElementById('m-sab').value = p.dias?.Sab || '';

    document.getElementById('m-h07').value = p.horarios?.['07-09'] || '';
    document.getElementById('m-h09').value = p.horarios?.['09-11'] || '';
    document.getElementById('m-h11').value = p.horarios?.['11-13'] || '';
    document.getElementById('m-h13').value = p.horarios?.['13-15'] || '';
    document.getElementById('m-h15').value = p.horarios?.['15-17'] || '';
    document.getElementById('m-h17').value = p.horarios?.['17-19'] || '';

    atendentesForm = p.atendentes ? p.atendentes.map(a => ({ ...a })) : [];
    renderAtendentesInputs();
    onModalTipoChange();
}

function lerModal() {
    const n = id => parseFloat(document.getElementById(id)?.value) || 0;
    const s = id => document.getElementById(id)?.value || '';

    return {
        tipo:      s('m-tipo') || 'mes',
        ano:       parseInt(s('m-ano')) || new Date().getFullYear(),
        mes:       parseInt(s('m-mes')) || 1,
        quinzena:  null,

        total:      n('m-total'),
        contatos:   n('m-total'),
        mensagens:  n('m-mensagens'),
        avaliacao:  n('m-avaliacao'),
        silenciosos:n('m-silenciosos'),
        concluidos: n('m-concluidos'),

        resultados: n('m-resultados'),
        coleta:     n('m-coleta'),
        atendente:  n('m-atendente'),
        info:       n('m-info'),
        orcamentos: n('m-orcamentos'),
        reclamacoes:n('m-reclamacoes'),
        vacinas:    n('m-vacinas'),

        dias: {
            Seg: n('m-seg'),
            Ter: n('m-ter'),
            Qua: n('m-qua'),
            Qui: n('m-qui'),
            Sex: n('m-sex'),
            Sab: n('m-sab')
        },
        horarios: {
            '07-09': n('m-h07'),
            '09-11': n('m-h09'),
            '11-13': n('m-h11'),
            '13-15': n('m-h13'),
            '15-17': n('m-h15'),
            '17-19': n('m-h17')
        },
        atendentes: atendentesForm.map(a => ({ ...a }))
    };
}

function onModalTipoChange() {
    const tipo = document.getElementById('m-tipo').value;
    const mesGroup = document.getElementById('m-mes-group');
    if (mesGroup) mesGroup.style.display = (tipo === 'ano') ? 'none' : '';
}

function salvarPeriodo() {
    const data = lerModal();

    // Validação básica
    if (!data.tipo || !data.ano) {
        alert('Preencha o tipo e o ano do período.');
        return;
    }
    if (data.tipo !== 'ano' && !data.mes) {
        alert('Selecione o mês do período.');
        return;
    }

    // Determina o dataset correto pelo campo oculto (CC ou IA) — não pelo estado global
    const tipoPeriodo = document.getElementById('m-dash-tipo')?.value || dashTipo;
    let listaAtual = tipoPeriodo === 'ia' ? periodos_ia : periodos_cc;

    // Verificar duplicata APENAS dentro do mesmo dataset (CC≠IA são independentes)
    const duplicata = listaAtual.find(p => {
        if (p.id === editandoId) return false;
        if (p.tipo !== data.tipo || p.ano !== data.ano) return false;
        if (data.tipo === 'ano') return true;
        if (p.mes !== data.mes) return false;
        if (data.tipo === 'quinzena') return p.quinzena === data.quinzena;
        return true;
    });

    if (duplicata) {
        if (!confirm(`Já existe um período "${duplicata.nome}" em ${tipoPeriodo.toUpperCase()}. Deseja substituí-lo?`)) return;
        listaAtual = listaAtual.filter(p => p.id !== duplicata.id);
    }

    data.nome = gerarNome(data.tipo, data.ano, data.mes, data.quinzena);

    if (editandoId) {
        const idx = listaAtual.findIndex(p => p.id === editandoId);
        if (idx !== -1) {
            listaAtual[idx] = { ...listaAtual[idx], ...data };
        }
    } else {
        data.id = gerarId();
        listaAtual.push(data);
    }

    // Atualiza os arrays globais com a lista modificada
    if (tipoPeriodo === 'ia') periodos_ia = listaAtual;
    else                      periodos_cc = listaAtual;

    // Salva no Firebase e localStorage para o tipo correto
    const savedTipo = dashTipo;
    dashTipo = tipoPeriodo;
    periodos  = listaAtual;
    salvarStorage();
    dashTipo = savedTipo;
    periodos  = savedTipo === 'ia' ? periodos_ia : periodos_cc;

    fecharModal();
    atualizarFiltroSelects();
    renderDashboard();
    renderSpreadsheet();
}

function excluirPeriodo(id) {
    const p = periodos.find(x => x.id === id);
    if (!p) return;
    if (!confirm(`Deseja excluir o período "${p.nome}"? Esta ação não pode ser desfeita.`)) return;

    periodos = periodos.filter(x => x.id !== id);
    salvarStorage();
    atualizarFiltroSelects();
    renderDashboard();
    renderSpreadsheet();
}

// ============================================================
// ATENDENTES (modal dinâmico)
// ============================================================

function adicionarAtendente() {
    atendentesForm.push({ nome: '', atendimentos: 0, avaliacao: 0 });
    renderAtendentesInputs();
}

function removerAtendente(i) {
    atendentesForm.splice(i, 1);
    renderAtendentesInputs();
}

function renderAtendentesInputs() {
    const container = document.getElementById('modal-atendentes-inputs');
    if (!container) return;

    if (!atendentesForm.length) {
        container.innerHTML = '<div style="font-size:0.82rem;color:var(--muted);padding:6px 4px;">Nenhum atendente adicionado.</div>';
        return;
    }

    container.innerHTML = atendentesForm.map((at, i) => `
        <div class="atendente-row" id="atrow-${i}">
            <input type="text"   placeholder="Nome completo"
                value="${escAttr(at.nome)}"
                oninput="atendentesForm[${i}].nome = this.value">
            <input type="number" placeholder="0" min="0"
                value="${at.atendimentos || ''}"
                oninput="atendentesForm[${i}].atendimentos = parseFloat(this.value)||0">
            <input type="number" placeholder="0.0" min="0" max="5" step="0.1"
                value="${at.avaliacao || ''}"
                oninput="atendentesForm[${i}].avaliacao = parseFloat(this.value)||0">
            <button class="btn-icon remove" onclick="removerAtendente(${i})" title="Remover">✕</button>
        </div>
    `).join('');
}

// ============================================================
// SPREADSHEET
// ============================================================

function renderSpreadsheet() {
    // Renderiza a tabela CC e a tabela IA com os dados de cada storage
    _renderSpreadsheetTipo('cc', 'tabela-cc-body');
    _renderSpreadsheetTipo('ia', 'tabela-ia-body');
}

function _renderSpreadsheetTipo(tipo, tbodyId) {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    const lista = _carregarPeriodosTipo(tipo);
    const emptyIcon = tipo === 'ia' ? '🤖' : '📂';
    const emptyLabel = tipo === 'ia' ? 'Nenhum período IA registrado' : 'Nenhum período CC registrado';

    if (!lista.length) {
        tbody.innerHTML = `<tr><td colspan="11"><div class="empty-state">
            <div class="empty-state-icon">${emptyIcon}</div>
            <div class="empty-state-text">${emptyLabel}</div>
            <div class="empty-state-sub">Clique em "Novo Período" para começar</div>
        </div></td></tr>`;
        return;
    }

    const calcEf = p => {
        if (!p.mensagens || !p.total) return '—';
        return (p.mensagens / p.total).toFixed(1);   // msgs por atendimento (menor = melhor)
    };
    const aberto = p => Math.max(0, (p.total || 0) - (p.concluidos || 0) - (p.silenciosos || 0));
    const fAv = v => v != null && v > 0 ? Number(v).toFixed(1) + ' ★' : '—';

    tbody.innerHTML = '';
    [...lista].sort((a, b) => {
        if (a.ano !== b.ano) return b.ano - a.ano;
        return (b.mes || 0) - (a.mes || 0);
    }).forEach(p => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${p.nome}</strong></td>
            <td>${p.tipo === 'mes' ? 'Mensal' : p.tipo === 'ano' ? 'Anual' : 'Quinzenal'}</td>
            <td>${p.ano}${p.mes ? '/' + String(p.mes).padStart(2,'0') : ''}</td>
            <td>${p.total ?? '—'}</td>
            <td>${aberto(p)}</td>
            <td>${p.mensagens ?? '—'}</td>
            <td>${calcEf(p)}</td>
            <td>${fAv(p.avaliacao)}</td>
            <td>${p.concluidos ?? '—'}</td>
            <td>${p.silenciosos ?? '—'}</td>
            <td style="white-space:nowrap">
                <div class="td-actions">
                    <button class="btn-icon-sm edit" title="Editar" onclick="abrirModalTipo('${tipo}','${p.id}')">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                    </button>
                    <button class="btn-icon-sm delete" title="Excluir" onclick="excluirPeriodoTipo('${tipo}','${p.id}')">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6M10 11v6M14 11v6M9 6V4h6v2"/></svg>
                    </button>
                </div>
            </td>`;
        tbody.appendChild(tr);
    });
}

function excluirPeriodoTipo(tipo, id) {
    if (!confirm('Excluir este período?')) return;
    const lista = _carregarPeriodosTipo(tipo).filter(p => p.id !== id);
    // Salva no Firebase e cache local
    const savedTipo = dashTipo;
    dashTipo = tipo;
    periodos = lista;
    salvarStorage();
    dashTipo = savedTipo;
    periodos = dashTipo === 'ia' ? periodos_ia : periodos_cc;
    renderSpreadsheet();
}

// ── renderSpreadsheet antigo (fallback para tbody legacy) ──────
function _renderSpreadsheetLegacy() {
    const tbody = document.getElementById('tabela-periodos-body');
    if (!tbody) return;

    if (!periodos.length) {
        tbody.innerHTML = `
            <tr>
                <td colspan="11">
                    <div class="empty-state">
                        <div class="empty-state-icon">📂</div>
                        <div class="empty-state-text">Nenhum período registrado</div>
                        <div class="empty-state-sub">Clique em "Novo Período" para começar</div>
                    </div>
                </td>
            </tr>`;
        return;
    }

    // Ordenar: ano desc, mes desc, quinzena desc
    const sorted = [...periodos].sort((a,b) => {
        if (b.ano !== a.ano)               return b.ano - a.ano;
        if ((b.mes||0) !== (a.mes||0))     return (b.mes||0) - (a.mes||0);
        return (b.quinzena||0) - (a.quinzena||0);
    });

    tbody.innerHTML = sorted.map(p => {
        const ef = calcEficiencia(p);
        const emAberto = Math.max(0, (p.total||0) - (p.concluidos||0) - (p.silenciosos||0));
        const periodoStr = p.tipo === 'ano'
            ? `${p.ano}`
            : `${MESES_PT[(p.mes||1)-1]} ${p.ano}`;

        return `
        <tr>
            <td>${escHtml(p.nome)}</td>
            <td><span class="tipo-badge ${escAttr(p.tipo)}">${escHtml(p.tipo === 'mes' ? 'Mensal' : 'Anual')}</span></td>
            <td>${escHtml(periodoStr)}</td>
            <td>${fNum(p.total)}</td>
            <td>${fNum(emAberto)}</td>
            <td>${fNum(p.mensagens)}</td>
            <td>${ef.hasData ? fNum(ef.index, 1) : '—'}</td>
            <td>${fAval(p.avaliacao)}</td>
            <td>${fNum(p.concluidos)}</td>
            <td>${fNum(p.silenciosos)}</td>
            <td>
                <div class="td-actions">
                    <button class="btn-edit-sm"   onclick="abrirModal('${escAttr(p.id)}')">✏ Editar</button>
                    <button class="btn-danger-sm" onclick="excluirPeriodo('${escAttr(p.id)}')">🗑 Excluir</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

// ============================================================
// STORAGE
// ============================================================

function _storageKey() {
    return dashTipo === 'ia' ? STORAGE_KEY_IA : STORAGE_KEY_CC;
}

function salvarStorage() {
    // 1. Cache local (rápido, funciona offline)
    try { localStorage.setItem(_storageKey(), JSON.stringify(periodos)); } catch(e) {}
    // 2. Firebase (fonte de verdade)
    _fbSave(dashTipo, periodos);
    // Atualiza array global correspondente
    if (dashTipo === 'cc') periodos_cc = periodos;
    else                   periodos_ia = periodos;
}

function carregarStorage() {
    // Usa dados em memória (mantidos em sync pelo Firebase onValue)
    periodos = dashTipo === 'ia' ? periodos_ia : periodos_cc;

    // Se ainda vazio, tenta cache localStorage (antes do Firebase responder)
    if (!periodos.length) {
        try {
            // Migração legacy
            if (!localStorage.getItem(STORAGE_KEY_CC) && localStorage.getItem(STORAGE_KEY)) {
                localStorage.setItem(STORAGE_KEY_CC, localStorage.getItem(STORAGE_KEY));
            }
            const raw = localStorage.getItem(_storageKey());
            if (raw) {
                periodos = JSON.parse(raw);
                if (dashTipo === 'cc') periodos_cc = periodos;
                else                   periodos_ia = periodos;
            }
        } catch(e) {}
    }

}

// ============================================================
// EXPORTAR CSV
// ============================================================

function exportarCSV() {
    const cols = [
        'Nome','Tipo','Ano','Mês','Quinzena',
        'Total','Novos Contatos','Mensagens','Avaliação','Silenciosos','Concluídos',
        'Resultados','Coleta','Atendente','Info','Orçamentos','Reclamações','Vacinas',
        'Seg','Ter','Qua','Qui','Sex','Sáb',
        '07-09','09-11','11-13','13-15','15-17','17-19'
    ];

    const rows = periodos.map(p => [
        p.nome, p.tipo, p.ano, p.mes||'', p.quinzena||'',
        p.total, p.contatos, p.mensagens, p.avaliacao, p.silenciosos, p.concluidos,
        p.resultados, p.coleta, p.atendente, p.info, p.orcamentos, p.reclamacoes, p.vacinas,
        p.dias?.Seg||0, p.dias?.Ter||0, p.dias?.Qua||0, p.dias?.Qui||0, p.dias?.Sex||0, p.dias?.Sab||0,
        p.horarios?.['07-09']||0, p.horarios?.['09-11']||0, p.horarios?.['11-13']||0,
        p.horarios?.['13-15']||0, p.horarios?.['15-17']||0, p.horarios?.['17-19']||0
    ].map(v => `"${String(v).replace(/"/g,'""')}"`).join(';'));

    const csv  = '﻿' + [cols.map(c => `"${c}"`).join(';'), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `LAMIC_export_${new Date().toISOString().slice(0,10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// ============================================================
// RELATÓRIO (IMPRIMIR)
// ============================================================

// Abre o pop-up de escolha do que entra no relatório (todas as seções vêm
// pré-marcadas — desmarca quem não quiser).
function abrirRelatorioModal() {
    const p = getPeriodoAtual();
    if (!p) {
        alert('Nenhum dado disponível para o período selecionado.');
        return;
    }
    document.getElementById('relatorio-opcoes-modal').style.display = 'flex';
}

// Gera o PDF conforme as caixinhas marcadas no pop-up. Cada seção que tem um
// gráfico já renderizado na tela ganha a imagem dele (toBase64Image) além dos
// dados em número/porcentagem — se "incluir gráficos" estiver desmarcado, ou
// se o gráfico daquela seção não estiver disponível/der erro ao desenhar, a
// seção sai só com a tabela de dados mesmo (nunca fica sem nada).
function gerarRelatorioComOpcoes() {
    const p = getPeriodoAtual();
    if (!p) { alert('Nenhum dado disponível para o período selecionado.'); return; }

    // Ressincroniza a Projeção Financeira com o tipo (CC/IA) que está na tela.
    financeiroData = (dashTipo === 'ia') ? financeiroData_ia : financeiroData_cc;
    _financeiroTipoAtivo = dashTipo;

    const opt = id => !!document.getElementById(id)?.checked;
    const incluirGraficos = opt('rpt-opt-graficos');
    const imgFrom = (key) => {
        if (!incluirGraficos) return null;
        const c = charts[key];
        if (!c || !c.canvas) return null;
        try { return { data: c.toBase64Image(), w: c.canvas.width, h: c.canvas.height }; }
        catch (e) { console.warn('[Relatório] Gráfico', key, 'não pôde ser capturado, seguindo só com os dados:', e); return null; }
    };

    const ano = filtro.ano || new Date().getFullYear();
    const sections = [];

    if (opt('rpt-opt-indicadores')) {
        const ef = calcEficiencia(p);
        sections.push({ heading: 'Indicadores Gerais', headers: ['Indicador', 'Valor'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            rows: [
                ['Total de Atendimentos', fNum(p.total)],
                ['Atendimentos em Aberto', fNum(p.aberto || 0)],
                ['Avaliação Média', fAval(p.avaliacao)],
                ['Eficiência (msgs/atend.)', ef.hasData ? fNum(ef.index, 1) : '—'],
            ] });
    }
    if (opt('rpt-opt-status')) {
        sections.push({ heading: 'Status dos Clientes', headers: ['Situação', 'Quantidade'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            image: imgFrom('clientes'),
            rows: [
                ['Resolvidos (finalizados)', fNum(p.concluidos)],
                ['Silenciosos (não responderam)', fNum(p.silenciosos)],
                ['Em andamento (status Aberto)', fNum(p.aberto || 0)],
                ['Cliente encerrou (fila vazia, sem usuário)', fNum(p.clienteEncerrou || 0)],
            ] });
    }
    if (opt('rpt-opt-avaliacoes')) {
        const avalEnv = p.avalEnviadas || 0, avalResp = p.avalRespondidas || 0, avalNao = Math.max(0, avalEnv - avalResp);
        sections.push({ heading: 'Resposta às Avaliações', headers: ['Indicador', 'Valor'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            image: imgFrom('avalGauge'),
            rows: [
                ['Avaliações enviadas', fNum(avalEnv)],
                ['Respondida', fNum(avalResp)],
                ['Avaliação não respondida', fNum(avalNao)],
                ['Taxa de resposta', (avalEnv ? Math.round(avalResp / avalEnv * 100) : 0) + '%'],
                ['Total de Mensagens', fNum(p.mensagens)],
            ] });
    }
    if (opt('rpt-opt-canal')) {
        const c = p.canais || { whatsapp: 0, instagram: 0, outros: 0 };
        sections.push({ heading: 'Volume por Canal (Conexão)', headers: ['Canal', 'Atendimentos'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            image: imgFrom('canais'),
            rows: [['WhatsApp', fNum(c.whatsapp || 0)], ['Instagram', fNum(c.instagram || 0)], ['Outros', fNum(c.outros || 0)]] });
    }
    if (opt('rpt-opt-buscam')) {
        sections.push({ heading: 'Por Que Buscam o LAMIC', headers: ['Motivo', 'Quantidade'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            image: imgFrom('buscam'),
            rows: [
                ['Resultados de Exames', fNum(p.resultados)],
                ['Coleta Domiciliar', fNum(p.coleta)],
                ['Falar com Atendente', fNum(p.atendente)],
                ['Informações Gerais', fNum(p.info)],
                ['Orçamentos', fNum(p.orcamentos)],
                ['Reclamações', fNum(p.reclamacoes)],
                ['Vacinas', fNum(p.vacinas)],
            ] });
    }
    if (opt('rpt-opt-dias')) {
        sections.push({ heading: 'Fluxo por Dia da Semana', headers: ['Dia', 'Atendimentos'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            image: imgFrom('dias'),
            rows: Object.entries(p.dias || {}).map(([d, v]) => [d, fNum(v)]) });
    }
    if (opt('rpt-opt-horario')) {
        sections.push({ heading: 'Fluxo por Horário', headers: ['Horário', 'Atendimentos'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            rows: Object.entries(p.horarios || {}).map(([h, v]) => [String(h).replace('-', 'h–') + 'h', fNum(v)]) });
    }
    if (opt('rpt-opt-atendentes') && p.atendentes?.length) {
        sections.push({
            heading: 'Desempenho por Atendente',
            headers: ['#', 'Nome', 'Atend.', 'Avaliação', 'Aval. env.', 'Respond.'],
            cols: [{ w: .06 }, { w: .38 }, { w: .14, align: 'right' }, { w: .16, align: 'right' }, { w: .13, align: 'right' }, { w: .13, align: 'right' }],
            rows: p.atendentes.map((at, i) => [String(i + 1), at.nome, fNum(at.atendimentos), fAval(at.avaliacao), fNum(at.avalEnviadas || 0), fNum(at.avalRespondidas || 0)])
        });
    }
    if (opt('rpt-opt-eficiencia')) {
        const lista = getPeriodsForMesComparacao(ano);
        sections.push({ heading: `Evolução da Eficiência — ${ano}`, headers: ['Mês', 'Msgs/Atendimento'], cols: [{ w: .7 }, { w: .3, align: 'right' }],
            image: imgFrom('comp'),
            rows: lista.map(item => { const ef = calcEficiencia(item.p); return [MESES_PT[item.mes - 1], ef.hasData ? fNum(ef.index, 1) : '—']; }) });
    }
    if (opt('rpt-opt-fatmeta')) {
        const lista = getPeriodsForMesComparacao(ano);
        const meta = _metaDoSlot('faturamento', 'faturamento');
        sections.push({ heading: `Faturamento x Meta — ${ano}`, headers: ['Mês', 'Faturamento', 'Meta', 'Status'],
            cols: [{ w: .3 }, { w: .25, align: 'right' }, { w: .25, align: 'right' }, { w: .2, align: 'right' }],
            image: imgFrom('faturamento'),
            rows: lista.map(item => {
                const v  = _valorNoMes('faturamento', ano, item.mes);
                const st = meta ? _metaStatus(meta, ano, item.mes) : null;
                const stTxt = !st ? '—' : st.status === 'batida' ? 'Batida' : st.status === 'perto' ? 'Perto' : st.status === 'falta' ? 'Falta' : '—';
                return [MESES_PT[item.mes - 1], v != null ? fBRL(v) : '—', (st && st.alvo != null) ? fBRL(st.alvo) : '—', stTxt];
            }) });
    }
    if (opt('rpt-opt-apicusto')) {
        const lista = getPeriodsForMesComparacao(ano);
        sections.push({ heading: `Projeção de Custo — API Oficial — ${ano}`, headers: ['Mês', 'Modelo Antigo', 'Modelo Novo (estim.)'],
            cols: [{ w: .4 }, { w: .3, align: 'right' }, { w: .3, align: 'right' }],
            image: imgFrom('apicost'),
            rows: lista.map(item => {
                const a = _custoApiAntigo(ano, item.mes);
                const n = _custoApiNovoEstimado(item.p);
                return [MESES_PT[item.mes - 1], a != null ? fBRL(a) : '—', n != null ? fBRL(n) : '—'];
            }) });
    }
    if (opt('rpt-opt-metas')) {
        const metas = Object.values(financeiroData.metas || {});
        const mesRef = filtro.mes || (new Date().getMonth() + 1);
        sections.push({ heading: 'Metas Cadastradas', headers: ['Nome', 'Tipo', 'Alvo', 'Status'],
            cols: [{ w: .34 }, { w: .22 }, { w: .22, align: 'right' }, { w: .22, align: 'right' }],
            rows: metas.map(m => {
                const st = _metaStatus(m, ano, mesRef);
                const sinal = m.direcao === 'diminuir' ? '-' : '+';
                const alvoTxt = m.modoAlvo === 'percentual' ? `${sinal}${m.valorAlvo}%` : (m.tipo === 'exames' || m.tipo === 'mensagens' ? fNum(m.valorAlvo) : fBRL(m.valorAlvo));
                const stTxt = st.status === 'batida' ? 'Batida' : st.status === 'perto' ? 'Perto de bater' : st.status === 'falta' ? 'Falta bater' : 'Sem dado';
                return [m.nome, _labelTipoMeta(m.tipo), alvoTxt, stTxt];
            }) });
    }

    if (!sections.length) { alert('Escolha pelo menos uma seção pra incluir no relatório.'); return; }

    const data = new Date().toLocaleDateString('pt-BR');
    gerarPdfSimples({
        filename: `Relatorio-${String(p.nome || 'LAMIC').replace(/[^\w-]+/g, '_')}.pdf`,
        title: `Relatório de Atendimento — ${p.nome}`,
        subtitle: `Gerado em ${data} | LAMIC | Canal do Cliente — ${dashTipo.toUpperCase()}`,
        sections
    });
    fecharModalGenerico('relatorio-opcoes-modal');
}

// PDF simples (jsPDF) com download direto — mesmo formato do dashboard
function gerarPdfSimples({ filename, title, subtitle, sections }) {
    const J = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (!J) { alert('Biblioteca de PDF não carregada. Recarregue a página (Ctrl+F5).'); return; }
    const pdf = new J({ unit: 'pt', format: 'a4' });
    const W = pdf.internal.pageSize.getWidth();
    const H = pdf.internal.pageSize.getHeight();
    const M = 40, CW = W - M * 2, BOT = H - M, LH = 11, PADV = 6;
    let y = M + 8;
    const brk = () => { pdf.addPage(); y = M + 8; };

    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15); pdf.setTextColor(15, 30, 53);
    pdf.splitTextToSize(title, CW).forEach(l => { pdf.text(l, M, y); y += 18; });
    if (subtitle) {
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.5); pdf.setTextColor(110, 128, 160);
        pdf.splitTextToSize(subtitle, CW).forEach(l => { pdf.text(l, M, y); y += 11; });
    }
    y += 4;
    pdf.setDrawColor(37, 99, 235); pdf.setLineWidth(1.2); pdf.line(M, y, W - M, y); y += 18;

    sections.forEach(sec => {
        if (y + 42 > BOT) brk();
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(71, 85, 105);
        pdf.text(String(sec.heading).toUpperCase(), M, y); y += 6;
        pdf.setDrawColor(226, 232, 240); pdf.setLineWidth(0.6); pdf.line(M, y, W - M, y); y += 14;

        // Gráfico como imagem (se a seção trouxe um e a opção "incluir gráficos"
        // estava marcada) — escala mantendo proporção, largura máx = largura útil.
        if (sec.image && sec.image.data && sec.image.w && sec.image.h) {
            const maxIW = CW, maxIH = 190;
            let iw = maxIW, ih = iw * (sec.image.h / sec.image.w);
            if (ih > maxIH) { ih = maxIH; iw = ih * (sec.image.w / sec.image.h); }
            if (y + ih + 12 > BOT) brk();
            try {
                pdf.addImage(sec.image.data, 'PNG', M, y, iw, ih);
                y += ih + 14;
            } catch (e) { console.warn('[Relatório] Não deu pra desenhar o gráfico, seguindo só com os dados:', e); }
        }

        const cols = sec.cols, widths = cols.map(c => c.w * CW), xs = [];
        let acc = M; cols.forEach((c, i) => { xs.push(acc); acc += widths[i]; });
        const cx = (i, align) => align === 'right' ? xs[i] + widths[i] - 5 : xs[i] + 5;

        if (sec.headers) {
            if (y + 16 > BOT) brk();
            pdf.setFillColor(6, 15, 30); pdf.rect(M, y - 9, CW, 15, 'F');
            pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.5); pdf.setTextColor(255, 255, 255);
            sec.headers.forEach((h, i) => pdf.text(String(h), cx(i, cols[i].align), y + 1, { align: cols[i].align || 'left' }));
            y += 16;
        }
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9);
        const rws = (sec.rows && sec.rows.length) ? sec.rows : [['— sem dados —']];
        rws.forEach(row => {
            const cellLines = row.map((cell, i) => pdf.splitTextToSize(String(cell ?? ''), (widths[i] || CW) - 10));
            const nL = Math.max(1, ...cellLines.map(l => l.length));
            const rowH = nL * LH + PADV;
            if (y + rowH > BOT) brk();
            pdf.setTextColor(30, 41, 59);
            cellLines.forEach((lines, i) => {
                const align = (cols[i] || cols[0]).align || 'left';
                lines.forEach((ln, k) => pdf.text(ln, cx(i, align), y + k * LH, { align }));
            });
            y += rowH;
            pdf.setDrawColor(238, 242, 248); pdf.setLineWidth(0.4); pdf.line(M, y - PADV + 2, W - M, y - PADV + 2);
        });
        y += 12;
    });

    pdf.save(filename);
}

// ============================================================
// IMPORTAR RELATÓRIO DE ATENDIMENTOS (.xlsx)
// ------------------------------------------------------------
// Lê o relatório bruto (uma linha por conversa) exportado do
// sistema de atendimento, agrega por mês e preenche o dashboard.
// ============================================================

// Normaliza texto: minúsculas, sem acento, sem espaços nas pontas.
function _norm(v) {
    return String(v == null ? '' : v)
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().trim();
}

// Converte a "Data Abertura" (dd/mm/aaaa hh:mm, ISO, Date ou serial Excel) em
// Date de hora LOCAL — a hora é a base do heatmap, não pode deslocar por timezone.
function _parseDataAbertura(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v)) return v;
    // Serial numérico do Excel: ancora em meia-noite LOCAL de 1899-12-30 e soma o
    // total (dias + fração de dia). Usar epoch UTC deslocaria getHours() pelo fuso.
    if (typeof v === 'number' && isFinite(v)) {
        const base = new Date(1899, 11, 30, 0, 0, 0, 0);
        return new Date(base.getTime() + Math.round(v * 86400000));
    }
    const s = String(v).trim();
    // dd/mm/aaaa [hh:mm(:ss)]
    let m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]+(\d{1,2}):(\d{2}))?/);
    if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
    // aaaa-mm-dd [hh:mm(:ss)]  (ISO)
    m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
    return null;
}

// Classifica a coluna "Fila" em um dos motivos do dashboard.
function _classificarFila(filaNorm) {
    if (!filaNorm) return null;
    if (filaNorm.includes('orcamento'))  return 'orcamentos'; // contém "vacinas" no texto → checar antes
    if (filaNorm.includes('atendente'))  return 'atendente';
    if (filaNorm.includes('resultado'))  return 'resultados';
    if (filaNorm.includes('coleta') || filaNorm.includes('domiciliar')) return 'coleta';
    if (filaNorm.includes('unidade'))    return 'info';
    if (filaNorm.includes('reclama'))    return 'reclamacoes';
    if (filaNorm.includes('vacina'))     return 'vacinas';
    return null;
}

// Usuários que NÃO contam como atendente humano.
function _usuarioIgnorado(u) {
    const n = _norm(u);
    if (!n) return true;
    if (n === 'bot' || n === 'ti') return true;
    if (n.includes('laboratorio')) return true;
    if (/^\d{3,}/.test(n)) return true; // códigos tipo "00590 - ..."
    return false;
}

// Mapeia dia da semana (1=Seg..6=Sab; domingo é ignorado pois o lab. não opera).
const _DOW_MAP = { 1:'Seg', 2:'Ter', 3:'Qua', 4:'Qui', 5:'Sex', 6:'Sab' };

// Mapeia hora cheia para a faixa do dashboard.
function _faixaHorario(h) {
    if (h >= 7  && h < 9)  return '07-09';
    if (h >= 9  && h < 11) return '09-11';
    if (h >= 11 && h < 13) return '11-13';
    if (h >= 13 && h < 15) return '13-15';
    if (h >= 15 && h < 17) return '15-17';
    if (h >= 17 && h < 19) return '17-19';
    return null;
}

// Classifica o canal de origem do atendimento (coluna Canal/Origem/Plataforma).
function _classificarCanal(v) {
    const n = _norm(v);
    if (!n) return 'outros';
    if (n.includes('whats') || n.includes('wpp') || n.includes('zap')) return 'whatsapp';
    if (n.includes('insta') || n.includes('direct') || n.includes(' ig')) return 'instagram';
    return 'outros';
}

// Categorias de "Por Que Buscam" zeradas (usado por canal).
function _motivosVazio() {
    return { resultados:0, coleta:0, atendente:0, info:0, orcamentos:0, reclamacoes:0, vacinas:0 };
}

// Balde de contagens reutilizável (mês inteiro OU um único dia).
function _novoBucket() {
    return {
        total:0, mensagens:0,
        avaliacao:0, silenciosos:0, concluidos:0, clienteEncerrou:0, aberto:0,
        avalEnviadas:0, avalRespondidas:0, avalPendentes:0,
        resultados:0, coleta:0, atendente:0, info:0,
        orcamentos:0, reclamacoes:0, vacinas:0,
        dias:    { Seg:0, Ter:0, Qua:0, Qui:0, Sex:0, Sab:0 },
        horarios:{ '07-09':0, '09-11':0, '11-13':0, '13-15':0, '15-17':0, '17-19':0 },
        heat:    _heatVazio(),
        canais:  { whatsapp:0, instagram:0, outros:0 },
        motivosCanal: { whatsapp: _motivosVazio(), instagram: _motivosVazio(), outros: _motivosVazio() },
        _avalSoma: 0, _avalQtd: 0,
        _atend:    {}             // nome → { at, avalSoma, avalQtd }
    };
}

// Aplica uma linha (já derivada) a um balde. Usado tanto no mês quanto no dia.
function _applyToBucket(b, d) {
    b.total++;
    if (!isNaN(d.av) && d.av > 0) { b._avalSoma += d.av; b._avalQtd++; }
    // Avaliações: "enviada" = status de avaliação (respondida OU pendente).
    // Dentro das enviadas: "respondida" = status respondida OU tem nota; senão "não respondida".
    const temStatusAval = d.status.includes('respondida') || d.status.includes('pendente');
    const respondeu     = d.status.includes('respondida') || (!isNaN(d.av) && d.av > 0);
    if (temStatusAval) {
        b.avalEnviadas++;
        if (respondeu) b.avalRespondidas++;
        else           b.avalPendentes++;
    }
    // Fila vazia + sem usuário = paciente encerrou (categoria própria, exclusiva)
    if (d.filaVazia && !d.usuario) {
        b.clienteEncerrou++;
    } else if (d.motivo.includes('silencioso')) {
        b.silenciosos++;
    } else if (d.status === 'aberto') {
        b.aberto++;   // Em Aberto = literalmente status "Aberto" na planilha (não mais derivado por subtração)
    } else {
        b.concluidos++;
    }
    const canalKey = (d.canal && b.canais[d.canal] != null) ? d.canal : 'outros';
    if (d.cat) {
        b[d.cat]++;
        if (b.motivosCanal[canalKey]) b.motivosCanal[canalKey][d.cat]++;   // categoria por canal
    }
    if (d.canal && b.canais[d.canal] != null) b.canais[d.canal]++;
    if (d.diaSemana)  b.dias[d.diaSemana]++;
    if (d.faixaOld)   b.horarios[d.faixaOld]++;
    if (d.diaHeat && d.faixaHeat && b.heat[d.diaHeat]) b.heat[d.diaHeat][d.faixaHeat]++;
    if (d.usuario) {
        const a = b._atend[d.usuario] || (b._atend[d.usuario] = { at:0, avalSoma:0, avalQtd:0, env:0, resp:0 });
        a.at++;
        if (!isNaN(d.av) && d.av > 0) { a.avalSoma += d.av; a.avalQtd++; }
        if (temStatusAval) { a.env++; if (respondeu) a.resp++; }
    }
}

// Converte um balde (com campos _) num objeto período/dia pronto pra render.
function _finalizarBucket(b, extra) {
    return Object.assign({
        total: b.total, contatos: b.total, mensagens: b.mensagens || 0,
        avaliacao: b._avalQtd ? +(b._avalSoma / b._avalQtd).toFixed(2) : 0,
        avalEnviadas: b.avalEnviadas, avalRespondidas: b.avalRespondidas, avalPendentes: b.avalPendentes,
        silenciosos: b.silenciosos, concluidos: b.concluidos, clienteEncerrou: b.clienteEncerrou, aberto: b.aberto,
        resultados: b.resultados, coleta: b.coleta, atendente: b.atendente, info: b.info,
        orcamentos: b.orcamentos, reclamacoes: b.reclamacoes, vacinas: b.vacinas,
        dias: b.dias, horarios: b.horarios, heat: b.heat,
        canais: b.canais, motivosCanal: b.motivosCanal,
        atendentes: Object.entries(b._atend).map(([n, v]) => ({
            nome: n, atendimentos: v.at,
            avaliacoes: v.avalQtd,                                   // nº de quem deu nota
            avalEnviadas: v.env || 0, avalRespondidas: v.resp || 0,  // resposta às avaliações
            avaliacao: v.avalQtd ? +(v.avalSoma / v.avalQtd).toFixed(2) : 0
        })).sort((a, c) => c.atendimentos - a.atendimentos)
    }, extra || {});
}

function _novoAgregado(ano, mes) {
    return Object.assign(_novoBucket(), {
        tipo:'mes', ano, mes, quinzena:null,
        _byDay: {}                // 'YYYY-MM-DD' → balde do dia
    });
}

function importarRelatorioXLSX(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    if (typeof XLSX === 'undefined') {
        alert('A biblioteca de leitura de planilhas não carregou. Verifique sua conexão com a internet e recarregue a página.');
        event.target.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const wb    = XLSX.read(e.target.result, { type: 'array' });
            const sheet = wb.Sheets[wb.SheetNames[0]];
            const linhas = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
            _fbSaveRaw(dashTipo, linhas, file.name);   // guarda a base no Firebase
            _processarLinhas(linhas, { silencioso: false });
        } catch (err) {
            console.error('LAMIC: erro ao importar relatório', err);
            alert('Ocorreu um erro ao ler o arquivo. Confirme que é um .xlsx válido do relatório de atendimentos.');
        } finally {
            event.target.value = ''; // permite reimportar o mesmo arquivo
        }
    };
    reader.onerror = () => {
        alert('Não foi possível ler o arquivo.');
        event.target.value = '';
    };
    reader.readAsArrayBuffer(file);
}

// Recalcula tudo a partir da planilha base salva no Firebase (sem re-anexar).
function reprocessarBase() {
    _fbLoadRaw(dashTipo).then(raw => {
        const rows = raw && raw.rows ? _coerceLinhas(raw.rows) : null;
        if (!rows || !rows.length) {
            alert(`Nenhuma planilha base salva para "${dashTipo.toUpperCase()}".\nImporte uma planilha uma vez — depois é só reprocessar.`);
            return;
        }
        _processarLinhas(rows, { silencioso: true });
    }).catch(e => { console.error(e); alert('Erro ao carregar a planilha base do Firebase.'); });
}

// Processa as linhas cruas (do arquivo OU da base salva) → agrega e grava períodos.
// silencioso=true: reprocesso da base (sobrescreve meses sem perguntar, aviso curto).
function _processarLinhas(linhas, opts = {}) {
    const silencioso = !!opts.silencioso;
    try {
            // Localiza a linha de cabeçalho: a que tem "Data Abertura" + uma das colunas-chave.
            // Funciona tanto no relatório completo quanto no enxuto (Status, Contato, Usuário,
            // Fila, Data Abertura, Avaliação, Motivo de conclusão).
            let hIdx = -1;
            for (let i = 0; i < Math.min(linhas.length, 10); i++) {
                const linhaNorm = (linhas[i] || []).map(_norm);
                const temData  = linhaNorm.includes('data abertura');
                const temChave = linhaNorm.includes('fila') || linhaNorm.includes('status') ||
                                 linhaNorm.includes('motivo de conclusao') || linhaNorm.includes('usuario');
                if (temData && temChave) { hIdx = i; break; }
            }
            if (hIdx === -1) {
                alert('Não consegui identificar o cabeçalho do relatório.\n\nO arquivo precisa ter uma linha de títulos com as colunas: Status, Contato, Usuário, Fila, Data Abertura, Avaliação e Motivo de conclusão.');
                return;
            }

            // Índices das colunas que interessam
            const head = linhas[hIdx].map(_norm);
            const _idxAny = (...nomes) => { for (const n of nomes) { const k = head.indexOf(n); if (k !== -1) return k; } return -1; };
            const col = {
                status:  head.indexOf('status'),
                data:    head.indexOf('data abertura'),
                fila:    head.indexOf('fila'),
                usuario: head.indexOf('usuario'),
                aval:    head.indexOf('avaliacao'),
                motivo:  head.indexOf('motivo de conclusao'),
                canal:   _idxAny('conexao', 'canal', 'origem', 'plataforma', 'canal de origem')
            };
            if (col.data === -1) {
                alert('O relatório não tem a coluna "Data Abertura". Não é possível agrupar por período.');
                return;
            }

            // Agrega por (ano, mês)
            const meses = {};
            let ignoradas = 0;
            let descartadas = 0;   // Fila BOT (não houve atendimento humano)
            for (let i = hIdx + 1; i < linhas.length; i++) {
                const row = linhas[i];
                if (!row || !row.length || row.every(c => c === '' || c == null)) continue;

                const dt = _parseDataAbertura(row[col.data]);
                if (!dt || isNaN(dt)) { ignoradas++; continue; }

                // Fila "BOT" = atendimento não chegou a um atendente humano
                // (encerrado no bot) → NÃO contabiliza como nada. Fila vazia continua contando.
                const filaNorm = col.fila !== -1 ? _norm(row[col.fila]) : '';
                if (filaNorm.includes('bot')) { descartadas++; continue; }

                const ano = dt.getFullYear();
                const mes = dt.getMonth() + 1;
                const dia = dt.getDate();
                const key = ano + '-' + mes;
                const ag  = meses[key] || (meses[key] = _novoAgregado(ano, mes));

                // Deriva os campos da linha UMA vez
                const status = col.status !== -1 ? _norm(row[col.status]) : '';
                const motivo = col.motivo !== -1 ? _norm(row[col.motivo]) : '';
                const av     = parseFloat(row[col.aval]);
                const u = col.usuario !== -1 ? String(row[col.usuario] || '').trim() : '';
                const derivada = {
                    status, motivo, av,
                    cat:       _classificarFila(filaNorm),
                    filaVazia: (col.fila !== -1 && !filaNorm),   // coluna Fila existe e está vazia
                    canal:     col.canal !== -1 ? _classificarCanal(row[col.canal]) : null,
                    diaSemana: _DOW_MAP[dt.getDay()],   // Seg–Sáb (gráficos por dia)
                    faixaOld:  _faixaHorario(dt.getHours()),
                    diaHeat:   _DOW_HEAT[dt.getDay()],  // inclui Dom (heatmap)
                    faixaHeat: _faixaHeat(dt.getHours()),
                    usuario:   (u && !_usuarioIgnorado(u)) ? u : null
                };

                // Aplica no balde do mês E no balde do dia
                _applyToBucket(ag, derivada);
                const dataStr = `${ano}-${String(mes).padStart(2,'0')}-${String(dia).padStart(2,'0')}`;
                const bDia = ag._byDay[dataStr] || (ag._byDay[dataStr] = _novoBucket());
                _applyToBucket(bDia, derivada);
            }

            const chaves = Object.keys(meses);
            if (!chaves.length) {
                alert('Nenhuma linha com data válida foi encontrada no relatório.');
                return;
            }

            // Finaliza cada mês e grava em "periodos"
            const resumo = [];
            let ultimoImportado = null;

            for (const key of chaves) {
                const ag = meses[key];

                // Procura período mensal já existente
                const existente = periodos.find(p => p.tipo === 'mes' && p.ano === ag.ano && p.mes === ag.mes);
                const nome = gerarNome('mes', ag.ano, ag.mes, null);

                if (existente && !silencioso) {
                    const ok = confirm(
                        `Já existe um período registrado para "${nome}".\n\n` +
                        `Deseja SUBSTITUIR os dados desse mês pelos do relatório?\n\n` +
                        `(O campo "Total de Mensagens" que você tiver preenchido manualmente será mantido.)`
                    );
                    if (!ok) { resumo.push(`• ${nome}: mantido (não substituído)`); continue; }
                }

                // Detalhe por dia (permite o filtro fatiar por data específica)
                const byDay = {};
                for (const [dataStr, bDia] of Object.entries(ag._byDay)) {
                    byDay[dataStr] = _finalizarBucket(bDia);
                }

                // Monta o objeto de período no formato do dashboard
                const periodo = _finalizarBucket(ag, {
                    tipo:'mes', ano: ag.ano, mes: ag.mes, quinzena:null,
                    nome,
                    // "Mensagens" não existe no relatório → preserva valor manual se houver
                    mensagens: existente ? (existente.mensagens || 0) : 0,
                    byDay
                });

                if (existente) {
                    periodo.id = existente.id;
                    const idx = periodos.findIndex(p => p.id === existente.id);
                    periodos[idx] = periodo;
                } else {
                    periodo.id = gerarId();
                    periodos.push(periodo);
                }

                ultimoImportado = { ano: ag.ano, mes: ag.mes };
                resumo.push(`• ${nome}: ${fNum(ag.total)} atendimentos`);
            }

            salvarStorage();

            // Posiciona o dashboard no mês importado mais recente — SÓ na importação
            // manual. No reprocesso (silencioso) preserva o filtro que o usuário escolheu.
            if (ultimoImportado && !silencioso) {
                const y = ultimoImportado.ano, m = ultimoImportado.mes;
                const mm = String(m).padStart(2, '0');
                filtro.tipo = 'mes';
                filtro.ano  = y;
                filtro.mes  = m;
                filtro.de   = `${y}-${mm}-01`;
                filtro.ate  = `${y}-${mm}-${String(new Date(y, m, 0).getDate()).padStart(2,'0')}`;
            }

            atualizarFiltroSelects();
            renderDashboard();
            renderSpreadsheet();

            if (silencioso) {
                let m2 = `Base reprocessada (${dashTipo.toUpperCase()}): ${resumo.length} período(s) recalculado(s).`;
                if (descartadas) m2 += `\n${descartadas} linha(s) com Fila BOT ignoradas.`;
                alert(m2);
            } else {
                let msg = `Relatório importado com sucesso!\n\n${resumo.join('\n')}`;
                if (descartadas) msg += `\n\n(${descartadas} linha(s) com Fila BOT não foram contabilizadas — atendimento não chegou a um atendente.)`;
                if (ignoradas) msg += `\n\n(${ignoradas} linha(s) sem data válida foram ignoradas.)`;
                msg += `\n\nObs.: "Total de Mensagens" não consta neste relatório — preencha manualmente (✏ Editar) se quiser acompanhar a Eficiência.`;
                alert(msg);
            }

        } catch (err) {
            console.error('LAMIC: erro ao processar linhas', err);
            alert('Ocorreu um erro ao processar os dados. Confirme que o arquivo/base é um relatório de atendimentos válido.');
        }
}