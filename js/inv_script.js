// Globals
let unitToggleStates = {};
let currentUnitId = null;

// Começam vazias e receberão a carga assíncrona do Firebase em tempo real
let inventoryData = [];
let modelSettings = {};
let globalAccessData = [];
let accessToggleStates = {};
let agenteData = {};   // itAgente: um registro por PC com o agente instalado

const defaultModels = {
    printer: ['Epson L3150', 'Epson L3250', 'Epson L4160', 'Epson L4260', 'Epson L120', 'Epson L355'],
    label: ['Zebra ZD220', 'Zebra GC420t', 'Zebra TLP2844', 'Zebra ZD230',],
    thermal: ['Elgin i9', 'Epson TM-T20X', 'Bematech MP-4200 TH'],
    webcam: ['Logitech C920', 'Logitech C270', 'Intelbras CAM-1080p', 'Genérica'],
    bio: [],
    card: [],
    tv: ['LG 32"', 'Samsung 43"', 'Philips 32"', 'TCL'],
    mobile: [],
    compPresets: []
};

// Objeto auxiliar de banco de dados
// Suprime o eco POR PATH numa janela curta após cada write nosso. O try/finally
// antigo só pegava eco SÍNCRONO; se o onValue local dispara async (depois do
// finally) a flag já estava desligada e o listener substituía inventoryData/
// modelSettings, desanexando refs (unit/comp) e perdendo a licença criada logo
// depois. Por-path (não global) pra não atrapalhar o load inicial de outro nó.
const _ecoPaths = {};
const ECO_JANELA_MS = 800;

/* ── Gravação com mesclagem (várias pessoas editando ao mesmo tempo) ──
   Antes, DB.set('itInventory', inventoryData) regravava o nó INTEIRO com o
   que ESTE navegador tinha: se duas pessoas editavam coisas diferentes, quem
   salvava por último apagava o que o outro tinha feito.
   Agora DB.set grava por transação (runTransaction) e faz uma mesclagem de
   3 vias: compara o que eu li (_dbBase), o que eu quero (novo) e o que está
   no servidor AGORA — e aplica por cima do servidor só o que EU mudei.
   Itens de lista (unidade, guichê, celular, AC, licença, periférico,
   Template...) são casados pelo id/serial, nunca pela posição: se alguém
   apagou um guichê do meio da lista enquanto eu editava outro, a minha
   edição cai no guichê certo. Se o servidor mudar no meio da gravação, o
   Firebase repete a mesclagem com o valor novo.
   As chamadas continuam as mesmas: DB.set(p, d). */
const _dbBase = {};             // path escutado → cópia do último valor do servidor
const _dbPendente = {};         // eco segurado durante a janela → entregue depois
const _clonar = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const _ehObj  = v => v !== null && typeof v === 'object';
// Firebase não guarda vazio: null, {} e [] são "nada" para comparação
const _vazio  = v => v === undefined || v === null || (_ehObj(v) && Object.keys(v).every(k => _vazio(v[k])));

function _dbDiff(base, novo, caminho, out) {
  const bVazio = _vazio(base), nVazio = _vazio(novo);
  if (bVazio && nVazio) return;
  if (nVazio) { out[caminho] = null; return; }
  if (bVazio || !_ehObj(base) || !_ehObj(novo)) {
    if (!_ehObj(base) && !_ehObj(novo) && base === novo) return;
    out[caminho] = novo;
    return;
  }
  const chaves = new Set([...Object.keys(base), ...Object.keys(novo)]);
  chaves.forEach(k => _dbDiff(base[k], novo[k], caminho + '/' + k, out));
}
function _dbIgual(a, b) { const t = {}; _dbDiff(a, b, '', t); return !Object.keys(t).length; }

// Identidade de um item de lista: id, ou serial (Templates), ou stockCode
function _dbChaveItem(x) {
  if (!_ehObj(x) || Array.isArray(x)) return null;
  const k = x.id != null && x.id !== '' ? x.id : (x.serial || x.stockCode || null);
  return k == null ? null : String(k);
}
// Firebase devolve lista como array, com buracos (null) ou como objeto {0:…, 2:…}
function _dbComoLista(v) {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.filter(x => x !== null && x !== undefined);
  if (_ehObj(v) && Object.keys(v).every(k => /^\d+$/.test(k)))
    return Object.keys(v).sort((a, b) => a - b).map(k => v[k]).filter(x => x !== null && x !== undefined);
  return null;
}
// Lista que dá pra casar por item: todos com chave e sem chave repetida
function _dbListaComChave(lista) {
  if (!lista) return false;
  const vistas = new Set();
  for (const x of lista) {
    const k = _dbChaveItem(x);
    if (k === null || vistas.has(k)) return false;
    vistas.add(k);
  }
  return true;
}

// Aplica sobre `atual` (servidor agora) o que mudou de `base` para `novo`
function _dbMesclar(base, novo, atual) {
  if (_dbIgual(base, novo)) return atual;              // nada meu aqui: fica o do servidor
  if (!_ehObj(novo) || !_ehObj(base)) return novo;     // valor simples, ou nasceu/sumiu: vale o meu

  if (Array.isArray(novo) || Array.isArray(base)) {
    const lb = _dbComoLista(base), ln = _dbComoLista(novo), la = _dbComoLista(atual);
    const casavel = lb && ln && la && _dbListaComChave(lb) && _dbListaComChave(ln) && _dbListaComChave(la);
    if (!casavel) return novo;                         // lista sem id (ex.: plans): vale a minha inteira
    const mb = new Map(lb.map(x => [_dbChaveItem(x), x]));
    const kn = new Set(ln.map(_dbChaveItem));
    // 1. o que EU apaguei sai do servidor
    let res = la.filter(x => !(mb.has(_dbChaveItem(x)) && !kn.has(_dbChaveItem(x))));
    // 2. o que eu editei é mesclado; o que eu criei entra
    ln.forEach(x => {
      const k = _dbChaveItem(x);
      const i = res.findIndex(y => _dbChaveItem(y) === k);
      if (mb.has(k)) { if (i > -1) res[i] = _dbMesclar(mb.get(k), x, res[i]); }  // apagado por outro: fica apagado
      else if (i === -1) res.push(x);
      else res[i] = _dbMesclar(null, x, res[i]);
    });
    // 3. se eu reordenei (ex.: ordenar unidades), vale a minha ordem
    const ordemB = lb.map(_dbChaveItem).filter(k => kn.has(k));
    const ordemN = ln.map(_dbChaveItem).filter(k => mb.has(k));
    if (ordemB.join('\u0001') !== ordemN.join('\u0001')) {
      const pos = new Map(ln.map((x, i) => [_dbChaveItem(x), i]));
      res = res.map((x, i) => [x, i]).sort((a, b) => {
        const pa = pos.has(_dbChaveItem(a[0])) ? pos.get(_dbChaveItem(a[0])) : Infinity;
        const pb = pos.has(_dbChaveItem(b[0])) ? pos.get(_dbChaveItem(b[0])) : Infinity;
        return pa !== pb ? pa - pb : a[1] - b[1];
      }).map(a => a[0]);
    }
    return res;
  }

  // Objeto: campo a campo, só onde eu mudei
  const res = _ehObj(atual) && !Array.isArray(atual) ? { ...atual } : {};
  new Set([...Object.keys(base), ...Object.keys(novo)]).forEach(k => {
    if (_dbIgual(base[k], novo[k])) return;
    const v = _dbMesclar(base[k] === undefined ? null : base[k], novo[k] === undefined ? null : novo[k], res[k] === undefined ? null : res[k]);
    if (_vazio(v)) delete res[k]; else res[k] = v;
  });
  return res;
}

// Nó escutado que contém `p` (o próprio p ou um ancestral), com o resto do caminho
function _dbRaizEscutada(p) {
  const partes = p.split('/');
  for (let i = partes.length; i > 0; i--) {
    const raiz = partes.slice(0, i).join('/');
    if (raiz in _dbBase) return { raiz, resto: partes.slice(i) };
  }
  return null;
}
function _dbLerBase(p) {
  const r = _dbRaizEscutada(p); if (!r) return undefined;
  let v = _dbBase[r.raiz];
  for (const k of r.resto) { if (!_ehObj(v)) return null; v = v[k]; }
  return v === undefined ? null : v;
}
function _dbGravarBase(p, valor) {
  const r = _dbRaizEscutada(p); if (!r) return;
  if (!r.resto.length) { _dbBase[r.raiz] = _clonar(valor); return; }
  if (!_ehObj(_dbBase[r.raiz])) _dbBase[r.raiz] = {};
  let v = _dbBase[r.raiz];
  r.resto.slice(0, -1).forEach(k => { if (!_ehObj(v[k])) v[k] = {}; v = v[k]; });
  v[r.resto[r.resto.length - 1]] = _clonar(valor);
}

// Entrega o valor do servidor que chegou durante a janela de eco — só se
// alguém MAIS mudou algo (senão é o eco da nossa própria gravação).
function _dbEntregarPendente(p) {
  const pend = _dbPendente[p]; if (!pend) return;
  const falta = ECO_JANELA_MS - (Date.now() - (_ecoPaths[p] || 0));
  if (falta > 0) { pend.t = setTimeout(() => _dbEntregarPendente(p), falta + 50); return; }
  delete _dbPendente[p];
  if (_dbIgual(_dbBase[p], pend.val)) return;   // igual ao que gravamos: só eco
  _dbBase[p] = _clonar(pend.val);
  pend.cb(pend.val);
}

const DB = {
  ref:    p => window._ref(window._db, p),
  set:    (p, d) => {
    const novo = _clonar(d);
    const base = _dbLerBase(p);
    // Nó nunca lido, ou sem transação disponível: set inteiro (comportamento antigo)
    if (base === undefined || typeof window._runTransaction !== 'function') {
      _ecoPaths[p] = Date.now();
      _dbGravarBase(p, novo);
      return window._set(DB.ref(p), d);
    }
    if (_dbIgual(base, novo)) return Promise.resolve();   // nada mudou
    _ecoPaths[p] = Date.now();
    _dbGravarBase(p, novo);
    return window._runTransaction(DB.ref(p), atual => _clonar(_dbMesclar(base, novo, atual)))
      .catch(e => { console.error('[DB.set] ' + p, e); throw e; });
  },
  listen: (p, cb) => window._onValue(DB.ref(p), s => {
    const val = s.val();
    if (_ecoPaths[p] && Date.now() - _ecoPaths[p] < ECO_JANELA_MS) {
      // Antes este valor era descartado — e se trouxesse a edição de OUTRA
      // pessoa, ela nunca aparecia aqui. Agora fica guardado e é entregue
      // ao fim da janela, se for diferente do que nós gravamos.
      if (_dbPendente[p]) clearTimeout(_dbPendente[p].t);
      _dbPendente[p] = { val, cb };
      _dbPendente[p].t = setTimeout(() => _dbEntregarPendente(p), ECO_JANELA_MS + 50);
      return;
    }
    _dbBase[p] = _clonar(val);
    cb(val);
  }),
  remove: p => {
    _ecoPaths[p] = Date.now();
    _dbGravarBase(p, null);
    return window._remove(DB.ref(p));
  }
};

/* ── Id novo para Unidade, Guichê, AC, Celular, Licença, Acesso, Equipamento ──
   Antes era Date.now().toString(): dois cadastros no mesmo milissegundo (duas
   pessoas, ou um laço de migração criando vários itens) ganhavam o MESMO id,
   e aí editar/excluir um mexia no outro. Agora: nunca repete neste navegador
   (sempre maior que o anterior) e leva 3 dígitos aleatórios contra colisão
   entre pessoas diferentes. Continua sendo só dígitos, como os ids antigos —
   que seguem válidos, nada é renomeado. */
let _ultimoIdBase = 0;
function _novoId() {
  let t = Date.now();
  if (t <= _ultimoIdBase) t = _ultimoIdBase + 1;
  _ultimoIdBase = t;
  return String(t) + String(Math.floor(Math.random() * 1000)).padStart(3, '0');
}

// Helper essencial para garantir que listas do Firebase venham sempre como Arrays manipuláveis
const parseArray = data => {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  return Object.values(data);
};

/* Normaliza os arrays de dentro de itSettings.
   O Firebase NÃO guarda array esparso como array: apagar um item do meio
   (splice) faz o nó voltar como objeto {0:…, 2:…}. Aí compPresets deixa de
   ter .forEach/.map/.sort, o render do Estoque estoura no meio e os
   Templates somem DA TELA — mesmo com os dados intactos no banco.
   itInventory/itAccesses/itLogs já passavam por parseArray(); os arrays
   dentro de itSettings não passavam. Isto é leitura: não reescreve nada
   no Firebase, só devolve o formato certo pra memória. */
function _normalizarModelSettings() {
  if (!modelSettings || typeof modelSettings !== 'object') return;
  // Listas de modelos + presets + licenças do estoque
  ['printer','label','thermal','webcam','bio','card','tv','mobile','compPresets','stockLicenses']
    .forEach(k => { if (modelSettings[k] !== undefined) modelSettings[k] = parseArray(modelSettings[k]); });

  // Peças avulsas: modelSettings.parts.{model,cpu,mobo,ram,disk,gpu,monitor}
  if (modelSettings.parts && typeof modelSettings.parts === 'object') {
    Object.keys(modelSettings.parts).forEach(t => {
      modelSettings.parts[t] = parseArray(modelSettings.parts[t]);
    });
  }

  // Depósito do Estoque (itens sem unidade ainda): mesma corrida — .splice()
  // em qualquer um desses (ex.: _consolidarTipo reaproveitando item avulso,
  // desvincular periférico) esparsa o array no Firebase.
  if (modelSettings.stockEquip && typeof modelSettings.stockEquip === 'object') {
    Object.keys(modelSettings.stockEquip).forEach(k => {
      modelSettings.stockEquip[k] = parseArray(modelSettings.stockEquip[k]);
    });
  }

  // Peças "multi" (RAM, armazenamento, monitor) são listas dentro de cada
  // Template. Monitor era um id só: o antigo (string) vira lista de 1.
  (modelSettings.compPresets || []).forEach(p => {
    if (p && p.partIds) {
      Object.entries(PART_TIPOS).forEach(([t, cfg]) => {
        if (cfg.multi && p.partIds[t] !== undefined) p.partIds[t] = _idsDoTipo(p.partIds, t);
      });
    }
  });
}

/* ══════════════════════════════════════════════
   LISTENERS DE SINCRONIZAÇÃO EM TEMPO REAL
   ══════════════════════════════════════════════ */
function iniciarConexaoFirebase() {
  // Escuta Unidades e Computadores
  DB.listen('itInventory', data => {
    inventoryData = parseArray(data);
    window._invInventarioChegou = true;
    // Convênio que algum guichê usa mas que não está no cadastro: o inventário
    // pode chegar DEPOIS de itConvenios, então a varredura roda aqui também.
    if (typeof semearConvenios === 'function') semearConvenios();
    renderUnits();
    updateDashboard();
    if (currentUnitId !== null) {
      renderComputers();
    }
    // Unidade pedida no endereço (#inventario/unidade/{id}) antes de o inventário chegar
    if (typeof window.invRotaPendenteAplicar === 'function') window.invRotaPendenteAplicar();
    // Reconstrói Templates sumidos assim que o inventário chega (ver comentário
    // da função). Guardado por modelSettings já carregado.
    if (typeof recuperarTemplatesDosGuiches === 'function' && modelSettings && Object.keys(modelSettings).length
        && recuperarTemplatesDosGuiches()) {
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
    // Puxa Acessos & Senhas já cadastrados nos computadores pros Modelos deles em Estoque
    if (typeof puxarAcessosCadastradosParaEstoque === 'function' && puxarAcessosCadastradosParaEstoque()) {
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
    // Consolida Impressoras/Etiquetadoras/Térmicas/Webcams/TVs em registros
    // próprios de Estoque, e gera código de série de Celulares que ainda não têm.
    let equipConsolidado = false;
    if (typeof consolidarEquipamentosPeriféricos === 'function' && consolidarEquipamentosPeriféricos()) equipConsolidado = true;
    if (typeof migrarCodigosCelular === 'function' && migrarCodigosCelular()) equipConsolidado = true;
    // Licenças já cadastradas nas unidades entram no depósito de licenças (Em Uso)
    if (typeof migrarLicencasParaEstoque === 'function' && modelSettings && Object.keys(modelSettings).length && migrarLicencasParaEstoque()) equipConsolidado = true;
    // Guichê marcado como "genuíno" (comp.license) sem registro nenhum de
    // licença — vira licença de verdade no depósito do Estoque.
    if (typeof puxarLicencasGenuinasDosGuiches === 'function' && modelSettings && Object.keys(modelSettings).length && puxarLicencasGenuinasDosGuiches()) equipConsolidado = true;
    // Modelos de Impressora/Etiquetadora/Térmica/Webcam/TV já cadastrados
    // sobem pros pré-definidos das Configurações (Modelos e Templates)
    let modelosSubiram = false;
    if (typeof migrarModelosPerifericos === 'function' && migrarModelosPerifericos()) modelosSubiram = true;
    if (typeof migrarModelosMobile === 'function' && migrarModelosMobile()) modelosSubiram = true;
    if (modelosSubiram && typeof renderSettingsList === 'function') renderSettingsList();
    // Repara licenças Em Uso órfãs (sem template nem unidade usando)
    if (typeof repararLicencasEstoque === 'function' && modelSettings && Object.keys(modelSettings).length && repararLicencasEstoque()) equipConsolidado = true;
    // Conserta buracos na numeração de códigos (sequência sempre contínua)
    if (typeof reindexarCodigos === 'function' && modelSettings && Object.keys(modelSettings).length && reindexarCodigos()) equipConsolidado = true;
    // Purga itens da lixeira com mais de 30 dias
    if (typeof purgarLixeira === 'function' && modelSettings && Object.keys(modelSettings).length) purgarLixeira();
    // Remove equipamentos duplicados (mesmo código em mais de um lugar)
    if (typeof repararDuplicatasEquipamentos === 'function' && modelSettings && Object.keys(modelSettings).length && repararDuplicatasEquipamentos()) equipConsolidado = true;
    // Deduplica licenças do depósito e limpa registros órfãos das unidades
    if (typeof repararLicencasDuplicadasEstoque === 'function' && modelSettings && Object.keys(modelSettings).length && repararLicencasDuplicadasEstoque()) equipConsolidado = true;
    if (typeof repararLicencasUnidades === 'function' && modelSettings && Object.keys(modelSettings).length && repararLicencasUnidades()) equipConsolidado = true;
    // Reparo geral dos demais dados: duplicatas de peça/celular/AC e
    // referências quebradas (template→peça/licença apagada, peça→template morto)
    if (typeof repararReferenciasQuebradas === 'function' && modelSettings && Object.keys(modelSettings).length && repararReferenciasQuebradas()) equipConsolidado = true;
    // Guichê com 2+ Modelos vinculados (exigia desvincular 2x) — solta os extras
    if (typeof repararTemplatesDuplicadosGuiche === 'function' && modelSettings && Object.keys(modelSettings).length && repararTemplatesDuplicadosGuiche()) equipConsolidado = true;
    // DESATIVADO — limparTemplatesOrfaosDaRecuperacao() apagava Template de
    // verdade. O critério (recuperado:true + solto + sem peça + sem licença)
    // batia também em Template legítimo que veio de recuperação antiga, tinha
    // sido desvinculado de propósito e ainda não tinha peça montada — e apagar
    // dado automaticamente no boot, sem o usuário pedir, é errado de qualquer
    // forma. A função continua no arquivo mas NÃO roda mais sozinha.
    // Licença sobrando em guichê que ficou vazio (fantasma) — não apaga
    // Template nem equipamento, só o registro de licença de um guichê
    // comprovadamente vazio que ninguém reivindica.
    if (typeof limparLicencasFantasmaDeGuicheVazio === 'function' && modelSettings && Object.keys(modelSettings).length && limparLicencasFantasmaDeGuicheVazio()) equipConsolidado = true;
    if (equipConsolidado) {
      saveToStorage();
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
  });

  // Escuta Modelos das Configurações e Presets de Máquinas
  DB.listen('itSettings', data => {
    if (data) {
      modelSettings = data;
      _normalizarModelSettings();   // Firebase devolve array esparso como objeto — ver função
      if (!modelSettings.mobile) modelSettings.mobile = [];
      if (!modelSettings.compPresets) modelSettings.compPresets = [];
    } else {
      modelSettings = JSON.parse(JSON.stringify(defaultModels));
    }
    // Reconstrói Templates que sumiram, a partir do hardware que ficou no guichê.
    // Roda aqui e no listener de itInventory porque depende dos dois nós, e a
    // ordem de chegada não é garantida — é idempotente, então rodar 2x não duplica.
    if (typeof recuperarTemplatesDosGuiches === 'function' && recuperarTemplatesDosGuiches()) {
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
    // Migra Templates de PC já cadastrados (manuais ou gerados antes desta
    // mudança) pra terem também o Código do Produto de 10 dígitos.
    if (typeof migrarCodigosProduto === 'function' && migrarCodigosProduto()) {
      if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
    // Converte os campos de hardware digitados dos Templates antigos em peças
    // reais do almoxarifado (Lista), vinculadas a cada Template.
    if (typeof migrarPecasDosTemplates === 'function' && migrarPecasDosTemplates()) {
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
    // Modelos da Máquina antigos ganham o prefixo DESKTOP/ALL IN ONE/NOTEBOOK
    if (typeof migrarModelosMaquina === 'function' && migrarModelosMaquina()) {
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
    // Puxa Acessos & Senhas já cadastrados nos computadores pros Modelos deles em Estoque
    if (typeof puxarAcessosCadastradosParaEstoque === 'function' && puxarAcessosCadastradosParaEstoque()) {
      if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
    // Atualização única dos grupos de Acessos (admin + descrição): se itSettings
    // for o último dos três nós a chegar, é aqui que ela roda.
    if (typeof migrarGruposAdminDescricao === 'function' && migrarGruposAdminDescricao()) {
      if (typeof renderCategoriasAcesso === 'function') renderCategoriasAcesso();
      renderAccesses();
    }
    renderSettingsList();
    renderModelOptions();
  });

  // Escuta a Base de Acessos Corporativos
  DB.listen('itAccesses', data => {
    globalAccessData = parseArray(data);
    _acessosCarregado = true;
    // Categoria usada por um acesso mas ainda sem cadastro entra automaticamente
    if (typeof semearCategoriasAcesso === 'function') semearCategoriasAcesso();
    // Atualização única: admin lamic.ti@gmail.com + descrição dos grupos (ver função)
    if (typeof migrarGruposAdminDescricao === 'function') migrarGruposAdminDescricao();
    renderAccesses();
    if (typeof renderCategoriasAcesso === 'function') renderCategoriasAcesso();
  });

  // Escuta os Setores / Categorias de Acessos (nome + cor de cada pasta)
  DB.listen('itCategoriasAcesso', data => {
    categoriasAcesso = parseArray(data);
    _catAcessoCarregado = true;   // a partir daqui, lista vazia = nada cadastrado mesmo
    if (typeof semearCategoriasAcesso === 'function') semearCategoriasAcesso();
    if (typeof migrarGruposAdminDescricao === 'function') migrarGruposAdminDescricao();
    if (typeof renderCategoriasAcesso === 'function') renderCategoriasAcesso();
    renderAccesses();
  });

  // Escuta os Convênios (key + nome + sigla + cor) — cada guichê guarda em
  // comp.plans as keys dos convênios que ele autoriza.
  DB.listen('itConvenios', data => {
    convenios = parseArray(data);
    _conveniosCarregado = true;   // a partir daqui, lista vazia = nada cadastrado mesmo
    if (typeof semearConvenios === 'function') semearConvenios();
    if (typeof _uvAgendarRender === 'function' && currentUnitId !== null) _uvAgendarRender();
    if (typeof renderUnits === 'function') renderUnits();
    // O resumo do Dashboard também lista os convênios: sem isto, quando os
    // convênios chegavam depois do inventário, ficava "Nenhuma autorização
    // de convênio cadastrada" até a próxima mudança no inventário.
    if (typeof updateDashboard === 'function') updateDashboard();
    if (typeof renderConveniosConfig === 'function') renderConveniosConfig();   // Configurações › Convênios (mesmo cadastro)
  });

  // Escuta Categorias de Equipamentos (Tipo/Fabricante/Fornecedor ficam
  // dentro de cada categoria — ver CAT_SUB / _catArr)
  DB.listen('itCategoriasEquip', data => {
    if (data && Object.keys(data).length > 0) {
        categoriasEquip = data;
    } else {
        // Se não há no Firebase, usa defaults e persiste
        categoriasEquip = { ...CATEGORIAS_DEFAULT };
        DB.set('itCategoriasEquip', categoriasEquip);
    }
    _populateCategoriaSelect();
    renderCategoriasSettings();
  });

  // Escuta os Logs de rastreabilidade do inventário
  // Só os últimos LOGS_MAX (pela chave, que cresce com o tempo): o banco guarda
  // todos, mas a tela não baixa o histórico inteiro a cada abertura.
  const logsRef = (window._query && window._orderByKey && window._limitToLast)
    ? window._query(DB.ref('itLogs'), window._orderByKey(), window._limitToLast(LOGS_MAX)) : DB.ref('itLogs');
  window._onValue(logsRef, s => {
    const data = s.val();
    // Cada log tem chave própria (ver registrarLog); os antigos continuam nas
    // chaves 0..1999. A ordem vem da data, mais recente primeiro — igual a antes.
    const pares = data ? Object.entries(data).filter(([, l]) => l) : [];
    pares.sort((a, b) => String(b[1].ts || '').localeCompare(String(a[1].ts || '')));
    _logChaves = pares.map(([k]) => k);
    invLogs = pares.map(([, l]) => l);
  });

  // Escuta Equipamentos — dentro de iniciarConexaoFirebase para garantir Firebase pronto
  DB.listen('itEquipamentos', data => {
    equipData = data ? Object.values(data).filter(Boolean) : [];
    const ev = document.getElementById('equip-view');
    if (ev && !ev.classList.contains('hidden')) {
        renderEquipGrid();
    }
  });

  // Agente dos PCs (agente/lamic-agente.ps1): CPU, memória, IP, visto por último...
  // Só leitura aqui — quem grava é o próprio PC. Alimenta Métricas/Alertas/Geral.
  DB.listen('itAgente', data => {
    agenteData = data || {};
    // Antes de redesenhar: anota no histórico o que abriu e o que foi
    // resolvido desde o último envio (ver _uvReconciliarAlertas)
    if (typeof _uvReconciliarAlertas === 'function') _uvReconciliarAlertas();
    if (currentUnitId !== null && typeof _uvAgendarRender === 'function') _uvAgendarRender();
  });

  /* Histórico de problemas por PC (ver _uvReconciliarAlertas).
     A trava _alertasLogCarregado é o ponto importante: sem ela, o listener
     do itAgente (registrado logo acima) dispara primeiro na carga da
     página, a reconciliação roda com alertasLog ainda vazio, não acha o
     registro anterior e grava tudo de novo — um problema duplicado a cada
     F5. Só reconcilia depois que este nó chegou pelo menos uma vez. */
  DB.listen('itAlertasLog', data => {
    alertasLog = data || {};
    const primeira = !_alertasLogCarregado;
    _alertasLogCarregado = true;
    if (primeira && typeof _uvReconciliarAlertas === 'function') _uvReconciliarAlertas();
    if (currentUnitId !== null && typeof _uvAgendarRender === 'function') _uvAgendarRender();
  });

  // Chaves das ações remotas por unidade (pública + privada TRANCADA com a senha)
  DB.listen('itAcoesChaves', data => { acoesChaves = data || {}; });

  // Ações remotas enviadas e as respostas dos PCs (Alertas › Ações)
  DB.listen('itAgenteCmd', data => {
    acoesCmds = data || {};
    if (currentUnitId !== null && typeof _uvAgendarRender === 'function') _uvAgendarRender();
  });
}

// Orquestração de Boot controlado pelo Firebase
document.addEventListener('DOMContentLoaded', () => {

  const boot = () => { iniciarConexaoFirebase(); };
  if (window._firebaseReady) boot();
  else document.addEventListener('firebaseReady', boot);
});

// =============================================
// HELPERS
// =============================================

function formatDate(dateStr) {
    if (!dateStr) return '---';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function getLicExpiryStatus(expiry) {
    if (!expiry) return '';
    const exp = new Date(expiry + 'T00:00:00');
    const now = new Date();
    const diffDays = Math.floor((exp - now) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) return 'lic-expired';
    if (diffDays <= 30) return 'lic-expiring';
    return 'lic-valid';
}

function getStatusLabel(status) {
    if (status === 'inativo') return 'Inativo';
    if (status === 'manutencao') return 'Manutenção';
    return 'Ativo';
}

// =============================================
// DASHBOARD
// =============================================

function getGlobalStats() {
    let stats = {
        totalDevices: 0, desktop: 0, notebook: 0, aio: 0,
        statusAtivo: 0, statusInativo: 0, statusManutencao: 0,
        porConvenio: {},   // key do convênio → quantos guichês autorizam
        totalPrinters: 0, totalLabels: 0, totalThermals: 0,
        totalWebcams: 0, totalTVs: 0, totalMobiles: 0
    };
    let printerIPs = new Set(); let labelIPs = new Set(); let thermalIPs = new Set();
    let webcamIPs = new Set(); let tvIPs = new Set();
    let printerUSBCount = 0; let labelUSBCount = 0; let thermalUSBCount = 0;
    let webcamUSBCount = 0; let tvCount = 0;

    inventoryData.forEach(unit => {
        if (unit.mobiles) stats.totalMobiles += unit.mobiles.length;
        if (unit.computers) {
            unit.computers.forEach(c => {
                // Guichê VAZIO (sem hardware vinculado) não conta como
                // equipamento — desvinculou, saiu da contagem toda.
                const temHardware = !!(c.hw_model || c.hw_cpu || c.hw_mobo || c.hw_ram || c.hw_disk || c.hw_gpu || c.hw_monitor);
                if (temHardware) {
                    stats.totalDevices++;
                    const type = c.type || 'desktop';
                    if (type === 'notebook') stats.notebook++;
                    else if (type === 'aio') stats.aio++;
                    else stats.desktop++;

                    const st = c.status || 'ativo';
                    if (st === 'ativo') stats.statusAtivo++;
                    else if (st === 'inativo') stats.statusInativo++;
                    else stats.statusManutencao++;

                    // Conta por convênio cadastrado (não mais 3 fixos)
                    if (Array.isArray(c.plans)) {
                        c.plans.forEach(k => { if (k) stats.porConvenio[k] = (stats.porConvenio[k] || 0) + 1; });
                    }
                }
                if (c.per_printer) { if (c.per_printer_type === 'usb') printerUSBCount++; else if (c.per_printer_type === 'network' && c.ip_printer) printerIPs.add(c.ip_printer.trim()); }
                if (c.per_label) { if (c.per_label_type === 'usb') labelUSBCount++; else if (c.per_label_type === 'network' && c.ip_label) labelIPs.add(c.ip_label.trim()); }
                if (c.per_thermal) { if (c.per_thermal_type === 'usb') thermalUSBCount++; else if (c.per_thermal_type === 'network' && c.ip_thermal) thermalIPs.add(c.ip_thermal.trim()); }
                if (c.per_webcam) { if (c.per_webcam_type === 'usb') webcamUSBCount++; else if (c.per_webcam_type === 'network' && c.ip_webcam) webcamIPs.add(c.ip_webcam.trim()); }
                if (c.per_tv) { if (['usb', 'hdmi', 'vga', 'chromecast'].includes(c.per_tv_type)) { tvCount++; } else if (c.per_tv_type === 'network' && c.ip_tv) { tvIPs.add(c.ip_tv.trim()); } }
            });
        }
    });
    stats.totalPrinters = printerUSBCount + printerIPs.size;
    stats.totalLabels = labelUSBCount + labelIPs.size;
    stats.totalThermals = thermalUSBCount + thermalIPs.size;
    stats.totalWebcams = webcamUSBCount + webcamIPs.size;
    stats.totalTVs = tvCount + tvIPs.size;
    return stats;
}

function renderDashboardCards() {
    const dashContainer = document.getElementById('main-dashboard');
    if (!dashContainer) return;
    let s = getGlobalStats();

    // 1. Cálculos de Licenças e Windows
    let totalLicenses = 0;
    let winOriginal = 0;
    let winPirata = 0;

    inventoryData.forEach(u => {
        // Conta licenças soltas da unidade (se houver)
        if (u.licenses) totalLicenses += u.licenses.length;
        
        // Percorre os computadores para somar licenças internas e checar o Windows
        if (u.computers) {
            u.computers.forEach(c => {
                // Soma as licenças de software cadastradas no PC ao total
                if (c.licenses) totalLicenses += c.licenses.length;
                
                // Contabiliza o status do Windows (campo comp.license)
                if (c.license === 'original') winOriginal++;
                else if (c.license === 'pirata') winPirata++;
            });
        }
    });

    // 2. Renderização dos Cards
    // Só apresentação: os números são os mesmos de antes (getGlobalStats e as
    // somas acima). Barras = proporção de cada parte no total.
    const pct = (n, tot) => tot ? Math.round(n / tot * 1000) / 10 : 0;
    const totStatus = s.statusAtivo + s.statusManutencao + s.statusInativo;
    const totWin = winOriginal + winPirata;
    const convs = _conveniosOrdenados().filter(c => s.porConvenio[c.key]);
    // Card de periférico: o card inteiro é o botão que abre o relatório
    const tile = (tipo, icone, rotulo, valor, dica, extra = '') => `
        <button type="button" class="dash-tile${escHTML(extra)}" onclick="openReport('${escJSAttr(tipo)}')" aria-label="${escHTML(rotulo)}: ${escHTML(valor)}. ${escHTML(dica)}">
            <span class="dash-tile-ico"><i class="ph ${escHTML(icone)}" aria-hidden="true"></i></span>
            <span class="dash-tile-num">${escHTML(valor)}</span>
            <span class="dash-tile-rot">${escHTML(rotulo)}</span>
            <span class="dash-tile-link">${escHTML(dica)}<i class="ph ph-arrow-right" aria-hidden="true"></i></span>
        </button>`;

    dashContainer.innerHTML = `
        <div class="dash-kpis">
            <article class="dash-card dash-card-equip">
                <span class="dash-card-head">
                    <span class="dash-ico"><i class="ph ph-desktop" aria-hidden="true"></i></span>
                    <span class="dash-label">Total de equipamentos</span>
                </span>
                <span class="dash-valor"><strong>${escHTML(s.totalDevices)}</strong></span>
                <ul class="dash-tipos">
                    <li title="Desktops"><i class="ph ph-desktop-tower" aria-hidden="true"></i>Desktop <b>${escHTML(s.desktop)}</b></li>
                    <li title="Notebooks"><i class="ph ph-laptop" aria-hidden="true"></i>Notebook <b>${escHTML(s.notebook)}</b></li>
                    <li title="All In One"><i class="ph ph-monitor" aria-hidden="true"></i>All in One <b>${escHTML(s.aio)}</b></li>
                </ul>
                <span class="dash-barra" role="img" aria-label="Status: ${escHTML(s.statusAtivo)} ativo, ${escHTML(s.statusManutencao)} em manutenção, ${escHTML(s.statusInativo)} inativo">
                    <span class="dash-barra-ok"    style="width:${pct(s.statusAtivo, totStatus)}%"></span>
                    <span class="dash-barra-aviso" style="width:${pct(s.statusManutencao, totStatus)}%"></span>
                    <span class="dash-barra-ruim"  style="width:${pct(s.statusInativo, totStatus)}%"></span>
                </span>
                <ul class="dash-legenda">
                    <li><span class="dash-bola dot-ativo"></span>Ativo <b>${escHTML(s.statusAtivo)}</b></li>
                    <li><span class="dash-bola dot-manut"></span>Manutenção <b>${escHTML(s.statusManutencao)}</b></li>
                    <li><span class="dash-bola dot-inativo"></span>Inativo <b>${escHTML(s.statusInativo)}</b></li>
                </ul>
            </article>

            <article class="dash-card dash-card-conv">
                <span class="dash-card-head">
                    <span class="dash-ico"><i class="ph ph-handshake" aria-hidden="true"></i></span>
                    <span class="dash-label">Autorizações de convênio</span>
                </span>
                ${convs.length
                    ? `<ul class="dash-conv-linha">${convs.map(c => `<li title="${_uvEsc(c.nome)}"><span class="dash-conv-bola" style="background:${_uvEsc(c.cor || '#334155')}"></span><span class="dash-conv-nome">${_uvEsc(c.nome)}</span><b>${escHTML(s.porConvenio[c.key])}</b></li>`).join('')}</ul>
                       <p class="dash-nota">Guichês que autorizam cada convênio</p>`
                    : '<p class="dash-vazio">Nenhuma autorização de convênio cadastrada</p>'}
            </article>

            <button type="button" class="dash-card dash-card-lic" onclick="openLicensesModal()">
                <span class="dash-card-head">
                    <span class="dash-ico"><i class="ph ph-key" aria-hidden="true"></i></span>
                    <span class="dash-label">Gestão de licenças Windows</span>
                </span>
                <span class="dash-valor"><strong>${escHTML(totalLicenses)}</strong><span>licenças ativas</span></span>
                <span class="dash-barra" role="img" aria-label="Windows: ${winOriginal} genuíno, ${winPirata} não genuíno">
                    <span class="dash-barra-ok"   style="width:${pct(winOriginal, totWin)}%"></span>
                    <span class="dash-barra-ruim" style="width:${pct(winPirata, totWin)}%"></span>
                </span>
                <span class="dash-legenda">
                    <span><span class="dash-bola dot-ativo"></span>Genuíno <b>${winOriginal}</b></span>
                    <span><span class="dash-bola dot-inativo"></span>Não genuíno <b>${winPirata}</b></span>
                </span>
                <span class="dash-card-link">Ver licenças<i class="ph ph-arrow-right" aria-hidden="true"></i></span>
            </button>
        </div>

        <div class="dash-secao-head">
            <h3 class="dash-secao-tit">Periféricos e dispositivos</h3>
            <p class="dash-secao-sub">Clique em um card para ver os modelos e onde estão</p>
        </div>
        <div class="dash-tiles">
            ${tile('printer', 'ph-printer', 'Impressoras', s.totalPrinters, 'Ver modelos')}
            ${tile('label', 'ph-tag', 'Etiquetadoras', s.totalLabels, 'Ver modelos')}
            ${tile('thermal', 'ph-scroll', 'Impressoras térmicas', s.totalThermals, 'Ver modelos')}
            ${tile('webcam', 'ph-camera', 'Webcams', s.totalWebcams, 'Ver detalhes')}
            ${tile('tv', 'ph-television', 'TVs (painéis)', s.totalTVs, 'Ver detalhes')}
            ${tile('mobile', 'ph-device-mobile', 'Celulares', s.totalMobiles, 'Ver detalhes')}
            ${tile('unisenhas', 'ph-ticket', 'Servidores UNISENHAS', s.totalThermals, 'Ver detalhes', ' dash-tile-alerta')}
        </div>
    `;
}

function updateDashboard() { renderDashboardCards(); }

// =============================================
// SETTINGS
// =============================================

// Status do Template de PC (Bloco 1) — 3 botões no lugar do select;
// inl-pc-status continua um input (agora hidden) com o mesmo valor de
// sempre ('ativo'/'inativo'/'manutencao'), então savePcPresetModal() não
// precisou mudar (ainda lê .value igual).
function setPcPresetStatus(val) {
    const inp = document.getElementById('inl-pc-status');
    if (inp) inp.value = val;
    _syncPcPresetStatusBtns();
}
function _syncPcPresetStatusBtns() {
    const val = document.getElementById('inl-pc-status')?.value || 'ativo';
    document.querySelectorAll('#pc-preset-status-btns .equip-status-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.val === val);
    });
}

function openInlineForm(type, index = null) {
    const isEdit = index !== null;

    if (type === 'mobile') {
        const m = isEdit ? modelSettings.mobile[index] : {name:'', rom:'', ram:'', cpu:''};
        document.getElementById('mob-model-title').innerHTML = `<i class="ph ph-device-mobile"></i> ${isEdit ? 'Editar Modelo de Celular' : 'Novo Modelo de Celular'}`;
        document.getElementById('inl-mob-name').value = m.name || '';
        document.getElementById('inl-mob-rom').value  = m.rom  || '';
        document.getElementById('inl-mob-ram').value  = m.ram  || '';
        document.getElementById('inl-mob-cpu').value  = m.cpu  || '';
        document.getElementById('inl-mob-index').value = isEdit ? index : '';
        document.getElementById('mobile-model-modal').classList.remove('hidden');
        setTimeout(() => document.getElementById('inl-mob-name').focus(), 80);
    } else if (type === 'compPreset') {
        const t = isEdit ? modelSettings.compPresets[index] : {name:'', hw_model:'', hw_cpu:'', hw_mobo:'', hw_ram:'', hw_disk:'', hw_gpu:'', hw_monitor:'', os:'Windows 11', os_arch:'x64', access_pc_pass:'', access_any_id:'', access_any_pass:'', access_rdp_user:'', access_rdp_pass:''};
        document.getElementById('pc-preset-title').innerHTML = `<i class="ph ph-desktop"></i> ${isEdit ? 'Editar Template de PC' : 'Novo Template de PC'}`;
        // Código do Produto: sempre o gerado automaticamente — não editável.
        // Ao editar, mostra o código que já existe (serial, com fallback pro
        // name de registros antigos). Ao criar, reserva um código novo já.
        document.getElementById('inl-pc-name').value    = isEdit ? (t.serial || t.name || '') : (typeof _nextSerial === 'function' ? _nextSerial() : '');
        document.getElementById('inl-pc-model').value   = t.hw_model   || '';
        document.getElementById('inl-pc-cpu').value     = t.hw_cpu     || '';
        document.getElementById('inl-pc-mobo').value    = t.hw_mobo    || '';
        document.getElementById('inl-pc-ram').value     = t.hw_ram     || '';
        document.getElementById('inl-pc-disk').value    = t.hw_disk    || '';
        document.getElementById('inl-pc-gpu').value     = t.hw_gpu     || '';
        document.getElementById('inl-pc-monitor').value = t.hw_monitor || '';
        document.getElementById('inl-pc-os').value      = t.os         || 'Windows 11';
        document.getElementById('inl-pc-arch').value    = t.os_arch    || 'x64';
        document.getElementById('inl-pc-pcpass').value  = t.access_pc_pass  || '';
        document.getElementById('inl-pc-anyid').value   = t.access_any_id   || '';
        document.getElementById('inl-pc-anypass').value = t.access_any_pass || '';
        document.getElementById('inl-pc-rdpuser').value = t.access_rdp_user || '';
        document.getElementById('inl-pc-rdppass').value = t.access_rdp_pass || '';
        document.getElementById('inl-pc-ipv4').value       = t.net_ipv4 || '';
        document.getElementById('inl-pc-mac').value        = t.net_mac || '';
        document.getElementById('inl-pc-formatacao').value = t.ultima_formatacao || '';
        document.getElementById('inl-pc-index').value   = isEdit ? index : '';

        // Peças: carrega o que este template já usa (cópia, pra só aplicar no Salvar)
        _pcPresetParts = _partIdsVazio();
        Object.entries(PART_TIPOS).forEach(([tp, cfg]) => {
            const ids = _idsDoTipo(t.partIds, tp);
            _pcPresetParts[tp] = cfg.multi ? [...ids] : (ids[0] || null);
        });
        _renderPecasDoTemplate();

        // Licença SO: vive no Template — se Original, é obrigatório escolher
        // uma licença do depósito de licenças do estoque.
        document.getElementById('inl-pc-lic').value = t.lic_status || 'pirata';
        document.getElementById('pc-preset-license-section').classList.toggle('hidden', (t.lic_status || 'pirata') !== 'original');
        document.getElementById('inl-pc-license-stock-id').value = t.licenseStockId || '';
        _renderLicencaPreviewTemplate();

        // Localização (Unidade/Guichê) — só aparece quando o Modelo está
        // atrelado a um computador de verdade; permite mover de lugar.
        const locSection = document.getElementById('pc-preset-location-section');
        const statusGroup = document.getElementById('pc-preset-status-group');
        const temLocal = isEdit && t.unitId && t.compId;
        if (locSection) locSection.style.display = temLocal ? '' : 'none';
        if (statusGroup) statusGroup.style.display = temLocal ? '' : 'none';
        if (temLocal) {
            document.getElementById('inl-pc-orig-unitid').value = t.unitId;
            document.getElementById('inl-pc-orig-compid').value = t.compId;
            const localAtual = document.getElementById('inl-pc-local-atual');
            if (localAtual) localAtual.innerHTML = `Localização atual: <strong style="color:var(--blue);">${escHTML(t.compName || '')} · ${escHTML(t.unitName || '')}</strong>`;
            const unitSel = document.getElementById('inl-pc-unit');
            unitSel.innerHTML = inventoryData.map(u => `<option value="${escHTML(u.id)}">${escHTML(u.name)}</option>`).join('');
            unitSel.value = t.unitId;
            _atualizarSelectGuiche();
            const compSel = document.getElementById('inl-pc-compname');
            if ([...compSel.options].some(o => o.value === t.compId)) compSel.value = t.compId;
            // Status vive no computador de verdade (comp.status), não no Modelo —
            // o select aqui só reflete e permite editar ele.
            const unitObj = inventoryData.find(u => u.id === t.unitId);
            const compObj = unitObj && (unitObj.computers || []).find(c => c.id === t.compId);
            document.getElementById('inl-pc-status').value = (compObj && compObj.status) || 'ativo';
            _syncPcPresetStatusBtns();
        }

        document.getElementById('pc-preset-modal').classList.remove('hidden');
    }
}

function saveMobileModelModal() {
    const indexVal = document.getElementById('inl-mob-index').value;
    const isEdit   = indexVal !== '';
    const index    = isEdit ? parseInt(indexVal) : null;
    const name     = document.getElementById('inl-mob-name').value.trim();
    if (!name) return alert('O Nome do Modelo é obrigatório!');
    const data = {
        name,
        rom: document.getElementById('inl-mob-rom').value,
        ram: document.getElementById('inl-mob-ram').value,
        cpu: document.getElementById('inl-mob-cpu').value
    };
    if (!modelSettings.mobile) modelSettings.mobile = [];
    if (isEdit) modelSettings.mobile[index] = data; else modelSettings.mobile.push(data);
    saveSettings();
    document.getElementById('mobile-model-modal').classList.add('hidden');
    renderSettingsList();
}

function savePcPresetModal() {
    const indexVal = document.getElementById('inl-pc-index').value;
    const isEdit   = indexVal !== '';
    const index    = isEdit ? parseInt(indexVal) : null;
    const name     = document.getElementById('inl-pc-name').value.trim();
    if (!name) return alert('O Código do Produto é obrigatório!');
    const old = isEdit ? modelSettings.compPresets[index] : null;

    // Licença SO: quando Original, é obrigatório escolher uma licença
    // DISPONÍVEL do estoque — sem ela o cadastro do Template não conclui.
    const licStatus = document.getElementById('inl-pc-lic').value;
    const licStockId = document.getElementById('inl-pc-license-stock-id').value;
    let license = null;
    if (licStatus === 'original') {
        if (!licStockId) return alert('Licença Original: selecione uma licença do estoque pra concluir o cadastro.');
        const licItem = _stockLicenses().find(l => l.id === licStockId);
        if (!licItem) return alert('Licença não encontrada no estoque.');
        license = { key: licItem.key, type: licItem.type, seats: licItem.seats, expiry: licItem.expiry, notes: licItem.notes };
    }

    const data = {
        name, serial: name, // Código do Produto: campo somente-leitura, name e serial sempre iguais
        dataEntrada: (old && old.dataEntrada) ? old.dataEntrada : new Date().toISOString(),
        partIds: Object.fromEntries(Object.entries(PART_TIPOS).map(([tp, cfg]) =>
            [tp, cfg.multi ? [...(_pcPresetParts[tp] || [])] : (_pcPresetParts[tp] || null)])),
        lic_status: licStatus,
        licenseStockId: licStatus === 'original' ? licStockId : null,
        license,
        os:         document.getElementById('inl-pc-os').value,
        os_arch:    document.getElementById('inl-pc-arch').value,
        access_pc_pass:  document.getElementById('inl-pc-pcpass').value,
        access_any_id:   document.getElementById('inl-pc-anyid').value,
        access_any_pass: document.getElementById('inl-pc-anypass').value,
        access_rdp_user: document.getElementById('inl-pc-rdpuser').value,
        access_rdp_pass: document.getElementById('inl-pc-rdppass').value,
        // Rede e manutenção — exibidos na tela da unidade (Geral / Hardware)
        net_ipv4:          document.getElementById('inl-pc-ipv4').value.trim(),
        net_mac:           document.getElementById('inl-pc-mac').value.trim().toUpperCase(),
        ultima_formatacao: document.getElementById('inl-pc-formatacao').value
    };
    // Strings hw_* espelhadas das peças escolhidas — resto do app lê daqui
    _derivarHwStringsDePecas(data);

    // Peça danificada/em manutenção montada = NÃO salva: troque ou retire.
    const defeituosas = [];
    Object.entries(PART_TIPOS).forEach(([t, cfg]) => {
        const idsT = _idsDoTipo(data.partIds, t);
        idsT.forEach(pid => {
            const pc = _acharPeca(t, pid);
            if (pc && (pc.status === 'danificado' || pc.status === 'manutencao')) {
                defeituosas.push(`${cfg.label}: ${pc.serial} — ${pc.status === 'danificado' ? 'DANIFICADA' : 'em manutenção'}${pc.motivoDano ? ' (' + pc.motivoDano + ')' : ''}`);
            }
        });
    });
    if (defeituosas.length) {
        _renderPecasDoTemplate(); // destaca em vermelho
        return alert('Não dá pra salvar o Template com peça com defeito:\n\n' + defeituosas.join('\n') + '\n\nTroque a peça ou retire-a da montagem (X vermelho).');
    }
    // Log de troca de peça: registra o que saiu e o que entrou, slot por slot
    if (old && old.partIds && typeof registrarLog === 'function') {
        Object.entries(PART_TIPOS).forEach(([t, cfg]) => {
            const antigos = _idsDoTipo(old.partIds, t);
            const novos = _idsDoTipo(data.partIds, t);
            const removidos = antigos.filter(x => !novos.includes(x));
            const adicionados = novos.filter(x => !antigos.includes(x));
            if (!removidos.length && !adicionados.length) return;
            const nome = (pid) => { const pc = _acharPeca(t, pid); return pc ? `${pc.serial} (${pc.spec || '—'})` : '—'; };
            registrarLog(data.serial, 'pc', `Peça trocada — ${cfg.label}`, `${removidos.map(nome).join(', ') || 'nenhuma'} → ${adicionados.map(nome).join(', ') || 'nenhuma'}`);
        });
    }
    // Marca em_uso as peças/licença escolhidas e libera as removidas do template
    _sincronizarStatusPecas(data, old ? old.partIds : null);
    _sincronizarStatusLicenca(data, old ? old.licenseStockId : null);
    if (!modelSettings.compPresets) modelSettings.compPresets = [];
    // Preserva o vínculo com o computador de origem (unitId/compId), quando
    // este Template foi gerado a partir da tela Estoque — editar aqui não quebra o link.
    let saved;
    if (isEdit) { saved = modelSettings.compPresets[index] = { ...old, ...data }; }
    else { saved = data; modelSettings.compPresets.push(data); }

    // Localização: se este Modelo está atrelado a um computador, permite
    // trocar pra outro Guichê JÁ CADASTRADO (e disponível) na unidade escolhida.
    if (old && old.unitId && old.compId) {
        const newUnitId = document.getElementById('inl-pc-unit')?.value || old.unitId;
        const newCompId = document.getElementById('inl-pc-compname')?.value || '';
        if (newCompId && (newUnitId !== old.unitId || newCompId !== old.compId)) {
            // Guichê de destino já ocupado por outro Hardware? Confirma a troca:
            // o que estava lá volta pra Disponível e este assume o lugar.
            const ocupanteIdx = _presetIndexForComp(newUnitId, newCompId);
            const newUnitObj = inventoryData.find(u => u.id === newUnitId);
            const newCompObj = newUnitObj && (newUnitObj.computers || []).find(c => c.id === newCompId);
            if (ocupanteIdx > -1) {
                const ocupante = modelSettings.compPresets[ocupanteIdx];
                if (!confirm(`Já existe um PC cadastrado nesse guichê (${ocupante.serial || ocupante.name} em ${newCompObj?.name || ''} · ${newUnitObj?.name || ''}).\n\nContinuar? O que estava lá fica DISPONÍVEL no estoque e este assume o lugar.`)) {
                    return;
                }
                ocupante.unitId = ''; ocupante.compId = ''; ocupante.unitName = ''; ocupante.compName = '';
                _removerLicencaDaUnidade(ocupante, newUnitObj); // licença do ocupante sai junto
                if (typeof registrarLog === 'function') registrarLog(ocupante.serial || ocupante.name, 'pc', 'Desvinculado (troca de guichê)', `Saiu de ${newCompObj?.name || ''} (${newUnitObj?.name || ''}) — substituído por ${saved.serial || saved.name}`, newUnitObj?.id);
            }
            const origem = `${old.compName} (${old.unitName})`;
            const destino = `${newCompObj?.name || ''} (${newUnitObj?.name || ''})`;
            _moverPresetParaGuiche(saved, old.unitId, old.compId, newUnitId, newCompId);
            if (typeof registrarLog === 'function') registrarLog(saved.serial || saved.name, 'pc', 'Movido de guichê', `${origem} → ${destino}`, newUnitObj?.id);
            alert(`${saved.serial || saved.name} movido:\n\nSaindo de: ${origem}\nIndo para: ${destino}`);
        }
        // Status vive no computador de verdade (comp.status) — grava direto nele.
        const unitNow = inventoryData.find(u => u.id === saved.unitId);
        const compNow = unitNow && (unitNow.computers || []).find(c => c.id === saved.compId);
        const newStatus = document.getElementById('inl-pc-status')?.value;
        if (compNow && newStatus && compNow.status !== newStatus) {
            // Ativo/Em Uso exige montagem completa (Modelo, CPU, Placa Mãe,
            // RAM, Armazenamento e Software) sem nenhuma peça com defeito
            const faltasAtivo = newStatus === 'ativo' ? _faltasDoTemplate(saved) : [];
            if (faltasAtivo.length) {
                alert('O Template não pode ficar Ativo/Em Uso — pendências:\n\n' + faltasAtivo.join('\n') + '\n\nO status atual foi mantido.');
            } else {
                const stAntigo = compNow.status;
                compNow.status = newStatus;
                saveToStorage();
                if (currentUnitId === unitNow.id) renderComputers();
                if (typeof registrarLog === 'function') registrarLog(saved.serial || saved.name, 'pc', `Status alterado: ${_LABEL_STATUS(stAntigo)} → ${_LABEL_STATUS(newStatus)}`, 'Alterado manualmente no Template');
            }
        }
    }
    saveSettings();

    // Responsividade: se este Modelo está atrelado a um computador de uma
    // unidade (Estoque), o Hardware editado aqui também atualiza o
    // computador de verdade dentro da unidade (Dashboard) — e vice-versa.
    if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(saved);

    // Licença acompanha o vínculo: template já vinculado a um guichê grava a
    // licença em Licenças de Software da unidade (ou remove, se saiu de Original)
    if (saved.unitId && saved.compId) {
        const unitLic = inventoryData.find(u => u.id === saved.unitId);
        const compLic = unitLic && (unitLic.computers || []).find(c => c.id === saved.compId);
        if (compLic) compLic.license = saved.lic_status || 'pirata';
        if (saved.lic_status === 'original') _criarLicencaDoTemplate(saved, unitLic, compLic);
        else _removerLicencaDaUnidade(saved, unitLic);
    }

    if (typeof registrarLog === 'function') {
        registrarLog(saved.serial || saved.name, 'pc', isEdit ? 'Template de PC editado' : 'Template de PC criado', saved.hw_model || '');
    }

    document.getElementById('pc-preset-modal').classList.add('hidden');
    renderSettingsList();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}
// Fecha o formulário e volta para a grade
function closeInlineForm() {
    document.getElementById('settings-inline-view').classList.add('hidden');
    document.getElementById('settings-inline-view').innerHTML = '';
    document.getElementById('settings-main-view').classList.remove('hidden');
}

// Salva os dados digitados na caixa
function saveInlineForm() {
    const type = document.getElementById('inline-type').value;
    const idxVal = document.getElementById('inline-index').value;
    const isEdit = idxVal !== '';
    const index = isEdit ? parseInt(idxVal) : null;
    
    if (type === 'mobile') {
        const name = document.getElementById('inl-mob-name').value;
        if (!name.trim()) return alert("O Nome do Modelo é obrigatório!");
        
        const data = {
            name: name.trim(), rom: document.getElementById('inl-mob-rom').value,
            ram: document.getElementById('inl-mob-ram').value, cpu: document.getElementById('inl-mob-cpu').value
        };
        
        if (!modelSettings.mobile) modelSettings.mobile = [];
        if (isEdit) modelSettings.mobile[index] = data; else modelSettings.mobile.push(data);
        
    } else if (type === 'compPreset') {
        const name = document.getElementById('inl-pc-name').value;
        if (!name.trim()) return alert("O Código do Produto é obrigatório!");
        
        const data = {
            name: name.trim(), hw_model: document.getElementById('inl-pc-model').value,
            hw_cpu: document.getElementById('inl-pc-cpu').value, hw_mobo: document.getElementById('inl-pc-mobo').value,
            hw_ram: document.getElementById('inl-pc-ram').value, hw_disk: document.getElementById('inl-pc-disk').value,
            hw_gpu: document.getElementById('inl-pc-gpu').value, hw_monitor: document.getElementById('inl-pc-monitor').value,
            os: document.getElementById('inl-pc-os').value, os_arch: document.getElementById('inl-pc-arch').value
        };
        
        if (!modelSettings.compPresets) modelSettings.compPresets = [];
        if (isEdit) modelSettings.compPresets[index] = data; else modelSettings.compPresets.push(data);
    }
    
    saveSettings();
    closeInlineForm();
    renderSettingsList();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
}

// FUNÇÕES DE EXCLUSÃO (Consertadas!)
function deleteMobileModel(index) {
    if (confirm("Excluir definitivamente este modelo de celular da lista?")) {
        modelSettings.mobile.splice(index, 1);
        saveSettings();
        renderSettingsList();
    }
}

// Apagar um Template NÃO apaga peça nenhuma — significa "desmontei esse PC
// fisicamente": as peças (Modelo, CPU, Placa Mãe, RAM, Disco, Vídeo, Monitor)
// voltam sozinhas pro Estoque → Lista como Disponível, prontas pra montar um
// Template novo. Só o "molde" (o Template em si, o vínculo entre elas) some.
function deleteCompPreset(index) {
    const p = modelSettings.compPresets[index];
    const linked = p && p.unitId && p.compId;
    const msg = linked
        ? `Desmontar o Template "${p.name}"?\n\nIsso representa desmontar o PC fisicamente. Ele está no guichê "${p.compName}" (${p.unitName}) — o guichê continua existindo, só fica sem Hardware.\n\nAs peças (Modelo, CPU, Placa Mãe, RAM, Disco, Vídeo, Monitor) voltam pro Estoque → Lista como Disponível, prontas pra montar um Template novo.`
        : `Desmontar o Template "${p.name || p.serial}"?\n\nAs peças voltam pro Estoque → Lista como Disponível, prontas pra montar um Template novo.`;
    if (!confirm(msg)) return;

    // Apagar o Modelo no Estoque NÃO apaga o guichê — só limpa o Hardware/
    // Acessos que ele carregava (o guichê fica vazio, pronto pra outro Modelo).
    if (linked) {
        const unit = inventoryData.find(u => u.id === p.unitId);
        const comp = unit && (unit.computers || []).find(c => c.id === p.compId);
        _removerLicencaDaUnidade(p, unit); // licença acompanha o Modelo
        if (comp) {
            ['hw_model', 'hw_cpu', 'hw_mobo', 'hw_ram', 'hw_disk', 'hw_gpu', 'hw_monitor', 'hw_nic', 'hw_pci', 'os', 'os_arch',
             'access_pc_pass', 'access_any_id', 'access_any_pass', 'access_rdp_user', 'access_rdp_pass'].forEach(f => comp[f] = '');
            saveToStorage();
            renderUnits();
            if (currentUnitId === p.unitId) renderComputers();
        }
    }
    if (typeof registrarLog === 'function' && p) {
        registrarLog(p.serial || p.name, 'pc', 'Template desmontado — peças voltaram pro Estoque', linked ? `Estava no guichê ${p.compName} (${p.unitName})` : 'Estava disponível');
    }

    // Libera as peças e a licença que este Template usava — voltam pra
    // Disponível na Lista
    if (typeof _sincronizarStatusPecas === 'function' && p && p.partIds) {
        _sincronizarStatusPecas(null, p.partIds);
    }
    if (typeof _sincronizarStatusLicenca === 'function' && p && p.licenseStockId) {
        _sincronizarStatusLicenca(null, p.licenseStockId);
    }

    modelSettings.compPresets.splice(index, 1);
    if (typeof reindexarCodigos === 'function') reindexarCodigos();
    saveSettings();
    renderSettingsList();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

function addNewMobileModel() {
    const name = prompt("Modelo do Celular (ex: Samsung A54):");
    if (name) {
        const rom = prompt("Memória Interna (ROM) ex: 128GB:");
        const ram = prompt("Memória RAM ex: 6GB:");
        const cpu = prompt("Processador ex: Exynos 1380:");
        modelSettings.mobile.push({ name, rom, ram, cpu });
        saveSettings();
        renderSettingsList();
    }
}

// ── Configurações: linha das listas (selo + título/legenda + seta) ──
// Funções (e não const) de propósito: ficam disponíveis desde o carregamento.
function _cfEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function _cfInicial(s) { return (String(s || '').trim().charAt(0) || '?').toUpperCase(); }
function _cfIcone(nome) {
    const a = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
    if (nome === 'seta')  return `<svg class="cf-seta" ${a}><path d="M9 18l6-6-6-6"/></svg>`;
    if (nome === 'lapis') return `<svg ${a}><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4z"/></svg>`;
    if (nome === 'lixo')  return `<svg ${a}><path d="M3 6h18"/><path d="M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/></svg>`;
    return '';
}
// Linha inteira clicável (é um <button>: funciona no teclado). O clique continua
// sendo o onclick do <li>, como antes.
function _cfLinhaClicavel(selo, titulo, legenda) {
    const s = String(selo || '?');
    return `<button type="button" class="cf-row cf-row-click">
        <span class="cf-selo${s.length > 2 ? ' cf-selo-sm' : ''}">${_cfEsc(s)}</span>
        <span class="cf-row-txt"><span class="cf-row-tit">${_cfEsc(titulo)}</span>${legenda ? `<span class="cf-row-leg">${_cfEsc(legenda)}</span>` : ''}</span>
        ${_cfIcone('seta')}
    </button>`;
}

function renderSettingsList() {
    renderCategoryList('printer', 'list-printer', 'desc');
    renderCategoryList('label', 'list-label');
    renderCategoryList('thermal', 'list-thermal');
    renderCategoryList('webcam', 'list-webcam');
    renderCategoryList('bio', 'list-bio');
    renderCategoryList('card', 'list-card');
    renderCategoryList('tv', 'list-tv');

    // Lista de Celulares
    const listMob = document.getElementById('list-mobile');
    if (listMob) {
        listMob.innerHTML = '';
        (modelSettings.mobile || []).forEach((item, index) => {
            const li = document.createElement('li');
            li.onclick = () => openRowActions('mobile', '', index, item.name);
            li.innerHTML = _cfLinhaClicavel(_cfInicial(item.name), item.name, [item.rom, item.ram].filter(Boolean).join(' / '));
            listMob.appendChild(li);
        });
    }
    // (Templates PC saíram das Configurações — são gerenciados no Estoque/Gráfico)
}

function renderCategoryList(category, listId, sortDir = 'asc') {
    const list = document.getElementById(listId);
    if (!list) return;
    list.innerHTML = '';
    if (!modelSettings[category]) modelSettings[category] = [];
    modelSettings[category].sort((a, b) =>
        sortDir === 'desc' ? b.localeCompare(a, 'pt', { sensitivity: 'base' })
                           : a.localeCompare(b, 'pt', { sensitivity: 'base' })
    );
    modelSettings[category].forEach((item, index) => {
        const li = document.createElement('li');
        li.onclick = () => openRowActions('model', category, index, item);
        li.innerHTML = _cfLinhaClicavel(_cfInicial(item), item);
        list.appendChild(li);
    });
}

function editModel(category, index) {
    const oldName = modelSettings[category][index];
    const labels = { printer:'Impressora', label:'Etiquetadora', thermal:'Térmica', webcam:'Webcam', bio:'Leitor Biométrico', card:'Leitor de Cartão', tv:'TV' };
    openModelModal(
        `Editar Modelo — ${labels[category] || category}`,
        'Nome do Modelo',
        oldName,
        (name) => {
            modelSettings[category][index] = name;
            saveSettings();
            renderSettingsList();
            renderModelOptions();
        }
    );
}

function deleteModel(category, index) {
    if (confirm("Deseja excluir este modelo?")) {
        modelSettings[category].splice(index, 1);
        saveSettings();
        renderSettingsList();
        renderModelOptions();
    }
}

// =============================================
// COMPUTERS
// =============================================

/* Pop-up do guichê: seções na barra lilás (Info geral + uma aba por
   periférico). Só troca o que aparece — os campos de todas as abas continuam
   no formulário e o Salvar grava tudo junto, como antes. */
const COMP_ABAS_DICA = {
    geral:    'Identificação, hardware, acessos e software.',
    printer:  'Impressora comum do guichê.',
    label:    'Impressora de etiquetas do guichê.',
    thermal:  'Impressora térmica do guichê.',
    webcam:   'Webcam do guichê.',
    tv:       'TV do guichê.',
    leitores: 'Leitor biométrico e leitor de cartão.'
};
function compAba(nome) {
    if (!COMP_ABAS_DICA[nome]) return;
    document.querySelectorAll('#computer-modal [data-comp-aba]').forEach(b => {
        if (b.dataset.compAba === nome) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('#computer-modal [data-comp-view]').forEach(v => v.classList.toggle('hidden', v.dataset.compView !== nome));
    const d = document.getElementById('comp-seg-dica'); if (d) d.textContent = COMP_ABAS_DICA[nome];
}
// Bolinha nas abas de periférico que já têm equipamento escolhido
function _compMarcarAbas() {
    const tem = id => !!String(document.getElementById(id)?.value || '').trim();
    const marcas = {
        printer: tem('per-printer'), label: tem('per-label'), thermal: tem('per-thermal'),
        webcam: tem('per-webcam'), tv: tem('per-tv'), leitores: tem('per-bio') || tem('per-card')
    };
    document.querySelectorAll('#computer-modal [data-comp-aba]').forEach(b => b.classList.toggle('comp-aba-tem', !!marcas[b.dataset.compAba]));
}

function openComputerModal(id = null) {
    document.getElementById('computer-modal').classList.remove('hidden');
    compAba('geral');   // abre sempre na Info geral
    renderModelOptions();
    updateCompPresetSelect();
    populateHostOptions(id);
    const r = (i, v = '') => { const e = document.getElementById(i); if (e) e.value = v; };
    // As caixas de Autorizações são remontadas abaixo (_montarChecksConvenios),
    // tanto na edição quanto no guichê novo — nasce tudo desmarcado.

    if (id) {
        const u = inventoryData.find(x => x.id === currentUnitId);
        const c = u.computers.find(x => x.id === id);
        r('comp-id', c.id); r('comp-name', c.name); r('comp-type', c.type || 'desktop');
        r('comp-status', c.status || 'ativo');
        r('hw-model', c.hw_model); r('hw-cpu', c.hw_cpu); r('hw-mobo', c.hw_mobo);
        r('hw-ram', c.hw_ram); r('hw-disk', c.hw_disk); r('hw-gpu', c.hw_gpu); r('hw-monitor', c.hw_monitor);
        r('per-printer', c.per_printer); r('per-printer-type', c.per_printer_type || 'usb'); r('ip-printer', c.ip_printer); r('host-printer', c.host_printer);
        r('per-label', c.per_label); r('per-label-type', c.per_label_type || 'usb'); r('ip-label', c.ip_label); r('host-label', c.host_label);
        r('per-thermal', c.per_thermal); r('per-thermal-type', c.per_thermal_type || 'usb'); r('ip-thermal', c.ip_thermal); r('host-thermal', c.host_thermal);
        r('per-webcam', c.per_webcam); r('per-webcam-type', c.per_webcam_type || 'usb'); r('ip-webcam', c.ip_webcam); r('host-webcam', c.host_webcam);
        // Leitor biométrico: antes (por pouco tempo) era texto solto em c.bio_reader
        r('per-bio', c.per_bio || c.bio_reader || ''); r('per-bio-type', c.per_bio_type || 'usb'); r('ip-bio', c.ip_bio); r('host-bio', c.host_bio);
        r('per-card', c.per_card); r('per-card-type', c.per_card_type || 'usb'); r('ip-card', c.ip_card); r('host-card', c.host_card);
        r('per-tv', c.per_tv); r('per-tv-type', c.per_tv_type || 'usb'); r('ip-tv', c.ip_tv); r('host-tv', c.host_tv);
        r('comp-os', c.os); r('comp-arch', c.os_arch || 'x64'); r('comp-license', c.license || 'original');
        r('acc-pc-pass', c.access_pc_pass); r('acc-any-id', c.access_any_id); r('acc-any-pass', c.access_any_pass);
        r('acc-rdp-user', c.access_rdp_user); r('acc-rdp-pass', c.access_rdp_pass);
        _montarChecksConvenios(c.plans);
        const hwIdx = (typeof _presetIndexForComp === 'function') ? _presetIndexForComp(u.id, c.id) : -1;
        r('hw-preset-idx', hwIdx > -1 ? String(hwIdx) : '');
        PERIF_TYPES.forEach(type => {
            const vinculado = _acharPerifericoVinculado(PERIF_ARRAY_KEY[type], c.id);
            r(`picked-${type}-id`, vinculado ? vinculado.id : '');
        });
        document.getElementById('comp-modal-title').textContent = "Editar Guichê";
        document.getElementById('btn-delete-guiche')?.classList.remove('hidden');
    } else {
        document.getElementById('comp-modal-title').textContent = "Novo Guichê";
        document.getElementById('btn-delete-guiche')?.classList.add('hidden');
        document.querySelectorAll('#computer-modal input[type="text"]').forEach(i => i.value = '');
        document.querySelectorAll('#computer-modal input[type="hidden"]').forEach(i => { if (i.id !== 'comp-id') i.value = ''; });
        document.querySelectorAll('#computer-modal select').forEach(s => {
            if (s.id === 'per-tv-type') s.value = 'hdmi';
            else if (s.id.includes('type') && !s.id.includes('comp')) s.value = 'usb';
            else if (s.id === 'comp-type') s.value = 'desktop';
            else if (s.id === 'comp-status') s.value = 'ativo';
            else if (s.id === 'comp-arch') s.value = 'x64';
            else if (s.id === 'comp-license') s.value = 'original';
            else s.value = '';
        });
        r('comp-id', '');
        _montarChecksConvenios([]);
    }
    _atualizarPreviewHardware();
    PERIF_TYPES.forEach(type => {
        // Restaura IP/host visíveis conforme a conexão salva (inclusive Compartilhada)
        const conn = document.getElementById(`per-${type}-type`)?.value;
        const mostraHost = conn === 'shared';
        document.getElementById(`ip-${type}`)?.classList.toggle('hidden', !(conn === 'network' || conn === 'chromecast'));
        document.getElementById(`host-${type}`)?.classList.toggle('hidden', !mostraHost);
        _atualizarPreviewPeriferico(type);
    });
    _compMarcarAbas();
}

/* `confirmado` vem true só quando o TI já passou pelo pop-up de aviso de
   autorizações x equipamento (_uvAvisoGuiche). O botão Salvar do guichê
   chama sem parâmetro, então a checagem acontece. */
function saveComputer(confirmado) {
    const id = document.getElementById('comp-id').value;
    const n = document.getElementById('comp-name').value;
    if (!n) return alert('Nome obrigatório');
    // Licença e periférico compartilhado apontam pro guichê pelo NOME:
    // dois guichês com o mesmo nome na unidade deixam essas ligações ambíguas.
    const uDup = inventoryData.find(x => x.id === currentUnitId);
    const repetido = uDup && (uDup.computers || []).find(c => c.id !== id && (c.name || '').trim().toLowerCase() === n.trim().toLowerCase());
    if (repetido) return alert(`Já existe um guichê chamado "${repetido.name}" nesta unidade.`);

    // Autorizações: as caixas são montadas a partir do cadastro de convênios
    // (_montarChecksConvenios), então basta ler as marcadas. O filtro é por
    // [data-key] de propósito — assim a caixa "Selecionar todos", que também
    // vive dentro de #plan-checks, nunca entra como se fosse um convênio.
    const plans = Array.from(document.querySelectorAll('#plan-checks input[data-key]:checked'))
        .map(i => i.dataset.key).filter(Boolean);

    const d = {
        id: id || _novoId(),
        name: n,
        type: document.getElementById('comp-type').value,
        status: document.getElementById('comp-status').value || 'ativo',
        hw_model: document.getElementById('hw-model').value,
        hw_cpu: document.getElementById('hw-cpu').value,
        hw_mobo: document.getElementById('hw-mobo').value,
        hw_ram: document.getElementById('hw-ram').value,
        hw_disk: document.getElementById('hw-disk').value,
        hw_gpu: document.getElementById('hw-gpu').value,
        hw_monitor: document.getElementById('hw-monitor').value,
        per_printer: document.getElementById('per-printer').value,
        per_printer_type: document.getElementById('per-printer-type').value,
        ip_printer: document.getElementById('ip-printer').value,
        host_printer: document.getElementById('host-printer').value,
        per_label: document.getElementById('per-label').value,
        per_label_type: document.getElementById('per-label-type').value,
        ip_label: document.getElementById('ip-label').value,
        host_label: document.getElementById('host-label').value,
        per_thermal: document.getElementById('per-thermal').value,
        per_thermal_type: document.getElementById('per-thermal-type').value,
        ip_thermal: document.getElementById('ip-thermal').value,
        host_thermal: document.getElementById('host-thermal').value,
        per_webcam: document.getElementById('per-webcam').value,
        per_webcam_type: document.getElementById('per-webcam-type').value,
        ip_webcam: document.getElementById('ip-webcam').value,
        host_webcam: document.getElementById('host-webcam').value,
        per_bio: document.getElementById('per-bio').value,
        per_bio_type: document.getElementById('per-bio-type').value,
        ip_bio: document.getElementById('ip-bio').value,
        host_bio: document.getElementById('host-bio').value,
        per_card: document.getElementById('per-card').value,
        per_card_type: document.getElementById('per-card-type').value,
        ip_card: document.getElementById('ip-card').value,
        host_card: document.getElementById('host-card').value,
        per_tv: document.getElementById('per-tv').value,
        per_tv_type: document.getElementById('per-tv-type').value,
        ip_tv: document.getElementById('ip-tv').value,
        host_tv: document.getElementById('host-tv').value,
        os: document.getElementById('comp-os').value,
        os_arch: document.getElementById('comp-arch').value,
        license: document.getElementById('comp-license').value,
        plans: plans,
        access_pc_pass: document.getElementById('acc-pc-pass').value,
        access_any_id: document.getElementById('acc-any-id').value,
        access_any_pass: document.getElementById('acc-any-pass').value,
        access_rdp_user: document.getElementById('acc-rdp-user').value,
        access_rdp_pass: document.getElementById('acc-rdp-pass').value
    };

    /* Autorizações x equipamento. Dois desencontros possíveis:
         FALTANDO — convênio marcado exige webcam/leitor que o guichê não tem
                    (só aviso: a autorização pode ser cadastrada antes);
         DEVOLVER — o guichê tem o equipamento e nenhum convênio marcado
                    precisa mais dele (ao salvar, volta pro Estoque).
       Os dois caem no mesmo pop-up, e salvar só segue com a confirmação —
       por isso `confirmado`, que o botão do aviso devolve como true. */
    const devolver = _perifSemConvenio(d, plans);
    const faltando = _perifFaltando(d, plans);
    // FALTANDO bloqueia de verdade: não existe "salvar assim mesmo". Fica
    // FORA do `if (!confirmado)` de propósito — assim nem o botão do pop-up
    // consegue passar por cima. O jeito de salvar é vincular o equipamento
    // ou desmarcar o convênio que exige ele.
    if (faltando.length) { _uvAvisoGuiche(faltando, devolver); return; }
    // DEVOLVER só pede confirmação.
    if (!confirmado && devolver.length) { _uvAvisoGuiche(faltando, devolver); return; }

    const u = inventoryData.find(x => x.id === currentUnitId);
    if (!u) return alert('Unidade atual não encontrada.');

    // ── SEGURANÇA ADICIONADA AQUI: Se a unidade não tiver nenhum computador, cria a lista vazia ──
    if (!u.computers) u.computers = [];

    // Guarda o estado ANTERIOR do guichê (pra detectar mudança de IP de rede
    // e propagar pra todos os guichês conectados no mesmo equipamento)
    let compAntigo = null;
    if (id) {
        const idx = u.computers.findIndex(c => c.id === id);
        if (idx > -1) {
            compAntigo = { ...u.computers[idx] };
            // O formulário não tem todos os campos do guichê (Placa de rede,
            // Placa PCI, último acesso...): o que ele não traz é mantido, senão
            // salvar o guichê apagava esses dados.
            Object.keys(compAntigo).forEach(k => { if (!(k in d)) d[k] = compAntigo[k]; });
            u.computers[idx] = d;
        }
    } else {
        u.computers.push(d);
    }

    // Renomeou o guichê: leva o nome novo pra tudo que aponta pra ele pelo nome
    if (compAntigo && compAntigo.name !== d.name) _propagarNomeGuiche(u, d.id, compAntigo.name, d.name);

    // Propagação de IP: qualquer guichê (dono OU conectado) que mudar o IP de
    // um equipamento de rede atualiza o registro e TODOS os outros guichês
    // que estavam no mesmo IP antigo.
    if (compAntigo) {
        PERIF_TYPES.forEach(type => {
            const fModel = PERIF_FIELD[type], fType = fModel + '_type', fIp = 'ip_' + type;
            const eraRede = compAntigo[fType] === 'network' || compAntigo[fType] === 'chromecast';
            const continuaRede = d[fType] === 'network' || d[fType] === 'chromecast';
            const ipAntigo = (compAntigo[fIp] || '').trim();
            const ipNovo = (d[fIp] || '').trim();
            if (!eraRede || !continuaRede || !ipAntigo || !ipNovo || ipAntigo === ipNovo) return;
            if ((compAntigo[fModel] || '') !== (d[fModel] || '')) return; // trocou de equipamento, não de IP
            let mudou = false;
            (u.computers || []).forEach(c2 => {
                if (c2.id === d.id) return;
                if ((c2[fType] === 'network' || c2[fType] === 'chromecast') && (c2[fIp] || '').trim() === ipAntigo && c2[fModel] === d[fModel]) {
                    c2[fIp] = ipNovo;
                    mudou = true;
                }
            });
            const regRede = (u[PERIF_ARRAY_KEY[type]] || []).find(r => (r.ip || '').trim() === ipAntigo && r.model === d[fModel]);
            if (regRede) { regRede.ip = ipNovo; mudou = true; }
            if (mudou && typeof registrarLog === 'function') {
                registrarLog(regRede ? regRede.serial : '', type, 'IP de rede atualizado em todos os guichês conectados', `${ipAntigo} → ${ipNovo} (${u.name})`);
            }
        });
    }
    
    saveToStorage();
    closeModals();
    renderComputers();
    renderUnits();

    if (typeof registrarLog === 'function') registrarLog('', 'guiche', id ? 'Guichê editado' : 'Guichê criado', `${d.name} (${u.name}) · status ${d.status}`, u.id);

    // Vincula/desvincula o Hardware e os Periféricos escolhidos no seletor do
    // Estoque a este Guichê — é isso que "mapeia automaticamente lá no estoque".
    _vincularHardwareDoGuiche(u, d);
    _vincularPerifericosDoGuiche(u, d);

    // Devolução confirmada no aviso acima. Vai DEPOIS do vínculo, senão
    // _vincularPerifericosDoGuiche religaria o que acabou de sair.
    devolver.forEach(x => _devolverPerifParaEstoque(u, d, x.type,
        `Guichê ${d.name} (${u.name}) deixou de atender convênio que exige ${TIPO_LABEL[x.type].toLowerCase()}`));

    // Responsividade Dashboard → Estoque: se este computador já está
    // atrelado a um Modelo em estoque, o Hardware editado aqui atualiza
    // esse Modelo automaticamente (sem precisar clicar em "Atualizar Modelo").
    if (typeof _presetIndexForComp === 'function' && _presetIndexForComp(u.id, d.id) > -1) {
        gerarModeloEstoque(u.id, d.id);
    }

    // Licença de SO Original agora vive no Template e é registrada
    // automaticamente em Licenças da unidade ao vincular o hardware.
    // Re-renderiza DEPOIS dos vínculos — comp.license, periféricos movidos e
    // a licença criada na unidade só existem a partir daqui.
    renderComputers(); renderUnits();
    if (typeof renderLicenses === 'function') renderLicenses();
}

// =============================================
// SELETORES DO ESTOQUE (Hardware/Periféricos do Guichê)
// =============================================

// Acha, em qualquer unidade, o registro de um tipo de periférico vinculado a
// um computador específico (sourceCompId === compId).
function _acharPerifericoVinculado(arrKey, compId) {
    for (const un of inventoryData) {
        const found = (un[arrKey] || []).find(r => r.sourceCompId === compId);
        if (found) return found;
    }
    return null;
}

// Acha um registro por id em qualquer unidade OU no depósito global do
// estoque (unit: null = item avulso, ainda sem unidade).
function _acharRegistroGlobal(arrKey, id) {
    for (const un of inventoryData) {
        const arr = un[arrKey] || [];
        const idx = arr.findIndex(r => r.id === id);
        if (idx > -1) return { unit: un, arr, idx, reg: arr[idx] };
    }
    const stockArr = _stockStore()[arrKey] || [];
    const sIdx = stockArr.findIndex(r => r.id === id);
    if (sIdx > -1) return { unit: null, arr: stockArr, idx: sIdx, reg: stockArr[sIdx] };
    return null;
}

// ── Hardware ─────────────────────────────────────────────────────────────
// Modo do seletor: 'disp' mostra só hardware livre; 'uso' mostra os já
// vinculados a outros guichês (pra transferir de unidade/guichê).
let _hwPickerMode = 'disp';
function _setHwPickerMode(mode) {
    _hwPickerMode = mode;
    document.getElementById('hw-picker-mode-disp')?.classList.toggle('active', mode === 'disp');
    document.getElementById('hw-picker-mode-uso')?.classList.toggle('active', mode === 'uso');
    abrirSeletorHardware();
}

function abrirSeletorHardware() {
    const list = document.getElementById('hw-picker-list');
    const currentIdx = document.getElementById('hw-preset-idx').value;
    const itens = (modelSettings.compPresets || [])
        .map((p, idx) => ({ p, idx }))
        .filter(({ p, idx }) => {
            if (String(idx) === currentIdx) return true;
            const emUso = !!(p.unitId && p.compId);
            return _hwPickerMode === 'uso' ? emUso : !emUso;
        });
    if (!itens.length) {
        list.innerHTML = _hwPickerMode === 'uso'
            ? '<div class="estoque-empty">Nenhum Hardware em uso em outros guichês.</div>'
            : '<div class="estoque-empty">Nenhum Hardware disponível em estoque. Cadastre um em Estoque → Adicionar Novo Template.</div>';
    } else {
        list.innerHTML = itens.map(({ p, idx }) => {
            const specs = [p.hw_model, p.hw_cpu, p.hw_ram].filter(Boolean).join(' · ') || 'Sem dados de hardware';
            const local = (p.unitId && p.compId) ? `<div class="picker-item-sub"><i class="ph ph-map-pin"></i> ${escHTML(p.unitName)} · ${escHTML(p.compName)}</div>` : '';
            return `<div class="picker-item${String(idx) === currentIdx ? ' picker-item-selected' : ''}" onclick="_escolherHardware(${escHTML(idx)})">
                <div class="picker-item-head"><i class="ph ph-cube"></i> <strong>${escHTML(p.serial || p.name)}</strong></div>
                <div class="picker-item-sub">${escHTML(specs)}</div>
                ${local}
            </div>`;
        }).join('');
    }
    document.getElementById('hw-picker-modal').classList.remove('hidden');
}

function _escolherHardware(idx) {
    const p = modelSettings.compPresets[idx];
    if (!p) return;
    // Template Inativo (falta peça principal) ou com defeito NÃO pode ser escolhido
    const faltas = (typeof _faltasDoTemplate === 'function') ? _faltasDoTemplate(p) : [];
    if (faltas.length) {
        return alert(`Não é possível vincular o Modelo ${p.serial || p.name} — ele está Inativo:\n\n${faltas.join('\n')}\n\nComplete ou conserte o Template antes de vincular a um guichê.`);
    }
    // Transferência: hardware já em uso em outro guichê exige confirmação
    if (p.unitId && p.compId) {
        const compIdAtual = document.getElementById('comp-id')?.value;
        // O aviso precisa dizer TUDO que _limparGuicheCompleto() faz no guichê de
        // origem — antes falava só "fica sem hardware", mas ele também solta os
        // periféricos de volta pro estoque e zera acessos e autorizações.
        if (p.compId !== compIdAtual && !confirm(
            `"${p.serial || p.name}" já está em uso em ${p.unitName} · ${p.compName}.\n\n` +
            `Transferir pra este Guichê?\n\nO guichê de origem (${p.compName}) será ESVAZIADO:\n` +
            `• hardware e acessos/senhas apagados\n` +
            `• periféricos desvinculados (voltam pro estoque)\n` +
            `• autorizações do guichê zeradas`)) return;
    }
    const r = (i, v = '') => { const e = document.getElementById(i); if (e) e.value = v; };
    r('hw-preset-idx', String(idx));
    r('hw-model', p.hw_model); r('hw-cpu', p.hw_cpu); r('hw-mobo', p.hw_mobo);
    r('hw-ram', p.hw_ram); r('hw-disk', p.hw_disk); r('hw-gpu', p.hw_gpu); r('hw-monitor', p.hw_monitor);
    if (p.os) r('comp-os', p.os);
    if (p.os_arch) r('comp-arch', p.os_arch);
    r('comp-license', p.lic_status || 'pirata');
    // Tipo do guichê (contagem do dashboard) sai do Modelo da Máquina
    r('comp-type', _tipoFromModeloSpec(p.hw_model));
    r('acc-pc-pass', p.access_pc_pass); r('acc-any-id', p.access_any_id); r('acc-any-pass', p.access_any_pass);
    r('acc-rdp-user', p.access_rdp_user); r('acc-rdp-pass', p.access_rdp_pass);
    _atualizarPreviewHardware();
    document.getElementById('hw-picker-modal').classList.add('hidden');
}

function _limparHardwareSelecionado() {
    const r = (i) => { const e = document.getElementById(i); if (e) e.value = ''; };
    ['hw-preset-idx', 'hw-model', 'hw-cpu', 'hw-mobo', 'hw-ram', 'hw-disk', 'hw-gpu', 'hw-monitor',
     'acc-pc-pass', 'acc-any-id', 'acc-any-pass', 'acc-rdp-user', 'acc-rdp-pass'].forEach(r);
    _atualizarPreviewHardware();
    document.getElementById('hw-picker-modal').classList.add('hidden');
}

function _atualizarPreviewHardware() {
    const box = document.getElementById('hw-preview-box');
    if (!box) return;
    const idx = document.getElementById('hw-preset-idx').value;
    const modelo = document.getElementById('hw-model').value;
    // "Trocar" no cabeçalho só quando já tem equipamento; sem nenhum, o
    // "Adicionar do estoque" fica no meio do quadro. Os dois abrem o mesmo
    // seletor de sempre (abrirSeletorHardware), que também tem "Remover seleção".
    const btn = document.getElementById('btn-hw-estoque');
    if (idx === '' && !modelo) {
        if (btn) btn.classList.add('hidden');
        box.innerHTML = `<div class="hw-vazio">
            <span class="hw-vazio-ico"><i class="ph ph-desktop-tower"></i></span>
            <strong>Nenhum equipamento atribuído a este guichê</strong>
            <span>Escolha um computador do estoque: o hardware, os acessos e o software vêm junto.</span>
            <button type="button" class="btn-primary" onclick="abrirSeletorHardware()"><i class="ph ph-package"></i> Adicionar do estoque</button>
        </div>`;
        return;
    }
    if (btn) btn.classList.remove('hidden');
    const p = idx !== '' ? modelSettings.compPresets[idx] : null;
    const mask = (v) => v ? '••••••' : '';
    const val = id => document.getElementById(id).value;
    const so = (lista) => lista.filter(([, v]) => v);
    const hardware = so([
        ['Código do Produto', p ? (p.serial || p.name) : ''],
        ['Modelo', val('hw-model')],
        ['CPU', val('hw-cpu')],
        ['Placa Mãe', val('hw-mobo')],
        ['RAM', val('hw-ram')],
        ['Disco', val('hw-disk')],
        ['Vídeo', val('hw-gpu')],
        ['Monitor', val('hw-monitor')]
    ]);
    const acessos = so([
        ['Senha Guichê', mask(val('acc-pc-pass'))],
        ['AnyDesk ID', val('acc-any-id')],
        ['Senha AnyDesk', mask(val('acc-any-pass'))],
        ['User RDP', val('acc-rdp-user')],
        ['Senha RDP', mask(val('acc-rdp-pass'))]
    ]);
    const software = so([
        ['SO', val('comp-os')],
        ['Licença SO', p ? (p.lic_status === 'original' ? 'Original' : 'Não Genuíno') : '']
    ]);
    // Dados da licença vinculada ao Template (vem junto com o hardware)
    if (p && p.licenseStockId) {
        const lic = _stockLicenses().find(l => l.id === p.licenseStockId);
        if (lic) {
            software.push(...so([
                ['Licença · Código', lic.serial],
                ['Licença · Software', lic.software],
                ['Licença · Tipo', lic.type],
                ['Licença · Validade', lic.expiry ? new Date(lic.expiry).toLocaleDateString('pt-BR') : '']
            ]));
        }
    }
    // Três blocos: Hardware, Acessos e Software (bloco sem nada não aparece)
    const bloco = (ico, titulo, linhas) => linhas.length ? `<div class="hw-grupo">
            <h5><i class="ph ${escHTML(ico)}"></i>${escHTML(titulo)}</h5>
            ${linhas.map(([l, v]) => `<div class="hw-preview-row"><span>${escHTML(l)}</span><b>${_uvEsc(v)}</b></div>`).join('')}
        </div>` : '';
    box.innerHTML = `<div class="hw-grupos">
        ${bloco('ph-cpu', 'Hardware', hardware)}
        ${bloco('ph-key', 'Acessos', acessos)}
        ${bloco('ph-app-window', 'Software', software)}
    </div>`;
}

// Remove de unit.licenses a licença que veio com o Template — chamado ao
// desvincular/mover/apagar o hardware de um guichê (a licença segue o Modelo).
function _removerLicencaDaUnidade(preset, unit) {
    if (!preset || !unit || !unit.licenses) return;
    const antes = unit.licenses.length;
    // Remove por licenseId E por stockId — pega qualquer entrada duplicada
    // amarrada a este Template (era o que exigia desvincular 2x).
    unit.licenses = unit.licenses.filter(l =>
        l.id !== preset.licenseId &&
        !(preset.licenseStockId && l.stockId === preset.licenseStockId)
    );
    preset.licenseId = null; // solta o vínculo — não reaproveita id já removido
    if (unit.licenses.length !== antes) {
        saveToStorage();
        if (typeof renderLicenses === 'function' && currentUnitId === unit.id) renderLicenses();
    }
}

// Repara licenças do depósito marcadas Em Uso sem ninguém usando (template
// apagado antes desta regra existir, migração antiga etc.) — voltam Disponível.
function repararLicencasEstoque() {
    let changed = false;
    _stockLicenses().forEach(l => {
        if (l.status !== 'em_uso') return;
        const usadaPorTemplate = (modelSettings.compPresets || []).some(p => p.licenseStockId === l.id);
        const migradaDeUnidade = inventoryData.some(u => (u.licenses || []).some(x => x.stockId === l.id));
        if (!usadaPorTemplate && !migradaDeUnidade) {
            l.status = 'disponivel';
            l.usedBy = null;
            changed = true;
        }
    });
    if (changed) saveSettings();
    return changed;
}

// Cria/atualiza em unit.licenses a licença que vive no Template — chamado ao
// vincular o hardware a um Guichê. Idempotente via preset.licenseId.
function _criarLicencaDoTemplate(preset, unit, comp) {
    if (!preset || !unit) return;
    // Ter licenseStockId JÁ significa licença Original atrelada. Se lic_status
    // ou preset.license sumiram (repair/migração), reconstrói do depósito e
    // restaura o lic_status — era a causa da licença não subir na 1ª vez.
    if (preset.licenseStockId && (preset.lic_status !== 'original' || !preset.license)) {
        const st = _stockLicenses().find(l => l.id === preset.licenseStockId);
        if (st) {
            preset.license = { key: st.key, type: st.type, seats: st.seats, expiry: st.expiry, notes: st.notes };
            preset.lic_status = 'original';
        }
    }
    if (preset.lic_status !== 'original' || !preset.license) return;
    if (!unit.licenses) unit.licenses = [];
    // Anti-duplicata: tira qualquer licença desta unidade amarrada ao MESMO
    // item do depósito que não seja a rastreada por preset.licenseId.
    if (preset.licenseStockId) {
        unit.licenses = unit.licenses.filter(l => !(l.stockId === preset.licenseStockId && l.id !== preset.licenseId));
    }
    let lic = preset.licenseId ? unit.licenses.find(l => l.id === preset.licenseId) : null;
    // Achou pelo stockId? Reaproveita em vez de criar outra
    if (!lic && preset.licenseStockId) lic = unit.licenses.find(l => l.stockId === preset.licenseStockId);
    if (!lic) {
        lic = { id: _novoId() };
        unit.licenses.push(lic);
    }
    preset.licenseId = lic.id;
    const licStock = preset.licenseStockId ? _stockLicenses().find(x => x.id === preset.licenseStockId) : null;
    lic.software = (licStock && licStock.software) || preset.os || '';
    lic.type = preset.license.type || 'oem';
    lic.key = preset.license.key || '';
    lic.seats = preset.license.seats || 1;
    lic.expiry = preset.license.expiry || '';
    lic.computer = comp ? comp.name : '';
    lic.notes = preset.license.notes || '';
    // Amarra ao item do depósito: a migração de licenças NÃO recria esta
    // (era isso que gerava licenças "Em uso" fantasmas no estoque)
    lic.stockId = preset.licenseStockId || '';
    saveToStorage();
    saveSettings(); // persiste preset.licenseId
    if (typeof renderLicenses === 'function' && currentUnitId === unit.id) renderLicenses();
}

function _vincularHardwareDoGuiche(u, d) {
    const hwIdxRaw = document.getElementById('hw-preset-idx')?.value;
    const hwIdx = (hwIdxRaw !== '' && hwIdxRaw != null) ? parseInt(hwIdxRaw, 10) : -1;
    const previousHwIdx = (typeof _presetIndexForComp === 'function') ? _presetIndexForComp(u.id, d.id) : -1;
    if (hwIdx === previousHwIdx) return;
    if (!modelSettings.compPresets) return;
    if (previousHwIdx > -1 && modelSettings.compPresets[previousHwIdx]) {
        const old = modelSettings.compPresets[previousHwIdx];
        old.unitId = ''; old.compId = ''; old.unitName = ''; old.compName = '';
        _removerLicencaDaUnidade(old, u); // licença acompanha o Modelo
        // O Template saiu, mas o guichê ficava com o hardware/acessos que
        // vieram do formulário (saveComputer grava os campos do form antes de
        // chegar aqui). Resultado: guichê "Sem modelo" mostrando Modelo/CPU/
        // RAM preenchidos e botão Adicionar Modelo ao mesmo tempo — exatamente
        // o card bugado. Se NENHUM Template novo vai entrar no lugar, o guichê
        // precisa ficar vazio de verdade.
        if (hwIdx === -1) {
            const compReal = (u.computers || []).find(c => c.id === d.id) || d;
            _limparGuicheCompleto(u, compReal);
        }
    }
    if (hwIdx > -1 && modelSettings.compPresets[hwIdx]) {
        const novo = modelSettings.compPresets[hwIdx];
        // Template Inativo (falta peça principal) ou com defeito NÃO vincula
        const faltas = (typeof _faltasDoTemplate === 'function') ? _faltasDoTemplate(novo) : [];
        if (faltas.length) {
            alert(`Não é possível vincular o Modelo ${novo.serial || novo.name} — ele está Inativo:\n\n${faltas.join('\n')}\n\nComplete ou conserte o Template antes de vincular a um guichê.`);
            saveSettings(); saveToStorage(); renderComputers(); renderUnits();
            return;
        }
        // Transferência: se este hardware estava em outro guichê, solta de lá
        // e o guichê antigo fica ZERADO (periféricos, acessos e autorizações)
        if (novo.unitId && novo.compId && (novo.unitId !== u.id || novo.compId !== d.id)) {
            const oldUnit = inventoryData.find(x => x.id === novo.unitId);
            const oldComp = oldUnit && (oldUnit.computers || []).find(c => c.id === novo.compId);
            if (oldComp) _limparGuicheCompleto(oldUnit, oldComp);
            _removerLicencaDaUnidade(novo, oldUnit); // sai da unidade antiga junto
        }
        // 1 Modelo por guichê: solta qualquer OUTRO preset neste comp (casa por
        // compId sozinho — pega até duplicata com unitId errado)
        (modelSettings.compPresets || []).forEach(x => {
            if (x !== novo && x.compId === d.id) {
                _removerLicencaDaUnidade(x, u);
                x.unitId = ''; x.compId = ''; x.unitName = ''; x.compName = '';
            }
        });
        novo.unitId = u.id; novo.compId = d.id; novo.unitName = u.name; novo.compName = d.name;
        // Licença do Template acompanha o hardware pro registro da unidade
        const comp = (u.computers || []).find(c => c.id === d.id);
        if (comp) comp.license = novo.lic_status || 'pirata';
        _criarLicencaDoTemplate(novo, u, d);
        if (typeof registrarLog === 'function') registrarLog(novo.serial || novo.name, 'pc', 'Hardware vinculado ao guichê', `${d.name} (${u.name})`, u.id);
        if (typeof _recalcularStatusTemplate === 'function') _recalcularStatusTemplate(novo);
    }
    saveSettings();
    saveToStorage(); // persiste também as mutações no inventário (guichê antigo zerado, licença etc.)
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// ── Periféricos ──────────────────────────────────────────────────────────
let _perifPickerTipo = null;
function abrirSeletorPeriferico(type) {
    _perifPickerTipo = type;
    const arrKey = PERIF_ARRAY_KEY[type];
    const currentId = document.getElementById(`picked-${type}-id`).value;
    document.getElementById('periph-picker-title').innerHTML = `<i class="ph ${escHTML(TIPO_ICON[type])}"></i> Selecionar ${escHTML(TIPO_LABEL[type])} do Estoque`;
    const disponiveis = [];
    inventoryData.forEach(unit => (unit[arrKey] || []).forEach(reg => {
        if ((!reg.sourceCompId && reg.status === 'disponivel') || reg.id === currentId) disponiveis.push({ reg, unit });
    }));
    (_stockStore()[arrKey] || []).forEach(reg => {
        if (reg.status === 'disponivel' || reg.id === currentId) disponiveis.push({ reg, unit: null });
    });

    // Equipamentos EM REDE nesta unidade: 1 item físico via rede (mesmo IP)
    // atende vários guichês — contabiliza 1 só. Aqui dá pra CONECTAR este
    // guichê num item que já está em uso via rede, sem "roubar" o dono.
    const compIdAtual = document.getElementById('comp-id')?.value;
    const unitAtual = inventoryData.find(x => x.id === currentUnitId);
    const emRede = (unitAtual?.[arrKey] || []).filter(reg =>
        reg.sourceCompId && reg.sourceCompId !== compIdAtual &&
        (reg.connType === 'network' || reg.connType === 'chromecast') && reg.ip
    );

    const list = document.getElementById('periph-picker-list');
    let html = '';
    if (disponiveis.length) {
        html += disponiveis.map(({ reg, unit }) => `
            <div class="picker-item${reg.id === currentId ? ' picker-item-selected' : ''}" onclick="_escolherPeriferico('${escJSAttr(reg.id)}')">
                <div class="picker-item-head"><i class="ph ${escHTML(TIPO_ICON[type])}"></i> <strong>${escHTML(reg.serial || '—')}</strong></div>
                <div class="picker-item-sub">${escHTML(reg.model || 'Sem modelo')} · ${escHTML(unit ? unit.name : 'Estoque')}</div>
            </div>`).join('');
    }
    if (emRede.length) {
        html += `<div class="picker-section-title"><i class="ph ph-wifi-high"></i> Em rede nesta unidade — conectar este guichê (conta como 1 equipamento)</div>`;
        html += emRede.map(reg => `
            <div class="picker-item" onclick="_escolherPerifericoRede('${escJSAttr(reg.id)}')">
                <div class="picker-item-head"><i class="ph ${escHTML(TIPO_ICON[type])}"></i> <strong>${escHTML(reg.serial || '—')}</strong></div>
                <div class="picker-item-sub">${escHTML(reg.model || 'Sem modelo')} · IP ${escHTML(reg.ip)} · em uso por ${escHTML(reg.sourceCompName || '—')}</div>
            </div>`).join('');
    }
    if (!html) {
        html = `<div class="estoque-empty">Nenhum(a) ${escHTML(TIPO_LABEL[type])} disponível em estoque. Cadastre em Estoque → Adicionar Equipamento.</div>`;
    }
    list.innerHTML = html;
    document.getElementById('periph-picker-modal').classList.remove('hidden');
}

// Conecta este guichê a um equipamento que JÁ está em rede na unidade —
// não vira "dono" (picked fica vazio): o guichê só aponta pro mesmo modelo/IP
// e a consolidação agrupa tudo no mesmo registro físico (sharedBy).
function _escolherPerifericoRede(id) {
    const type = _perifPickerTipo;
    const found = _acharRegistroGlobal(PERIF_ARRAY_KEY[type], id);
    if (!found) return;
    const reg = found.reg;
    const r = (i, v = '') => { const e = document.getElementById(i); if (e) e.value = v; };
    r(`picked-${type}-id`, ''); // não é o dono — só se conecta
    r(`per-${type}`, reg.model || '');
    r(`per-${type}-type`, reg.connType || 'network');
    r(`ip-${type}`, reg.ip || '');
    _onConnChange(type);
    _atualizarPreviewPeriferico(type);
    document.getElementById('periph-picker-modal').classList.add('hidden');
}

function _escolherPeriferico(id) {
    const type = _perifPickerTipo;
    const arrKey = PERIF_ARRAY_KEY[type];
    const found = _acharRegistroGlobal(arrKey, id);
    if (!found) return;
    const reg = found.reg;
    const r = (i, v = '') => { const e = document.getElementById(i); if (e) e.value = v; };
    r(`picked-${type}-id`, id);
    r(`per-${type}`, reg.model || '');
    r(`per-${type}-type`, reg.connType || (type === 'tv' ? 'hdmi' : 'usb'));
    r(`ip-${type}`, reg.ip || '');
    _atualizarPreviewPeriferico(type);
    if (type === 'webcam' && typeof checkAutoUnimed === 'function') checkAutoUnimed();
    document.getElementById('periph-picker-modal').classList.add('hidden');
}

function _limparPerifericoSelecionado() {
    const type = _perifPickerTipo;
    if (!type) return;
    const r = (i) => { const e = document.getElementById(i); if (e) e.value = ''; };
    r(`picked-${type}-id`); r(`per-${type}`); r(`ip-${type}`);
    const typeSel = document.getElementById(`per-${type}-type`);
    if (typeSel) typeSel.value = type === 'tv' ? 'hdmi' : 'usb';
    _atualizarPreviewPeriferico(type);
    // Tirar a webcam do guichê desmarca a Unimed (regra da webcam)
    if (type === 'webcam' && typeof checkAutoUnimed === 'function') checkAutoUnimed();
    document.getElementById('periph-picker-modal').classList.add('hidden');
}

// Mostra/esconde IP e o guichê-host conforme a conexão escolhida no Guichê.
// "Compartilhada" não usa item próprio do estoque — desfaz qualquer seleção.
function _onConnChange(type) {
    const conn = document.getElementById(`per-${type}-type`)?.value;
    const mostraIp = conn === 'network' || conn === 'chromecast';
    const mostraHost = conn === 'shared';
    document.getElementById(`ip-${type}`)?.classList.toggle('hidden', !mostraIp);
    const hostSel = document.getElementById(`host-${type}`);
    if (hostSel) hostSel.classList.toggle('hidden', !mostraHost);
    if (mostraHost) {
        const picked = document.getElementById(`picked-${type}-id`);
        if (picked && picked.value) {
            picked.value = '';
            document.getElementById(`per-${type}`).value = '';
        }
        populateHostOptions(document.getElementById('comp-id')?.value || null);
        // Sem origem escolhida ainda: abre o popup mostrando os equipamentos
        // conectados (USB) nesta unidade pra escolher de quem compartilhar
        if (!document.getElementById(`host-${type}`)?.value) abrirSeletorCompartilhado(type);
        _onHostCompartilhadoChange(type);
        return;
    }
    // Saiu de "shared": limpa o host e o modelo mapeado dele
    if (hostSel && hostSel.value) {
        hostSel.value = '';
        if (!document.getElementById(`picked-${type}-id`)?.value) document.getElementById(`per-${type}`).value = '';
    }
    // Escolheu "Rede" (e não é o dono de um item próprio): abre o seletor
    // mostrando o estoque e os equipamentos em rede desta unidade — inclusive
    // quando estava em USB e voltou pra Rede.
    if (mostraIp && !document.getElementById(`picked-${type}-id`)?.value) {
        abrirSeletorPeriferico(type);
    }
    _atualizarPreviewPeriferico(type);
}

function _atualizarPreviewPeriferico(type) {
    const box = document.getElementById(`periph-preview-${type}`);
    if (!box) return;
    _compMarcarAbas();   // a bolinha da aba acompanha o que foi escolhido/limpo
    const model = document.getElementById(`per-${type}`).value;
    const conn = document.getElementById(`per-${type}-type`)?.value;
    document.getElementById(`periph-conn-${type}`)?.classList.remove('hidden');
    /* A regra da webcam → Unimed NÃO roda aqui de propósito. Esta função é
       chamada também no fim de openComputerModal, e ali ela sobrescrevia a
       autorização que acabou de ser carregada do guichê: um guichê que
       atende Unimed sem webcam era desmarcado só por abrir a tela, e o
       próximo save perdia a autorização. Agora a regra roda nos dois
       lugares em que o TI realmente mexe na webcam — escolher do estoque
       (_escolherPerifericoDoEstoque) e limpar (_limparPerifericoSelecionado). */

    if (conn === 'shared') {
        const host = document.getElementById(`host-${type}`)?.value || '';
        box.innerHTML = host && model
            ? `<div class="hw-preview-row"><span>Compartilhada de ${escHTML(host)}</span><b>${escHTML(model)}</b></div>`
            : '<span class="hw-preview-empty">Escolha o guichê de origem (USB)</span>';
        return;
    }
    if (!model) {
        box.innerHTML = '<span class="hw-preview-empty">Nenhuma</span>';
        return;
    }
    const pickedId = document.getElementById(`picked-${type}-id`)?.value;
    let serial = '';
    if (pickedId) {
        const found = _acharRegistroGlobal(PERIF_ARRAY_KEY[type], pickedId);
        serial = found?.reg?.serial || '';
    }
    // Sem "dono" mas com modelo e conexão de rede = guichê conectado num
    // equipamento de rede da unidade (conta como 1 só)
    const ip = document.getElementById(`ip-${type}`)?.value;
    const rotulo = serial || ((conn === 'network' || conn === 'chromecast') && ip ? `Em rede · ${ip}` : TIPO_LABEL[type]);
    box.innerHTML = `<div class="hw-preview-row"><span>${escHTML(rotulo)}</span><b>${escHTML(model)}</b></div>`;
}

function _vincularPerifericosDoGuiche(u, d) {
    let changed = false;
    PERIF_TYPES.forEach(type => {
        const arrKey = PERIF_ARRAY_KEY[type];
        const pickedId = document.getElementById(`picked-${type}-id`)?.value || '';
        const previous = _acharPerifericoVinculado(arrKey, d.id);
        if ((previous ? previous.id : '') === pickedId) {
            // Mesmo periférico: atualiza a conexão definida no Guichê e
            // PROPAGA pros outros guichês conectados nele.
            if (previous) {
                const fModel = PERIF_FIELD[type], fType = fModel + '_type', fIp = 'ip_' + type, fHost = 'host_' + type;
                const ct = document.getElementById(`per-${type}-type`)?.value || '';
                const ip = document.getElementById(`ip-${type}`)?.value || '';
                if (previous.connType !== ct || previous.ip !== ip) {
                    const dependentes = [...(previous.sharedBy || [])];
                    if (ct === 'network' || ct === 'chromecast') {
                        // IP mudou: todos os guichês conectados nesta rede acompanham
                        dependentes.forEach(cid => {
                            const c2 = (u.computers || []).find(x => x.id === cid);
                            if (c2 && c2[fModel]) { c2[fIp] = ip; c2[fType] = ct; c2[fModel] = previous.model; }
                        });
                        if (dependentes.length && typeof registrarLog === 'function') registrarLog(previous.serial, type, 'IP de rede atualizado em todos os guichês conectados', `Novo IP ${ip} (${dependentes.length + 1} guichês)`);
                    } else {
                        // Dono saiu da rede/compartilhamento: quem dependia dele
                        // perde o equipamento (campos limpos no guichê)
                        dependentes.forEach(cid => {
                            const c2 = (u.computers || []).find(x => x.id === cid);
                            if (c2) { c2[fModel] = ''; c2[fType] = 'usb'; c2[fIp] = ''; c2[fHost] = ''; }
                        });
                        (u.computers || []).forEach(c2 => {
                            if (c2.id !== d.id && c2[fType] === 'shared' && c2[fHost] === d.name) {
                                c2[fModel] = ''; c2[fType] = 'usb'; c2[fIp] = ''; c2[fHost] = '';
                            }
                        });
                        previous.sharedBy = [];
                        if (dependentes.length && typeof registrarLog === 'function') registrarLog(previous.serial, type, 'Guichês dependentes desconectados', `Dono ${d.name} mudou a conexão pra ${ct} — ${dependentes.length} guichê(s) perderam o equipamento`);
                    }
                    previous.connType = ct; previous.ip = ip;
                    changed = true;
                }
            }
            return;
        }
        if (previous) {
            // Desvinculado: volta pra Disponível e retorna pro depósito do estoque
            previous.manual = true; previous.sourceCompId = null; previous.sourceCompName = '';
            previous.status = 'disponivel'; previous.connType = ''; previous.ip = ''; previous.unitName = '';
            const prevLoc = _acharRegistroGlobal(arrKey, previous.id);
            if (prevLoc && prevLoc.unit) {
                prevLoc.arr.splice(prevLoc.idx, 1);
                _stockStore()[arrKey].push(previous);
            }
            if (typeof registrarLog === 'function') registrarLog(previous.serial, type, `${TIPO_LABEL[type]} desvinculado(a)`, `Saiu de ${d.name} (${u.name}) — voltou pro estoque`, u.id);
            changed = true;
        }
        if (pickedId) {
            const found = _acharRegistroGlobal(arrKey, pickedId);
            if (found) {
                // Vindo do depósito (ou de outra unidade): move pra unidade do Guichê
                if (!found.unit || found.unit.id !== u.id) {
                    found.arr.splice(found.idx, 1);
                    if (!u[arrKey]) u[arrKey] = [];
                    u[arrKey].push(found.reg);
                }
                found.reg.sourceCompId = d.id;
                found.reg.sourceCompName = d.name;
                found.reg.unitName = u.name;
                found.reg.status = 'em_uso';
                // Conexão/IP definidos dentro da unidade (form do Guichê)
                found.reg.connType = document.getElementById(`per-${type}-type`)?.value || 'usb';
                found.reg.ip = document.getElementById(`ip-${type}`)?.value || '';
                delete found.reg.manual;
                if (typeof registrarLog === 'function') registrarLog(found.reg.serial, type, `${TIPO_LABEL[type]} vinculado(a)`, `${d.name} (${u.name}) · ${found.reg.connType}${found.reg.ip ? ' · ' + found.reg.ip : ''}`, u.id);
                changed = true;
            }
        }
    });
    if (changed) {
        saveToStorage();
        saveSettings();
        if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
}

// "Adicionar Modelo" no card de guichê vazio (Estoque → Unidades): abre os
// Modelos DISPONÍVEIS do estoque pra anexar direto — mesmo efeito do
// "Selecionar do Estoque" de dentro do form do Guichê.
let _modeloParaGuiche = null;
function abrirSeletorModeloParaGuiche(unitId, compId) {
    _modeloParaGuiche = { unitId, compId };
    const disponiveis = (modelSettings.compPresets || [])
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => !p.unitId && !p.compId);
    document.getElementById('periph-picker-title').innerHTML = `<i class="ph ph-desktop-tower"></i> Adicionar Modelo — disponíveis no estoque`;
    const list = document.getElementById('periph-picker-list');
    if (!disponiveis.length) {
        list.innerHTML = '<div class="estoque-empty">Nenhum Modelo disponível em estoque. Monte um em Estoque → Templates → Adicionar Novo Template.</div>';
    } else {
        list.innerHTML = disponiveis.map(({ p, idx }) => {
            const specs = [p.hw_model, p.hw_cpu, p.hw_ram].filter(Boolean).join(' · ') || 'Sem dados de hardware';
            return `<div class="picker-item" onclick="_anexarModeloAoGuiche(${escHTML(idx)})">
                <div class="picker-item-head"><i class="ph ph-cube"></i> <strong>${escHTML(p.serial || p.name)}</strong></div>
                <div class="picker-item-sub">${escHTML(specs)}</div>
            </div>`;
        }).join('');
    }
    document.getElementById('periph-picker-modal').classList.remove('hidden');
}

function _anexarModeloAoGuiche(idx) {
    if (!_modeloParaGuiche) return;
    const p = modelSettings.compPresets[idx];
    const unit = inventoryData.find(u => u.id === _modeloParaGuiche.unitId);
    const comp = unit && (unit.computers || []).find(c => c.id === _modeloParaGuiche.compId);
    if (!p || !comp) return;
    // Template Inativo (falta peça principal) ou com defeito NÃO pode vincular
    const faltas = (typeof _faltasDoTemplate === 'function') ? _faltasDoTemplate(p) : [];
    if (faltas.length) {
        return alert(`Não é possível vincular o Modelo ${p.serial || p.name} — ele está Inativo:\n\n${faltas.join('\n')}\n\nComplete ou conserte o Template antes de vincular a um guichê.`);
    }
    _soltarPresetsDoComp(unit, comp.id); // 1 Modelo por guichê — evita link duplo
    p.unitId = unit.id; p.compId = comp.id; p.unitName = unit.name; p.compName = comp.name;
    comp.license = p.lic_status || 'pirata';
    if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(p);
    _criarLicencaDoTemplate(p, unit, comp);
    if (typeof registrarLog === 'function') registrarLog(p.serial || p.name, 'pc', 'Hardware vinculado ao guichê', `${comp.name} (${unit.name}) — pelo card do Estoque`, unit.id);
    if (typeof _recalcularStatusTemplate === 'function') _recalcularStatusTemplate(p);
    saveSettings(); saveToStorage();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    document.getElementById('periph-picker-modal').classList.add('hidden');
    renderComputers(); renderUnits();
    if (typeof renderLicenses === 'function') renderLicenses(); // mostra a licença já na 1ª vez
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    _modeloParaGuiche = null;
}

// Janela curta pós-desvincular/transferência — ver comentário em
// recuperarTemplatesDosGuiches(). 8s cobre folgado o vai-e-volta dos 2 nós
// (itSettings/itInventory) numa conexão normal.
const _guichesLimposEm = {}; // compId -> timestamp
function _marcarGuicheRecemLimpo(compId) { if (compId) _guichesLimposEm[compId] = Date.now(); }
function _guicheRecemLimpo(compId) { return !!_guichesLimposEm[compId] && (Date.now() - _guichesLimposEm[compId] < 8000); }

// Zera TUDO que estava atribuído a um guichê que perdeu o equipamento
// (mesma limpeza do Desvincular): periféricos voltam pro depósito como
// Disponíveis, e campos de hardware/acessos/autorizações são limpos.
function _limparGuicheCompleto(unit, comp) {
    if (!unit || !comp) return;
    _marcarGuicheRecemLimpo(comp.id);
    PERIF_TYPES.forEach(type => {
        const arrKey = PERIF_ARRAY_KEY[type];
        const reg = _acharPerifericoVinculado(arrKey, comp.id);
        if (!reg) return;
        reg.manual = true; reg.sourceCompId = null; reg.sourceCompName = '';
        reg.status = 'disponivel'; reg.connType = ''; reg.ip = ''; reg.unitName = '';
        const loc = _acharRegistroGlobal(arrKey, reg.id);
        if (loc && loc.unit) { loc.arr.splice(loc.idx, 1); _stockStore()[arrKey].push(reg); }
        if (typeof registrarLog === 'function') registrarLog(reg.serial, type, `${TIPO_LABEL[type]} desvinculado(a)`, `Guichê ${comp.name} (${unit.name}) foi esvaziado`, unit.id);
    });
    ['hw_model', 'hw_cpu', 'hw_mobo', 'hw_ram', 'hw_disk', 'hw_gpu', 'hw_monitor', 'hw_nic', 'hw_pci', 'os', 'os_arch',
     'access_pc_pass', 'access_any_id', 'access_any_pass', 'access_rdp_user', 'access_rdp_pass',
     'per_printer', 'per_label', 'per_thermal', 'per_webcam', 'per_bio', 'per_card', 'per_tv',
     'ip_printer', 'ip_label', 'ip_thermal', 'ip_webcam', 'ip_bio', 'ip_card', 'ip_tv',
     'host_printer', 'host_label', 'host_thermal', 'host_webcam', 'host_bio', 'host_card', 'host_tv', 'license'].forEach(f => comp[f] = '');
    comp.plans = [];          // autorizações zeradas também
    comp.status = 'ativo';    // status era do equipamento — guichê vazio volta ao padrão
    comp.type = 'desktop';    // tipo vinha do Modelo da Máquina — reset
}

// Lixeira do popup do Guichê: apaga o guichê DEFINITIVAMENTE, junto com os
// dados/equipamentos que estão dentro (Hardware montado e periféricos
// vinculados saem do estoque). Pra preservar os equipamentos, o caminho é
// Desvincular antes de apagar.
function deleteGuicheDoModal() {
    const id = document.getElementById('comp-id')?.value;
    if (!id) return alert('Este guichê ainda não foi salvo.');
    const u = inventoryData.find(x => x.id === currentUnitId);
    const comp = u && (u.computers || []).find(c => c.id === id);
    if (!comp) return;

    if (!confirm(`Apagar o guichê "${comp.name}" DEFINITIVAMENTE?\n\n⚠ ATENÇÃO: apagar por aqui APAGA o guichê COM os dados dentro — o Hardware montado e os periféricos vinculados são removidos do estoque junto (as peças e a licença voltam pra Disponível na Lista).\n\nSe quiser salvar os equipamentos no estoque, clique em Cancelar e use o botão Desvincular (↩) antes de apagar.`)) return;

    // Hardware montado: apaga o Template (peças e licença voltam Disponíveis)
    const presetIdx = (typeof _presetIndexForComp === 'function') ? _presetIndexForComp(u.id, id) : -1;
    if (presetIdx > -1 && modelSettings.compPresets) {
        const p = modelSettings.compPresets[presetIdx];
        if (typeof _sincronizarStatusPecas === 'function' && p.partIds) _sincronizarStatusPecas(null, p.partIds);
        if (typeof _sincronizarStatusLicenca === 'function' && p.licenseStockId) _sincronizarStatusLicenca(null, p.licenseStockId);
        _removerLicencaDaUnidade(p, u);
        if (typeof registrarLog === 'function') registrarLog(p.serial || p.name, 'pc', 'Modelo apagado junto com o guichê', `${comp.name} (${u.name})`);
        modelSettings.compPresets.splice(presetIdx, 1);
    }
    // Periféricos vinculados: removidos do estoque junto
    PERIF_TYPES.forEach(type => {
        const arrKey = PERIF_ARRAY_KEY[type];
        const reg = _acharPerifericoVinculado(arrKey, id);
        if (!reg) return;
        const loc = _acharRegistroGlobal(arrKey, reg.id);
        if (loc) loc.arr.splice(loc.idx, 1);
        if (typeof registrarLog === 'function') registrarLog(reg.serial, type, `${TIPO_LABEL[type]} apagado(a) junto com o guichê`, `${comp.name} (${u.name})`);
    });

    if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Guichê APAGADO (com os dados dentro)', `${comp.name} (${u.name})`, u.id);
    u.computers = u.computers.filter(c => c.id !== id);

    if (typeof reindexarCodigos === 'function') reindexarCodigos();
    saveToStorage(); saveSettings(); closeModals();
    renderComputers(); renderUnits();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// Desvincula TODO o equipamento alocado num guichê (Hardware, Acessos,
// Software e periféricos voltam pro estoque como Disponíveis) — o guichê
// permanece cadastrado, vazio, pronto pra receber outro equipamento.
// Solta TODOS os Modelos vinculados a um guichê (não só o 1º) e remove as
// licenças deles da unidade. Se por algum bug 2 Templates ficaram no mesmo
// compId, um desvincular limpa os dois — antes precisava clicar 2x.
function _soltarPresetsDoComp(unit, compId) {
    if (!unit || !modelSettings.compPresets) return 0;
    let n = 0;
    // Casa por compId SOZINHO (id de guichê é único) — pega até duplicata com
    // unitId errado, que antes escapava e voltava como "dado sem licença".
    modelSettings.compPresets.forEach(p => {
        if (p.compId === compId) {
            _removerLicencaDaUnidade(p, unit); // tira a licença junto
            p.unitId = ''; p.compId = ''; p.unitName = ''; p.compName = '';
            n++;
            if (typeof registrarLog === 'function') registrarLog(p.serial || p.name, 'pc', 'Hardware desvinculado do guichê', `voltou pro estoque`);
        }
    });
    return n;
}

function desvincularGuiche(id) {
    const u = inventoryData.find(x => x.id === currentUnitId);
    if (!u) return;
    const comp = (u.computers || []).find(c => c.id === id);
    if (!comp) return;
    if (!confirm(`Desvincular os equipamentos do guichê "${comp.name}"?\n\nHardware e periféricos voltam pro estoque como Disponíveis — o guichê continua cadastrado.`)) return;

    _soltarPresetsDoComp(u, id); // solta o(s) Modelo(s) e a(s) licença(s) de uma vez
    // Limpeza COMPLETA do guichê: periféricos voltam pro depósito e todos os
    // dados do equipamento saem — hardware, acessos, SISTEMA (SO/arquitetura/
    // Licença SO) e autorizações. O guichê fica zerado, só com o nome.
    _limparGuicheCompleto(u, comp);

    saveToStorage(); saveSettings(); renderComputers(); renderUnits();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

function deleteComputer(id) {
    const u = inventoryData.find(x => x.id === currentUnitId);
    if (!u) return;
    const presetIdx = (typeof _presetIndexForComp === 'function') ? _presetIndexForComp(u.id, id) : -1;
    const msg = presetIdx > -1
        ? 'Remover este Guichê?\n\nO Hardware e os periféricos dele NÃO são apagados — voltam pro Estoque como Disponíveis.'
        : 'Remover este Guichê?';
    if (!confirm(msg)) return;

    // Apagar fora da aba Estoque NUNCA apaga o equipamento — só desvincula:
    // o Modelo volta pra Disponível, e os periféricos voltam pro depósito.
    if (presetIdx > -1 && modelSettings.compPresets) {
        const p = modelSettings.compPresets[presetIdx];
        p.unitId = ''; p.compId = ''; p.unitName = ''; p.compName = '';
        _removerLicencaDaUnidade(p, u); // licença acompanha o Modelo
        saveSettings();
        if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    }
    PERIF_TYPES.forEach(type => {
        const arrKey = PERIF_ARRAY_KEY[type];
        const reg = _acharPerifericoVinculado(arrKey, id);
        if (!reg) return;
        reg.manual = true; reg.sourceCompId = null; reg.sourceCompName = '';
        reg.status = 'disponivel'; reg.connType = ''; reg.ip = ''; reg.unitName = '';
        const loc = _acharRegistroGlobal(arrKey, reg.id);
        if (loc && loc.unit) { loc.arr.splice(loc.idx, 1); _stockStore()[arrKey].push(reg); }
    });
    if (typeof registrarLog === 'function') {
        const comp = u.computers.find(c => c.id === id);
        registrarLog('', 'guiche', 'Guichê removido', `${comp ? comp.name : id} (${u.name}) — equipamentos desvinculados de volta pro estoque`, u.id);
    }

    u.computers = u.computers.filter(c => c.id !== id);
    saveToStorage(); saveSettings(); renderComputers(); renderUnits();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

function editComputer(id) { openComputerModal(id); }

// Regra de ordenação dos computadores: primeiro pelo prefixo do nome
// (GUICHE, depois COLETA, depois TRIAGEM — outros prefixos vão por último),
// e dentro de cada grupo, numericamente (01 antes de 04).
const PC_PREFIX_ORDER = ['GUICHE', 'COLETA', 'TRIAGEM'];
function _pcSortKey(name) {
    const n = (name || '').toUpperCase().trim();
    const m = n.match(/^([A-ZÀ-Ú]+)\s*-?\s*0*(\d+)/);
    const prefix = m ? m[1] : n;
    const num = m ? parseInt(m[2], 10) : 0;
    let rank = PC_PREFIX_ORDER.indexOf(prefix);
    if (rank === -1) rank = PC_PREFIX_ORDER.length;
    return { rank, num, name: n };
}
function _pcCompare(a, b) {
    const ka = _pcSortKey(a.name), kb = _pcSortKey(b.name);
    if (ka.rank !== kb.rank) return ka.rank - kb.rank;
    if (ka.num !== kb.num) return ka.num - kb.num;
    return ka.name.localeCompare(kb.name, undefined, { numeric: true, sensitivity: 'base' });
}

function renderComputers() {
    const listHw = document.getElementById('list-hardware');
    const listAcc = document.getElementById('list-access');
    const listMob = document.getElementById('list-mobiles');
    const wifiContainer = document.getElementById('wifi-display-container');
    listHw.innerHTML = ''; listAcc.innerHTML = ''; listMob.innerHTML = '';
    wifiContainer.innerHTML = '';

    const unit = inventoryData.find(u => u.id === currentUnitId);
    if (!unit) return;

    // Wi-Fi display — carousel cards
    if (unit.wifis && unit.wifis.length > 0) {
        const total = unit.wifis.length;
        let cardsHtml = unit.wifis.map((w, idx) => {
            const passHtml = w.pass
                ? `<div class="wfc-pass-wrap">
                     <span class="wfc-pass-text" data-pass="${escHTML(w.pass)}">••••••••</span>
                     <button class="wfc-eye-btn" onclick="toggleWifiPass(this)" title="Mostrar/Ocultar"><i class="ph ph-eye"></i></button>
                     <button class="wfc-eye-btn" onclick="copyValue('${escJSAttr(w.pass)}')" title="Copiar senha"><i class="ph ph-copy"></i></button>
                   </div>`
                : '<span class="wfc-none">—</span>';
            return `
            <div class="wifi-card ${idx === 0 ? 'active' : ''}" data-idx="${escHTML(idx)}">
                <div class="wfc-header">
                    <div class="wfc-isp-badge">${escHTML(w.isp || '—')}</div>
                    <div class="wfc-access-badge ${w.access === 'Público' ? 'wfc-public' : 'wfc-private'}">${escHTML(w.access || '—')}</div>
                </div>
                <div class="wfc-ssid"><i class="ph ph-wifi-high"></i> ${escHTML(w.ssid || '—')}</div>
                <div class="wfc-grid">
                    ${w.plan    ? `<div class="wfc-item"><span class="wfc-label">Plano</span><strong>${escHTML(w.plan)}</strong></div>` : ''}
                    ${w.func    ? `<div class="wfc-item"><span class="wfc-label">Função</span><strong>${escHTML(w.func)}</strong></div>` : ''}
                    ${w.equip   ? `<div class="wfc-item"><span class="wfc-label">Equipamento</span><strong>${escHTML(w.equip)}</strong></div>` : ''}
                    ${w.loc     ? `<div class="wfc-item"><span class="wfc-label">Localização</span><strong>${escHTML(w.loc)}</strong></div>` : ''}
                    <div class="wfc-item wfc-item-pass"><span class="wfc-label">Senha</span>${passHtml}</div>
                </div>
            </div>`;
        }).join('');

        const navHtml = total > 1 ? `
            <div class="wifi-carousel-nav">
                <button class="wfc-nav-btn" onclick="wifiNav(-1)" title="Anterior"><i class="ph ph-caret-left"></i></button>
                <span class="wfc-counter" id="wfc-counter">1 / ${escHTML(total)}</span>
                <button class="wfc-nav-btn" onclick="wifiNav(1)" title="Próximo"><i class="ph ph-caret-right"></i></button>
            </div>
            <div class="wifi-dots" id="wifi-dots">${unit.wifis.map((_,i) => `<span class="wfc-dot${i===0?' active':''}" onclick="wifiGoTo(${escHTML(i)})"></span>`).join('')}</div>` : '';

        wifiContainer.innerHTML = `<div class="wifi-carousel" id="wifi-carousel">${cardsHtml}</div>${navHtml}`;
        // store total for navigator
        wifiContainer.dataset.total = total;
        wifiContainer.dataset.current = 0;
    } else {
        wifiContainer.innerHTML = '<div class="wfc-empty"><i class="ph ph-wifi-slash"></i><p>Nenhuma rede configurada</p></div>';
    }

    // Computers — ordena pela regra GUICHE → COLETA → TRIAGEM (e dentro de
    // cada grupo, numericamente: 01 antes de 04), sem alterar a ordem salva.
    if (unit.computers) {
        const computersSorted = [...unit.computers].sort(_pcCompare);
        computersSorted.forEach(comp => {
            let typeIcon = comp.type === 'notebook' ? '<i class="ph ph-laptop"></i>' : (comp.type === 'aio' ? '<i class="ph ph-monitor"></i>' : '<i class="ph ph-desktop-tower"></i>');
            const unisenhas = comp.per_thermal ? '<div class="server-badge">SERVIDOR UNISENHAS</div>' : '';
// O LINK DA SUA PASTA VAI AQUI (entre as aspas):
const linkPastaDrive = "https://drive.google.com/drive/folders/1wptPXNB1zEChy3v50n4tk59Jqp1S2wrW?hl=pt-br"; 

const panelBadge = comp.per_tv ? 
    `<div class="panel-badge" onclick="window.open('${linkPastaDrive}', '_blank')" style="cursor: pointer; transition: 0.2s;" onmouseover="this.style.opacity='0.8'" onmouseout="this.style.opacity='1'" title="Abrir pasta no Google Drive">PAINEL DE SENHAS <i class="ph ph-arrow-square-out" style="font-size:0.75rem; vertical-align:middle; margin-left:3px;"></i></div>` : '';            // Selo de cada convênio que o guichê autoriza (sai do cadastro)
            let planBadges = '<div class="plan-badges">' +
                _conveniosDoGuiche(comp).map(c =>
                    `<span class="plan-badge" style="background:${_uvEsc(c.cor || '#334155')}" title="${_uvEsc(c.nome)}">${_uvEsc(c.sigla || _siglaConvenio(c.nome))}</span>`
                ).join('') + '</div>';
            const pcCell = `<div class="id-cell-content"><div class="pc-name-row">${typeIcon} <strong>${escHTML(comp.name)}</strong></div>${unisenhas}${panelBadge}${planBadges}</div>`;
            const hwItem = (l, v) => v ? `<li><div class="info-content"><strong>${escHTML(l)}:</strong> <span>${escHTML(v)}</span></div></li>` : '';
            let hwHTML = `<ul class="detail-list">${hwItem('Modelo', comp.hw_model)}${hwItem('CPU', comp.hw_cpu)}${hwItem('Placa Mãe', comp.hw_mobo)}${hwItem('RAM', comp.hw_ram)}${hwItem('Disco', comp.hw_disk)}${hwItem('GPU', comp.hw_gpu)}${hwItem('Monitor', comp.hw_monitor)}</ul>`;
            const peripItem = (l, n, t, i, h) => {
                if (!n) return '';
                let bC = '', bT = '', ex = '';
                if (t === 'usb') { bC = 'bg-usb'; bT = 'USB'; }
                else if (t === 'network') { bC = 'bg-net'; bT = 'REDE'; if (i) ex = `<span class="ip-display">${escHTML(i)}</span>`; }
                else if (t === 'shared') { bC = 'bg-shared'; bT = 'COMPART.'; if (h) ex = `<span class="host-display">De: ${escHTML(h)}</span>`; }
                else if (t === 'hdmi') { bC = 'bg-hdmi'; bT = 'HDMI'; }
                else if (t === 'vga') { bC = 'bg-vga'; bT = 'VGA'; }
                else if (t === 'chromecast') { bC = 'bg-chromecast'; bT = 'CHROMECAST'; if (i) ex = `<span class="ip-display">${escHTML(i)}</span>`; }
                return `<li><div class="info-content"><strong>${escHTML(l)}:</strong> <span>${escHTML(n)}</span></div><div class="info-status"><span class="conn-badge ${bC}">${bT}</span>${ex}</div></li>`;
            };
            let pHTML = `<ul class="detail-list">${peripItem('Impressora', comp.per_printer, comp.per_printer_type, comp.ip_printer, comp.host_printer)}${peripItem('Etiquetadora', comp.per_label, comp.per_label_type, comp.ip_label, comp.host_label)}${peripItem('Térmica', comp.per_thermal, comp.per_thermal_type, comp.ip_thermal, comp.host_thermal)}${peripItem('Webcam', comp.per_webcam, comp.per_webcam_type, comp.ip_webcam, comp.host_webcam)}${peripItem('TV', comp.per_tv, comp.per_tv_type, comp.ip_tv, comp.host_tv)}</ul>`;
            if (pHTML === '<ul class="detail-list"></ul>') pHTML = '<span style="color:#ccc; font-size:0.8rem;">--</span>';
            const licClass = comp.license === 'original' ? 'lic-original' : 'lic-pirata';
            const licText = comp.license === 'original' ? 'Original' : 'Não Genuíno';

            // Status badge
            const compStatus = comp.status || 'ativo';
            const statusBadge = `<span class="status-badge status-${escHTML(compStatus)}">${getStatusLabel(compStatus)}</span>`;

            const trHw = document.createElement('tr');
            trHw.innerHTML = `<td>${pcCell}</td><td>${hwHTML}</td><td>${pHTML}</td><td><div class="os-row">${escHTML(comp.os || 'N/A')} ${comp.os_arch ? `<span class="arch-badge">${escHTML(comp.os_arch)}</span>` : ''}</div><span class="license-badge ${licClass}">${licText}</span></td><td>${statusBadge}</td><td><div style="display:flex;gap:5px;"><button class="btn-icon" onclick="editComputer('${escJSAttr(comp.id)}')"><i class="ph ph-pencil-simple"></i></button><button class="btn-icon" onclick="desvincularGuiche('${escJSAttr(comp.id)}')" title="Desvincular equipamentos — voltam pro estoque; o guichê permanece"><i class="ph ph-arrow-u-up-left"></i></button></div></td>`;
            listHw.appendChild(trHw);

            const passField = (p) => p
                ? `<div class="password-mask">
                     <span class="pass-text" data-pass="${escHTML(p)}">••••••</span>
                     <button class="btn-mini btn-mini-eye" onclick="togglePass(this)" title="Mostrar/Ocultar"><i class="ph ph-eye"></i></button>
                     <button class="btn-mini btn-mini-copy" onclick="copyValue('${escJSAttr(p)}')" title="Copiar senha"><i class="ph ph-copy"></i></button>
                   </div>`
                : '<span class="no-value">---</span>';
            const anyPassField = (id, pass) => `
                <div class="access-field-row"><span class="access-field-label">ID:</span> <span class="access-field-val">${escHTML(id) || '<span class="no-value">--</span>'}</span></div>
                <div class="access-field-row"><span class="access-field-label">Senha:</span> ${pass
                    ? `<div class="password-mask inline">
                         <span class="pass-text" data-pass="${escHTML(pass)}">••••••</span>
                         <button class="btn-mini btn-mini-eye" onclick="togglePass(this)" title="Mostrar"><i class="ph ph-eye"></i></button>
                         <button class="btn-mini btn-mini-copy" onclick="copyValue('${escJSAttr(pass)}')" title="Copiar"><i class="ph ph-copy"></i></button>
                       </div>`
                    : '<span class="no-value">--</span>'}</div>`;
            const rdpField = (user, pass) => `
                <div class="access-field-row"><span class="access-field-label">User:</span> <span class="access-field-val">${escHTML(user) || '<span class="no-value">--</span>'}</span></div>
                <div class="access-field-row"><span class="access-field-label">Senha:</span> ${pass
                    ? `<div class="password-mask inline">
                         <span class="pass-text" data-pass="${escHTML(pass)}">••••••</span>
                         <button class="btn-mini btn-mini-eye" onclick="togglePass(this)" title="Mostrar"><i class="ph ph-eye"></i></button>
                         <button class="btn-mini btn-mini-copy" onclick="copyValue('${escJSAttr(pass)}')" title="Copiar"><i class="ph ph-copy"></i></button>
                       </div>`
                    : '<span class="no-value">--</span>'}</div>`;
            const trAcc = document.createElement('tr');
            trAcc.innerHTML = `
                <td><div class="pc-name-row">${typeIcon} <strong>${escHTML(comp.name)}</strong></div></td>
                <td>${passField(comp.access_pc_pass)}</td>
                <td>${anyPassField(comp.access_any_id, comp.access_any_pass)}</td>
                <td>${rdpField(comp.access_rdp_user, comp.access_rdp_pass)}</td>
                <td>
                    <span style="color:#94a3b8;font-size:.72rem;" title="Acessos & Senhas seguem o Template do PC — desvincule o PC no card de Hardware pra soltar tudo junto">segue o Template</span>
                </td>
            `;
            listAcc.appendChild(trAcc);
        });
    }

    // Mobiles
    if (unit.mobiles) {
        unit.mobiles.forEach(mob => {
            let waBadge = mob.wa_temp ? '<br><span class="wa-badge">WhatsApp 90 Dias</span>' : '';
            const tr = document.createElement('tr');
            tr.innerHTML = `<td><strong>${escHTML(mob.model)}</strong><div class="pass-info">${escHTML(mob.user)}</div></td><td>${escHTML(mob.number)}</td><td><ul class="detail-list" style="margin:0;"><li><strong>CPU:</strong> ${escHTML(mob.cpu)}</li><li><strong>RAM:</strong> ${escHTML(mob.ram)}</li><li><strong>ROM:</strong> ${escHTML(mob.rom)}</li></ul></td><td>${waBadge || '<span style="color:#999">--</span>'}</td><td><div style="display:flex;gap:5px;"><button class="btn-icon" onclick="openMobileModal('${escJSAttr(mob.id)}')"><i class="ph ph-pencil-simple"></i></button><button class="btn-icon" onclick="desvincularMobile('${escJSAttr(mob.id)}')" title="Desvincular — devolve pro estoque como Disponível (apagar de vez, só na aba Estoque)"><i class="ph ph-arrow-u-up-left"></i></button></div></td>`;
            listMob.appendChild(tr);
        });
    }

    renderLicenses();
}

// =============================================
// LICENSES
// =============================================

function openLicenseModal(id = null) {
    document.getElementById('license-modal').classList.remove('hidden');
    const r = (i, v = '') => { const e = document.getElementById(i); if (e) e.value = v; };

    // Populate computer select with unit's PCs
    const compSel = document.getElementById('lic-computer');
    compSel.innerHTML = '<option value="">Unidade (Geral)</option>';
    const unit = inventoryData.find(u => u.id === currentUnitId);
    if (unit && unit.computers) {
        unit.computers.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.name;
            opt.textContent = c.name;
            compSel.appendChild(opt);
        });
    }

    if (id) {
        if (!unit || !unit.licenses) return;
        const lic = unit.licenses.find(l => l.id === id);
        if (!lic) return;
        r('lic-id', lic.id);
        r('lic-software', lic.software);
        r('lic-type', lic.type || 'oem');
        r('lic-key', lic.key);
        r('lic-seats', lic.seats || 1);
        r('lic-expiry', lic.expiry);
        r('lic-computer', lic.computer);
        r('lic-notes', lic.notes);
        document.getElementById('lic-modal-title').textContent = 'Editar Licença';
    } else {
        ['lic-id', 'lic-software', 'lic-key', 'lic-expiry', 'lic-notes'].forEach(i => r(i, ''));
        r('lic-type', 'oem');
        r('lic-seats', 1);
        r('lic-computer', '');
        document.getElementById('lic-modal-title').textContent = 'Nova Licença de Software';
    }
}

function saveLicense() {
    const id = document.getElementById('lic-id').value;
    const software = document.getElementById('lic-software').value;
    if (!software) return alert('Nome do software é obrigatório');
    const d = {
        id: id || _novoId(),
        software,
        type: document.getElementById('lic-type').value,
        key: document.getElementById('lic-key').value,
        seats: parseInt(document.getElementById('lic-seats').value) || 1,
        expiry: document.getElementById('lic-expiry').value,
        computer: document.getElementById('lic-computer').value,
        notes: document.getElementById('lic-notes').value
    };
    const unit = inventoryData.find(u => u.id === currentUnitId);
    if (!unit) { closeModals(); return alert('Unidade atual não encontrada (pode ter sido apagada por outra pessoa).'); }
    if (!unit.licenses) unit.licenses = [];
    if (id) {
        const idx = unit.licenses.findIndex(l => l.id === id);
        if (idx > -1) unit.licenses[idx] = d;
    } else {
        unit.licenses.push(d);
    }
    saveToStorage(); closeModals(); renderLicenses();
}

function deleteLicense(id) {
    if (confirm('Excluir esta licença?')) {
        const unit = inventoryData.find(u => u.id === currentUnitId);
        if (!unit) return;
        unit.licenses = (unit.licenses || []).filter(l => l.id !== id);
        saveToStorage(); renderLicenses();
    }
}

function renderLicenses() {
    const tbody = document.getElementById('list-licenses');
    if (!tbody) return;
    tbody.innerHTML = '';
    const unit = inventoryData.find(u => u.id === currentUnitId);
    if (!unit || !unit.licenses || unit.licenses.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty-state"><i class="ph ph-certificate"></i><br>Nenhuma licença cadastrada</td></tr>';
        return;
    }
    const licTypeLabels = { retail: 'Retail', oem: 'OEM', volume: 'Volume', subscription: 'Assinatura', free: 'Gratuito', trial: 'Trial' };
    const licTypeClasses = { oem: 'lic-type-oem', volume: 'lic-type-volume', subscription: 'lic-type-sub', free: 'lic-type-free', trial: 'lic-type-trial' };

    unit.licenses.forEach(lic => {
        const tr = document.createElement('tr');
        const typeLabel = licTypeLabels[lic.type] || lic.type;
        const typeClass = licTypeClasses[lic.type] || '';
        const expiryStatus = getLicExpiryStatus(lic.expiry);
        let expiryDisplay;
        if (!lic.expiry) {
            expiryDisplay = '<span style="color:#aaa; font-style:italic;">Sem validade</span>';
        } else if (expiryStatus === 'lic-expired') {
            expiryDisplay = `<span class="${expiryStatus}" title="Licença expirada">⚠ ${escHTML(formatDate(lic.expiry))}</span>`;
        } else if (expiryStatus === 'lic-expiring') {
            expiryDisplay = `<span class="${expiryStatus}" title="Vencendo em breve">⚠ ${escHTML(formatDate(lic.expiry))}</span>`;
        } else {
            expiryDisplay = `<span class="${expiryStatus}">${escHTML(formatDate(lic.expiry))}</span>`;
        }
        const keyDisplay = lic.key
            ? `<div class="key-mask">
                 <span class="key-text" data-key="${escHTML(lic.key)}">••••-••••-••••</span>
                 <button class="btn-mini btn-mini-eye" onclick="toggleLicKey(this)" title="Mostrar/Ocultar"><i class="ph ph-eye"></i></button>
                 <button class="btn-mini btn-mini-copy" onclick="copyValue('${escJSAttr(lic.key)}')" title="Copiar chave"><i class="ph ph-copy"></i></button>
               </div>`
            : '<span class="no-value">---</span>';

        tr.innerHTML = `
            <td><strong>${escHTML(lic.software)}</strong>${lic.notes ? `<div class="pass-info">${escHTML(lic.notes)}</div>` : ''}</td>
            <td><span class="lic-type-badge ${escHTML(typeClass)}">${escHTML(typeLabel)}</span></td>
            <td>${keyDisplay}</td>
            <td style="text-align:center;"><span class="seats-badge">${escHTML(lic.seats || 1)}</span></td>
            <td>${expiryDisplay}</td>
            <td>${escHTML(lic.computer) || '<span style="color:#aaa; font-size:0.8rem; font-style:italic;">Geral</span>'}</td>
            <td><span style="color:#94a3b8;font-size:.72rem;" title="A licença segue o Template do PC — desvincular o PC do guichê remove ela daqui junto">segue o Template</span></td>
        `;
        tbody.appendChild(tr);
    });
}

function toggleLicKey(btn) {
    const span = btn.parentElement.querySelector('.key-text');
    const realKey = span.getAttribute('data-key');
    if (span.textContent.includes('•')) {
        span.textContent = realKey;
        btn.innerHTML = '<i class="ph ph-eye-slash"></i>';
    } else {
        span.textContent = '••••-••••-••••';
        btn.innerHTML = '<i class="ph ph-eye"></i>';
    }
}

// ── Generic copy helper (passwords, keys, wifi) ──
function copyValue(value) {
    navigator.clipboard.writeText(value).then(() => {
        // Remove any existing toast
        document.querySelectorAll('.copy-toast').forEach(t => t.remove());
        const toast = document.createElement('div');
        toast.className = 'copy-toast';
        toast.innerHTML = '<i class="ph ph-check-circle"></i> Copiado!';
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2000);
    }).catch(() => {
        prompt('Copie o valor abaixo:', value);
    });
}

// ── WiFi carousel navigation ──────────────────
function wifiNav(dir) {
    const container = document.getElementById('wifi-display-container');
    if (!container) return;
    const total   = parseInt(container.dataset.total) || 1;
    let   current = parseInt(container.dataset.current) || 0;
    current = (current + dir + total) % total;
    wifiGoTo(current);
}

function wifiGoTo(idx) {
    const container = document.getElementById('wifi-display-container');
    if (!container) return;
    const total = parseInt(container.dataset.total) || 1;
    container.dataset.current = idx;

    container.querySelectorAll('.wifi-card').forEach((c, i) => c.classList.toggle('active', i === idx));

    const counter = document.getElementById('wfc-counter');
    if (counter) counter.textContent = `${idx + 1} / ${total}`;

    const dots = document.querySelectorAll('#wifi-dots .wfc-dot');
    dots.forEach((d, i) => d.classList.toggle('active', i === idx));
}

// ── Show/hide WiFi password ───────────────────
function toggleWifiPass(btn) {
    const span = btn.parentElement.querySelector('.wfc-pass-text');
    const real = span.getAttribute('data-pass');
    if (span.textContent.includes('•')) {
        span.textContent = real;
        btn.innerHTML = '<i class="ph ph-eye-slash"></i>';
    } else {
        span.textContent = '••••••••';
        btn.innerHTML = '<i class="ph ph-eye"></i>';
    }
}

function copyLicKey(key) {
    navigator.clipboard.writeText(key).then(() => {
        const toast = document.createElement('div');
        toast.className = 'copy-toast';
        toast.innerHTML = '<i class="ph ph-check"></i> Chave copiada!';
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2500);
    }).catch(() => { alert('Chave: ' + key); });
}

// Backfill dos 5 tipos de periférico (Impressora/Etiquetadora/Térmica/
// Webcam/TV): sobe o Modelo já cadastrado em cada guichê (unit[arrKey]) e no
// depósito (_stockStore()) pra lista de Modelos pré-definidos das
// Configurações, um por tipo.
function migrarModelosPerifericos() {
    if (!modelSettings || !Object.keys(modelSettings).length) return false;
    let changed = false;
    let mudouEstoque = false;
    PERIF_TYPES.forEach(type => {
        const arrKey = PERIF_ARRAY_KEY[type];
        if (!modelSettings[type]) modelSettings[type] = [];
        // Carimbo modeloMigrado: cada item sobe o modelo dele UMA vez só — sem
        // isso, apagar o modelo nas Configurações ressuscitava a cada load
        // enquanto existisse equipamento daquele modelo (mesmo bug do AC).
        const adiciona = (r) => {
            if (r.modeloMigrado) return;
            const nome = (r.model || '').trim();
            if (nome && !modelSettings[type].includes(nome)) { modelSettings[type].push(nome); changed = true; }
            r.modeloMigrado = true;
            mudouEstoque = true;
        };
        inventoryData.forEach(u => (u[arrKey] || []).forEach(adiciona));
        (_stockStore()[arrKey] || []).forEach(adiciona);
    });
    if (changed) saveSettings();
    if (mudouEstoque) saveToStorage();
    return changed || mudouEstoque;
}

// Backfill do Celular: modelSettings.mobile é lista de {name,rom,ram,cpu} —
// não string simples como os outros tipos — mas a ideia é a mesma.
function migrarModelosMobile() {
    if (!modelSettings || !Object.keys(modelSettings).length) return false;
    if (!modelSettings.mobile) modelSettings.mobile = [];
    let changed = false;
    let mudouEstoque = false;
    const adiciona = (r) => {
        if (r.modeloMigrado) return;
        const nome = (r.model || '').trim();
        if (nome && !modelSettings.mobile.some(t => t.name === nome)) {
            modelSettings.mobile.push({ name: nome, rom: r.rom || '', ram: r.ram || '', cpu: r.cpu || '' });
            changed = true;
        }
        r.modeloMigrado = true;
        mudouEstoque = true;
    };
    inventoryData.forEach(u => (u.mobiles || []).forEach(adiciona));
    (_stockStore().mobiles || []).forEach(adiciona);
    if (changed) saveSettings();
    if (mudouEstoque) saveToStorage();
    return changed || mudouEstoque;
}

// =============================================
// REPORTS
// =============================================

function openReport(type) {
    document.getElementById('report-modal').classList.remove('hidden');
    const tbody = document.getElementById('report-body');
    const totalEl = document.getElementById('report-total');
    const titleEl = document.getElementById('report-title');
    const theadRow = document.getElementById('report-thead-row');
    tbody.innerHTML = '';

    if (type === 'unisenhas' || type === 'webcam' || type === 'tv' || type === 'mobile') {
        let titleText = "", col2Title = "";
        if (type === 'unisenhas') { titleText = "Localização Servidores UNISENHAS"; col2Title = "Modelo Térmica"; }
        else if (type === 'webcam') { titleText = "Localização das Webcams"; col2Title = "Modelo Webcam"; }
        else if (type === 'tv') { titleText = "Localização das TVs (Painéis)"; col2Title = "Modelo TV"; }
        else if (type === 'mobile') { titleText = "Localização dos Celulares"; col2Title = "Modelo / Info"; }
        titleEl.textContent = titleText;
        theadRow.innerHTML = `<th>Unidade / Detalhe</th><th style="text-align:right;">${col2Title}</th>`;
        let detailedList = [];

        inventoryData.forEach(unit => {
            if (type !== 'mobile' && unit.computers) {
                unit.computers.forEach(c => {
                    let shouldAdd = false, model = '', connType = '', ip = '';
                    if (type === 'webcam') { if (c.per_webcam && c.per_webcam_type !== 'shared') { shouldAdd = true; model = c.per_webcam; connType = c.per_webcam_type; ip = c.ip_webcam; } }
                    else if (type === 'tv') { if (c.per_tv && c.per_tv_type !== 'shared') { shouldAdd = true; model = c.per_tv; connType = c.per_tv_type; ip = c.ip_tv; } }
                    else if (type === 'unisenhas') { if (c.per_thermal && c.per_thermal_type !== 'shared') { shouldAdd = true; model = c.per_thermal; connType = c.per_thermal_type; ip = c.ip_thermal; } }
                    if (shouldAdd) { detailedList.push({ unitName: unit.name, compName: c.name, model, type: connType, ip }); }
                });
            }
            if (type === 'mobile' && unit.mobiles) {
                unit.mobiles.forEach(m => {
                    detailedList.push({ unitName: unit.name, compName: m.user || 'Sem Usuário', model: m.model, type: 'mobile', ip: m.number });
                });
            }
        });

        totalEl.textContent = detailedList.length;
        if (detailedList.length === 0) {
            tbody.innerHTML = '<tr><td colspan="2" style="text-align:center; color:#999; padding:20px;">Nenhum item identificado</td></tr>';
        } else {
            detailedList.sort((a, b) => a.unitName.localeCompare(b.unitName));
            detailedList.forEach(item => {
                const tr = document.createElement('tr');
                let connectionInfo = '';
                if (item.type === 'network') connectionInfo = `<br><small style="color:#28a745">IP: ${escHTML(item.ip)}</small>`;
                else if (item.type === 'chromecast') connectionInfo = `<br><small style="color:#6c757d">Chromecast${escHTML(item.ip ? ': ' + item.ip : '')}</small>`;
                else if (item.type === 'hdmi') connectionInfo = '<br><small style="color:#6c757d">HDMI</small>';
                else if (item.type === 'vga') connectionInfo = '<br><small style="color:#6c757d">VGA</small>';
                else if (item.type === 'mobile') connectionInfo = `<br><small style="color:#007bff">${escHTML(item.ip)}</small>`;
                else connectionInfo = '<br><small style="color:#007bff">Local</small>';
                const statusHtml = item.status ? `<br><span class="status-badge status-${escHTML(item.status)}" style="font-size:0.65rem;">${getStatusLabel(item.status)}</span>` : '';
                tr.innerHTML = `<td><strong style="color:var(--primary-color);">${escHTML(item.unitName)}</strong><div style="font-size:0.9rem; margin-top:2px;">${escHTML(item.compName)}</div></td><td style="text-align:right; vertical-align:middle;"><strong>${escHTML(item.model)}</strong>${connectionInfo}${statusHtml}</td>`;
                tbody.appendChild(tr);
            });
        }
    } else {
        theadRow.innerHTML = `<th>Modelo</th><th style="text-align:center; width: 80px;">Qtd.</th>`;
        let modelStats = {}, grandTotal = 0, title = "";
        inventoryData.forEach(unit => {
            if (unit.computers) {
                unit.computers.forEach(c => {
                    let modelName = null, connType = null, ip = null;
                    if (type === 'printer' && c.per_printer) { modelName = c.per_printer; connType = c.per_printer_type; ip = c.ip_printer; }
                    else if (type === 'label' && c.per_label) { modelName = c.per_label; connType = c.per_label_type; ip = c.ip_label; }
                    else if (type === 'thermal' && c.per_thermal) { modelName = c.per_thermal; connType = c.per_thermal_type; ip = c.ip_thermal; }
                    if (modelName) {
                        if (!modelStats[modelName]) modelStats[modelName] = { usbCount: 0, ips: new Set() };
                        if (connType === 'usb') { modelStats[modelName].usbCount++; }
                        else if (connType === 'network' && ip) { modelStats[modelName].ips.add(ip.trim()); }
                    }
                });
            }
        });
        let rowsHTML = "";
        Object.keys(modelStats).forEach(model => {
            const s = modelStats[model];
            const modelTotal = s.usbCount + s.ips.size;
            if (modelTotal > 0) { grandTotal += modelTotal; rowsHTML += `<tr><td>${escHTML(model)}</td><td style="text-align:center;"><span class="qty-badge">${escHTML(modelTotal)}</span></td></tr>`; }
        });
        if (type === 'printer') title = "Modelos de Impressoras";
        else if (type === 'label') title = "Modelos de Etiquetadoras";
        else if (type === 'thermal') title = "Modelos de Térmicas";
        titleEl.textContent = title;
        totalEl.textContent = grandTotal;
        if (grandTotal === 0) { tbody.innerHTML = '<tr><td colspan="2" style="text-align:center; color:#999; padding: 20px;">Nenhum item físico contabilizado</td></tr>'; }
        else { tbody.innerHTML = rowsHTML; }
    }
}

// =============================================
// UNITS
// =============================================

function renderUnits() {
    const grid = document.getElementById('units-grid');
    grid.innerHTML = '';
    inventoryData.forEach(unit => {
        const card = document.createElement('div');
        card.className = 'unit-card';
        card.onclick = (e) => {
            if (e.target.closest('button')) return;
            if (window.invIr && invIr(['unidade', String(unit.id)])) return;   // dentro do painel: pela rota
            const abrir = () => showComputersView(unit.id);
            if (window.telaCarregandoAba) telaCarregandoAba('Abrindo ' + unit.name + '...', abrir); else abrir();
        };
        // Só conta como equipamento o guichê COM hardware vinculado —
        // guichê desvinculado (vazio) sai da contagem do card.
        const temHw = (c) => !!(c.hw_model || c.hw_cpu || c.hw_mobo || c.hw_ram || c.hw_disk || c.hw_gpu || c.hw_monitor);
        const count = unit.computers ? unit.computers.filter(temHw).length : 0;
        const mobileCount = unit.mobiles ? unit.mobiles.length : 0;
        const inativoCount = unit.computers ? unit.computers.filter(c => temHw(c) && (c.status || 'ativo') !== 'ativo').length : 0;
        const licCount = unit.licenses ? unit.licenses.length : 0;
        let subInfo = '';
        if (mobileCount > 0) subInfo += `<span class="unit-sub-info"><i class="ph ph-device-mobile" aria-hidden="true"></i> ${escHTML(mobileCount)} celular(es)</span>`;
        if (licCount > 0) subInfo += `<span class="unit-sub-info unit-sub-lic"><i class="ph ph-certificate" aria-hidden="true"></i> ${escHTML(licCount)} licença(s)</span>`;
        if (inativoCount > 0) subInfo += `<span class="unit-sub-info unit-sub-alert"><i class="ph ph-warning" aria-hidden="true"></i> ${escHTML(inativoCount)} fora de operação</span>`;
        // Status da unidade (Ativa / Inativa / Fechada temporariamente) — o mesmo
        // que aparece dentro da unidade; aqui é só leitura.
        const st = typeof _uvStatusUnidade === 'function' ? _uvStatusUnidade(unit) : 'ativa';
        const stInfo = typeof UV_STATUS_UNIDADE !== 'undefined' ? UV_STATUS_UNIDADE[st] : { rotulo: 'Ativa', cls: 'uv-st-ativa' };
        card.innerHTML = `
            <div class="unit-card-inner">
                <div class="unit-card-top">
                    <span class="unit-card-ico"><i class="ph ph-buildings" aria-hidden="true"></i></span>
                    <h3>${_uvEsc(unit.name)}</h3>
                </div>
                <div class="unit-card-meta">
                    <span class="unit-card-st ${escHTML(stInfo.cls)}"><span class="unit-card-st-bola"></span>${escHTML(stInfo.rotulo)}</span>
                    ${subInfo}
                </div>
                <div class="unit-card-rodape">
                    <span class="unit-card-num"><strong>${escHTML(count)}</strong> equipamento${count !== 1 ? 's' : ''}</span>
                    <div class="unit-card-acts">
                        <button class="btn-icon" onclick="abrirLogsUnidade('${escJSAttr(unit.id)}')" title="Histórico desta unidade" aria-label="Histórico desta unidade"><i class="ph ph-clock-counter-clockwise"></i></button>
                        <button class="btn-icon" onclick="editUnit('${escJSAttr(unit.id)}')" title="Editar unidade" aria-label="Editar unidade"><i class="ph ph-pencil-simple"></i></button>
                        <button class="btn-icon btn-delete" onclick="deleteUnit('${escJSAttr(unit.id)}')" title="Excluir unidade" aria-label="Excluir unidade"><i class="ph ph-trash"></i></button>
                    </div>
                </div>
            </div>`;
        grid.appendChild(card);
    });
    // Cabeçalho da seção "Unidades" (contagem) e aviso quando não há nenhuma
    const sub = document.getElementById('dash-unidades-sub');
    if (sub) sub.textContent = inventoryData.length
        ? `${inventoryData.length} unidade${inventoryData.length !== 1 ? 's' : ''} · clique em uma para ver guichês e equipamentos`
        : '';
    if (!inventoryData.length) grid.innerHTML = '<div class="units-vazio"><i class="ph ph-buildings" aria-hidden="true"></i>Nenhuma unidade cadastrada ainda. Use "Nova Unidade".</div>';
}

// =============================================
// MOBILE
// =============================================

// Modos do modal de Celular: 'estoque' edita o hardware (Modelo/ROM/RAM/CPU/
// Status/Unidade); 'unidade' só Número/Usuário/Apps (hardware vem do estoque).
let _mobileModalModo = 'unidade';

function _acharMobileGlobal(id) {
    return _acharRegistroGlobal('mobiles', id);
}

function openMobileModal(id = null, modo = 'unidade', editavel = false, soLeitura = false) {
    // Novo celular a partir da unidade: escolhe um disponível do estoque
    if (!id && modo === 'unidade') { abrirSeletorCelularDisponivel(); return; }
    _mobileModalModo = modo;
    document.getElementById('mobile-modal').classList.remove('hidden');
    const r = (i, v = '') => { const e = document.getElementById(i); if (e) e.value = v; };
    const chk = (i, v) => { document.getElementById(i).checked = v; };
    const ro = (i, on) => { const e = document.getElementById(i); if (e) { e.readOnly = on; e.style.background = on ? 'var(--surface-2)' : ''; } };

    // Item existente no estoque abre em VISUALIZAÇÃO — edita só após o lápis
    const isView = modo === 'estoque' && id && !editavel;
    // soLeitura (Gráfico): sem lápis — edição só pela Lista
    document.getElementById('mob-edit-btn').classList.toggle('hidden', !isView || soLeitura);
    document.getElementById('mob-save-btn').classList.toggle('hidden', !!isView);

    const isEstoque = modo === 'estoque';
    document.getElementById('mob-user-group').classList.toggle('hidden', isEstoque);
    document.getElementById('mob-apps-group').classList.toggle('hidden', isEstoque);
    document.getElementById('mob-status-group').classList.toggle('hidden', !isEstoque);
    ['mob-model', 'mob-rom', 'mob-ram', 'mob-cpu', 'mob-motivo'].forEach(i => ro(i, !isEstoque || isView));
    document.getElementById('mob-status').disabled = !!isView;
    // Modelos pré-definidos (Configurações) agilizam a entrada — só no estoque editável
    document.getElementById('mob-preset-bar').classList.toggle('hidden', !isEstoque || !!isView);
    if (isEstoque && !isView) {
        const sel = document.getElementById('mob-preset-select');
        sel.innerHTML = '<option value="">Preencher manualmente...</option>';
        (modelSettings.mobile || []).forEach((m, idx) => {
            const opt = document.createElement('option'); opt.value = idx; opt.textContent = m.name; sel.appendChild(opt);
        });
    }

    const found = id ? _acharMobileGlobal(id) : null;
    const m = found ? found.reg : null;

    // Localização (só informação — mudar de lugar é em Unidades/Gráfico)
    const locInfo = document.getElementById('mob-loc-info');
    if (m && isEstoque) {
        locInfo.style.display = '';
        locInfo.innerHTML = found.unit
            ? `<i class="ph ph-map-pin"></i> Localizado em: <strong>${escHTML(found.unit.name)}</strong>${escHTML(m.user ? ` · usuário ${m.user}` : '')}`
            : '<i class="ph ph-package"></i> No depósito do Estoque (sem unidade)';
    } else {
        locInfo.style.display = 'none';
    }
    if (m) {
        r('mob-id', m.id); r('mob-model', m.model); r('mob-number', m.number); r('mob-user', m.user);
        r('mob-rom', m.rom); r('mob-ram', m.ram); r('mob-cpu', m.cpu);
        chk('mob-wa-temp', m.wa_temp);
        r('mob-status', m.status || 'disponivel');
        r('mob-motivo', m.motivoDano || '');
        document.getElementById('mob-modal-title').textContent = isEstoque ? 'Editar Celular (Estoque)' : 'Celular — Atribuição';
    } else {
        r('mob-id', ''); r('mob-model', ''); r('mob-number', ''); r('mob-user', '');
        r('mob-rom', ''); r('mob-ram', ''); r('mob-cpu', ''); r('mob-motivo', '');
        chk('mob-wa-temp', false);
        r('mob-status', 'disponivel');
        document.getElementById('mob-modal-title').textContent = 'Novo Celular (Estoque)';
    }
    // Motivo (dano/manutenção) + trava do Danificado + botão Consertado
    _toggleMotivoMobile();
    const mobSt = document.getElementById('mob-status');
    mobSt.title = '';
    if (m && m.status === 'danificado' && isEstoque && !isView) {
        mobSt.disabled = true;
        mobSt.title = 'Danificado não reverte — apague ou substitua o aparelho';
    }
    document.getElementById('mob-consertado-btn')?.classList.toggle('hidden', !(m && ['manutencao', 'danificado'].includes(m.status) && isEstoque && !soLeitura));
}

// Manutenção tem reversão: Consertado → Em Uso (se está numa unidade) ou
// Disponível (depósito). Danificado não reverte.
function _consertarMobile() {
    const id = document.getElementById('mob-id').value;
    const found = id ? _acharMobileGlobal(id) : null;
    if (!found || !['manutencao', 'danificado'].includes(found.reg.status)) return;
    // Estava numa unidade → volta pra Em Uso lá; no depósito → Disponível
    found.reg.status = found.unit ? 'em_uso' : 'disponivel';
    found.reg.motivoDano = '';
    if (typeof registrarLog === 'function') registrarLog(found.reg.serial, 'mobile', 'Celular consertado', found.unit ? `Voltou pra Em Uso (${found.unit.name})` : 'Voltou pra Disponível');
    saveToStorage(); saveSettings(); renderComputers(); renderUnits();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    openMobileModal(id, 'estoque');
}

function _toggleMotivoMobile() {
    const v = document.getElementById('mob-status')?.value;
    document.getElementById('mob-motivo-group')?.classList.toggle('hidden', v !== 'danificado' && v !== 'manutencao');
}

function _editarMobileModal() {
    const id = document.getElementById('mob-id').value;
    openMobileModal(id, 'estoque', true);
}

// Preenche o celular a partir de um modelo pré-definido (Configurações)
function fillMobileFromPreset() {
    const idx = document.getElementById('mob-preset-select').value;
    if (idx === '') return;
    const m = (modelSettings.mobile || [])[idx];
    if (!m) return;
    document.getElementById('mob-model').value = m.name || '';
    document.getElementById('mob-rom').value = m.rom || '';
    document.getElementById('mob-ram').value = m.ram || '';
    document.getElementById('mob-cpu').value = m.cpu || '';
}

// Seletor de celulares disponíveis no estoque — usado pelo "Novo Celular" da unidade
function abrirSeletorCelularDisponivel() {
    const disponiveis = [];
    inventoryData.forEach(unit => (unit.mobiles || []).forEach(m => {
        if ((m.status || 'disponivel') === 'disponivel') disponiveis.push({ m, unit });
    }));
    (_stockStore().mobiles || []).forEach(m => {
        if ((m.status || 'disponivel') === 'disponivel') disponiveis.push({ m, unit: null });
    });
    document.getElementById('periph-picker-title').innerHTML = `<i class="ph ph-device-mobile"></i> Selecionar Celular do Estoque`;
    const list = document.getElementById('periph-picker-list');
    if (!disponiveis.length) {
        list.innerHTML = '<div class="estoque-empty">Nenhum Celular disponível em estoque. Cadastre em Estoque → Adicionar Equipamento.</div>';
    } else {
        list.innerHTML = disponiveis.map(({ m, unit }) => `
            <div class="picker-item" onclick="_escolherCelularDoEstoque('${escJSAttr(m.id)}')">
                <div class="picker-item-head"><i class="ph ph-device-mobile"></i> <strong>${escHTML(m.serial || '—')}</strong></div>
                <div class="picker-item-sub">${escHTML(m.model || 'Sem modelo')} · ${escHTML(unit ? unit.name : 'Estoque')}</div>
            </div>`).join('');
    }
    document.getElementById('periph-picker-modal').classList.remove('hidden');
}

function _escolherCelularDoEstoque(id) {
    document.getElementById('periph-picker-modal').classList.add('hidden');
    openMobileModal(id, 'unidade');
}

function saveMobile() {
    const id = document.getElementById('mob-id').value;
    const model = document.getElementById('mob-model').value;
    if (!model) return alert('Modelo é obrigatório');
    const found = id ? _acharMobileGlobal(id) : null;
    const existing = found ? found.reg : null;

    if (_mobileModalModo === 'estoque') {
        // Regras de status: celular novo SEMPRE nasce Disponível; Danificado/
        // Manutenção exigem motivo; Em Uso só atribuindo numa unidade;
        // Disponível estando numa unidade = desvincular (volta pro depósito).
        const statusAntigoMob = existing ? (existing.status || 'disponivel') : null;
        let novoStatusMob = id ? (document.getElementById('mob-status')?.value || 'disponivel') : 'disponivel';
        let motivoMob = '';
        if (novoStatusMob === 'danificado' || novoStatusMob === 'manutencao') {
            motivoMob = document.getElementById('mob-motivo').value.trim();
            if (!motivoMob) return alert((novoStatusMob === 'danificado' ? 'Danificado' : 'Manutenção') + ': descreva o motivo pra concluir.');
        }
        if (novoStatusMob === 'em_uso' && !(found && found.unit)) return alert('Pra ficar Em Uso, atribua o celular a uma unidade (Dashboard → Novo Celular).');
        // Novo celular entra no depósito do estoque (sem unidade); edição
        // atualiza o registro onde ele estiver.
        const d = {
            ...(existing || {}),
            id: id || _novoId(), model,
            rom: document.getElementById('mob-rom').value,
            ram: document.getElementById('mob-ram').value,
            cpu: document.getElementById('mob-cpu').value,
            number: existing?.number || '', user: existing?.user || '', wa_temp: existing?.wa_temp || false,
            serial: existing?.serial || _nextSerialFor(EQUIP_SERIAL_PREFIX.mobile, _flattenUnitArray('mobiles')),
            status: novoStatusMob,
            motivoDano: motivoMob,
            dataEntrada: existing?.dataEntrada || new Date().toISOString()
        };
        if (found) found.arr[found.idx] = d;
        else _stockStore().mobiles.push(d);
        // Disponível estando numa unidade = SAI pro depósito global (fica livre).
        // Manutenção/Danificado FICAM na unidade (não somem de Estoque>Unidades),
        // só marcados como quebrados — Consertar devolve pra Em Uso.
        if (novoStatusMob === 'disponivel' && found && found.unit) {
            d.number = ''; d.user = ''; d.wa_temp = false;
            const iDx = found.arr.indexOf(d);
            if (iDx > -1) found.arr.splice(iDx, 1);
            _stockStore().mobiles.push(d);
            if (typeof registrarLog === 'function') registrarLog(d.serial, 'mobile', 'Celular desvinculado (status Disponível)', `Saiu de ${found.unit.name} — voltou pro estoque`, found.unit.id);
        }
        if (typeof registrarLog === 'function') {
            if (statusAntigoMob && statusAntigoMob !== novoStatusMob) {
                const motivoTxt = (novoStatusMob === 'danificado' || novoStatusMob === 'manutencao') ? `Motivo: ${motivoMob}` : '';
                registrarLog(d.serial, 'mobile', `Status alterado: ${_LABEL_STATUS(statusAntigoMob)} → ${_LABEL_STATUS(novoStatusMob)}`, `${d.model}${motivoTxt ? ' · ' + motivoTxt : ''}`);
            } else {
                registrarLog(d.serial, 'mobile', found ? 'Celular editado no Estoque' : 'Entrada de Celular', d.model);
            }
        }
    } else {
        // Modo unidade: só Número/Usuário/Apps são editáveis; o celular
        // escolhido é movido do estoque pra unidade atual e marcado Em Uso.
        if (!found) return;
        const u = inventoryData.find(x => x.id === currentUnitId);
        if (!u) return alert('Unidade atual não encontrada.');
        existing.number = document.getElementById('mob-number').value;
        existing.user = document.getElementById('mob-user').value;
        existing.wa_temp = document.getElementById('mob-wa-temp').checked;
        if (existing.status === 'disponivel' || !existing.status) existing.status = 'em_uso';
        if (!found.unit || found.unit.id !== u.id) {
            found.arr.splice(found.idx, 1);
            if (!u.mobiles) u.mobiles = [];
            u.mobiles.push(existing);
            if (typeof registrarLog === 'function') registrarLog(existing.serial, 'mobile', 'Celular atribuído', `${u.name} · usuário ${existing.user || '—'}`, u.id);
        }
    }
    saveToStorage(); saveSettings(); closeModals(); renderComputers(); renderUnits();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

function deleteMobile(id) {
    if (confirm('Excluir celular?')) {
        const found = _acharMobileGlobal(id);
        if (found) {
            found.arr.splice(found.idx, 1);
            _enviarParaLixeira('mobile', found.reg, `Celular — ${found.reg.model || ''}`, found.reg.serial, found.unit ? { unitId: found.unit.id } : null);
            if (typeof registrarLog === 'function') registrarLog(found.reg.serial, 'mobile', 'Celular enviado pra lixeira', found.reg.model || '');
        }
        if (typeof reindexarCodigos === 'function') reindexarCodigos();
        saveToStorage(); saveSettings(); renderComputers();
        if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    }
}

// Desvincular (não apagar): o celular sai da unidade e volta pro depósito
// do estoque como Disponível — número/usuário/apps são limpos.
function desvincularMobile(id) {
    const found = _acharMobileGlobal(id);
    if (!found) return;
    if (!confirm(`Desvincular o celular "${found.reg.model}"?\n\nEle volta pro estoque como Disponível (número, usuário e apps são limpos).`)) return;
    const reg = found.reg;
    reg.number = ''; reg.user = ''; reg.wa_temp = false;
    reg.status = 'disponivel';
    if (found.unit) {
        found.arr.splice(found.idx, 1);
        _stockStore().mobiles.push(reg);
        if (typeof registrarLog === 'function') registrarLog(reg.serial, 'mobile', 'Celular desvinculado', `Saiu de ${found.unit.name} — voltou pro estoque`, found.unit.id);
    }
    saveToStorage(); saveSettings(); renderComputers();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// =============================================
// WI-FI
// =============================================

function openWifiModal() {
    document.getElementById('wifi-modal').classList.remove('hidden');
    const unit = inventoryData.find(u => u.id === currentUnitId);
    const container = document.getElementById('wifi-list-container');
    container.innerHTML = '';
    if (!unit.wifis) {
        unit.wifis = [];
        if (unit.wifi_isp || unit.wifi_ssid) {
            unit.wifis.push({ isp: unit.wifi_isp, plan: unit.wifi_speed, ssid: unit.wifi_ssid, pass: unit.wifi_pass });
        }
    }
    if (unit.wifis.length === 0) { addWifiRowInternal(container); } else { unit.wifis.forEach(wifi => addWifiRowInternal(container, wifi)); }
}

// =============================================
// NOVO: Função para abrir as informações do Wi-Fi
// =============================================
function openWifiInfoModal() {
    document.getElementById('wifi-info-modal').classList.remove('hidden');
}

function addWifiRow() { addWifiRowInternal(document.getElementById('wifi-list-container')); }

function addWifiRowInternal(container, data = {}) {
    const div = document.createElement('div');
    div.className = 'wifi-input-group';
    // O id da rede continua o mesmo ao salvar: é por ele que a senha (itSenhas) acha a rede
    if (data.id) div.dataset.wid = data.id;
    div.innerHTML = `
        <button class="btn-remove-row" onclick="this.parentElement.remove()" title="Remover esta Rede">
            <i class="ph ph-trash"></i>
        </button>
        
        <div class="wifi-inputs-grid">
            <div class="form-group" style="margin:0">
                <label>Operadora</label>
                <select class="wifi-isp">
                    <option value="VIVO" ${data.isp === 'VIVO' ? 'selected' : ''}>VIVO</option>
                    <option value="CLARO" ${data.isp === 'CLARO' ? 'selected' : ''}>CLARO</option>
                    <option value="OI" ${data.isp === 'OI' ? 'selected' : ''}>OI</option>
                    <option value="TIM" ${data.isp === 'TIM' ? 'selected' : ''}>TIM</option>
                    <option value="Brisanet" ${data.isp === 'Brisanet' ? 'selected' : ''}>Brisanet</option>
                    <option value="Iknet" ${data.isp === 'Iknet' ? 'selected' : ''}>Iknet</option>
                    <option value="Citynet" ${data.isp === 'Citynet' ? 'selected' : ''}>Citynet</option>
                    <option value="Mobnet" ${data.isp === 'Mobnet' ? 'selected' : ''}>Mobnet</option>
                    <option value="Plugnet" ${data.isp === 'Plugnet' ? 'selected' : ''}>Plugnet</option>
                </select>
            </div>
            <div class="form-group" style="margin:0">
                <label>Plano Contratado</label>
                <input type="text" class="wifi-plan" placeholder="Ex: 500 Mega" value="${escHTML(data.plan || '')}">
            </div>
            <div class="form-group" style="margin:0">
                <label>Equipamento / ONU</label>
                <input type="text" class="wifi-equip" placeholder="Ex: Roteador Intelbras" value="${escHTML(data.equip || '')}">
            </div>
            <div class="form-group" style="margin:0">
                <label>Localização Física</label>
                <input type="text" class="wifi-loc" placeholder="Ex: Recepção / CPD" value="${escHTML(data.loc || '')}">
            </div>
        </div>

        <div class="wifi-inputs-grid" style="margin-top: 12px;">
            <div class="form-group" style="margin:0">
                <label>Nome do Wi-Fi (SSID)</label>
                <input type="text" class="wifi-ssid" placeholder="Ex: Lamic_Clientes" value="${escHTML(data.ssid || '')}">
            </div>
            <div class="form-group" style="margin:0">
                <label>Senha de Segurança</label>
                <input type="text" class="wifi-pass" placeholder="Senha da Rede" value="${escHTML(data.pass || '')}">
            </div>
            <div class="form-group" style="margin:0">
                <label>Nível de Acesso</label>
                <select class="wifi-access">
                    <option value="" ${!data.access ? 'selected' : ''}>Selecione...</option>
                    <option value="Restrito" ${data.access === 'Restrito' ? 'selected' : ''}>Restrito 🔒</option>
                    <option value="Público" ${data.access === 'Público' ? 'selected' : ''}>Público 🌐</option>
                </select>
            </div>
            <div class="form-group" style="margin:0">
                <label>Função Operacional</label>
                <input type="text" class="wifi-func" placeholder="Ex: Uso Corporativo" value="${escHTML(data.func || '')}">
            </div>
        </div>
    `;
    container.appendChild(div);
}

function saveWifi() {
    const unit = inventoryData.find(u => u.id === currentUnitId);
    if (unit) {
        const rows = document.querySelectorAll('.wifi-input-group');
        unit.wifis = [];
        rows.forEach(row => {
            const ssid = row.querySelector('.wifi-ssid').value;
            if (ssid) {
                unit.wifis.push({
                    ...(row.dataset.wid ? { id: row.dataset.wid } : {}),
                    isp: row.querySelector('.wifi-isp').value, plan: row.querySelector('.wifi-plan').value,
                    ssid, pass: row.querySelector('.wifi-pass').value,
                    equip: row.querySelector('.wifi-equip').value, loc: row.querySelector('.wifi-loc').value,
                    access: row.querySelector('.wifi-access').value, func: row.querySelector('.wifi-func').value
                });
            }
        });
        delete unit.wifi_isp; delete unit.wifi_speed; delete unit.wifi_ssid; delete unit.wifi_pass;
        saveToStorage(); closeModals(); renderComputers();
    }
}

// =============================================
// GENERAL
// =============================================

function toggleSection(elementId, headerElement) {
    const content = document.getElementById(elementId);
    if (!content) return; // Trava de segurança para não quebrar o código
    
    const icon = headerElement.querySelector('.toggle-icon');
    
    if (content.classList.contains('closed')) { 
        content.classList.remove('closed'); 
        if (icon) icon.classList.remove('rotated'); 
    } else { 
        content.classList.add('closed'); 
        if (icon) icon.classList.add('rotated'); 
    }
    
    // Regista a memória em segurança
    if (typeof unitToggleStates !== 'undefined') {
        unitToggleStates[elementId] = content.classList.contains('closed');
    }
}

function togglePass(btn) {
    const span = btn.parentElement.querySelector('.pass-text');
    const realPass = span.getAttribute('data-pass');
    if (span.textContent === '••••••') { span.textContent = realPass; btn.innerHTML = '<i class="ph ph-eye-slash"></i>'; }
    else { span.textContent = '••••••'; btn.innerHTML = '<i class="ph ph-eye"></i>'; }
}

// Compartilhada: o guichê usa o equipamento de OUTRO guichê da mesma unidade.
// A lista só mostra guichês que têm aquele equipamento via USB (regra do
// relatório: compartilhada não conta como equipamento próprio).
function populateHostOptions(eId) {
    const u = inventoryData.find(u => u.id === currentUnitId);
    if (!u) return;
    PERIF_TYPES.forEach(type => {
        const s = document.getElementById(`host-${type}`);
        if (!s) return;
        const fModel = PERIF_FIELD[type], fType = fModel + '_type';
        const atual = s.value;
        const elegiveis = (u.computers || []).filter(c => c.id !== eId && c[fModel] && (c[fType] || 'usb') === 'usb');
        s.innerHTML = '<option value="">— Guichê de origem (USB) —</option>' +
            elegiveis.map(c => `<option value="${escHTML(c.name)}">${escHTML(c.name)} · ${escHTML(c[fModel])}</option>`).join('');
        if ([...s.options].some(o => o.value === atual)) s.value = atual;
    });
}

// Popup da Compartilhada: mostra os equipamentos conectados via USB nesta
// unidade (com o guichê dono) pra escolher de quem compartilhar — mesma UX
// do popup de Rede.
function abrirSeletorCompartilhado(type) {
    _perifPickerTipo = type;
    const compIdAtual = document.getElementById('comp-id')?.value;
    const u = inventoryData.find(x => x.id === currentUnitId);
    const fModel = PERIF_FIELD[type], fType = fModel + '_type';
    const elegiveis = (u?.computers || []).filter(c => c.id !== compIdAtual && c[fModel] && (c[fType] || 'usb') === 'usb');
    document.getElementById('periph-picker-title').innerHTML = `<i class="ph ${escHTML(TIPO_ICON[type])}"></i> Compartilhar ${escHTML(TIPO_LABEL[type])} — equipamentos conectados nesta unidade`;
    const list = document.getElementById('periph-picker-list');
    if (!elegiveis.length) {
        list.innerHTML = `<div class="estoque-empty">Nenhum guichê desta unidade tem ${escHTML(TIPO_LABEL[type])} via USB pra compartilhar.</div>`;
    } else {
        list.innerHTML = elegiveis.map(c => `
            <div class="picker-item" onclick="_escolherHostCompartilhado('${escJSAttr(c.name.replace(/'/g, "\\'"))}')">
                <div class="picker-item-head"><i class="ph ${escHTML(TIPO_ICON[type])}"></i> <strong>${escHTML(c[fModel])}</strong></div>
                <div class="picker-item-sub">Conectada via USB em ${escHTML(c.name)} — usar compartilhada</div>
            </div>`).join('');
    }
    document.getElementById('periph-picker-modal').classList.remove('hidden');
}

function _escolherHostCompartilhado(hostName) {
    const type = _perifPickerTipo;
    const hostSel = document.getElementById(`host-${type}`);
    if (hostSel) hostSel.value = hostName;
    _onHostCompartilhadoChange(type);
    document.getElementById('periph-picker-modal').classList.add('hidden');
}

// Ao escolher o guichê de origem da Compartilhada, o modelo mapeado é o do
// equipamento USB desse guichê (é assim que a consolidação liga no sharedBy).
function _onHostCompartilhadoChange(type) {
    const u = inventoryData.find(x => x.id === currentUnitId);
    const hostName = document.getElementById(`host-${type}`)?.value || '';
    const fModel = PERIF_FIELD[type];
    const host = (u?.computers || []).find(c => c.name === hostName);
    document.getElementById(`per-${type}`).value = host ? (host[fModel] || '') : '';
    _atualizarPreviewPeriferico(type);
}

function saveToStorage() { 
    DB.set('itInventory', inventoryData); 
}
function closeModals() { document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden')); }

// ── Máscara de IP: só dígitos, pontua sozinho e trava em xxx.xxx.xxx.xxx ──
// Vale pra qualquer campo de IP do app (classe .ip-input ou id começando com "ip-").
document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.matches || !(el.matches('input.ip-input') || (el.id && el.id.startsWith('ip-')))) return;
    // Aceita só dígitos e pontos; máximo 4 octetos de até 3 dígitos (≤255)
    let v = el.value.replace(/[^\d.]/g, '').replace(/\.{2,}/g, '.');
    let parts = v.split('.').slice(0, 4).map(p => {
        p = p.slice(0, 3);
        return (p !== '' && parseInt(p, 10) > 255) ? '255' : p;
    });
    let out = parts.join('.');
    // Pontua sozinho quando o octeto completa 3 dígitos
    if (parts.length < 4 && parts[parts.length - 1].length === 3) out += '.';
    el.value = out;
});

// ── ESC fecha popups em hierarquia: um por tecla, sempre o mais "de cima" ──
// Ordem: popover de filtro → a janela aberta por último (a pilha de
// js/inv_janela.js sabe qual está por cima, inclusive as montadas pelo JS)
// → Configurações. A página de Configurações fica fora da pilha de
// propósito: é PÁGINA, não popup.
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Popovers pequenos têm prioridade e são fechados pelos próprios
    // handlers — aqui só cedemos a vez (senão ESC fecharia 2 coisas de uma vez).
    if (document.querySelector('.acc-info-btn.open')) return;
    // Quando este handler fecha algo, NENHUM outro listener de ESC pode
    // reagir ao mesmo toque (garante exatamente 1 fechamento por tecla).
    const consumir = () => { e.preventDefault(); e.stopImmediatePropagation(); };

    // Fluxo do "Entrada de Novo Item": ESC volta um passo antes de fechar —
    // do formulário volta pra escolha dos dados; da escolha, fecha.
    const aberto = (id) => { const el = document.getElementById(id); return el && !el.classList.contains('hidden'); };
    if (aberto('part-entry-modal') && !document.getElementById('part-entry-id')?.value) {
        document.getElementById('part-entry-modal').classList.add('hidden');
        _reabrirChooser('parts');
        consumir(); return;
    }
    if (aberto('license-entry-modal') && !document.getElementById('lic-entry-id')?.value) {
        document.getElementById('license-entry-modal').classList.add('hidden');
        _reabrirChooser('step1');
        consumir(); return;
    }
    if (aberto('equip-preset-modal') && !document.getElementById('eq-preset-id')?.value) {
        document.getElementById('equip-preset-modal').classList.add('hidden');
        _reabrirChooser('step1');
        consumir(); return;
    }
    if (aberto('mobile-modal') && !document.getElementById('mob-id')?.value && _mobileModalModo === 'estoque') {
        document.getElementById('mobile-modal').classList.add('hidden');
        _reabrirChooser('step1');
        consumir(); return;
    }
    if (aberto('add-equip-chooser-modal') && aberto('add-equip-parts-step')) {
        _novoEquipamentoVoltar();
        consumir(); return;
    }

    // 1º da fila: popover flutuante de filtro do Estoque
    const pop = document.getElementById('estoque-filter-panel');
    if (pop && pop.classList.contains('open')) {
        pop.classList.remove('open');
        document.getElementById('estoque-filter-btn')?.classList.remove('active');
        consumir();
        return;
    }
    const topo = invJanelaTopo();
    if (topo) {
        invFecharJanela(topo);
        consumir();
        return; // fecha só uma por vez: a de cima
    }
    // Página de Configurações conta como "camada": ESC fecha ela primeiro
    const settings = document.getElementById('settings-modal');
    if (settings && !settings.classList.contains('hidden')) {
        consumir();
        const fechar = () => settings.classList.add('hidden');
        if (window.invIr && invIr(invRotaVista())) return;   // dentro do painel: volta pela rota para a tela de baixo
        if (window.telaCarregandoAba) telaCarregandoAba('Fechando Configurações...', fechar); else fechar();
        return;
    }
    // Já no Dashboard (Unidades): não consome — o ESC do inventario.html
    // devolve para o menu principal. Antes este handler consumia sempre e
    // o ESC no Dashboard não saía do Inventário.
    const naHome = document.getElementById('units-view')?.classList.contains('active');
    if (naHome) return;
    // Nenhum popup aberto: ESC volta pro dashboard (Unidades) — vale pra
    // qualquer tela da sidebar do Inventário.
    consumir();
    const voltar = () => { if (typeof showUnitsView === 'function') showUnitsView(); };
    if (window.invIr && invIr([])) return;   // dentro do painel: pela rota
    if (window.telaCarregandoAba) telaCarregandoAba(rotuloAbrindo('Dashboard'), voltar); else voltar();
});
/* ── Nomes copiados: renomear leva o nome novo junto ──────────────────
   Algumas ligações do inventário guardam o NOME, não o id:
     · licença da unidade → guichê (license.computer);
     · periférico USB compartilhado → guichê de origem (comp.host_X);
     · equipamento analítico → unidade (equip.unidade);
     · cópias de exibição (compName/unitName nos Templates e periféricos).
   Sem isto, renomear soltava tudo que apontava pro nome antigo. */
function _propagarNomeGuiche(u, compId, antigo, novo) {
    if (!u || !antigo || antigo === novo) return;
    (u.licenses || []).forEach(l => { if (l && l.computer === antigo) l.computer = novo; });
    (u.computers || []).forEach(c => {
        if (!c || c.id === compId) return;
        PERIF_TYPES.forEach(type => { if (c['host_' + type] === antigo) c['host_' + type] = novo; });
    });
    let settingsMudou = false;
    (modelSettings.compPresets || []).forEach(p => {
        if (!p) return;
        if (p.compId === compId && p.compName !== novo) { p.compName = novo; settingsMudou = true; }
        if (p._lastGuiche && p._lastGuiche.compId === compId) { p._lastGuiche.compName = novo; settingsMudou = true; }
    });
    // Periféricos com este guichê como dono — na unidade ou no depósito
    const stock = modelSettings.stockEquip || {};
    inventoryData.concat([stock]).forEach(dono => {
        PERIF_TYPES.forEach(type => {
            (dono[PERIF_ARRAY_KEY[type]] || []).forEach(reg => {
                if (reg && reg.sourceCompId === compId && reg.sourceCompName !== novo) {
                    reg.sourceCompName = novo;
                    if (dono === stock) settingsMudou = true;
                }
            });
        });
    });
    if (settingsMudou) saveSettings();
    if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Guichê renomeado', `${antigo} → ${novo} (${u.name})`, u.id);
}

function _propagarNomeUnidade(u, antigo, novo) {
    if (!u || !antigo || antigo === novo) return;
    let settingsMudou = false;
    (modelSettings.compPresets || []).forEach(p => {
        if (!p) return;
        if (p.unitId === u.id && p.unitName !== novo) { p.unitName = novo; settingsMudou = true; }
        if (p._lastGuiche && p._lastGuiche.unitId === u.id) { p._lastGuiche.unitName = novo; settingsMudou = true; }
    });
    STOCK_EQUIP_KEYS.forEach(k => (u[k] || []).forEach(reg => { if (reg && reg.unitName === antigo) reg.unitName = novo; }));
    if (settingsMudou) saveSettings();
    // Equipamentos analíticos: gravados um a um, só o campo unidade
    (equipData || []).forEach(e => {
        if (e && e.unidade === antigo) {
            e.unidade = novo;
            DB.set(`itEquipamentos/${e.id}/unidade`, novo);
        }
    });
}

function openUnitModal(id) {
    const u = id ? inventoryData.find(x => x.id === id) : null;
    if (id && !u) return;   // unidade apagada por outra pessoa enquanto a tela estava aberta
    document.getElementById('unit-modal').classList.remove('hidden');
    document.getElementById('unit-id').value   = u ? u.id : '';
    document.getElementById('unit-name').value = u ? u.name : '';
    document.getElementById('unit-whatsapp').value = u ? (u.whatsapp || '') : '';
    const t = document.getElementById('unit-modal-title');
    if (t) t.textContent = u ? 'Editar Unidade' : 'Nova Unidade';
}
function editUnit(id) { openUnitModal(id); }

function saveUnit() {
    const id = document.getElementById('unit-id').value;
    const n  = (document.getElementById('unit-name').value || '').trim().replace(/\s+/g, ' ');
    if (!n) return alert('Nome necessário');
    // Duas unidades com o mesmo nome confundem Estoque, relatórios e logs
    const repetida = inventoryData.find(u => u.id !== id && (u.name || '').trim().toLowerCase() === n.toLowerCase());
    if (repetida) return alert(`Já existe uma unidade chamada "${repetida.name}".`);
    // WhatsApp da unidade: vale pra todos os guichês dela (tela da unidade → Geral)
    const zap = (document.getElementById('unit-whatsapp')?.value || '').trim();
    if (id) {
        const u = inventoryData.find(x => x.id === id);
        if (!u) { closeModals(); renderUnits(); return alert('Esta unidade foi apagada por outra pessoa.'); }
        const antigo = u.name;
        u.name = n;
        u.whatsapp = zap;
        if (antigo !== n) {
            _propagarNomeUnidade(u, antigo, n);
            if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Unidade renomeada', `${antigo} → ${n}`, id);
        }
    } else {
        const nova = { id: _novoId(), name: n, computers: [], whatsapp: zap };
        inventoryData.push(nova);
        if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Unidade criada', n, nova.id);
    }
    saveToStorage(); closeModals(); renderUnits();
    // Editada de dentro da própria unidade: título e tela nova acompanham
    if (id && currentUnitId === id) {
        const tit = document.getElementById('current-unit-title');
        if (tit) tit.textContent = n;
        _uvAgendarRender();
    }
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

/* Excluir unidade: antes apagava o nó inteiro da unidade — celulares e
   periféricos que moravam nela sumiam do sistema, e os Templates ficavam
   marcados "em uso" num guichê que não existe mais. Agora faz o mesmo que
   Desvincular faz item a item: equipamento volta pro Estoque como Disponível;
   só guichês, Wi-Fi e licenças da unidade são apagados. */
function deleteUnit(id) {
    const u = inventoryData.find(x => x.id === id);
    if (!u) return;
    if (!confirm(`Excluir a unidade "${u.name}"?\n\nGuichês, Wi-Fi e licenças dela são apagados.\nHardware, periféricos e celulares NÃO: voltam pro Estoque como Disponíveis.`)) return;

    // Guichês: solta os Templates (e a licença deles) e devolve os periféricos
    (u.computers || []).forEach(c => { _soltarPresetsDoComp(u, c.id); _limparGuicheCompleto(u, c); });
    // Template marcado nesta unidade mas sem guichê válido: solta também
    (modelSettings.compPresets || []).forEach(p => {
        if (p && p.unitId === id) { p.unitId = ''; p.compId = ''; p.unitName = ''; p.compName = ''; }
    });
    // Tudo que ainda mora na unidade vai pro depósito do Estoque
    STOCK_EQUIP_KEYS.forEach(k => {
        const itens = (u[k] || []).filter(Boolean);
        itens.forEach(reg => {
            reg.status = 'disponivel';
            if (k === 'mobiles') { reg.number = ''; reg.user = ''; reg.wa_temp = false; }
            else { reg.manual = true; reg.sourceCompId = null; reg.sourceCompName = ''; reg.connType = ''; reg.ip = ''; reg.unitName = ''; }
            _stockStore()[k].push(reg);
        });
        u[k] = [];
    });

    inventoryData = inventoryData.filter(x => x.id !== id);
    if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Unidade excluída', `${u.name} — equipamentos devolvidos ao estoque`, id);
    saveToStorage(); saveSettings();
    if (currentUnitId === id) showUnitsView(); else renderUnits();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}
function saveSettings() { 
    DB.set('itSettings', modelSettings); 
}
function renderModelOptions() {
    populateSelect('per-printer', modelSettings.printer);
    populateSelect('per-label', modelSettings.label);
    populateSelect('per-thermal', modelSettings.thermal);
    populateSelect('per-webcam', modelSettings.webcam);
    populateSelect('per-tv', modelSettings.tv);
    
    // Atualiza também o preset de computadores se a função existir
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
}
function populateSelect(elementId, items) { const select = document.getElementById(elementId); if (!select) return; const currentValue = select.value; select.innerHTML = '<option value="">Nenhuma</option>'; if (items) { items.sort().forEach(item => { const opt = document.createElement('option'); opt.value = item; opt.textContent = item; select.appendChild(opt); }); } select.value = currentValue; }
let _modelModalCallback = null;

function openModelModal(title, label, defaultValue, callback) {
    document.getElementById('model-modal-title').textContent = title;
    document.getElementById('model-modal-label').textContent = label;
    document.getElementById('model-modal-input').value = defaultValue || '';
    _modelModalCallback = callback;
    document.getElementById('model-name-modal').classList.remove('hidden');
    setTimeout(() => document.getElementById('model-modal-input').select(), 80);
}

function closeModelModal() {
    document.getElementById('model-name-modal').classList.add('hidden');
    _modelModalCallback = null;
}

function confirmModelModal() {
    const val = document.getElementById('model-modal-input').value.trim();
    if (!val) return;
    if (_modelModalCallback) _modelModalCallback(val);
    closeModelModal();
}

function addNewModel(category) {
    const labels = { printer:'Impressora', label:'Etiquetadora', thermal:'Térmica', webcam:'Webcam', bio:'Leitor Biométrico', card:'Leitor de Cartão', tv:'TV' };
    openModelModal(
        `Novo Modelo — ${labels[category] || category}`,
        'Nome do Modelo',
        '',
        (name) => {
            if (!modelSettings[category]) modelSettings[category] = [];
            modelSettings[category].push(name);
            saveSettings();
            renderSettingsList();
            renderModelOptions();
        }
    );
}
function openSettings() {
    document.getElementById('settings-modal').classList.remove('hidden');
    renderSettingsList();
    renderCategoriasSettings();
}
// Webcam no guichê marca a autorização da Unimed sozinha (regra antiga que
// continua valendo). A caixa agora vem do cadastro, então é achada pela key.
function checkAutoUnimed() {
    const webcamVal = document.getElementById('per-webcam')?.value;
    const chk = document.querySelector('#plan-checks input[data-key="unimed"]');
    if (!chk) return;
    chk.checked = !!(webcamVal && webcamVal !== "");
    // Marcou/desmarcou por fora: acerta o "Selecionar todos" e a contagem
    if (typeof _uvSyncTodosConvenios === 'function') _uvSyncTodosConvenios();
}
// =============================================
// SISTEMA DE BACKUP E RESTAURAÇÃO (COMPLETO)
// =============================================

async function exportData() {
    if (!window._get || !window._ref || !window._db) {
        alert('Firebase ainda não está pronto. Aguarde e tente novamente.');
        return;
    }

    // Todos os paths do sistema
    const paths = [
        'itInventory', 'itSettings', 'itAccesses',
        'itEquipamentos', 'itCategoriasEquip',
        'itFabricantes', 'itFornecedores', 'itTiposEquip',
        'itCategoriasAcesso'
    ];

    // Cada caminho por si: se o usuário não pode ler um deles (regras do banco),
    // os outros saem do mesmo jeito.
    const snaps = await Promise.all(
        paths.map(p => window._get(window._ref(window._db, p)).catch(() => null))
    );

    const dados = {};
    paths.forEach((p, i) => { dados[p] = snaps[i] ? snaps[i].val() : null; });
    // Senhas dos guichês (itSenhas): entram no backup só para quem pode vê-las
    if (typeof window.invSenhasJuntar === 'function') {
        dados.itInventory = window.invSenhasJuntar('itInventory', dados.itInventory);
        dados.itSettings  = window.invSenhasJuntar('itSettings',  dados.itSettings);
    }

    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const ts  = `${pad(now.getDate())}/${pad(now.getMonth()+1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

    const fullBackup = {
        _meta: {
            versao:   '3.0',
            geradoEm: ts,
            sistema:  'Inventário TI — LAMIC'
        },
        // Dados principais
        inventory:        dados.itInventory        || inventoryData,
        settings:         dados.itSettings         || modelSettings,
        accesses:         dados.itAccesses         || globalAccessData,
        // Equipamentos e suas listas de configuração
        equipamentos:     dados.itEquipamentos     || {},
        categoriasEquip:  dados.itCategoriasEquip  || {},
        fabricantes:      dados.itFabricantes      || [],
        fornecedores:     dados.itFornecedores     || [],
        tiposEquip:       dados.itTiposEquip       || [],
        // Grupos dos Acessos (o antigo Setor/Categoria — js/inv_grupos.js)
        categoriasAcesso: dados.itCategoriasAcesso || categoriasAcesso
    };

    // Contagem para informação ao usuário
    const totalEquip = Object.keys(fullBackup.equipamentos).length;
    const totalUnid  = Array.isArray(fullBackup.inventory)
        ? fullBackup.inventory.length
        : Object.keys(fullBackup.inventory || {}).length;

    console.log(`[Backup] ${totalUnid} unidades · ${totalEquip} equipamentos · ${fullBackup.fabricantes.length} fabricantes · ${fullBackup.fornecedores.length} fornecedores`);

    const dataStr = JSON.stringify(fullBackup, null, 2);
    const blob    = new Blob([dataStr], { type: 'application/json' });
    const url     = URL.createObjectURL(blob);
    const fmtDate = `${pad(now.getDate())}-${pad(now.getMonth()+1)}-${now.getFullYear()}`;

    const a = document.createElement('a');
    a.href     = url;
    a.download = `Backup_Inventario_TI_${fmtDate}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function triggerImport() {
    // Finge um clique no botão invisível do HTML
    document.getElementById('import-file').click();
}

function importData(inputElement) {
    const file = inputElement.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function (ev) {
        try {
            const d = JSON.parse(ev.target.result);

            // Formato legado: array puro = só inventário
            if (Array.isArray(d)) {
                if (!confirm('Formato legado detectado.\nEsse backup contém apenas Unidades/Inventário.\nDeseja restaurar mesmo assim?')) return;
                DB.set('itInventory', d);
                alert('Inventário restaurado! O sistema será reiniciado.');
                window.location.reload();
                return;
            }

            if (!d.inventory && !d.equipamentos && !d.accesses && !d.fabricantes) {
                alert('Arquivo inválido: não é um backup reconhecido do sistema.');
                return;
            }

            const meta   = d._meta ? `\nGerado em: ${d._meta.geradoEm} · Versão ${d._meta.versao}` : '';
            const countInv  = Array.isArray(d.inventory)    ? d.inventory.length    : Object.keys(d.inventory    ||{}).length;
            const countAcc  = Array.isArray(d.accesses)     ? d.accesses.length     : Object.keys(d.accesses     ||{}).length;
            const countEquip= Object.keys(d.equipamentos    ||{}).length;
            const countCat  = Object.keys(d.categoriasEquip ||{}).length;
            const countFab  = (d.fabricantes  ||[]).length;
            const countFor  = (d.fornecedores ||[]).length;
            const countTip  = (d.tiposEquip   ||[]).length;
            const countGru  = Array.isArray(d.categoriasAcesso) ? d.categoriasAcesso.length : Object.keys(d.categoriasAcesso || {}).length;

            const resumo = [
                d.inventory       ? `• ${countInv} unidades/computadores` : '',
                d.settings        ? '• Modelos e Templates (impressoras, webcams, etc.)' : '',
                d.accesses        ? `• ${countAcc} acessos corporativos` : '',
                d.equipamentos    ? `• ${countEquip} equipamentos` : '',
                d.categoriasEquip ? `• ${countCat} categorias de equipamentos` : '',
                d.fabricantes     ? `• ${countFab} fabricantes` : '',
                d.fornecedores    ? `• ${countFor} fornecedores` : '',
                d.tiposEquip      ? `• ${countTip} tipos/subtipos` : '',
                d.categoriasAcesso ? `• ${countGru} grupos de acessos` : ''
            ].filter(Boolean).join('\n');

            if (!confirm(`RESTAURAÇÃO DE BACKUP${meta}\n\nConteúdo:\n${resumo}\n\nTodos os dados atuais serão substituídos. Continuar?`)) return;

            const ops = [];
            if (d.inventory)       ops.push(DB.set('itInventory',       d.inventory));
            if (d.settings)        ops.push(DB.set('itSettings',        d.settings));
            if (d.accesses)        ops.push(DB.set('itAccesses',        d.accesses));
            if (d.equipamentos)    ops.push(DB.set('itEquipamentos',    d.equipamentos));
            if (d.categoriasEquip) ops.push(DB.set('itCategoriasEquip', d.categoriasEquip));
            if (d.fabricantes)     ops.push(DB.set('itFabricantes',     d.fabricantes));
            if (d.fornecedores)    ops.push(DB.set('itFornecedores',    d.fornecedores));
            if (d.tiposEquip)      ops.push(DB.set('itTiposEquip',      d.tiposEquip));
            // Backup antigo (sem grupos) não apaga os grupos atuais
            if (d.categoriasAcesso) ops.push(DB.set('itCategoriasAcesso', d.categoriasAcesso));

            Promise.all(ops)
                .then(() => { alert('Backup restaurado com sucesso! O sistema será reiniciado.'); window.location.reload(); })
                .catch(err => { alert('Erro ao restaurar: ' + err.message); console.error(err); });

        } catch (err) {
            alert('Erro critico: O arquivo nao e um backup valido.\n' + err.message);
            console.error(err);
        }
        inputElement.value = '';
    };
    reader.readAsText(file);
}
function showUnitsView() { 
    const b = document.getElementById('btn-nav-units'); if(b) { document.querySelectorAll('.sidebar-nav .nav-item').forEach(x=>x.classList.remove('active')); b.classList.add('active'); }
    // 1. NOVO: Fecha qualquer modal aberto (Ajustes, Novo PC, etc) ao clicar no menu
    closeModals();

    // 2. Mostra Unidades
    document.getElementById('units-view').classList.remove('hidden');
    document.getElementById('units-view').classList.add('active');
    
    // 3. Esconde as outras
    ['computers-view','accesses-view','equip-view','estoque-view'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.classList.add('hidden'); el.classList.remove('active'); }
    });

    document.getElementById('accesses-view').classList.add('hidden');
    document.getElementById('accesses-view').classList.remove('active');

    const evH = document.getElementById('equip-view');
    if (evH) { evH.classList.add('hidden'); evH.classList.remove('active'); }

    // 4. Atualiza botão lateral (null-safe — .sidebar-menu não existe na versão atual)
    document.querySelectorAll('.side-btn').forEach(b => b.classList.remove('active'));
    const _sideFirst = document.querySelector('.sidebar-menu button:nth-child(1)');
    if (_sideFirst) _sideFirst.classList.add('active');
    
    currentUnitId = null; 
    renderUnits(); 
    updateDashboard(); 
}
function showComputersView(unitId) {
    closeModals(); // garante que nenhum modal fique com z-index > sidebar bloqueando o Home
    currentUnitId = unitId;
    const unit = inventoryData.find(u => u.id === unitId);
    if (!unit) return;
    
    document.getElementById('current-unit-title').textContent = unit.name; 
    
    // Limpa a memória das gavetas para evitar conflitos
    unitToggleStates = {}; 

    // Limpa a pesquisa ao entrar
    const searchInput = document.getElementById('unit-search-input');
    if (searchInput) { 
        searchInput.value = ''; 
    }

    // Garante que todas as gavetas comecem ABERTAS e prontas para uso
    document.querySelectorAll('.collapsible-body').forEach(body => {
        body.classList.remove('closed');
    });
    
    // Vira as setinhas (ícones) para a posição de aberto
    document.querySelectorAll('.toggle-icon').forEach(icon => {
        icon.classList.remove('rotated');
    });

    toggleView('computers-view', 'units-view'); 
    
    // Agora sim, filtra os itens e desenha
    if (searchInput) filterUnitItems();
    renderComputers(); 
}
function toggleView(showId, hideId) { document.getElementById(showId).classList.add('active'); document.getElementById(showId).classList.remove('hidden'); document.getElementById(hideId).classList.add('hidden'); document.getElementById(hideId).classList.remove('active'); }
function sortUnits(order) { const cmp = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }); inventoryData.sort((a, b) => order === 'asc' ? cmp(a, b) : cmp(b, a)); renderUnits(); }
function sortComputers(order) { const unit = inventoryData.find(u => u.id === currentUnitId); if (!unit) return; unit.computers.sort((a, b) => order === 'asc' ? _pcCompare(a, b) : _pcCompare(b, a)); renderComputers(); }
// =============================================
// NOVO: Função de Filtro de Itens da Unidade
// =============================================
// =============================================
// FILTRO DE BUSCA DENTRO DA UNIDADE
// =============================================

function filterUnitItems() {
    const query = document.getElementById('unit-search-input').value.toLowerCase();
    
    // Seleciona todas as gavetas (toggles) que existem dentro do ecrã de detalhes da unidade
    const bodies = document.querySelectorAll('#computers-view .collapsible-body');

    bodies.forEach(body => {
        // Pega todas as linhas de tabela que estão dentro desta gaveta específica
        const rows = body.querySelectorAll('tbody tr');
        let hasVisibleRow = false;

        // Verifica linha por linha
        rows.forEach(row => {
            const text = row.textContent.toLowerCase();
            if (text.includes(query)) {
                row.style.display = '';
                hasVisibleRow = true;
            } else {
                row.style.display = 'none';
            }
        });

        // O cabeçalho (a barra azul) fica sempre logo antes do conteúdo
        const header = body.previousElementSibling;
        
        if (query !== "") {
            // Se estou a pesquisar e achei algo aqui dentro...
            if (hasVisibleRow) {
                body.classList.remove('closed'); // Abre a gaveta à força para mostrar o resultado
                if (header) {
                    header.style.display = 'flex';   // Mostra o título da categoria
                    const icon = header.querySelector('.toggle-icon');
                    if(icon) icon.classList.remove('rotated');
                }
            } else {
                // Se não achei nada aqui, escondo a categoria inteira para não sujar o ecrã
                body.classList.add('closed');
                if (header) header.style.display = 'none';   
            }
        } else {
            // Se o campo de pesquisa estiver vazio (limpo), volta a mostrar todos os títulos
            if (header) header.style.display = 'flex';
            
            // E aqui a MÁGICA: volta a aplicar a nossa "memória" de gavetas
            if (unitToggleStates[body.id]) {
                body.classList.add('closed');
                if (header) {
                    const icon = header.querySelector('.toggle-icon');
                    if(icon) icon.classList.add('rotated');
                }
            } else {
                body.classList.remove('closed');
                if (header) {
                    const icon = header.querySelector('.toggle-icon');
                    if(icon) icon.classList.remove('rotated');
                }
            }
        }
    });
}
// (Atalho ESC: tratado num único handler hierárquico junto de closeModals() —
// fecha 1 popup por tecla, do mais "de cima" pro mais "de baixo", e nunca
// navega de tela sozinho.)

// Variável Global para os Acessos
globalAccessData = [];
accessToggleStates = {};

/* ══════════════════════════════════════════════════════════════
   CONVÊNIOS
   Eram 3 fixos no código (Unimed, Issec, Hapvida), com a bolinha e a cor
   escritas no CSS. Agora vivem em itConvenios ({key, nome, sigla, cor}) e
   dá pra cadastrar quantos quiser: o nome entra, a bolinha sai da primeira
   letra dele e a cor é escolhida na hora.

   Cada guichê guarda em comp.plans as KEYS dos convênios que autoriza —
   por isso as keys dos três antigos ('unimed', 'issec', 'hapvida') são
   mantidas na semeadura: o que já está cadastrado continua valendo.
   ══════════════════════════════════════════════════════════════ */
let convenios = [];
// Vira true quando o nó itConvenios responde — antes disso, lista vazia
// significa "ainda não carregou", não "não existe nada cadastrado".
let _conveniosCarregado = false;

// Cores prontas oferecidas no modal (a paleta livre fica no input color)
const CORES_CONVENIO = [
    '#00995d', '#1d4ed8', '#f97316', '#0369a1', '#0f766e',
    '#15803d', '#a16207', '#b45309', '#b91c1c', '#9333ea',
    '#be185d', '#7c3aed', '#0891b2', '#ca8a04', '#334155'
];

/* Equipamentos que um convênio pode EXIGIR do guichê. É o que liga a
   autorização ao periférico: desmarcar todos os convênios que exigem um
   tipo faz aquele equipamento voltar pro Estoque (ver _perifSemConvenio).
   Só esses dois tipos entram na regra. */
const PERIF_EXIGIVEIS = ['webcam', 'bio'];

// Cadastro inicial. Os três primeiros REPETEM as keys antigas de propósito.
// `exige`: Unimed atende com webcam E com leitor; Issec e Hapvida, só leitor.
const CONVENIOS_PADRAO = [
    { key: 'unimed',      nome: 'UNIMED',       cor: '#00995d', exige: ['webcam', 'bio'] },
    { key: 'issec',       nome: 'ISSEC',        cor: '#1d4ed8', exige: ['bio'] },
    { key: 'hapvida',     nome: 'HAPVIDA',      cor: '#f97316', exige: ['bio'] },
    { key: 'saudecaixa',  nome: 'SAÚDE CAIXA',  cor: '#0369a1' },
    { key: 'camed',       nome: 'CAMED',        cor: '#0f766e' },
    { key: 'cassi',       nome: 'CASSI',        cor: '#15803d' },
    { key: 'fachesf',     nome: 'FACHESF',      cor: '#a16207' },
    { key: 'famed',       nome: 'FAMED',        cor: '#b45309' },
    { key: 'geap',        nome: 'GEAP',         cor: '#b91c1c' },
    { key: 'sulamerica',  nome: 'SULAMÉRICA',   cor: '#9333ea' },
    { key: 'postalsaude', nome: 'POSTAL SAÚDE', cor: '#be185d' },
    { key: 'amil',        nome: 'AMIL',         cor: '#7c3aed' },
    { key: 'assefaz',     nome: 'ASSEFAZ',      cor: '#0891b2' },
    { key: 'bradesco',    nome: 'BRADESCO',     cor: '#ca8a04' },
    { key: 'cafaz',       nome: 'CAFAZ',        cor: '#334155' }
];

// Bolinha do convênio = primeira letra do nome (sem acento, maiúscula)
function _siglaConvenio(nome) {
    const limpo = String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
    return (limpo.charAt(0) || '?').toUpperCase();
}

// Key a partir do nome: minúsculas, sem acento e sem nada que não seja letra
// ou número (os caracteres que o Firebase recusa em chave ficam de fora).
function _keyConvenio(nome) {
    return String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Semeia o cadastro com a lista padrão. Idempotente: só adiciona o que falta,
// então convênio renomeado ou com cor trocada não volta atrás.
function semearConvenios() {
    // TRAVA: só semeia depois que itConvenios realmente respondeu — sem isto,
    // o primeiro render gravaria os padrões por cima do que já existe (mesmo
    // bug que as Categorias de Acesso tiveram).
    if (!_conveniosCarregado) return false;

    let changed = false;
    CONVENIOS_PADRAO.forEach(p => {
        const atual = convenios.find(c => c && c.key === p.key);
        if (!atual) {
            convenios.push({
                key: p.key, nome: p.nome, sigla: _siglaConvenio(p.nome), cor: p.cor,
                exige: p.exige || [], exigeDef: true
            });
            changed = true;
            return;
        }
        /* Cadastro que veio de antes do campo `exige`: recebe a exigência
           padrão UMA vez. A marca `exigeDef` é necessária porque o Firebase
           não guarda array vazio — sem ela, convênio que o TI deixou "não
           exige nada" voltaria a exigir a cada carga. */
        if (!atual.exigeDef) {
            atual.exige = p.exige || [];
            atual.exigeDef = true;
            changed = true;
        }
    });
    // Key que algum guichê usa mas que não tem cadastro: entra com cor neutra
    // pra não virar autorização invisível.
    const keys = new Set(convenios.map(c => c && c.key));
    inventoryData.forEach(u => (u.computers || []).forEach(c => {
        (Array.isArray(c && c.plans) ? c.plans : []).forEach(k => {
            if (!k || keys.has(k)) return;
            convenios.push({ key: k, nome: String(k).toUpperCase(), sigla: _siglaConvenio(k), cor: '#334155', exige: [], exigeDef: true });
            keys.add(k);
            changed = true;
        });
    }));
    if (changed) DB.set('itConvenios', convenios);
    return changed;
}

/* Caixas de "Autorizações" do formulário do guichê. Eram 3 <label> fixos no
   HTML; agora saem do cadastro, então convênio novo aparece aqui sozinho.
   `marcadas` é o comp.plans do guichê (array de keys). */
function _montarChecksConvenios(marcadas) {
    const box = document.getElementById('plan-checks');
    if (!box) return;
    const sel = new Set(Array.isArray(marcadas) ? marcadas : []);
    const lista = _conveniosOrdenados();
    if (!lista.length) {
        box.innerHTML = '<span class="plan-checks-vazio">Nenhum convênio cadastrado. Cadastre no Dashboard da unidade.</span>';
        return;
    }
    const itens = lista.map(c => `
        <label class="chk-item">
            <input type="checkbox" data-key="${_uvEsc(c.key)}"${sel.has(c.key) ? ' checked' : ''} onchange="_uvSyncTodosConvenios()">
            <span class="plan-chk-bola" style="background:${_uvEsc(c.cor || '#334155')}">${_uvEsc(c.sigla || _siglaConvenio(c.nome))}</span>
            ${_uvEsc(c.nome)}
        </label>`).join('');
    box.innerHTML = `
        <label class="chk-item plan-chk-todos" title="Marca ou desmarca todos os convênios de uma vez">
            <input type="checkbox" id="plan-todos" onchange="_uvMarcarTodosConvenios(this.checked)">
            <span>Selecionar todos</span>
            <small id="plan-todos-n"></small>
        </label>
        <div class="plan-chk-lista">${itens}</div>`;
    _uvSyncTodosConvenios();
}

/* "Selecionar todos" das Autorizações: clicar marcado desmarca tudo,
   desmarcado marca tudo. */
function _uvMarcarTodosConvenios(marcar) {
    document.querySelectorAll('#plan-checks input[data-key]').forEach(i => { i.checked = !!marcar; });
    _uvSyncTodosConvenios();
}

/* Mantém o "Selecionar todos" coerente com as caixas: marcar as 15 na mão
   também liga ele, e parcial fica no estado indeterminado (tracinho). */
function _uvSyncTodosConvenios() {
    const itens = Array.from(document.querySelectorAll('#plan-checks input[data-key]'));
    const marcados = itens.filter(i => i.checked).length;
    const cont = document.getElementById('plan-todos-n');
    if (cont) cont.textContent = `${marcados} de ${itens.length}`;
    const todos = document.getElementById('plan-todos');
    if (!todos) return;
    todos.checked = itens.length > 0 && marcados === itens.length;
    todos.indeterminate = marcados > 0 && marcados < itens.length;
}

// Lista ordenada por nome — é o que todas as telas usam.
function _conveniosOrdenados() {
    return convenios.filter(c => c && c.key)
        .slice()
        .sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR'));
}
function _convenioPorKey(key) {
    return convenios.find(c => c && c.key === key) || null;
}
/* Periféricos que o guichê TEM mas que nenhum convênio marcado exige mais.
   A exigência vem do cadastro do convênio (campo `exige`), não de nome fixo
   no código — convênio novo já entra na regra sozinho.

   Exemplo com o cadastro padrão (Unimed exige webcam+leitor; Issec e
   Hapvida, só leitor):
     · desmarcar Unimed e deixar Issec → a webcam volta (só a Unimed usava),
       o leitor fica (o Issec ainda precisa dele);
     · desmarcar os três → o leitor volta também. */
function _perifSemConvenio(compLike, plans) {
    const exigidos = new Set();
    (plans || []).forEach(k => {
        const c = _convenioPorKey(k);
        (Array.isArray(c && c.exige) ? c.exige : []).forEach(t => exigidos.add(t));
    });
    const out = [];
    PERIF_EXIGIVEIS.forEach(type => {
        if (exigidos.has(type)) return;
        // Se NENHUM convênio cadastrado exige esse tipo, ele não tem nada a
        // ver com convênio — fica onde está.
        if (!convenios.some(c => Array.isArray(c.exige) && c.exige.includes(type))) return;
        const modelo = compLike[PERIF_FIELD[type]] || (type === 'bio' ? compLike.bio_reader : '') || '';
        if (!modelo) return;
        out.push({ type, modelo });
    });
    return out;
}

/* O contrário de _perifSemConvenio: convênio MARCADO que exige equipamento
   que o guichê não tem. É só aviso, não impedimento — dá pra registrar a
   autorização antes do equipamento chegar. */
function _perifFaltando(compLike, plans) {
    const out = [];
    PERIF_EXIGIVEIS.forEach(type => {
        const temEquip = !!(compLike[PERIF_FIELD[type]] || (type === 'bio' ? compLike.bio_reader : ''));
        if (temEquip) return;
        const quem = (plans || []).map(k => _convenioPorKey(k))
            .filter(c => c && Array.isArray(c.exige) && c.exige.includes(type));
        if (!quem.length) return;
        out.push({ type, convenios: quem });
    });
    return out;
}

/* ── Pop-up de aviso: autorizações x equipamento do guichê ────────
   Fica POR CIMA do modal do guichê (o formulário continua aberto atrás,
   porque é dele que saveComputer lê os dados). "Voltar e ajustar" só fecha
   o aviso; "Salvar" chama saveComputer(true), que pula a checagem. */
function _uvAvisoGuiche(faltando, devolver) {
    // Falta de equipamento TRAVA o save; devolução só pede confirmação.
    const bloqueado = faltando.length > 0;

    const blocoFalta = !faltando.length ? '' : `
        <div class="uv-avg-bloco uv-avg-falta">
            <div class="uv-avg-bloco-tit"><i class="ph ph-prohibit"></i> Falta equipamento obrigatório</div>
            ${faltando.map(f => `
                <div class="uv-avg-item">
                    <span class="uv-avg-item-ico"><i class="ph ${escHTML(TIPO_ICON[f.type] || 'ph-plug')}"></i></span>
                    <div class="uv-avg-item-txt">
                        <strong>${_uvEsc(TIPO_LABEL[f.type])}</strong>
                        <small>Exigido por ${f.convenios.map(c => `<b>${_uvEsc(c.nome)}</b>`).join(', ')} — este guichê não tem.</small>
                    </div>
                </div>`).join('')}
            <p class="uv-avg-nota">Para salvar, faça uma das duas: <b>vincule o equipamento</b> em Periféricos (botão Selecionar),
                ou <b>desmarque o convênio</b> que exige ele nas Autorizações.</p>
        </div>`;

    const blocoVolta = !devolver.length ? '' : `
        <div class="uv-avg-bloco uv-avg-volta">
            <div class="uv-avg-bloco-tit"><i class="ph ph-arrow-u-up-left"></i> Volta pro Estoque</div>
            ${devolver.map(x => `
                <div class="uv-avg-item">
                    <span class="uv-avg-item-ico"><i class="ph ${escHTML(TIPO_ICON[x.type] || 'ph-plug')}"></i></span>
                    <div class="uv-avg-item-txt">
                        <strong>${_uvEsc(TIPO_LABEL[x.type])} — ${_uvEsc(x.modelo)}</strong>
                        <small>Nenhum convênio marcado neste guichê precisa mais ${x.type === 'webcam' ? 'dela' : 'dele'}.</small>
                    </div>
                </div>`).join('')}
            <p class="uv-avg-nota">${bloqueado
                ? `Quando o guichê puder ser salvo, ${devolver.length > 1 ? 'eles saem' : 'ele sai'} e ${devolver.length > 1 ? 'ficam' : 'fica'} <b>Disponível</b> no Estoque.`
                : `Ao salvar, ${devolver.length > 1 ? 'eles saem' : 'ele sai'} do guichê e ${devolver.length > 1 ? 'ficam' : 'fica'} <b>Disponível</b> no Estoque. Dá pra vincular de novo depois.`}</p>
        </div>`;

    // Bloqueado não tem botão de salvar — a única saída é voltar e ajustar.
    const acoes = bloqueado
        ? `<button class="btn-primary" onclick="_uvFecharModal('uv-aviso-guiche-modal')"><i class="ph ph-arrow-left"></i> Voltar e ajustar</button>`
        : `<button class="btn-secondary" onclick="_uvFecharModal('uv-aviso-guiche-modal')"><i class="ph ph-arrow-left"></i> Voltar e ajustar</button>
           <button class="btn-primary" onclick="_uvConfirmarSalvarGuiche()"><i class="ph ph-arrow-u-up-left"></i> Salvar e devolver ao Estoque</button>`;

    const m = invJanela({
        id: 'uv-aviso-guiche-modal', tamanho: 'p', classe: 'uv-avg-box',
        titulo: bloqueado ? 'Não é possível salvar' : 'Confira antes de salvar',
        sub: bloqueado
            ? 'Este guichê atende convênio que exige equipamento que ele não tem. Nada foi salvo.'
            : 'As autorizações deste guichê e os equipamentos dele não estão batendo.',
        extras: bloqueado ? '<span class="jan-etq jan-etq-erro">Bloqueado</span>' : '<span class="jan-etq">Atenção</span>',
        fechar: "_uvFecharModal('uv-aviso-guiche-modal')",
        conteudo: `<div class="uv-avg-body">${blocoFalta}${blocoVolta}</div>`,
        acoes
    });
    m.classList.add('uv-avg-modal');   // fica por cima do modal do guichê
}

function _uvConfirmarSalvarGuiche() {
    _uvFecharModal('uv-aviso-guiche-modal');
    saveComputer(true);
}

/* Devolve UM periférico do guichê pro depósito do Estoque como Disponível,
   e limpa os campos dele no guichê. Mesma mecânica de esvaziar um guichê
   (_limparGuicheCompleto), só para um tipo. */
function _devolverPerifParaEstoque(unit, comp, type, motivo) {
    const arrKey = PERIF_ARRAY_KEY[type];
    const reg = _acharPerifericoVinculado(arrKey, comp.id);
    if (reg) {
        reg.manual = true; reg.sourceCompId = null; reg.sourceCompName = '';
        reg.status = 'disponivel'; reg.connType = ''; reg.ip = ''; reg.unitName = '';
        const loc = _acharRegistroGlobal(arrKey, reg.id);
        if (loc && loc.unit) { loc.arr.splice(loc.idx, 1); _stockStore()[arrKey].push(reg); }
        if (typeof registrarLog === 'function') {
            registrarLog(reg.serial, type, `${TIPO_LABEL[type]} devolvido(a) ao estoque`, motivo, unit ? unit.id : '');
        }
    }
    const f = PERIF_FIELD[type];
    comp[f] = ''; comp[f + '_type'] = ''; comp['ip_' + type] = ''; comp['host_' + type] = '';
    if (type === 'bio') comp.bio_reader = '';   // campo legado da versão antiga
    return reg;
}

/* Quadradinho de convênio — grade de 3 por linha. Um só desenho para as
   duas telas: no Dashboard é botão (abre o cadastro) e mostra em quantos
   guichês da unidade o convênio é atendido; na ficha do guichê é só
   mostruário dos que aquele guichê atende.
   opts: { n, off, onclick, title } */
function _uvTileConvenio(c, opts) {
    const o = opts || {};
    const tag = o.onclick ? 'button' : 'div';
    return `<${tag} class="uv-cvt${o.onclick ? ' uv-cvt-btn' : ''}${o.off ? ' uv-cvt-off' : ''}"` +
        `${o.onclick ? ` onclick="${escHTML(o.onclick)}"` : ''} title="${_uvEsc(o.title || c.nome)}">
        <span class="uv-cvt-logo" style="background:${_uvEsc(c.cor || '#334155')}">${_uvEsc(c.sigla || _siglaConvenio(c.nome))}</span>
        <span class="uv-cvt-nome">${_uvEsc(c.nome)}</span>
        ${o.n != null ? `<span class="uv-cvt-n${o.n ? '' : ' zero'}">${escHTML(o.n)}</span>` : ''}
    </${tag}>`;
}

// Convênios que um guichê autoriza, na ordem do cadastro
function _conveniosDoGuiche(comp) {
    const plans = Array.isArray(comp && comp.plans) ? comp.plans : [];
    if (!plans.length) return [];
    return _conveniosOrdenados().filter(c => plans.includes(c.key));
}

/* ── Cadastrar / editar convênio (nome + cor) ──────────────────────
   Chamado pelo botão "Adicionar" do card de Convênios do Dashboard. A
   bolinha não é escolhida: sai sempre da primeira letra do nome. */
function _uvAbrirConvenio(key) {
    const c = key ? _convenioPorKey(key) : null;

    const cor = (c && c.cor) || CORES_CONVENIO[0];
    const exige = Array.isArray(c && c.exige) ? c.exige : [];
    const swatches = CORES_CONVENIO.map(x =>
        `<button type="button" class="uv-cv-sw${x === cor ? ' sel' : ''}" style="background:${escHTML(x)}" data-cor="${escHTML(x)}"
            onclick="_uvEscolherCorConvenio('${escJSAttr(x)}')" title="${escHTML(x)}"></button>`).join('');
    invJanela({
        id: 'uv-convenio-modal', tamanho: 'p',
        titulo: c ? 'Editar convênio' : 'Novo convênio',
        fechar: "_uvFecharModal('uv-convenio-modal')",
        conteudo: `
        <input type="hidden" id="uv-cv-key" value="${_uvEsc(c ? c.key : '')}">
        <div class="form-group">
            <label>Nome do convênio</label>
            <input type="text" id="uv-cv-nome" placeholder="Ex: POSTAL SAÚDE" value="${_uvEsc(c ? c.nome : '')}"
                   oninput="_uvPreverConvenio()" autocomplete="off">
        </div>
        <div class="form-group">
            <label>Cor da bolinha</label>
            <div class="uv-cv-swatches" id="uv-cv-swatches">${swatches}</div>
            <div class="uv-cv-cor-linha">
                <input type="color" id="uv-cv-cor" value="${escHTML(cor)}" oninput="_uvPreverConvenio()">
                <span>Escolha uma cor pronta ou personalize aqui.</span>
            </div>
        </div>
        <div class="form-group">
            <label>Para atender, o guichê precisa de</label>
            <div class="checkbox-group uv-cv-exige">
                <label class="chk-item"><input type="checkbox" id="uv-cv-webcam"${exige.includes('webcam') ? ' checked' : ''}> <i class="ph ph-webcam"></i> Webcam</label>
                <label class="chk-item"><input type="checkbox" id="uv-cv-bio"${exige.includes('bio') ? ' checked' : ''}> <i class="ph ph-fingerprint"></i> Leitor biométrico</label>
            </div>
            <p class="uv-nota">Ao desmarcar este convênio num guichê, o equipamento marcado aqui volta pro Estoque —
                mas só se nenhum outro convênio do guichê também precisar dele.</p>
        </div>
        <div class="form-group">
            <label>Como vai aparecer</label>
            <div class="uv-conv" id="uv-cv-previa"></div>
            <p class="uv-nota">A bolinha é a primeira letra do nome — muda junto com ele.</p>
        </div>
        <div class="modal-actions">
            ${c ? `<button class="btn-secondary uv-btn-perigo" onclick="_uvExcluirConvenio('${_uvJs(c.key)}')"><i class="ph ph-trash"></i> Excluir</button>` : ''}
            <button class="btn-secondary" onclick="_uvFecharModal('uv-convenio-modal')">Cancelar</button>
            <button class="btn-primary" onclick="_uvSalvarConvenio()"><i class="ph ph-check"></i> Salvar</button>
        </div>`
    });
    _uvPreverConvenio();
    setTimeout(() => document.getElementById('uv-cv-nome')?.focus(), 50);
}

function _uvEscolherCorConvenio(cor) {
    const campo = document.getElementById('uv-cv-cor');
    if (campo) campo.value = cor;
    document.querySelectorAll('#uv-cv-swatches .uv-cv-sw')
        .forEach(b => b.classList.toggle('sel', b.dataset.cor === cor));
    _uvPreverConvenio();
}

// Prévia ao vivo: bolinha com a 1ª letra na cor escolhida
function _uvPreverConvenio() {
    const previa = document.getElementById('uv-cv-previa');
    if (!previa) return;
    const nome = (document.getElementById('uv-cv-nome')?.value || '').trim();
    const cor  = document.getElementById('uv-cv-cor')?.value || CORES_CONVENIO[0];
    previa.innerHTML =
        `<span class="uv-conv-logo" style="background:${_uvEsc(cor)}">${_uvEsc(_siglaConvenio(nome))}</span>` +
        `<span class="uv-conv-nome">${nome ? _uvEsc(nome) : '<i class="uv-vazio">sem nome</i>'}</span>`;
}

function _uvSalvarConvenio() {
    const keyAtual = document.getElementById('uv-cv-key').value;
    const nome = (document.getElementById('uv-cv-nome').value || '').trim();
    const cor  = document.getElementById('uv-cv-cor').value || CORES_CONVENIO[0];
    if (!nome) return alert('Informe o nome do convênio.');

    const key = keyAtual || _keyConvenio(nome);
    if (!key) return alert('O nome precisa ter pelo menos uma letra ou número.');

    // Nome repetido (ignorando o próprio registro em edição)
    const repetido = convenios.some(c => c && c.key !== keyAtual &&
        String(c.nome || '').toLowerCase() === nome.toLowerCase());
    if (repetido) return alert(`Já existe um convênio chamado "${nome}".`);
    if (!keyAtual && _convenioPorKey(key)) return alert(`Já existe um convênio com esse nome.`);

    // Equipamento que o guichê precisa ter pra atender este convênio
    const exige = [];
    if (document.getElementById('uv-cv-webcam')?.checked) exige.push('webcam');
    if (document.getElementById('uv-cv-bio')?.checked) exige.push('bio');

    const existente = keyAtual ? _convenioPorKey(keyAtual) : null;
    if (existente) {
        // A key NÃO muda ao renomear: é ela que os guichês guardam em plans.
        existente.nome = nome; existente.cor = cor; existente.sigla = _siglaConvenio(nome);
        existente.exige = exige; existente.exigeDef = true;
    } else {
        convenios.push({ key, nome, sigla: _siglaConvenio(nome), cor, exige, exigeDef: true });
    }
    DB.set('itConvenios', convenios);
    if (typeof registrarLog === 'function') {
        const quais = exige.map(t => TIPO_LABEL[t] || t).join(' e ');
        registrarLog('', 'guiche', existente ? 'Convênio editado' : 'Convênio cadastrado',
            `${nome}${quais ? ` · exige ${quais}` : ''}`);
    }
    _uvFecharModal('uv-convenio-modal');
    _uvRender();
    if (typeof renderUnits === 'function') renderUnits();
    renderConveniosConfig();   // Configurações › Convênios mostra o mesmo cadastro
}

// Excluir tira o convênio do cadastro E a autorização dele de todo guichê —
// sem isso o guichê ficaria com uma key que não existe mais.
function _uvExcluirConvenio(key) {
    const c = _convenioPorKey(key);
    if (!c) return;
    let usos = 0;
    inventoryData.forEach(u => (u.computers || []).forEach(x => {
        if (Array.isArray(x.plans) && x.plans.includes(key)) usos++;
    }));
    const aviso = usos
        ? `\n\nAtenção: ${usos} guichê(s) autorizam este convênio hoje. A autorização sai deles também.`
        : '';
    if (!confirm(`Excluir o convênio "${c.nome}"?${aviso}`)) return;

    convenios = convenios.filter(x => x && x.key !== key);
    if (usos) {
        inventoryData.forEach(u => (u.computers || []).forEach(x => {
            if (Array.isArray(x.plans)) x.plans = x.plans.filter(k => k !== key);
        }));
        saveToStorage();
    }
    DB.set('itConvenios', convenios);
    if (typeof registrarLog === 'function') {
        registrarLog('', 'guiche', 'Convênio excluído', `${c.nome}${usos ? ` — saiu de ${usos} guichê(s)` : ''}`);
    }
    _uvFecharModal('uv-convenio-modal');
    _uvRender();
    if (typeof renderUnits === 'function') renderUnits();
    renderConveniosConfig();   // Configurações › Convênios mostra o mesmo cadastro
}

/* ══════════════════════════════════════════════════════════════
   SETORES / CATEGORIAS DE ACESSOS
   As pastas da Gestão de Acessos eram uma lista fixa no código, sem
   como criar, renomear, excluir ou trocar cor. Agora vivem em
   itCategoriasAcesso ({id, nome, cor}) e o render dos Acessos lê daqui.
   ══════════════════════════════════════════════════════════════ */
let categoriasAcesso = [];
// Vira true quando o nó itCategoriasAcesso responde — antes disso, lista vazia
// significa "ainda não carregou", não "não existe nada cadastrado".
let _catAcessoCarregado = false;

// Cores prontas oferecidas no modal (a paleta livre fica no input color)
const CORES_CATEGORIA_ACESSO = [
    '#0b1a33', '#0369a1', '#0e7490', '#0f766e', '#15803d',
    '#a16207', '#b45309', '#b91c1c', '#9333ea', '#be185d', '#334155'
];

// Pastas que já existiam fixas no código — viram o cadastro inicial
const CATEGORIAS_ACESSO_PADRAO = [
    { nome: 'Administrativo',             cor: '#0b1a33' },
    { nome: 'Biomedicos',                 cor: '#0369a1' },
    { nome: 'Diretoria',                  cor: '#0f766e' },
    { nome: 'Lamic viva+',                cor: '#15803d' },
    { nome: 'Triagem coletas e vacinas',  cor: '#a16207' },
    { nome: 'Unidade externas',           cor: '#b45309' },
    { nome: 'Links',                      cor: '#9333ea' },
    { nome: 'Atendimento UNILAB',         cor: '#be185d' },
    { nome: 'Outros',                     cor: '#334155' }
];

function _novoIdCatAcesso() {
    return 'ca_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// Semeia o cadastro: as pastas padrão + qualquer categoria que já apareça
// nos acessos cadastrados (assim nada que existe hoje fica de fora).
// Idempotente — só adiciona o que falta.
function semearCategoriasAcesso() {
    // TRAVA: só semeia depois que itCategoriasAcesso realmente respondeu.
    // Sem isto, o listener de itAccesses (registrado antes) rodava primeiro com
    // categoriasAcesso ainda vazio, concluía "não tem nada cadastrado", gravava
    // os padrões por cima — e as cores editadas eram perdidas a cada carga.
    if (!_catAcessoCarregado) return false;

    let changed = false;
    const temNome = n => categoriasAcesso.some(c => (c.nome || '').toLowerCase() === (n || '').toLowerCase());

    if (!categoriasAcesso.length) {
        categoriasAcesso = CATEGORIAS_ACESSO_PADRAO.map(c => ({ id: _novoIdCatAcesso(), nome: c.nome, cor: c.cor }));
        changed = true;
    }
    // Categoria usada por algum acesso mas sem cadastro: entra com cor neutra
    (globalAccessData || []).forEach(acc => {
        const nome = acc.categoria;
        if (!nome || temNome(nome)) return;
        categoriasAcesso.push({ id: _novoIdCatAcesso(), nome, cor: '#334155' });
        changed = true;
    });
    if (changed) DB.set('itCategoriasAcesso', categoriasAcesso);
    return changed;
}

/* ── Atualização única dos grupos: e-mail do administrador + descrição ──
   Todos os grupos passam a ter lamic.ti@gmail.com como e-mail do
   administrador, e os que estão SEM descrição ganham uma de acordo com o
   nome (descrição já escrita fica como está).
   Roda UMA vez só: a marca itSettings/migracoes/gruposAdminDescricao fica
   gravada no banco e, depois dela, o que for mudado em "Editar grupo" é
   mantido — esta função não mexe mais em nada.
   Precisa dos três nós carregados (grupos, acessos e itSettings): sem os
   acessos, grupos semeados a partir deles ficariam de fora; sem itSettings,
   não dá pra saber se a marca já existe. A ordem de chegada não é garantida,
   por isso é chamada nos três listeners. */
const EMAIL_ADMIN_GRUPOS = 'lamic.ti@gmail.com';
const DESCRICAO_GRUPO_PADRAO = {
    'administrativo':            'E-mails e acessos da equipe administrativa.',
    'biomedicos':                'E-mails e acessos dos biomédicos do laboratório.',
    'diretoria':                 'E-mails e acessos da diretoria.',
    'lamic viva+':               'E-mails e acessos da equipe do Lamic Viva+.',
    'triagem coletas e vacinas': 'E-mails e acessos das equipes de triagem, coleta e vacinação.',
    'unidade externas':          'E-mails e acessos das unidades externas.',
    'links':                     'Sites e sistemas usados no dia a dia, com usuário e senha.',
    'atendimento unilab':        'Links e acessos usados no atendimento UNILAB.',
    'outros':                    'E-mails que ainda não pertencem a nenhum grupo.'
};
// Vira true quando o nó itAccesses responde (mesma ideia de _catAcessoCarregado)
let _acessosCarregado = false;

function _descricaoPadraoGrupo(nome) {
    const limpo = String(nome || '').trim();
    // "Biomédicos" e "Biomedicos" caem na mesma descrição
    const chave = limpo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return DESCRICAO_GRUPO_PADRAO[chave] || `E-mails e acessos do grupo ${limpo}.`;
}

function migrarGruposAdminDescricao() {
    if (!_catAcessoCarregado || !_acessosCarregado) return false;
    if (!modelSettings || !Object.keys(modelSettings).length) return false;   // itSettings ainda não chegou
    if (modelSettings.migracoes && modelSettings.migracoes.gruposAdminDescricao) return false;   // já rodou

    categoriasAcesso.forEach(c => {
        c.emailAdmin = EMAIL_ADMIN_GRUPOS;
        if (!String(c.descricao || '').trim()) c.descricao = _descricaoPadraoGrupo(c.nome);
    });
    // Marca na memória já, pra não rodar de novo nesta sessão; no banco, só
    // depois que os grupos foram gravados — se a gravação falhar, tenta de
    // novo na próxima vez que o inventário abrir.
    modelSettings.migracoes = { ...(modelSettings.migracoes || {}), gruposAdminDescricao: true };
    DB.set('itCategoriasAcesso', categoriasAcesso)
        .then(() => DB.set('itSettings/migracoes/gruposAdminDescricao', true))
        .catch(e => console.error('[migrarGruposAdminDescricao]', e));
    return true;
}

function _corDaCategoriaAcesso(nome) {
    const c = categoriasAcesso.find(x => (x.nome || '').toLowerCase() === (nome || '').toLowerCase());
    return (c && c.cor) || '#334155';
}

// Clareia um hex — usado pra montar o degradê do cabeçalho a partir de 1 cor só
function _clarearCor(hex, pct) {
    const h = (hex || '').replace('#', '');
    if (h.length !== 6) return hex;
    const sobe = v => Math.min(255, Math.round(v + (255 - v) * (pct / 100)));
    const r = sobe(parseInt(h.slice(0, 2), 16));
    const g = sobe(parseInt(h.slice(2, 4), 16));
    const b = sobe(parseInt(h.slice(4, 6), 16));
    return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

// Lista no card de Configurações
function renderCategoriasAcesso() {
    const ul = document.getElementById('list-categorias-acesso');
    if (!ul) return;
    if (!categoriasAcesso.length) {
        ul.innerHTML = '<li class="cf-vazio">Nenhum grupo cadastrado ainda.</li>';
        return;
    }
    // Linha da lista das Configurações: selo na cor do grupo, nome, quantos acessos e ações
    ul.innerHTML = categoriasAcesso.map(c => {
        const usados = (globalAccessData || []).filter(a => (a.categoria || '') === c.nome).length;
        const nome = _cfEsc(c.nome);
        return `
        <li><div class="cf-row">
            <span class="cf-selo cf-selo-cor" style="--cf-selo-cor:${_cfEsc(c.cor || '#334155')}">${_cfEsc(_cfInicial(c.nome))}</span>
            <span class="cf-row-txt"><span class="cf-row-tit">${nome}</span><span class="cf-row-leg">${escHTML(usados)} acesso${usados !== 1 ? 's' : ''}</span></span>
            <span class="cf-row-acoes">
                <button type="button" class="cf-iconbtn" onclick="abrirCategoriaAcesso('${escJSAttr(c.id)}')" title="Editar grupo" aria-label="Editar grupo ${nome}">${_cfIcone('lapis')}</button>
                <button type="button" class="cf-iconbtn cf-iconbtn-del" onclick="excluirCategoriaAcesso('${escJSAttr(c.id)}')" title="Excluir grupo" aria-label="Excluir grupo ${nome}">${_cfIcone('lixo')}</button>
            </span>
        </div></li>`;
    }).join('');
}

/* Configurações › Convênios: o MESMO cadastro (itConvenios) do card
   "Convênios atendidos" das unidades. Editar e excluir usam os pop-ups de
   lá (_uvAbrirConvenio / _uvExcluirConvenio), então as regras são as mesmas. */
function renderConveniosConfig() {
    const ul = document.getElementById('list-convenios-cfg');
    if (!ul) return;
    const lista = _conveniosOrdenados();
    if (!lista.length) {
        ul.innerHTML = '<li class="cf-vazio">Nenhum convênio cadastrado ainda.</li>';
        return;
    }
    // Quantos guichês (de todas as unidades) atendem cada convênio
    const usos = {};
    (inventoryData || []).forEach(u => (u.computers || []).forEach(x => {
        (Array.isArray(x && x.plans) ? x.plans : []).forEach(k => { usos[k] = (usos[k] || 0) + 1; });
    }));
    ul.innerHTML = lista.map(c => {
        const n = usos[c.key] || 0;
        const exige = (Array.isArray(c.exige) ? c.exige : []).map(t => TIPO_LABEL[t] || t).join(' e ');
        const nome = _cfEsc(c.nome);
        const key = _uvJs(c.key);   // mesmo escape do card do Dashboard (_uvAbrirConvenio('...'))
        return `
        <li><div class="cf-row">
            <span class="cf-selo cf-selo-cor" style="--cf-selo-cor:${_cfEsc(c.cor || '#334155')}">${_cfEsc(_cfInicial(c.nome))}</span>
            <span class="cf-row-txt"><span class="cf-row-tit">${nome}</span><span class="cf-row-leg">${escHTML(n ? `${n} guichê${n !== 1 ? 's' : ''} atende${n !== 1 ? 'm' : ''}` : 'Nenhum guichê atende')}${exige ? ` · exige ${_cfEsc(exige)}` : ''}</span></span>
            <span class="cf-row-acoes">
                <button type="button" class="cf-iconbtn" onclick="_uvAbrirConvenio('${key}')" title="Editar convênio" aria-label="Editar convênio ${nome}">${_cfIcone('lapis')}</button>
                <button type="button" class="cf-iconbtn cf-iconbtn-del" onclick="_uvExcluirConvenio('${key}')" title="Excluir convênio" aria-label="Excluir convênio ${nome}">${_cfIcone('lixo')}</button>
            </span>
        </div></li>`;
    }).join('');
}

function abrirCategoriaAcesso(id) {
    const c = id ? categoriasAcesso.find(x => x.id === id) : null;
    // Setor/Categoria agora é o GRUPO da tela de Acessos (js/inv_grupos.js)
    document.getElementById('cat-acesso-title').textContent = c ? 'Editar grupo' : 'Novo grupo';
    document.getElementById('cat-acesso-id').value = c ? c.id : '';
    document.getElementById('cat-acesso-nome').value = c ? c.nome : '';
    const em = document.getElementById('cat-acesso-email-admin'); if (em) em.value = c ? (c.emailAdmin || '') : '';
    const ds = document.getElementById('cat-acesso-descricao');   if (ds) ds.value = c ? (c.descricao || '') : '';
    const cor = c ? (c.cor || '#334155') : CORES_CATEGORIA_ACESSO[0];
    document.getElementById('cat-acesso-cor').value = cor;
    _renderSwatchesCatAcesso(cor);
    document.getElementById('cat-acesso-modal').classList.remove('hidden');
    setTimeout(() => document.getElementById('cat-acesso-nome').focus(), 30);
}

function fecharCategoriaAcesso() {
    document.getElementById('cat-acesso-modal').classList.add('hidden');
}

// Cores prontas; clicar numa delas joga o valor no input color
function _renderSwatchesCatAcesso(corAtual) {
    const box = document.getElementById('cat-acesso-swatches');
    if (!box) return;
    box.innerHTML = CORES_CATEGORIA_ACESSO.map(cor => `
        <button type="button" class="cat-swatch${cor.toLowerCase() === (corAtual || '').toLowerCase() ? ' active' : ''}"
                style="background:${escHTML(cor)}" title="${escHTML(cor)}"
                onclick="_escolherCorCatAcesso('${escJSAttr(cor)}')"></button>`).join('');
}

function _escolherCorCatAcesso(cor) {
    document.getElementById('cat-acesso-cor').value = cor;
    _renderSwatchesCatAcesso(cor);
}

function salvarCategoriaAcesso() {
    const id   = document.getElementById('cat-acesso-id').value;
    const nome = document.getElementById('cat-acesso-nome').value.trim();
    const cor  = document.getElementById('cat-acesso-cor').value || '#334155';
    const emailAdmin = ((document.getElementById('cat-acesso-email-admin') || {}).value || '').trim().toLowerCase();
    const descricao  = ((document.getElementById('cat-acesso-descricao') || {}).value || '').trim();
    if (!nome) return alert('Informe o nome do grupo.');
    if (emailAdmin && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAdmin)) return alert('O e-mail do administrador não é válido.');

    // Nome repetido (ignorando o próprio registro em edição)
    const repetido = categoriasAcesso.some(c => c.id !== id && (c.nome || '').toLowerCase() === nome.toLowerCase());
    if (repetido) return alert(`Já existe um grupo chamado "${nome}".`);

    let novoId = null;
    if (id) {
        const c = categoriasAcesso.find(x => x.id === id);
        if (!c) return;
        const nomeAntigo = c.nome;
        c.nome = nome; c.cor = cor;
        // Campo vazio sai do registro (o Firebase não guarda string vazia à toa)
        if (emailAdmin) c.emailAdmin = emailAdmin; else delete c.emailAdmin;
        if (descricao)  c.descricao  = descricao;  else delete c.descricao;
        // Renomear precisa levar junto os acessos: cada acesso guarda o NOME da
        // categoria (acc.categoria), não o id — sem isto eles ficariam órfãos e
        // cairiam em "Outros".
        if (nomeAntigo !== nome) {
            let mexeu = 0;
            (globalAccessData || []).forEach(a => { if (a.categoria === nomeAntigo) { a.categoria = nome; mexeu++; } });
            if (mexeu) DB.set('itAccesses', globalAccessData);
            // Preserva o estado aberto/fechado da pasta renomeada
            if (accessToggleStates[nomeAntigo] !== undefined) {
                accessToggleStates[nome] = accessToggleStates[nomeAntigo];
                delete accessToggleStates[nomeAntigo];
            }
        }
    } else {
        const nova = { id: _novoIdCatAcesso(), nome, cor };
        if (emailAdmin) nova.emailAdmin = emailAdmin;
        if (descricao)  nova.descricao  = descricao;
        categoriasAcesso.push(nova);
        novoId = nova.id;
        accessToggleStates[nome] = true;   // nasce fechada, como as demais
    }

    DB.set('itCategoriasAcesso', categoriasAcesso);
    fecharCategoriaAcesso();
    renderCategoriasAcesso();
    renderAccesses();
    // Tela de Acessos: grupo recém-criado já abre
    if (novoId && typeof gpAposCriarGrupo === 'function') gpAposCriarGrupo(novoId);
}

function excluirCategoriaAcesso(id) {
    const c = categoriasAcesso.find(x => x.id === id);
    if (!c) return;
    if ((c.nome || '').toLowerCase() === 'outros') {
        return alert('"Outros" não pode ser excluído — é onde os acessos sem grupo ficam guardados.');
    }
    // Pergunta num pop-up do sistema (antes era o confirm() do navegador);
    // a exclusão só roda no "Sim, excluir"
    // Aviso conta como a tela do grupo conta (sem diferenciar maiúsculas): todos acabam em "Outros"
    const naTela = (globalAccessData || []).filter(a => String(a.categoria || '').toLowerCase() === String(c.nome || '').toLowerCase()).length;
    const plural = naTela !== 1;
    invConfirmar({
        id: 'cat-acesso-excluir-modal',
        titulo: 'Excluir grupo',
        sub: 'Essa ação não pode ser desfeita.',
        pergunta: `Tem certeza que deseja excluir o grupo <b>${_uvEsc(c.nome)}</b>?`,
        aviso: naTela ? `<b>${escHTML(naTela)} acesso${plural ? 's' : ''}</b> ${plural ? 'estão' : 'está'} neste grupo e ${plural ? 'vão' : 'vai'} para "Outros". Nenhum acesso é apagado.` : '',
        nota: naTela ? '' : 'O grupo está vazio: nenhum acesso é afetado.',
        aoConfirmar: () => _excluirCategoriaAcessoConfirmado(id)
    });
}

function _excluirCategoriaAcessoConfirmado(id) {
    const c = categoriasAcesso.find(x => x.id === id);
    if (!c) return;
    const usados = (globalAccessData || []).filter(a => (a.categoria || '') === c.nome).length;
    if (usados) {
        (globalAccessData || []).forEach(a => { if (a.categoria === c.nome) a.categoria = 'Outros'; });
        DB.set('itAccesses', globalAccessData);
    }
    categoriasAcesso = categoriasAcesso.filter(x => x.id !== id);
    DB.set('itCategoriasAcesso', categoriasAcesso);
    renderCategoriasAcesso();
    renderAccesses();
}

// Selo COM/SEM de um recurso do acesso (assinatura, 2FA) — ícone Phosphor,
// nunca emoji, seguindo o padrão do resto do sistema.
function _tagAcesso(ativo, rotulo) {
    const cor = ativo ? '#28a745' : '#6c757d';
    const ico = ativo ? 'ph-check-circle' : 'ph-x-circle';
    return `<span style="background:${cor}; color:white; padding:4px 8px; border-radius:12px; font-size:0.7rem; font-weight:bold; display:inline-flex; align-items:center; gap:4px;"><i class="ph ${ico}"></i> ${ativo ? 'COM' : 'SEM'} ${escHTML(rotulo)}</span>`;
}

function renderAccesses() {
    const container = document.getElementById('access-categories-container');
    if (!container) return;
    container.innerHTML = '';

    // Pastas vêm do cadastro de Setores (Configurações), na ordem cadastrada —
    // não mais de uma lista fixa aqui dentro.
    const grouped = {};
    categoriasAcesso.forEach(c => { grouped[c.nome] = []; });
    if (!grouped['Outros']) grouped['Outros'] = [];   // destino dos acessos sem setor

    globalAccessData.forEach(acc => {
        if (!_accessPassesFilters(acc)) return; // aplica filtros ativos
        const cat = acc.categoria || 'Outros';
        if (!grouped[cat]) grouped[cat] = [];
        grouped[cat].push(acc);
    });

    const showField = (label, value, isBoldLabel = true) => {
        if (!value || value.trim() === "") return "";
        const labelStyle = isBoldLabel ? 'class="no-select" style="font-weight: bold;"' : 'class="no-select"';
        // Valor num <span> próprio (sem espaço solto no texto) — clique duplo
        // seleciona só o dado, sem incluir espaço no início.
        return `<div><strong ${labelStyle}>${escHTML(label)}:</strong><span class="acc-val">${escHTML(value)}</span></div>`;
    };

    // Ícone "i": aparece em Ações quando o acesso tem uma explicação cadastrada.
    // Passa o mouse ou clica pra ver pra que serve o acesso.
    const infoBtn = acc => acc.informacao && acc.informacao.trim()
        ? `<span class="acc-info-btn" onclick="event.stopPropagation();this.classList.toggle('open')">
             <i class="ph ph-info"></i>
             <span class="acc-info-tip">${escHTML(acc.informacao)}</span>
           </span>`
        : '';

    Object.entries(grouped).forEach(([cat, items], index) => {
        if (items.length === 0) return;
        const sectionId = `access-sec-${index}`;
        const isClosed = accessToggleStates[cat] === true;
        
        const header = document.createElement('div');
        header.className = 'collapsible-header';
        // Cor definida no cadastro do setor (Configurações), degradê a partir dela
        const corCat = _corDaCategoriaAcesso(cat);
        header.style.background = `linear-gradient(90deg, ${corCat} 0%, ${_clarearCor(corCat, 22)} 100%)`;
        header.onclick = () => {
            const el = document.getElementById(sectionId);
            el.classList.toggle('hidden');
            accessToggleStates[cat] = el.classList.contains('hidden'); 
            const icon = header.querySelector('.toggle-icon');
            if (icon) icon.classList.toggle('rotated');
        };
        
        const iconClass = isClosed ? 'ph ph-caret-down toggle-icon rotated' : 'ph ph-caret-down toggle-icon';
        header.innerHTML = `<span style="font-weight: bold; text-transform: uppercase; color: white;"><i class="ph ph-folder-open" style="color: white;"></i> ${escHTML(cat)} (${escHTML(items.length)})</span><i class="${iconClass}" style="color: white;"></i>`;

        const contentDiv = document.createElement('div');
        contentDiv.id = sectionId;
        contentDiv.className = 'section-content'; 
        if (isClosed) contentDiv.classList.add('hidden');
        contentDiv.style.marginBottom = '20px';

        // Verifica o tipo de layout
        const isSpecial = (cat === 'Links' || cat === 'Atendimento UNILAB');

        let tableHeader = '';
        if (isSpecial) {
            tableHeader = `
                <tr style="text-align: left; background: #f8f9fa;">
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 25%;">Responsável / Função</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 20%;">Link</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 25%;">Usuário & Senha</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 20%;">Setor</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 10%;">Ações</th>
                </tr>
            `;
        } else {
            tableHeader = `
                <tr style="text-align: left; background: #f8f9fa;">
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 20%;">Responsável / Função</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 20%;">Departamento / Contato</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 28%;">E-mails / Senhas</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 22%;">Segurança & Drive</th>
                    <th style="padding: 10px; border-bottom: 2px solid #ddd; width: 10%;">Ações</th>
                </tr>
            `;
        }

        contentDiv.innerHTML = `
            <table style="width: 100%; border-collapse: collapse; table-layout: fixed;">
                <thead>${tableHeader}</thead>
                <tbody>
                    ${items.map(acc => {
                        if (isSpecial) {
                            // Estilo específico para o botão (Cinza para Links, Azul para UNILAB)
                            const isLinkCat = acc.categoria === 'Links';
                            const btnLabel = isLinkCat ? 'ACESSAR' : 'UNILAB';
                            const btnColor = isLinkCat ? '#6c757d' : '#0b1a33';

                            return `
                            <tr>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; word-break: break-word;">
                                    <strong>${escHTML(acc.setor)}</strong>
                                    ${acc.funcao ? `<div class="acc-funcao-badge">${escHTML(acc.funcao)}</div>` : ''}
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; word-break: break-word; vertical-align: middle;">
                                    ${acc.linkDrive ? `<a href="${escURL(acc.linkDrive)}" target="_blank" style="background:${btnColor}; color:white; padding:6px 12px; border-radius:4px; text-decoration:none; font-weight:bold; display:inline-block; border:none; font-size: 0.75rem;"><i class="ph ph-link"></i> ${btnLabel}</a>` : '<span style="color:#999; font-style:italic;">Sem Link</span>'}
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; font-size: 0.85rem; word-break: break-word;">
                                    ${showField('Usuário', acc.emailCorp)}
                                    ${showField('Senha', acc.passCpanel)}
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; word-break: break-word; vertical-align: middle;">
                                    <strong>${escHTML(acc.depto || '--')}</strong>
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; vertical-align: middle;">
                                    <div style="display:flex;gap:5px;align-items:center;">
                                        <button class="btn-icon" onclick="openAccessModal('${escJSAttr(acc.id)}')"><i class="ph ph-pencil-simple"></i></button>
                                        <button class="btn-icon btn-delete" onclick="deleteAccess('${escJSAttr(acc.id)}')"><i class="ph ph-trash"></i></button>
                                        ${infoBtn(acc)}
                                    </div>
                                </td>
                            </tr>`;
                        } else {
                            // LAYOUT PADRÃO
                            return `
                            <tr>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; word-break: break-word;">
                                    <strong>${escHTML(acc.setor)}</strong>
                                    ${acc.funcao ? `<div class="acc-funcao-badge">${escHTML(acc.funcao)}</div>` : ''}
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; word-break: break-word;">
                                    ${showField('Depto', acc.depto)}
                                    ${showField('Contato', acc.contato)}
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; font-size: 0.85rem; word-break: break-word;">
                                    <div style="margin-bottom: 5px;">
                                        ${showField('Corp', acc.emailCorp)}
                                        ${showField('Senha Cpanel', acc.passCpanel)}
                                    </div>
                                    <div>
                                        ${showField('Redir', acc.emailRedir)}
                                        ${showField('Senha Gmail', acc.passGmail)}
                                    </div>
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee; font-size: 0.85rem; vertical-align: middle; word-break: break-word;">
                                    <div style="display:flex; gap:5px; margin-bottom: 8px; flex-wrap: wrap;">
                                        ${_tagAcesso(acc.assinatura, 'ASSINATURA')}
                                        ${_tagAcesso(acc.twoFA, '2FA')}
                                    </div>
                                    <div>
                                        ${acc.linkDrive ? `<a href="${escURL(acc.linkDrive)}" target="_blank" style="background:#e8f0fe; color:#0b4a99; padding:4px 8px; border-radius:4px; text-decoration:none; font-weight:bold; border:1px solid #0b4a99; display:inline-block;"><i class="ph ph-link"></i> Ver Senha no Drive</a>` : '<span style="color:#999; font-style:italic;">Sem link do Drive</span>'}
                                    </div>
                                </td>
                                <td style="padding: 10px; border-bottom: 1px solid #eee;">
                                    <div style="display:flex;gap:5px;align-items:center;">
                                        <button class="btn-icon" onclick="openAccessModal('${escJSAttr(acc.id)}')"><i class="ph ph-pencil-simple"></i></button>
                                        <button class="btn-icon btn-delete" onclick="deleteAccess('${escJSAttr(acc.id)}')"><i class="ph ph-trash"></i></button>
                                        ${infoBtn(acc)}
                                    </div>
                                </td>
                            </tr>`;
                        }
                    }).join('')}
                </tbody>
            </table>
        `;
        container.appendChild(header);
        container.appendChild(contentDiv);
    });
}

// Funções de Gerenciamento
function openAccessModal(id = null) {
    document.getElementById('access-modal').classList.remove('hidden');
    const r = (i, v = '') => { const el = document.getElementById(i); if(el) el.value = v; };
    const chk = (i, v) => { const el = document.getElementById(i); if(el) el.checked = v; };
    
    if (id) {
        const acc = globalAccessData.find(a => a.id === id);
        if(acc) {
            r('access-id', acc.id); r('acc-categoria', acc.categoria || 'Administrativo');
            r('acc-setor', acc.setor); r('acc-funcao', acc.funcao); r('acc-depto', acc.depto); 
            r('acc-contato', acc.contato); r('acc-email-corp', acc.emailCorp); 
            r('acc-email-redir', acc.emailRedir); r('acc-pass-cpanel', acc.passCpanel); 
            r('acc-pass-gmail', acc.passGmail);
            r('acc-link-drive', acc.linkDrive || '');
            r('acc-info', acc.informacao || '');

            // Novos campos (checkbox)
            chk('acc-assinatura', acc.assinatura === true);
            chk('acc-2fa', acc.twoFA === true);
            
            document.getElementById('access-modal-title').textContent = "Editar Acesso";
        }
    } else {
        r('access-id', ''); r('acc-categoria', 'Administrativo'); r('acc-setor', ''); 
        r('acc-funcao', ''); r('acc-depto', ''); r('acc-contato', ''); r('acc-email-corp', ''); 
        r('acc-email-redir', ''); r('acc-pass-cpanel', ''); r('acc-pass-gmail', '');
        r('acc-link-drive', ''); r('acc-info', '');

        // Limpa novos campos
        chk('acc-assinatura', false);
        chk('acc-2fa', false);
        
        document.getElementById('access-modal-title').textContent = "Novo Acesso";
    }
}

function saveAccess() {
    const id = document.getElementById('access-id').value;
    const data = {
        id: id || _novoId(),
        categoria: document.getElementById('acc-categoria').value,
        setor: document.getElementById('acc-setor').value,
        funcao: document.getElementById('acc-funcao').value,
        depto: document.getElementById('acc-depto').value,
        contato: document.getElementById('acc-contato').value,
        emailCorp: document.getElementById('acc-email-corp').value,
        emailRedir: document.getElementById('acc-email-redir').value,
        passCpanel: document.getElementById('acc-pass-cpanel').value,
        passGmail: document.getElementById('acc-pass-gmail').value,
        linkDrive: document.getElementById('acc-link-drive').value,
        informacao: document.getElementById('acc-info').value,
        assinatura: document.getElementById('acc-assinatura').checked,
        twoFA: document.getElementById('acc-2fa').checked
    };

    if (id) {
        const idx = globalAccessData.findIndex(a => a.id === id);
        if(idx > -1) globalAccessData[idx] = data;
    } else {
        globalAccessData.push(data);
    }

    DB.set('itAccesses', globalAccessData);
    renderAccesses(); // o eco local do Firebase é ignorado — renderiza aqui
    closeModals();
}
// Pergunta num pop-up do sistema (antes era o confirm() do navegador);
// o acesso só é apagado no "Sim, excluir"
function deleteAccess(id) {
    const acc = (globalAccessData || []).find(x => x.id === id);
    const quem = acc ? (acc.setor || acc.emailCorp || acc.emailRedir || '') : '';
    invConfirmar({
        id: 'acc-excluir-modal',
        titulo: 'Excluir acesso',
        sub: 'Essa ação não pode ser desfeita.',
        pergunta: quem ? `Tem certeza que deseja excluir o acesso de <b>${_uvEsc(quem)}</b>?` : 'Tem certeza que deseja excluir este acesso?',
        nota: 'O acesso é apagado de vez, junto com os e-mails e as senhas dele.',
        aoConfirmar: () => {
            globalAccessData = globalAccessData.filter(x => x.id !== id);
            DB.set('itAccesses', globalAccessData);
            renderAccesses();
        }
    });
}

// Fecha o tooltip "i" (informação do acesso) ao clicar fora ou apertar ESC
document.addEventListener('click', e => {
    if (e.target.closest('.acc-info-btn')) return;
    document.querySelectorAll('.acc-info-btn.open').forEach(b => b.classList.remove('open'));
});
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') document.querySelectorAll('.acc-info-btn.open').forEach(b => b.classList.remove('open'));
});

// Navegação
function showAccessesView() {
    const b = document.getElementById('btn-nav-accesses'); if(b) { document.querySelectorAll('.sidebar-nav .nav-item').forEach(x=>x.classList.remove('active')); b.classList.add('active'); }
    closeModals();

    // Toda pasta começa FECHADA ao abrir a seção — a lista vem do cadastro de
    // Setores (antes era fixa aqui, então setor novo nascia aberto).
    accessToggleStates = {};
    categoriasAcesso.forEach(c => { accessToggleStates[c.nome] = true; });
    accessToggleStates['Outros'] = true;

    document.getElementById('accesses-view').classList.remove('hidden');
    document.getElementById('accesses-view').classList.add('active');

    ['units-view','computers-view','equip-view','estoque-view'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.classList.add('hidden'); el.classList.remove('active'); }
    });
    
    document.querySelectorAll('.side-btn').forEach(b => b.classList.remove('active'));
    const btnAccess = document.getElementById('btn-nav-accesses');
    if(btnAccess) btnAccess.classList.add('active');
    
    renderAccesses();
}
// =============================================
// FILTRO E ORDENAÇÃO DE ACESSOS
// =============================================

function sortAccesses(order) {
    // Ordena pelo nome do Responsável (setor)
    globalAccessData.sort((a, b) => {
        const valA = (a.setor || '').toUpperCase();
        const valB = (b.setor || '').toUpperCase();
        if (order === 'asc') return valA < valB ? -1 : (valA > valB ? 1 : 0);
        return valA > valB ? -1 : (valA < valB ? 1 : 0);
    });
    
    // Salva a preferência e recarrega a tela
    localStorage.setItem('itAccesses', JSON.stringify(globalAccessData));
    renderAccesses();
}

// =============================================
// FILTRO DE BUSCA DENTRO DA ABA DE ACESSOS
// =============================================

function filterAccesses() {
    const searchInput = document.getElementById('access-search-input');
    if (!searchInput) return;

    const query = searchInput.value.toLowerCase();
    
    // Seleciona todos os corpos das tabelas de Acessos
    const sections = document.querySelectorAll('#access-categories-container .section-content');

    sections.forEach(section => {
        const rows = section.querySelectorAll('tbody tr');
        let hasVisibleRow = false;

        // 1. Procura o texto digitado linha por linha
        rows.forEach(row => {
            const text = row.textContent.toLowerCase();
            if (text.includes(query)) {
                row.style.display = '';
                hasVisibleRow = true; // Achou resultado nesta gaveta!
            } else {
                row.style.display = 'none';
            }
        });

        // 2. Controla a barra azul (cabeçalho) e a abertura da gaveta
        const header = section.previousElementSibling;
        
        if (query !== "") {
            // Se está a pesquisar e encontrou algo
            if (hasVisibleRow) {
                section.classList.remove('hidden'); // Abre a gaveta para mostrar a linha
                if (header) {
                    header.style.display = 'flex';
                    const icon = header.querySelector('.toggle-icon');
                    if (icon) icon.classList.remove('rotated');
                }
            } else {
                // Se não encontrou, esconde a categoria inteira
                section.classList.add('hidden');
                if (header) header.style.display = 'none';
            }
        } else {
            // Se a pessoa limpou o campo de pesquisa, volta a mostrar todos os títulos
            if (header) header.style.display = 'flex';
            
            // Verifica a memória para saber se esta gaveta devia estar fechada
            let isClosed = true; // Assume que deve voltar fechada
            if (header && typeof accessToggleStates !== 'undefined') {
                const headerText = header.textContent.toUpperCase();
                Object.keys(accessToggleStates).forEach(cat => {
                    if (headerText.includes(cat.toUpperCase())) {
                        isClosed = accessToggleStates[cat];
                    }
                });
            }

            // Aplica o estado guardado na memória
            if (isClosed) {
                section.classList.add('hidden');
                if (header) {
                    const icon = header.querySelector('.toggle-icon');
                    if (icon) icon.classList.add('rotated'); // Vira a setinha
                }
            } else {
                section.classList.remove('hidden');
                if (header) {
                    const icon = header.querySelector('.toggle-icon');
                    if (icon) icon.classList.remove('rotated');
                }
            }
        }
    });
}
// =============================================
// SISTEMA DE MOLDES (TEMPLATES) DE COMPUTADORES
// =============================================

function updateCompPresetSelect() {
    const select = document.getElementById('comp-preset-select');
    if (!select) return;
    
    select.innerHTML = '<option value="">Selecione um modelo...</option>';
    if (modelSettings.compPresets) {
        modelSettings.compPresets.forEach((t, index) => {
            const opt = document.createElement('option');
            opt.value = index;
            opt.textContent = t.name;
            select.appendChild(opt);
        });
    }
}
// =============================================
// MÓDULO DE RELATÓRIO DE LICENÇAS
// =============================================

function openLicensesModal() {
    closeModals(); // Fecha tudo que estiver aberto para não encavalar
    
    const tbody = document.getElementById('all-licenses-tbody');
    if (!tbody) return;
    
    tbody.innerHTML = '';
    let encontrou = false;

    inventoryData.forEach(unit => {
        if (unit.licenses && unit.licenses.length > 0) {
            encontrou = true;
            unit.licenses.forEach(lic => {
                const tr = document.createElement('tr');
                
                // Variáveis baseadas no seu padrão de salvamento
                const guicheNome = lic.pc || lic.guiche || lic.vinculo || '--';
                const licencaNome = lic.name || lic.software || lic.tipo || 'Licença';
                const chaveOuObs = lic.key || lic.chave || lic.obs || '--';

                tr.innerHTML = `
                    <td style="padding: 10px; border-bottom: 1px solid #eee;"><strong>${escHTML(unit.name)}</strong></td>
                    <td style="padding: 10px; border-bottom: 1px solid #eee;"><i class="ph ph-desktop"></i> ${escHTML(guicheNome)}</td>
                    <td style="padding: 10px; border-bottom: 1px solid #eee; color: #0b4a99; font-weight: bold;">${escHTML(licencaNome)}</td>
                    <td style="padding: 10px; border-bottom: 1px solid #eee; font-family: monospace;">${escHTML(chaveOuObs)}</td>
                `;
                tbody.appendChild(tr);
            });
        }
    });

    if (!encontrou) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:#999;">Nenhuma licença registada no momento.</td></tr>';
    }

    document.getElementById('all-licenses-modal').classList.remove('hidden');
}
function toggleAccessFields() {
    const categoria = document.getElementById('acc-categoria').value;
    
    // Elementos do formulário
    const lblDepto = document.getElementById('acc-depto').previousElementSibling;
    const divContato = document.getElementById('acc-contato').parentElement;
    const lblEmailCorp = document.getElementById('acc-email-corp').previousElementSibling;
    const lblPassCpanel = document.getElementById('acc-pass-cpanel').previousElementSibling;
    const divEmailRedir = document.getElementById('acc-email-redir').parentElement;
    const divPassGmail = document.getElementById('acc-pass-gmail').parentElement;
    const divAssinatura = document.getElementById('acc-assinatura').closest('.form-group');
    const div2FA = document.getElementById('acc-2fa').closest('.form-group');
    const lblLink = document.getElementById('acc-link-drive').previousElementSibling;
    const divSecTitle = document.querySelector('#access-modal .form-section h4');

    // Reset padrão para começar
    divContato.style.display = 'block';
    divEmailRedir.style.display = 'block';
    divPassGmail.style.display = 'block';
    divAssinatura.style.display = 'block';
    div2FA.style.display = 'block';
    if (divSecTitle) divSecTitle.style.display = 'block';

    if (categoria === 'Links') {
        // MODO "LINKS" - Dados: Link, Setor, Usuário e Senha
        lblDepto.textContent = "Setor";
        divContato.style.display = 'none'; 
        
        lblEmailCorp.textContent = "Usuário";
        lblPassCpanel.textContent = "Senha";
        divEmailRedir.style.display = 'none'; 
        divPassGmail.style.display = 'none'; 
        
        divAssinatura.style.display = 'none'; 
        div2FA.style.display = 'none'; 
        lblLink.textContent = "Link do Sistema";
        if (divSecTitle) divSecTitle.style.display = 'none';

    } else if (categoria === 'Atendimento UNILAB') {
        // MODO "ATENDIMENTO UNILAB"
        lblDepto.textContent = "Setor";
        divContato.style.display = 'none'; 
        lblEmailCorp.textContent = "Usuário (Login)";
        lblPassCpanel.textContent = "Senha de Acesso";
        divEmailRedir.style.display = 'none'; 
        divPassGmail.style.display = 'none'; 
        divAssinatura.style.display = 'none'; 
        div2FA.style.display = 'none'; 
        lblLink.textContent = "Link de Acesso (UNILAB)";
        if (divSecTitle) divSecTitle.style.display = 'none';

    } else {
        // MODO PADRÃO (Administrativo, Diretoria, etc.)
        lblDepto.textContent = "Departamento";
        lblEmailCorp.textContent = "E-mail Corp";
        lblPassCpanel.textContent = "Senha Cpanel";
        lblLink.textContent = "Link da Senha (Drive)";
    }
}

// Substitui a função nativa de abrir modal para rodar nosso filtro
const originalOpenAccessModal = openAccessModal;
openAccessModal = function(id = null) {
    originalOpenAccessModal(id);
    toggleAccessFields();
};

// Auxiliar para gerenciar as classes ativas dos botões da Sidebar
function deativarNavs(btnAtivo) {
    document.querySelectorAll('.sidebar-nav .nav-item').forEach(btn => {
        btn.classList.remove('active');
    });
    btnAtivo.classList.add('active');
}

// ── MONITOR DE PERFIL DE ALTA PRECISÃO (Substitua no final do seu inv_script.js) ──
function sincronizarUsuarioLogado() {
    let nomeUsuario = null;
    let nivelUsuario = null;   // "Administrador", "Técnico"... (vazio = não deu pra saber)

    // 0. Sessão do login do menu principal (o Inventário abre num iframe dele):
    //    a MESMA que pinta o card de conta de lá — nome completo e nível de verdade
    //    (window.GT de js/login.js: GT.sessao = {nome, email, perfil}).
    try {
        const gtPai = window.parent && window.parent.GT;
        const sessao = gtPai && gtPai.sessao;
        if (sessao) {
            nomeUsuario = String(sessao.nome || sessao.email || '').trim() || null;
            nivelUsuario = (gtPai.PERFIL_TXT && gtPai.PERFIL_TXT[sessao.perfil]) || null;
        }
    } catch (e) {
        // Ignora erros de Cross-Origin se houver instabilidade local
    }

    // 1. Tenta buscar o usuário ativo na memória viva do sistema master (Compras)
    try {
        if (!nomeUsuario && window.parent && window.parent.State && window.parent.State.adminUser) {
            nomeUsuario = window.parent.State.adminUser;
        }
    } catch (e) {
        // Ignora erros de Cross-Origin se houver instabilidade local
    }

    // 2. Plano B: Se não achou no sistema ativo, busca no LocalStorage
    if (!nomeUsuario) {
        try {
            const usuarioSalvo = localStorage.getItem('tic_adminUser');
            if (usuarioSalvo) {
                // Carrega e limpa aspas residuais que o navegador possa reter
                nomeUsuario = JSON.parse(usuarioSalvo).replace(/"/g, '').trim();
            }
        } catch (e) {}
    }

    const elName   = document.getElementById('inv-sad-name');
    const elAvatar = document.getElementById('inv-sad-avatar');
    const elRole   = document.getElementById('inv-sad-role');

    // 3. FLUXO A: SE HOUVER UM USUÁRIO LOGADO ATIVO
    if (nomeUsuario && nomeUsuario.trim() !== "") {
        // Atualiza o nome se ele for diferente do que está na tela
        if (elName && elName.textContent !== nomeUsuario) {
            console.log(`[Sincronia] Novo usuário detectado no Inventário: ${nomeUsuario}`);
            elName.textContent = nomeUsuario;
        }
        
        // Atualiza o círculo para a primeira letra (ex: felipe -> F)
        if (elAvatar) {
            const primeiraLetra = nomeUsuario.charAt(0).toUpperCase();
            if (elAvatar.textContent !== primeiraLetra) {
                elAvatar.textContent = primeiraLetra;
            }
        }

        // Nível do login; sem ele (só o nome no localStorage) fica o de sempre
        const rotuloNivel = nivelUsuario || "Administrador";
        if (elRole && elRole.textContent !== rotuloNivel) {
            elRole.textContent = rotuloNivel;
        }
    } 
    // 4. FLUXO B (O AJUSTE QUE FALTAVA): Se não houver ninguém logado, reseta o painel
    else {
        if (elName && elName.textContent !== "Inventário TI") {
            elName.textContent = "Inventário TI";
        }
        // Se o ícone original de engrenagem/disco sumiu, devolve ele
        if (elAvatar && !elAvatar.querySelector('i')) {
            elAvatar.innerHTML = '<i class="ph ph-hard-drives" style="font-size: 1.25rem; color: #fff;"></i>';
        }
        if (elRole && elRole.textContent !== "Painel de Controle") {
            elRole.textContent = "Painel de Controle";
        }
    }
}

// Mantém a verificação contínua e limpa intervalos duplicados para não pesar
clearInterval(window.invUserInterval);
window.invUserInterval = setInterval(sincronizarUsuarioLogado, 500);

// ============================================================
// EQUIPAMENTOS
// ============================================================

let equipData       = [];
let equipDetailId   = null;

// ── Imagens do equipamento (array de Base64) ─────────────────
let _equipImagens = []; // array de strings Base64 durante edição
let _equipCarIdx  = 0;  // índice atual no carrossel do detalhe

// ══════════════════════════════════════════════════════════════
// LÓGICA DE CATEGORIA / CÓDIGO / CADEADO
// ══════════════════════════════════════════════════════════════

// ── Tipo/Fabricante/Fornecedor: agora ESCOPADOS por categoria ──
// Cada categoria (categoriasEquip[nome]) guarda seus próprios arrays:
// tipos, fabricantes, fornecedores — tudo dentro do mesmo nó itCategoriasEquip.
const CAT_SUB = {
    tipo:       { field: 'tipos',        listId: 'list-cat-tipos',        inpId: 'inp-cat-tipo',        selectId: 'equip-tipo',       label: 'Tipo / Subtipo',     icon: 'ph ph-tag' },
    fabricante: { field: 'fabricantes',  listId: 'list-cat-fabricantes',  inpId: 'inp-cat-fabricante',  selectId: 'equip-fabricante', label: 'Fabricante / Marca', icon: 'ph ph-buildings' },
    fornecedor: { field: 'fornecedores', listId: 'list-cat-fornecedores', inpId: 'inp-cat-fornecedor',  selectId: 'equip-fornecedor', label: 'Fornecedor',         icon: 'ph ph-storefront' }
};

// Categorias: carregadas do Firebase + defaults hardcoded como fallback
let categoriasEquip = {}; // { "Bioquímica": { nome, prefixo, subtipo }, ... }

const CATEGORIAS_DEFAULT = {
    'Bioquímica':      { nome: 'Bioquímica',      prefixo: 'BIO', subtipo: 'Equipamentos Analíticos' },
    'Citologia':       { nome: 'Citologia',       prefixo: 'CIT', subtipo: 'Equipamentos Analíticos' },
    'Hematologia':     { nome: 'Hematologia',     prefixo: 'HEM', subtipo: 'Equipamentos Analíticos' },
    'Imuno-Hormônios': { nome: 'Imuno-Hormônios', prefixo: 'IMU', subtipo: 'Equipamentos Analíticos' },
    'Microbiologia':   { nome: 'Microbiologia',   prefixo: 'MIC', subtipo: 'Equipamentos Analíticos' },
    'Parasitologia':   { nome: 'Parasitologia',   prefixo: 'PAR', subtipo: 'Equipamentos Analíticos' },
    'Urianálise':      { nome: 'Urianálise',      prefixo: 'URO', subtipo: 'Equipamentos Analíticos' }
};

// Helper retrocompatível: retorna prefixo da categoria
function _getPrefixo(cat) {
    return (categoriasEquip[cat] || CATEGORIAS_DEFAULT[cat] || {}).prefixo || '';
}
function _getSubtipo(cat) {
    return (categoriasEquip[cat] || CATEGORIAS_DEFAULT[cat] || {}).subtipo || 'Equipamentos Analíticos';
}

// Mantém retrocompatibilidade com código que usa EQUIP_PREFIXOS diretamente
const EQUIP_PREFIXOS = new Proxy({}, {
    get(_, cat) { return _getPrefixo(cat); }
});

// ══════════════════════════════════════════════════════════════
// TIPO / FABRICANTE / FORNECEDOR — escopados por categoria
// ══════════════════════════════════════════════════════════════

// Retorna (e, na 1ª vez, migra a partir dos equipamentos já cadastrados
// naquela categoria) o array escopado de uma categoria.
function _catArr(nome, key) {
    if (!nome || !categoriasEquip[nome]) return [];
    const cfg = CAT_SUB[key];
    if (!categoriasEquip[nome][cfg.field]) {
        const usados = [...new Set(equipData.filter(e => e.categoria === nome).map(e => e[key]).filter(Boolean))].sort();
        categoriasEquip[nome][cfg.field] = usados;
    }
    return categoriasEquip[nome][cfg.field];
}

function _renderCatSub(key) {
    const cfg  = CAT_SUB[key];
    const list = document.getElementById(cfg.listId);
    if (!list || !_catInfoNome) return;
    const items = _catArr(_catInfoNome, key);
    list.innerHTML = '';
    if (!items.length) { list.innerHTML = `<li class="ecl-empty">Nenhum item cadastrado</li>`; return; }
    items.forEach(v => {
        const li = document.createElement('li');
        li.className = 'ecl-clickable';
        li.onclick = () => openRowActions('catsub', key, v, v);
        li.innerHTML = `<span style="flex:1;">${escHTML(v)}</span><i class="ph ph-caret-right ecl-caret"></i>`;
        list.appendChild(li);
    });
}
function renderCatInfoLists() { ['tipo', 'fabricante', 'fornecedor'].forEach(_renderCatSub); }

function addCatSubItem(key) {
    if (!_catInfoNome) return;
    const cfg = CAT_SUB[key];
    const inp = document.getElementById(cfg.inpId);
    const val = (inp?.value || '').trim();
    if (!val) return;
    const arr = _catArr(_catInfoNome, key);
    if (arr.includes(val)) { alert(`"${val}" já está na lista.`); return; }
    arr.push(val); arr.sort();
    categoriasEquip[_catInfoNome][cfg.field] = arr;
    DB.set('itCategoriasEquip', categoriasEquip);
    inp.value = '';
    _renderCatSub(key);
}

function deleteCatSubItem(key, val) {
    if (!_catInfoNome) return;
    if (!confirm(`Remover "${val}" da lista?`)) return;
    const cfg = CAT_SUB[key];
    const arr = _catArr(_catInfoNome, key).filter(v => v !== val);
    categoriasEquip[_catInfoNome][cfg.field] = arr;
    DB.set('itCategoriasEquip', categoriasEquip);
    _renderCatSub(key);
}

// Editar item escopado (Tipo/Fabricante/Fornecedor da categoria aberta) —
// reaproveita o mesmo mini-modal usado pelo quick-add do form de equipamento.
let _editCatSubKey = null;
let _editCatSubOldVal = null;

function editCatSubItem(key, oldVal) {
    if (!_catInfoNome) return;
    _editCatSubKey    = key;
    _editCatSubOldVal = oldVal;
    _quickAddKey      = null; // garante que não conflita com o quick-add do form

    const cfg = CAT_SUB[key];
    const titleEl = document.getElementById('quick-add-title');
    const labelEl = document.getElementById('quick-add-label');
    const inpEl   = document.getElementById('quick-add-input');
    const confirmBtn = document.querySelector('#quick-add-modal .btn-primary');

    if (titleEl) titleEl.innerHTML = `<i class="ph ph-pencil-simple"></i> Editar ${escHTML(cfg.label)}`;
    if (labelEl) labelEl.textContent = 'Novo nome';
    if (inpEl)   { inpEl.value = oldVal; }
    if (confirmBtn) { confirmBtn.innerHTML = '<i class="ph ph-floppy-disk"></i> Salvar alteração'; confirmBtn.onclick = confirmEditCatSubItem; }

    document.getElementById('quick-add-modal').classList.remove('hidden');
    setTimeout(() => { inpEl?.select(); }, 80);
}

function confirmEditCatSubItem() {
    if (!_editCatSubKey || !_editCatSubOldVal || !_catInfoNome) return;
    const key = _editCatSubKey, oldVal = _editCatSubOldVal;
    const val = (document.getElementById('quick-add-input')?.value || '').trim();
    if (!val) return;
    const cfg = CAT_SUB[key];
    const arr = _catArr(_catInfoNome, key);
    if (val !== oldVal && arr.includes(val)) { alert(`"${val}" já existe na lista.`); return; }
    const idx = arr.indexOf(oldVal);
    if (idx !== -1) arr[idx] = val;
    arr.sort();
    categoriasEquip[_catInfoNome][cfg.field] = arr;
    DB.set('itCategoriasEquip', categoriasEquip);
    _editCatSubKey = null; _editCatSubOldVal = null;
    closeQuickAdd();
    const confirmBtn = document.querySelector('#quick-add-modal .btn-primary');
    if (confirmBtn) confirmBtn.onclick = confirmQuickAdd; // restaura padrão (quick-add do form)
    _renderCatSub(key);
}

// Editar categoria de equipamento
function editCategoriaEquip(nome) {
    const cat = categoriasEquip[nome];
    if (!cat) return;
    const novoNome    = prompt('Nome da categoria:', cat.nome);
    if (!novoNome || novoNome.trim() === cat.nome) return;
    const n = novoNome.trim();
    if (categoriasEquip[n] && n !== nome) { alert(`"${n}" já existe.`); return; }
    // Recria com novo nome
    categoriasEquip[n] = { ...cat, nome: n };
    if (n !== nome) delete categoriasEquip[nome];
    DB.set('itCategoriasEquip', categoriasEquip);
    _populateCategoriaSelect();
    renderCategoriasSettings();
}

// Quick-add: abre mini-modal estilizado — usado pelos botões "+" do form de
// equipamento (Fabricante/Fornecedor/Tipo). Escopado pela categoria selecionada.
let _quickAddKey = null;
function quickAddItem(key) {
    const cat = document.getElementById('equip-categoria')?.value;
    if (!cat) { alert('Selecione uma categoria primeiro.'); return; }
    _quickAddKey = key;
    const cfg     = CAT_SUB[key];
    const titleEl = document.getElementById('quick-add-title');
    const labelEl = document.getElementById('quick-add-label');
    const inpEl   = document.getElementById('quick-add-input');
    if (titleEl) titleEl.innerHTML = `<i class="${escHTML(cfg.icon)}"></i> Novo ${escHTML(cfg.label)}`;
    if (labelEl) labelEl.textContent = cfg.label;
    if (inpEl)   { inpEl.value = ''; }
    document.getElementById('quick-add-modal').classList.remove('hidden');
    setTimeout(() => inpEl?.focus(), 80);
}
function closeQuickAdd() {
    // Fecha SOMENTE o quick-add-modal, não os outros modais abertos
    const m = document.getElementById('quick-add-modal');
    if (m) m.classList.add('hidden');
    _quickAddKey = null;
}
function confirmQuickAdd() {
    if (!_quickAddKey) return;
    const cat = document.getElementById('equip-categoria')?.value;
    if (!cat) return;
    const cfg = CAT_SUB[_quickAddKey];
    const val = (document.getElementById('quick-add-input')?.value || '').trim();
    if (!val) return;
    const arr = _catArr(cat, _quickAddKey);
    if (arr.includes(val)) { alert(`"${val}" já existe na lista.`); return; }
    arr.push(val); arr.sort();
    categoriasEquip[cat][cfg.field] = arr;
    DB.set('itCategoriasEquip', categoriasEquip);
    // Repopula os 3 selects do form mantendo o novo valor selecionado
    _populateEquipScopedSelects(cat, { [_quickAddKey]: val });
    _checkEquipChanges();
    closeQuickAdd();
}

// ── Popula o select de categoria no form de equipamento ────────
function _populateCategoriaSelect() {
    const sel = document.getElementById('equip-categoria');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">— Selecione —</option>';
    Object.keys(categoriasEquip).sort().forEach(nome => {
        const opt = document.createElement('option');
        opt.value = opt.textContent = nome;
        if (nome === cur) opt.selected = true;
        sel.appendChild(opt);
    });
    // Também atualiza o select de filtros
    _populateFilterCategoria();
}

// ── Atualiza chips de filtro de categoria ─────────────────────
function _populateFilterCategoria() {
    const panel = document.getElementById('equip-filter-panel');
    if (!panel) return;
    const group = panel.querySelector('[data-key="categoria"]')?.closest('.filter-chip-group');
    if (!group) return;
    // Remove chips de categoria (exceto "Todas")
    [...group.querySelectorAll('.filter-chip:not([data-val=""])')].forEach(c => c.remove());
    Object.keys(categoriasEquip).sort().forEach(nome => {
        const btn = document.createElement('button');
        btn.className = 'filter-chip';
        btn.dataset.filter = 'equip';
        btn.dataset.key    = 'categoria';
        btn.dataset.val    = nome;
        btn.onclick        = () => toggleEquipFilterChip(btn);
        btn.textContent    = nome;
        group.appendChild(btn);
    });
}

// ── Renderiza lista de categorias em Configurações ─────────────
function renderCategoriasSettings() {
    const list = document.getElementById('list-categorias-equip');
    if (!list) return;
    list.innerHTML = '';
    const cats = Object.entries(categoriasEquip).sort(([a],[b]) => a.localeCompare(b));
    if (!cats.length) {
        list.innerHTML = '<li class="cf-vazio">Nenhuma categoria cadastrada.</li>';
        return;
    }
    cats.forEach(([nome, cat]) => {
        const li = document.createElement('li');
        li.onclick = () => openCatInfo(nome);
        // Selo = prefixo do código; legenda = subtipo
        li.innerHTML = _cfLinhaClicavel(cat.prefixo, cat.nome, cat.subtipo);
        list.appendChild(li);
    });
}

// ── Popup de ações (Editar / Excluir) ao clicar numa linha de config ──
// Reaproveita as funções de editar/excluir já existentes (não altera lógica).
// Janela pequena do padrão (js/inv_janela.js): Esc e clique fora fecham por ela.
function _closeRowActions() {
    document.getElementById('inv-row-actions')?.remove();
}
function openRowActions(kind, a, b, name) {
    _closeRowActions();
    const m = invJanela({
        id: 'inv-row-actions', tamanho: 'p',
        titulo: name, sub: 'O que você quer fazer com este item?',
        fechar: _closeRowActions,
        conteudo: `<div class="inv-ra-lista">
            <button type="button" class="inv-ra-btn" data-act="edit"><i class="ph ph-pencil-simple"></i> Editar</button>
            <button type="button" class="inv-ra-btn del" data-act="del"><i class="ph ph-trash"></i> Excluir</button>
        </div>`
    });
    m.querySelector('[data-act="edit"]').onclick = () => { _closeRowActions(); _rowEdit(kind, a, b); };
    m.querySelector('[data-act="del"]').onclick  = () => { _closeRowActions(); _rowDelete(kind, a, b); };
}
function _rowEdit(kind, a, b) {
    if (kind === 'catsub') editCatSubItem(a, b);
    else if (kind === 'model') editModel(a, b);
    else if (kind === 'mobile') openInlineForm('mobile', b);
    else if (kind === 'compPreset') openInlineForm('compPreset', b);
    else if (kind === 'cat') editCategoriaEquip(a);
}
function _rowDelete(kind, a, b) {
    if (kind === 'catsub') deleteCatSubItem(a, b);
    else if (kind === 'model') deleteModel(a, b);
    else if (kind === 'mobile') deleteMobileModel(b);
    else if (kind === 'compPreset') deleteCompPreset(b);
    else if (kind === 'cat') deleteCategoriaEquip(a);
}

// ── Modelos e Templates: master-detail (clica no tipo → vê itens + adicionar) ──
let _selectedModelType = 'printer';
const _MODEL_UL = { printer:'list-printer', label:'list-label', thermal:'list-thermal', webcam:'list-webcam', bio:'list-bio', card:'list-card', tv:'list-tv', mobile:'list-mobile' };
const _MODEL_META = {
    printer:{ title:'Impressoras',   add:() => addNewModel('printer') },
    label:{   title:'Etiquetadoras', add:() => addNewModel('label') },
    thermal:{ title:'Térmicas',      add:() => addNewModel('thermal') },
    webcam:{  title:'Webcams',       add:() => addNewModel('webcam') },
    bio:{     title:'Leitores Biométricos', add:() => addNewModel('bio') },
    card:{    title:'Leitores de Cartão',   add:() => addNewModel('card') },
    tv:{      title:'TVs',           add:() => addNewModel('tv') },
    mobile:{  title:'Celulares',     add:() => openInlineForm('mobile') }
};
function selectModelType(type, btn) {
    _selectedModelType = type;
    Object.values(_MODEL_UL).forEach(id => document.getElementById(id)?.classList.add('hidden'));
    document.getElementById(_MODEL_UL[type])?.classList.remove('hidden');
    const t = document.getElementById('md-detail-title'); if (t) t.textContent = _MODEL_META[type].title;
    // Sub-aba ativa: .active (quem já usava) + aria-current (o visual sai dele)
    document.querySelectorAll('.cfg-md-tab').forEach(b => { b.classList.remove('active'); b.removeAttribute('aria-current'); });
    const aba = btn || document.querySelector(`.cfg-md-tab[data-mt="${type}"]`);
    if (aba) { aba.classList.add('active'); aba.setAttribute('aria-current', 'page'); }
}
function addSelectedModel() { _MODEL_META[_selectedModelType].add(); }

// ── Configurações: seções (controle segmentado) e sub-abas de Dados ──
// Só trocam o que aparece na página; nenhuma regra muda.
const CF_SECOES = {
    modelos:      { titulo: 'Modelos e Templates',          sub: 'Os modelos que aparecem nos cadastros dos guichês.',                 dica: 'Periféricos, TVs e celulares.' },
    equipamentos: { titulo: 'Informações dos Equipamentos', sub: 'As categorias da seção Equipamentos, com o prefixo do código.',     dica: 'Categorias e prefixos.' },
    acessos:      { titulo: 'Grupos de Acessos',            sub: 'Os grupos dos Acessos Corporativos e quantos acessos cada um tem.', dica: 'Grupos dos acessos.' },
    convenios:    { titulo: 'Convênios',                    sub: 'Os convênios que os guichês podem atender, com a cor e o que cada um exige.', dica: 'Nome, cor e exigências.' },
    dados:        { titulo: 'Dados',                        sub: 'Backup, restauração e logs do inventário.',                        dica: 'Backup e logs.' }
};
function cfSecao(nome) {
    const s = CF_SECOES[nome];
    if (!s) return;
    document.querySelectorAll('#settings-modal [data-cf-secao]').forEach(b => {
        if (b.dataset.cfSecao === nome) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('#settings-modal [data-cf-view]').forEach(v => v.classList.toggle('hidden', v.dataset.cfView !== nome));
    const t = document.getElementById('cf-titulo'); if (t) t.textContent = s.titulo;
    const u = document.getElementById('cf-sub');    if (u) u.textContent = s.sub;
    const d = document.getElementById('cf-seg-dica'); if (d) d.textContent = s.dica;
    if (nome === 'convenios') renderConveniosConfig();   // contagem de guichês sempre atual ao abrir
}
function cfDados(aba) {
    document.querySelectorAll('#settings-modal [data-cf-dados]').forEach(b => {
        if (b.dataset.cfDados === aba) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('#settings-modal [data-cf-dados-view]').forEach(v => v.classList.toggle('hidden', v.dataset.cfDadosView !== aba));
}

// ── Modal de informações da categoria (Tipo/Fabricante/Fornecedor) ──
let _catInfoNome = null;
function openCatInfo(nome) {
    _catInfoNome = nome;
    const cat = (typeof categoriasEquip !== 'undefined' && categoriasEquip[nome]) || {};
    const t = document.getElementById('cat-info-title');
    if (t) t.textContent = cat.nome ? `${cat.nome} · ${cat.prefixo}` : nome;
    renderCatInfoLists();
    document.getElementById('cat-info-modal')?.classList.remove('hidden');
}
function closeCatInfo() { document.getElementById('cat-info-modal')?.classList.add('hidden'); }
function _catInfoEdit() { const n = _catInfoNome; closeCatInfo(); editCategoriaEquip(n); }
function _catInfoDelete() { const n = _catInfoNome; closeCatInfo(); deleteCategoriaEquip(n); }

function deleteCategoriaEquip(nome) {
    // Verifica se há equipamentos usando essa categoria
    const emUso = equipData.some(e => e.categoria === nome);
    if (emUso && !confirm(`A categoria "${nome}" está em uso por equipamentos cadastrados.\nDeseja remover mesmo assim?`)) return;
    if (!emUso && !confirm(`Remover a categoria "${nome}"?`)) return;
    delete categoriasEquip[nome];
    DB.set('itCategoriasEquip', categoriasEquip);
    _populateCategoriaSelect();
    renderCategoriasSettings();
}

// ── Nova categoria rápida — usada tanto pelo "+" do form de equipamento
// quanto pelo "+" do card Informações dos Equipamentos (Configurações) ──
let _novaCatFromConfig = false;
function abrirNovaCategoria(fromConfig = false) {
    _novaCatFromConfig = fromConfig;
    const modal = document.getElementById('nova-cat-modal');
    if (!modal) return;
    document.getElementById('nova-cat-nome').value    = '';
    document.getElementById('nova-cat-prefixo').value = '';
    document.getElementById('nova-cat-subtipo').value = 'Equipamentos Analíticos';
    modal.classList.remove('hidden');
    document.getElementById('nova-cat-nome')?.focus();
}
function fecharNovaCategoria() {
    const modal = document.getElementById('nova-cat-modal');
    if (modal) modal.classList.add('hidden');
}
function salvarNovaCategoria() {
    const nome    = (document.getElementById('nova-cat-nome')?.value    || '').trim();
    const prefixo = (document.getElementById('nova-cat-prefixo')?.value || '').trim().toUpperCase();
    const subtipo = (document.getElementById('nova-cat-subtipo')?.value || '').trim() || 'Equipamentos Analíticos';
    if (!nome || !prefixo) return alert('Preencha o nome e o prefixo.');
    if (prefixo.length < 2 || prefixo.length > 4) return alert('Prefixo deve ter 2 a 4 letras.');
    if (categoriasEquip[nome]) return alert(`Categoria "${nome}" já existe.`);
    if (Object.values(categoriasEquip).some(c => c.prefixo === prefixo)) return alert(`Prefixo "${prefixo}" já em uso.`);

    categoriasEquip[nome] = { nome, prefixo, subtipo };
    DB.set('itCategoriasEquip', categoriasEquip);
    _populateCategoriaSelect();
    renderCategoriasSettings();
    fecharNovaCategoria();

    if (_novaCatFromConfig) {
        // Veio do card de Configurações → abre direto o popup de infos da categoria
        _novaCatFromConfig = false;
        openCatInfo(nome);
    } else {
        // Veio do form de equipamento → seleciona a categoria criada
        const sel = document.getElementById('equip-categoria');
        if (sel) { sel.value = nome; onEquipCategoriaChange(nome); }
    }
}

function _gerarCodigoEquip(categoria) {
    const prefix = EQUIP_PREFIXOS[categoria];
    if (!prefix) return '';
    let max = 0;
    equipData.forEach(e => {
        if (e.codigo && e.codigo.startsWith(prefix + '-')) {
            const n = parseInt(e.codigo.split('-')[1]) || 0;
            if (n > max) max = n;
        }
    });
    return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

function onEquipCategoriaChange(cat) {
    // Código/Patrimônio segue a lógica da categoria
    const codInp = document.getElementById('equip-codigo');
    const isNew  = !(document.getElementById('equip-id')?.value);
    if (codInp && isNew) {
        codInp.value = cat ? _gerarCodigoEquip(cat) : '';
    }
    // Tipo/Fabricante/Fornecedor: só mostram o que está cadastrado NESSA categoria
    _populateEquipScopedSelects(cat);
    _checkEquipChanges();
}

// Preenche os selects de Tipo/Fabricante/Fornecedor do form de equipamento
// com os itens cadastrados na categoria informada (escopado). Sem categoria,
// ficam vazios e desabilitados. `preset` permite forçar o valor selecionado
// de cada campo (usado ao editar um equipamento existente ou após quick-add).
function _populateEquipScopedSelects(cat, preset = {}) {
    ['tipo', 'fabricante', 'fornecedor'].forEach(key => {
        const cfg = CAT_SUB[key];
        const sel = document.getElementById(cfg.selectId);
        if (!sel) return;
        const keepVal = preset[key] !== undefined ? preset[key] : sel.value;
        sel.innerHTML = '<option value="">— Selecione —</option>';
        const items = cat ? _catArr(cat, key) : [];
        items.forEach(v => {
            const opt = document.createElement('option');
            opt.value = opt.textContent = v;
            sel.appendChild(opt);
        });
        // Preserva o valor atual/existente mesmo que não esteja mais na lista
        if (keepVal && !items.includes(keepVal)) {
            const opt = document.createElement('option');
            opt.value = opt.textContent = keepVal;
            sel.appendChild(opt);
        }
        sel.value = keepVal || '';
        sel.disabled = !cat;
    });
}

// Cadeado do Tipo — agora habilita/desabilita o select
let _tipoLocked = false;
function toggleTipoLock() {
    _tipoLocked = !_tipoLocked;
    const sel = document.getElementById('equip-tipo');
    if (sel) {
        sel.disabled = _tipoLocked;
        sel.style.opacity = _tipoLocked ? '.5' : '1';
    }
    _setTipoLockIcon(_tipoLocked);
}
function _setTipoLockIcon(locked) {
    _tipoLocked = locked;
    const btn  = document.getElementById('equip-tipo-lock');
    const icon = document.getElementById('equip-tipo-lock-icon');
    if (btn)  btn.classList.toggle('unlocked', !locked);
    if (icon) icon.className = locked ? 'ph ph-lock-simple' : 'ph ph-lock-open';
}

// ══════════════════════════════════════════════════════════════

/* ── Imagens do equipamento: link em vez de Base64 ──────────────────────
   Antes a foto ia inteira (Base64) pra dentro do itEquipamentos — cada
   leitura do nó baixava todas as fotos de todos os equipamentos. Agora:
     1. a imagem é reduzida no navegador (lado maior 1600px, JPEG);
     2. sobe pro Google Drive pelo mesmo Apps Script dos Documentos;
     3. no banco fica só o LINK da imagem.
   Se o Drive falhar, ou a imagem não abrir pelo link (arquivo sem
   compartilhamento público), guarda a versão REDUZIDA em Base64 — bem
   menor que antes, e a foto não se perde. Também dá pra colar um link.
   Imagens antigas em Base64 continuam aparecendo normalmente; o botão
   "Otimizar imagens" em Configurações converte as antigas. */
const IMG_LADO_MAX   = 1600;
const IMG_QUALIDADE  = 0.82;
const IMG_LIMITE_MB  = 15;
let _imgsEnviando = 0;   // uploads em andamento — Salvar espera por eles

function _urlImagemDrive(id) { return `https://lh3.googleusercontent.com/d/${id}=w${IMG_LADO_MAX}`; }

// Reduz a imagem (File, Blob ou dataURL) → dataURL JPEG
function _comprimirImagem(origem) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            const escala = Math.min(1, IMG_LADO_MAX / Math.max(img.width, img.height));
            const c = document.createElement('canvas');
            c.width = Math.round(img.width * escala); c.height = Math.round(img.height * escala);
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);   // PNG transparente → fundo branco
            ctx.drawImage(img, 0, 0, c.width, c.height);
            if (typeof origem !== 'string') URL.revokeObjectURL(img.src);
            resolve(c.toDataURL('image/jpeg', IMG_QUALIDADE));
        };
        img.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
        img.src = typeof origem === 'string' ? origem : URL.createObjectURL(origem);
    });
}

// A imagem abre por este endereço? (link do Drive sem permissão pública não abre)
function _imagemAbre(url, ms = 10000) {
    return new Promise(resolve => {
        const img = new Image();
        const t = setTimeout(() => { img.src = ''; resolve(false); }, ms);
        img.onload  = () => { clearTimeout(t); resolve(img.naturalWidth > 0); };
        img.onerror = () => { clearTimeout(t); resolve(false); };
        img.src = url;
    });
}

// dataURL reduzido → link do Drive; se não der, devolve o próprio dataURL
async function _guardarImagem(dataUrl, nome) {
    try {
        const id = await _enviarParaDrive(nome.replace(/\.[^.]+$/, '') + '.jpg', 'image/jpeg', dataUrl.split(',')[1]);
        if (id) {
            const url = _urlImagemDrive(id);
            if (await _imagemAbre(url)) return url;
            console.warn('[Imagem] Enviada ao Drive, mas o link não abre (compartilhamento). Guardando a versão reduzida.');
        }
    } catch (e) { console.warn('[Imagem] Falha no envio ao Drive, guardando a versão reduzida:', e); }
    return dataUrl;
}

async function handleEquipImgUpload(input) {
    const file = input.files[0];
    if (!file) return;
    input.value = '';

    if (file.size > IMG_LIMITE_MB * 1024 * 1024) {
        alert('⚠️ Imagem muito grande!\n\n' +
              '"' + file.name + '" tem ' + (file.size / (1024*1024)).toFixed(2) + ' MB.\n\n' +
              'O limite é ' + IMG_LIMITE_MB + ' MB.');
        return;
    }

    // Lista do formulário aberto AGORA: se ele for fechado/trocado durante o
    // envio, a imagem não cai no formulário de outro equipamento.
    const alvo = _equipImagens;
    _imgsEnviando++; _renderEquipThumbs();
    try {
        const reduzida = await _comprimirImagem(file);
        alvo.push(await _guardarImagem(reduzida, file.name));
    } catch (e) {
        alert('Erro ao processar a imagem: ' + e.message);
    } finally {
        _imgsEnviando--; _renderEquipThumbs();
        if (typeof _checkEquipChanges === 'function') _checkEquipChanges();
    }
}

// Link do Drive colado ("…/file/d/ID/view", "open?id=ID") vira link direto de imagem
function _normalizarLinkImagem(url) {
    const m = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([A-Za-z0-9_-]{10,})/);
    return m ? _urlImagemDrive(m[1]) : url;
}

async function adicionarImagemPorLink() {
    const bruto = (prompt('Cole o link da imagem (endereço da imagem ou link de compartilhamento do Google Drive):') || '').trim();
    if (!bruto) return;
    if (!/^https?:\/\//i.test(bruto)) return alert('O link precisa começar com http:// ou https://');
    const url = _normalizarLinkImagem(bruto);
    const alvo = _equipImagens;
    _imgsEnviando++; _renderEquipThumbs();
    const abre = await _imagemAbre(url);
    _imgsEnviando--;
    if (!abre) {
        _renderEquipThumbs();
        return alert('Não foi possível abrir a imagem por esse link.\n\nSe for do Google Drive, deixe o arquivo como "Qualquer pessoa com o link".');
    }
    alvo.push(url);
    _renderEquipThumbs();
    if (typeof _checkEquipChanges === 'function') _checkEquipChanges();
}

function _renderEquipThumbs() {
    const grid = document.getElementById('equip-thumbs-grid');
    if (!grid) return;
    grid.innerHTML = '';
    _equipImagens.forEach((src, i) => {
        const item = document.createElement('div');
        item.className = 'equip-thumb-item';
        item.innerHTML = `<img src="${escURL(src)}" alt="img ${escHTML(i+1)}">
            <button class="equip-thumb-del" onclick="_removeEquipImg(${escHTML(i)})" title="Remover">
                <i class="ph ph-x"></i>
            </button>`;
        grid.appendChild(item);
    });
    // Imagens ainda sendo enviadas
    for (let i = 0; i < _imgsEnviando; i++) {
        const pend = document.createElement('div');
        pend.className = 'equip-thumb-add equip-thumb-enviando';
        pend.innerHTML = '<i class="ph ph-spinner"></i><span>Enviando...</span>';
        grid.appendChild(pend);
    }
    // Botão "Adicionar"
    const add = document.createElement('div');
    add.className = 'equip-thumb-add';
    add.onclick   = () => document.getElementById('equip-img-file').click();
    add.innerHTML = '<i class="ph ph-plus"></i><span>Adicionar</span>';
    grid.appendChild(add);
    // Botão "Por link"
    const link = document.createElement('div');
    link.className = 'equip-thumb-add';
    link.onclick   = adicionarImagemPorLink;
    link.innerHTML = '<i class="ph ph-link"></i><span>Por link</span>';
    grid.appendChild(link);
}

/* Otimizar imagens antigas: converte as fotos Base64 que já estão no banco
   (enviadas antes desta mudança) em link do Drive — ou, se o Drive não
   aceitar, pelo menos na versão reduzida. Grava equipamento por equipamento,
   só o campo imagens, então não atropela quem estiver editando outra coisa. */
async function otimizarImagensEquipamentos(btn) {
    const alvos = equipData.filter(e => (Array.isArray(e.imagens) && e.imagens.some(s => typeof s === 'string' && s.startsWith('data:'))) || e.imagemB64);
    if (!alvos.length) return alert('Nenhuma imagem antiga em Base64 — tudo já otimizado.');
    if (!confirm(`${alvos.length} equipamento(s) têm imagens antigas guardadas dentro do banco.\n\nConverter agora? Pode levar alguns minutos; não feche o Inventário.`)) return;
    const rotulo = btn ? btn.innerHTML : '';
    let feitos = 0, imgs = 0, antes = 0, depois = 0;
    try {
        for (const e of alvos) {
            if (btn) { btn.disabled = true; btn.textContent = `Otimizando ${feitos + 1}/${alvos.length}...`; }
            const lista = Array.isArray(e.imagens) && e.imagens.length ? e.imagens : [e.imagemB64];
            const novas = [];
            for (const src of lista) {
                if (typeof src !== 'string' || !src.startsWith('data:')) { novas.push(src); continue; }
                antes += src.length;
                let nova = src;
                try { nova = await _guardarImagem(await _comprimirImagem(src), (e.codigo || e.nome || 'equipamento') + '-' + (novas.length + 1)); }
                catch (err) { console.warn('[Otimizar] imagem mantida como estava:', err); }
                // Só troca se ficou menor (link, ou Base64 reduzido de verdade)
                if (nova.length >= src.length) nova = src;
                depois += nova.length; imgs++;
                novas.push(nova);
            }
            e.imagens = novas;
            await DB.set(`itEquipamentos/${e.id}/imagens`, novas);
            if (e.imagemB64) { delete e.imagemB64; await DB.remove(`itEquipamentos/${e.id}/imagemB64`); }
            feitos++;
        }
        const mb = n => (n / (1024 * 1024)).toFixed(1);
        alert(`Pronto: ${imgs} imagem(ns) em ${feitos} equipamento(s).\nTamanho no banco: ${mb(antes)} MB → ${mb(depois)} MB.`);
        if (typeof registrarLog === 'function') registrarLog('', 'equip-analitico', 'Imagens otimizadas', `${imgs} imagem(ns), ${mb(antes)} MB → ${mb(depois)} MB`);
    } catch (err) {
        alert(`Parou no meio (${feitos} de ${alvos.length} concluídos): ${err.message}\nPode rodar de novo — continua de onde parou.`);
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = rotulo; }
    }
}

function _removeEquipImg(idx) {
    _equipImagens.splice(idx, 1);
    _renderEquipThumbs();
}

// ── Carrossel no detalhe ──────────────────────────────────────
function _initEquipCarousel(imgs) {
    _equipCarIdx = 0;
    _equipImagens = []; // reset form state
    const wrap    = document.getElementById('eqd-car-wrap');
    const imgEl   = document.getElementById('eqd-car-img');
    const prev    = document.getElementById('eqd-car-prev');
    const next    = document.getElementById('eqd-car-next');
    const dots    = document.getElementById('eqd-car-dots');
    const counter = document.getElementById('eqd-car-counter');

    if (!wrap) return;

    if (!imgs || !imgs.length) {
        wrap.style.display = 'none';
        return;
    }

    wrap.style.display = 'block';
    imgEl.src = imgs[0];

    // Mostrar/ocultar navegação
    const multi = imgs.length > 1;
    if (prev) prev.style.display = multi ? 'flex' : 'none';
    if (next) next.style.display = multi ? 'flex' : 'none';
    if (counter) {
        counter.style.display = multi ? 'block' : 'none';
        counter.textContent   = '1 / ' + imgs.length;
    }

    // Dots
    if (dots) {
        dots.innerHTML = '';
        imgs.forEach((_, i) => {
            const d = document.createElement('button');
            d.className = 'eqd-car-dot' + (i === 0 ? ' active' : '');
            d.onclick   = () => equipCarGo(i, imgs);
            dots.appendChild(d);
        });
    }

    // Salva imgs no wrap para navegação
    wrap._imgs = imgs;
}

// Zoom da imagem do equipamento (aba Informações) — clica na imagem do
// carrossel, abre ela grande em tela cheia. Mesma imagem (base64/bitmap),
// só maior — não precisa converter nada, o <img src> já é o bitmap inteiro.
function abrirZoomImagem(src) {
    if (!src) return;
    document.getElementById('img-zoom-el').src = src;
    document.getElementById('img-zoom-modal').classList.remove('hidden');
}
function fecharZoomImagem() {
    document.getElementById('img-zoom-modal').classList.add('hidden');
    document.getElementById('img-zoom-el').src = '';
}

function equipCarNav(dir) {
    const wrap = document.getElementById('eqd-car-wrap');
    if (!wrap || !wrap._imgs) return;
    equipCarGo((_equipCarIdx + dir + wrap._imgs.length) % wrap._imgs.length, wrap._imgs);
}

function equipCarGo(idx, imgs) {
    _equipCarIdx = idx;
    const imgEl   = document.getElementById('eqd-car-img');
    const dots    = document.getElementById('eqd-car-dots');
    const counter = document.getElementById('eqd-car-counter');
    if (imgEl)   imgEl.src = imgs[idx];
    if (counter) counter.textContent = (idx + 1) + ' / ' + imgs.length;
    if (dots) {
        [...dots.children].forEach((d, i) => d.classList.toggle('active', i === idx));
    }
}

// ══════════════════════════════════════════════════════════════
// FILTROS — EQUIPAMENTOS E ACESSOS
// ══════════════════════════════════════════════════════════════

// Estado dos filtros
const _equipFilters  = { categoria: '', status: '' };
const _accessFilters = { assinatura: '', '2fa': '', drive: '' };

// Abre/fecha painel de filtros
function toggleFilterPanel(panelId, btn) {
    const panel = document.getElementById(panelId);
    if (!panel) return;
    const isHidden = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !isHidden);
    if (btn) btn.classList.toggle('active', isHidden);
}

// ── Filtros de Equipamentos ──────────────────────────────────
function toggleEquipFilterChip(btn) {
    const key = btn.dataset.key;
    const val = btn.dataset.val;
    // Marca ativo apenas o chip clicado no grupo
    btn.closest('.filter-chip-group').querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    _equipFilters[key] = val;
    renderEquipGrid();
}

function clearEquipFilters() {
    _equipFilters.categoria = '';
    _equipFilters.status    = '';
    document.querySelectorAll('#equip-filter-panel .filter-chip').forEach(c => {
        c.classList.toggle('active', c.dataset.val === '');
    });
    renderEquipGrid();
}

// Painel flutuante (popover) do filtro de Equipamentos — mesmo padrão do
// filtro de Estoque (toggleEstoqueFilterPanel): não empurra o layout, some
// ao clicar fora. Os dados filtrados continuam os de Equipamentos
// (Categoria/Status próprios) — só a moldura mudou.
function toggleEquipFilterPanel() {
    const pop = document.getElementById('equip-filter-panel');
    const btn = document.getElementById('btn-equip-filter');
    if (!pop) return;
    const wasOpen = pop.classList.contains('open');
    pop.classList.toggle('open', !wasOpen);
    btn?.classList.toggle('active', !wasOpen);
    if (!wasOpen) {
        const closeOnOutside = (e) => {
            if (!pop.contains(e.target) && e.target !== btn && !btn?.contains(e.target)) {
                pop.classList.remove('open');
                btn?.classList.remove('active');
                document.removeEventListener('click', closeOnOutside);
            }
        };
        setTimeout(() => document.addEventListener('click', closeOnOutside), 0);
    }
}

// ── Filtros de Acessos ───────────────────────────────────────
function toggleAccessFilterChip(btn) {
    const key = btn.dataset.key;
    const val = btn.dataset.val;
    btn.closest('.filter-chip-group').querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    _accessFilters[key] = val;
    renderAccesses();
}

function clearAccessFilters() {
    _accessFilters.assinatura = '';
    _accessFilters['2fa']     = '';
    _accessFilters.drive      = '';
    document.querySelectorAll('#access-filter-panel .filter-chip').forEach(c => {
        c.classList.toggle('active', c.dataset.val === '');
    });
    renderAccesses();
}

// Aplica filtros de acessos num item
function _accessPassesFilters(item) {
    if (_accessFilters.assinatura === 'com'  && !item.assinatura)  return false;
    if (_accessFilters.assinatura === 'sem'  &&  item.assinatura)  return false;
    if (_accessFilters['2fa']     === 'com'  && !item.twoFA)       return false;
    if (_accessFilters['2fa']     === 'sem'  &&  item.twoFA)       return false;
    if (_accessFilters.drive      === 'com'  && !item.linkDrive)   return false;
    if (_accessFilters.drive      === 'sem'  &&  item.linkDrive)   return false;
    return true;
}

function showEquipamentosView() {
    closeModals();
    ['units-view','computers-view','accesses-view','estoque-view'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.classList.add('hidden'); el.classList.remove('active'); }
    });
    currentUnitId = null;
    const ev = document.getElementById('equip-view');
    ev.classList.remove('hidden');
    ev.classList.add('active');
    setEquipMode('ativos'); // sempre entra pelos Ativos, mesmo se saiu no Dashboard da última vez
    _populateEquipUnidades();
}

// Alterna entre "Ativos" (grade dos equipamentos cadastrados — comportamento
// de sempre) e "Dashboard" (por enquanto só a estrutura; o conteúdo vem
// depois). Busca/Adicionar/Lixeira/filtro só fazem sentido nos Ativos.
let _equipMode = 'ativos';
function setEquipMode(mode) {
    _equipMode = mode;
    document.getElementById('equip-mode-btn-ativos')?.classList.toggle('active', mode === 'ativos');
    document.getElementById('equip-mode-btn-dashboard')?.classList.toggle('active', mode === 'dashboard');
    document.getElementById('btn-equip-filter')?.classList.toggle('hidden', mode !== 'ativos');
    document.getElementById('equip-ativos-subbar')?.classList.toggle('hidden', mode !== 'ativos');
    document.getElementById('equip-grid')?.classList.toggle('hidden', mode !== 'ativos');
    document.getElementById('equip-dashboard-view')?.classList.toggle('hidden', mode !== 'dashboard');
    if (mode !== 'ativos') {
        document.getElementById('equip-filter-panel')?.classList.remove('open');
        document.getElementById('btn-equip-filter')?.classList.remove('active');
    } else {
        renderEquipGrid();
    }
}

// ══════════════════════════════════════════════════════════════
// ESTOQUE — Modelos de hardware gerados a partir dos computadores
// já cadastrados (CPU/Placa Mãe/RAM/Vídeo/Disco/Monitor). Reaproveita
// o mesmo catálogo de "Templates PC" (modelSettings.compPresets) já
// usado em "Usar Configuração Salva" no form de computador — sem criar
// um banco de dados paralelo.
// ══════════════════════════════════════════════════════════════

let _estoqueUnitId = null;

function showEstoqueView() {
    closeModals();
    ['units-view', 'computers-view', 'accesses-view', 'equip-view'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.classList.add('hidden'); el.classList.remove('active'); }
    });
    const ev = document.getElementById('estoque-view');
    ev.classList.remove('hidden');
    ev.classList.add('active');
    _estoqueUnitId = null;
    _estoqueMode = 'unidades';
    document.getElementById('estoque-mode-btn-unidades')?.classList.add('active');
    document.getElementById('estoque-mode-btn-catalogo')?.classList.remove('active');
    document.getElementById('estoque-units-col')?.classList.remove('hidden');
    document.getElementById('estoque-layout')?.classList.remove('estoque-layout-full');
    document.getElementById('estoque-filter-btn')?.classList.add('hidden');
    document.getElementById('estoque-filter-panel')?.classList.remove('open');
    document.getElementById('estoque-filter-btn')?.classList.remove('active');
    document.getElementById('estoque-catalog-view-toggle')?.classList.add('hidden');
    renderEstoqueUnits();
    renderEstoqueComps();
}

// Atualiza o painel da direita respeitando o modo atual (Unidades, ou
// Todos os equipamentos em Lista/Gráfico)
function _refreshEstoquePanel() {
    if (_estoqueMode === 'catalogo') _renderEstoqueCatalogAtual();
    else renderEstoqueComps();
}

// Dentro do modo catálogo, respeita a sub-aba atual (Lista ou Gráfico)
function _renderEstoqueCatalogAtual() {
    if (_estoqueCatalogView === 'lista') renderEstoqueLista();
    else renderEstoqueCatalogo();
}

// Alterna entre Lista (planilha) e Gráfico (cards) dentro do modo catálogo
let _estoqueCatalogView = 'grafico';
function setEstoqueCatalogView(view) {
    _estoqueCatalogView = view;
    document.getElementById('estoque-catalog-view-btn-grafico')?.classList.toggle('active', view === 'grafico');
    document.getElementById('estoque-catalog-view-btn-lista')?.classList.toggle('active', view === 'lista');
    // Na Lista o botão é de ENTRADA de item (peças/equipamentos novos no
    // almoxarifado); no Gráfico é de montagem/cadastro de equipamento.
    const addBtn = document.getElementById('estoque-add-equip-btn');
    if (addBtn) addBtn.innerHTML = view === 'lista'
        ? '<i class="ph ph-plus"></i> Entrada de Novo Item'
        : '<i class="ph ph-plus"></i> Adicionar Novo Template';
    // A busca fica FORA (na subbar) pras duas views; só troca o valor/placeholder
    const buscaInput = document.getElementById('estoque-catalog-search-input');
    if (buscaInput) {
        buscaInput.value = view === 'lista' ? _listaBusca : _graficoBusca;
        buscaInput.placeholder = view === 'lista' ? 'Buscar por código, especificação ou tipo...' : 'Buscar por código ou modelo...';
    }
    // Filtro de Tipo muda com a view: no Gráfico o chip é "PCs" (montados);
    // na Lista ele abre em peças individuais (Processador, RAM, etc.)
    document.querySelectorAll('.chip-tipo-pc').forEach(c => c.classList.toggle('hidden', view === 'lista'));
    document.querySelectorAll('.chip-tipo-peca').forEach(c => c.classList.toggle('hidden', view !== 'lista'));
    // Filtros são separados por view — reflete o da view atual nos chips
    _aplicarChipsDoFiltro();
    _renderEstoqueCatalogAtual();
}

// Busca única na subbar, mas com estado por view (Gráfico x Lista)
function _onEstoqueBusca(v) {
    if (_estoqueCatalogView === 'lista') { _listaBusca = v; _renderListaBody(); }
    else { _graficoBusca = v; renderEstoqueCatalogo(); }
}

// Alterna entre navegar por Unidade (padrão) e ver todos os equipamentos
// de todas as unidades juntos, num catálogo único. O ícone de filtro (Tipo +
// Status), o sub-toggle Lista/Gráfico e o botão Adicionar Equipamento só
// aparecem no modo catálogo — na navegação por Unidade não fazem sentido.
let _estoqueMode = 'unidades';
function setEstoqueMode(mode) {
    _estoqueMode = mode;
    const col = document.getElementById('estoque-units-col');
    const layout = document.getElementById('estoque-layout');
    document.getElementById('estoque-mode-btn-unidades')?.classList.toggle('active', mode === 'unidades');
    document.getElementById('estoque-mode-btn-catalogo')?.classList.toggle('active', mode === 'catalogo');
    document.getElementById('estoque-filter-btn')?.classList.toggle('hidden', mode !== 'catalogo');
    document.getElementById('estoque-catalog-view-toggle')?.classList.toggle('hidden', mode !== 'catalogo');
    if (mode !== 'catalogo') {
        document.getElementById('estoque-filter-panel')?.classList.remove('open');
        document.getElementById('estoque-filter-btn')?.classList.remove('active');
    }
    if (mode === 'catalogo') {
        col?.classList.add('hidden');
        layout?.classList.add('estoque-layout-full');
        _renderEstoqueCatalogAtual();
    } else {
        col?.classList.remove('hidden');
        layout?.classList.remove('estoque-layout-full');
        renderEstoqueComps();
    }
}

// Painel flutuante (popover) — igual ao padrão usado em Estoque/Requests no
// dashboard principal: não ocupa espaço no layout, some ao clicar fora.
function toggleEstoqueFilterPanel() {
    const pop = document.getElementById('estoque-filter-panel');
    const btn = document.getElementById('estoque-filter-btn');
    if (!pop) return;
    const wasOpen = pop.classList.contains('open');
    pop.classList.toggle('open', !wasOpen);
    btn?.classList.toggle('active', !wasOpen);
    if (!wasOpen) {
        const closeOnOutside = (e) => {
            if (!pop.contains(e.target) && e.target !== btn && !btn?.contains(e.target)) {
                pop.classList.remove('open');
                btn?.classList.remove('active');
                document.removeEventListener('click', closeOnOutside);
            }
        };
        setTimeout(() => document.addEventListener('click', closeOnOutside), 0);
    }
}

// Filtro do catálogo — Tipo e Status, 1 chip ativo por grupo. Gráfico e Lista
// têm filtros SEPARADOS (mexer num não afeta o outro).
const _filtrosGrafico = { tipo: 'todos', status: 'todos' };
const _filtrosLista   = { tipo: 'todos', status: 'todos' };
function _filtrosAtuais() { return _estoqueCatalogView === 'lista' ? _filtrosLista : _filtrosGrafico; }
// Reflete o filtro da view atual nos chips do popover (ao trocar de view)
function _aplicarChipsDoFiltro() {
    const f = _filtrosAtuais();
    document.querySelectorAll('.filter-chip[data-key="tipo"]').forEach(c => c.classList.toggle('active', c.dataset.val === f.tipo));
    document.querySelectorAll('.filter-chip[data-key="status"]').forEach(c => c.classList.toggle('active', c.dataset.val === f.status));
}
function toggleEstoqueFilterChip(btn) {
    const key = btn.dataset.key;
    const val = btn.dataset.val;
    btn.closest('.filter-chip-group').querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    _filtrosAtuais()[key] = val;
    _renderEstoqueCatalogAtual();
}

function _compHasHw(comp) {
    return !!(comp.hw_model || comp.hw_cpu || comp.hw_mobo || comp.hw_ram || comp.hw_disk || comp.hw_gpu || comp.hw_monitor);
}

function _presetIndexForComp(unitId, compId) {
    if (!modelSettings.compPresets) return -1;
    return modelSettings.compPresets.findIndex(p => p.unitId === unitId && p.compId === compId);
}

// Responsividade Estoque → Dashboard: quando um Modelo atrelado a um
// computador é editado (Hardware), grava o mesmo Hardware no computador de
// verdade dentro da unidade, pra tudo ficar sempre sincronizado.
function _syncPresetToComputer(preset) {
    if (!preset || !preset.unitId || !preset.compId) return;
    const unit = inventoryData.find(u => u.id === preset.unitId);
    if (!unit || !unit.computers) return;
    const comp = unit.computers.find(c => c.id === preset.compId);
    if (!comp) return;
    comp.hw_model = preset.hw_model || '';
    comp.hw_cpu = preset.hw_cpu || '';
    comp.hw_mobo = preset.hw_mobo || '';
    comp.hw_ram = preset.hw_ram || '';
    comp.hw_disk = preset.hw_disk || '';
    comp.hw_gpu = preset.hw_gpu || '';
    comp.hw_monitor = preset.hw_monitor || '';
    comp.hw_nic = preset.hw_nic || '';
    comp.hw_pci = preset.hw_pci || '';
    // Tipo do guichê (contagem do dashboard) acompanha o Modelo da Máquina
    comp.type = _tipoFromModeloSpec(preset.hw_model);
    if (preset.os) comp.os = preset.os;
    if (preset.os_arch) comp.os_arch = preset.os_arch;
    // Acessos & Senhas do PC também são do Hardware — viajam junto com a máquina
    comp.access_pc_pass = preset.access_pc_pass || '';
    comp.access_any_id = preset.access_any_id || '';
    comp.access_any_pass = preset.access_any_pass || '';
    comp.access_rdp_user = preset.access_rdp_user || '';
    comp.access_rdp_pass = preset.access_rdp_pass || '';
    saveToStorage();
    renderUnits();
    if (currentUnitId === preset.unitId) renderComputers();
}

// Preenche o select de Guichê (Localização do Modelo em Estoque) com TODOS
// os guichês JÁ CADASTRADOS na unidade escolhida — os ocupados aparecem
// marcados; escolher um ocupado pede confirmação na hora de salvar (troca:
// o Hardware que estava lá volta pra Disponível e o seu assume o lugar).
function _atualizarSelectGuiche() {
    const unitId = document.getElementById('inl-pc-unit').value;
    const origCompId = document.getElementById('inl-pc-orig-compid').value;
    const unit = inventoryData.find(u => u.id === unitId);
    const sel = document.getElementById('inl-pc-compname');
    const warning = document.getElementById('inl-pc-compname-warning');
    if (!sel) return;
    const guiches = unit?.computers || [];
    if (!guiches.length) {
        sel.innerHTML = '';
        sel.disabled = true;
        if (warning) { warning.style.display = ''; warning.textContent = 'Esta unidade não tem nenhum Guichê cadastrado — crie um Guichê lá primeiro (em Dashboard → essa unidade → Novo Guichê).'; }
        return;
    }
    sel.disabled = false;
    if (warning) warning.style.display = 'none';
    sel.innerHTML = guiches.map(c => {
        const ocupadoIdx = (typeof _presetIndexForComp === 'function') ? _presetIndexForComp(unitId, c.id) : -1;
        const ocupado = ocupadoIdx > -1 && c.id !== origCompId;
        const ocupante = ocupado ? (modelSettings.compPresets[ocupadoIdx].serial || modelSettings.compPresets[ocupadoIdx].name) : '';
        return `<option value="${escHTML(c.id)}">${escHTML(c.name)}${escHTML(ocupado ? ` — ocupado (${ocupante})` : '')}</option>`;
    }).join('');
    if ([...sel.options].some(o => o.value === origCompId)) sel.value = origCompId;
}

// Troca qual Guichê já cadastrado está usando este Hardware — limpa o
// Guichê antigo (perdeu o hardware) e vincula o novo, refletindo em ambos os
// lados (Estoque ⇄ Dashboard) — chamado ao editar a Localização de um Modelo.
function _moverPresetParaGuiche(preset, oldUnitId, oldCompId, newUnitId, newCompId) {
    if (oldUnitId && oldCompId) {
        const oldUnit = inventoryData.find(u => u.id === oldUnitId);
        const oldComp = oldUnit && (oldUnit.computers || []).find(c => c.id === oldCompId);
        // Guichê de origem fica ZERADO (como no Desvincular): periféricos
        // voltam pro estoque e até as autorizações são limpas.
        if (oldComp) _limparGuicheCompleto(oldUnit, oldComp);
        _removerLicencaDaUnidade(preset, oldUnit); // licença migra junto
    }
    const newUnit = inventoryData.find(u => u.id === newUnitId);
    const newComp = newUnit && (newUnit.computers || []).find(c => c.id === newCompId);
    preset.unitId = newUnitId;
    preset.compId = newCompId;
    preset.unitName = newUnit ? newUnit.name : '';
    preset.compName = newComp ? newComp.name : '';
    if (newComp) newComp.license = preset.lic_status || 'pirata';
    _criarLicencaDoTemplate(preset, newUnit, newComp);
    // Espelha o hardware no guichê novo ANTES de salvar — salvar antes disso
    // gravava o vínculo (itSettings) com o guichê ainda de hardware vazio
    // (itInventory só pegava o hw_* umas gravações depois), e nessa janela o
    // guichê novo aparecia "Sem modelo" mesmo já com o Template linkado.
    if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(preset);

    // PERSISTE o vínculo novo do Template (vive em itSettings) — sem isso,
    // ao recarregar o Template "voltava" pro guichê antigo com os dados dele.
    saveSettings();
    saveToStorage();
    renderUnits();
    if (currentUnitId === oldUnitId || currentUnitId === newUnitId) renderComputers();

    // Se a tela de Estoque estava olhando a unidade antiga, acompanha até a nova
    if (typeof _estoqueUnitId !== 'undefined' && _estoqueUnitId === oldUnitId && oldUnitId !== newUnitId) {
        _estoqueUnitId = newUnitId;
        if (typeof renderEstoqueUnits === 'function') renderEstoqueUnits();
    }
}

// Lista de unidades (coluna da esquerda)
function renderEstoqueUnits() {
    const list = document.getElementById('estoque-units-list');
    if (!list) return;
    list.innerHTML = '';
    if (!inventoryData.length) {
        list.innerHTML = '<div class="estoque-empty" style="padding:16px">Nenhuma unidade cadastrada.</div>';
        return;
    }
    inventoryData.forEach(unit => {
        const btn = document.createElement('button');
        btn.className = 'estoque-unit-item' + (unit.id === _estoqueUnitId ? ' active' : '');
        btn.onclick = () => { _estoqueUnitId = unit.id; renderEstoqueUnits(); renderEstoqueComps(); };
        btn.innerHTML = `<i class="ph ph-buildings"></i><span>${escHTML(unit.name)}</span>`;
        list.appendChild(btn);
    });
}

// Computadores da unidade selecionada (coluna da direita) + demais
// equipamentos (impressoras, celulares etc.) já cadastrados nela.
// Computadores + demais equipamentos da unidade selecionada.
function renderEstoqueComps() {
    const panel = document.getElementById('estoque-comps-panel');
    if (!panel) return;
    if (!_estoqueUnitId) {
        panel.innerHTML = '<div class="estoque-empty"><i class="ph ph-arrow-left"></i> Selecione uma unidade ao lado.</div>';
        return;
    }
    const unit = inventoryData.find(u => u.id === _estoqueUnitId);
    if (!unit) { panel.innerHTML = '<div class="estoque-empty">Unidade não encontrada.</div>'; return; }

    let html = '';
    const comps = unit.computers || [];
    if (comps.length) {
        const sorted = [...comps].sort(_pcCompare);
        html += `<div class="estoque-comps-grid">${sorted.map(comp => {
            const idx = _presetIndexForComp(unit.id, comp.id);
            const gerado = idx > -1;
            const hw = _compHasHw(comp);
            const serial = gerado ? (modelSettings.compPresets[idx].serial || modelSettings.compPresets[idx].name) : '';
            const dotClass = _ledToDotClass(_statusToLed(comp.status));
            const specs = [
                ['Modelo', comp.hw_model], ['CPU', comp.hw_cpu], ['Placa Mãe', comp.hw_mobo],
                ['RAM', comp.hw_ram], ['Disco', comp.hw_disk], ['Vídeo', comp.hw_gpu], ['Monitor', comp.hw_monitor]
            ].filter(([, v]) => v);
            const clickAction = gerado
                ? `openInlineForm('compPreset', ${idx})`
                : `abrirSeletorModeloParaGuiche('${escJS(unit.id)}','${escJS(comp.id)}')`;
            return `
            <div class="estoque-modelo-card" onclick="${escHTML(clickAction)}" title="${gerado ? 'Clique para ver / editar o Modelo' : 'Clique para anexar um Modelo disponível do estoque'}">
                <div class="equip-status-dot ${dotClass}"></div>
                ${gerado ? `<button class="btn-icon estoque-modelo-log" onclick="event.stopPropagation(); abrirLogsEquipamento('${escJSAttr(serial)}')" title="Histórico de modificações"><i class="ph ph-clock-counter-clockwise"></i></button>` : ''}
                ${gerado ? `<button class="btn-icon btn-delete estoque-modelo-del" onclick="event.stopPropagation(); deleteCompPreset(${escHTML(idx)})" title="Excluir Modelo"><i class="ph ph-trash"></i></button>` : ''}
                <div class="estoque-comp-head">
                    <div class="estoque-comp-icon-box"><i class="ph ph-desktop-tower"></i></div>
                    <strong>${escHTML(gerado ? serial : comp.name)}</strong>
                    ${gerado ? '' : '<span class="estoque-badge-pend">Sem modelo</span>'}
                </div>
                <ul class="estoque-modelo-specs">
                    ${specs.length ? specs.map(([l, v]) => `<li><span>${escHTML(l)}</span><b>${escHTML(v)}</b></li>`).join('') : '<li class="estoque-modelo-specs-empty">Sem dados de hardware</li>'}
                </ul>
                ${!gerado ? `<div class="estoque-comp-actions">
                    <button class="btn-small" onclick="event.stopPropagation(); abrirSeletorModeloParaGuiche('${escJSAttr(unit.id)}','${escJSAttr(comp.id)}')">
                        <i class="ph ph-plus"></i> Adicionar Modelo
                    </button>
                </div>` : ''}
                <div class="estoque-origem-badge"><i class="ph ph-map-pin"></i> ${escHTML(unit.name)} · ${escHTML(comp.name)}</div>
            </div>`;
        }).join('')}</div>`;
    }

    // Demais tipos de equipamento já cadastrados nesta unidade
    const todosOsTipos = [
        ['printer', 'printers'], ['label', 'labels'], ['thermal', 'thermals'],
        ['webcam', 'webcams'], ['bio', 'bios'], ['card', 'cards'], ['tv', 'tvs'], ['mobile', 'mobiles']
    ];
    todosOsTipos.forEach(([type, arrKey]) => {
        const regs = unit[arrKey] || [];
        if (!regs.length) return;
        html += `<h4 class="estoque-subgroup-title"><i class="ph ${escHTML(TIPO_ICON[type])}"></i> ${escHTML(TIPO_LABEL[type])}</h4>`;
        html += `<div class="estoque-comps-grid">${regs.map(reg => _renderEquipCard(reg, type, unit)).join('')}</div>`;
    });

    if (!html) {
        html = `<div class="estoque-empty">${escHTML(unit.name)} ainda não tem equipamentos cadastrados.</div>`;
    }
    panel.innerHTML = html;
}

// Gera (ou atualiza, se já existir) o Modelo de estoque de 1 computador,
// a partir do que já está cadastrado nele (CPU/Placa Mãe/RAM/Vídeo/Disco/Monitor).
// Cada Modelo é identificado por um Código do Produto de 10 dígitos
// (letras + números), gerado automaticamente e sequencial: TI00000001,
// TI00000002... — mas pode ser editado livremente depois (campo "name").
const SERIAL_PREFIX = 'TI';
function _nextSerial() {
    const presets = modelSettings.compPresets || [];
    let max = 0;
    presets.forEach(p => {
        const m = (p.serial || p.name || '').match(new RegExp(`^${SERIAL_PREFIX}(\\d{8})$`));
        if (m) { const n = parseInt(m[1], 10); if (n > max) max = n; }
    });
    return SERIAL_PREFIX + String(max + 1).padStart(8, '0');
}

// Backfill: garante que TODO Template/Modelo já cadastrado (manual ou
// gerado antes desta mudança) também tenha um Código do Produto válido de
// 10 dígitos. Quem já tem código válido não é mexido (não sobrescreve
// código editado manualmente). Roda automaticamente ao carregar os dados.
/* RECUPERAÇÃO — Templates de PC que existiam e sumiram do Estoque.
   O hardware nunca se perdeu: _syncPresetToComputer() sempre espelhou tudo no
   próprio guichê (hw_model/cpu/mobo/ram/disk/gpu/monitor, SO e os Acessos &
   Senhas). Quando o registro do Template some de compPresets, o guichê continua
   com os dados e passa a aparecer como "Sem modelo" — e o Gráfico do Estoque
   fica vazio, porque ele lista Templates, não guichês.
   Esta rotina reconstrói o Template a partir do que está no guichê. É
   idempotente: só cria pra guichê que TEM hardware e NÃO tem Template ligado,
   então rodar de novo não duplica nada. Depois dela o
   migrarPecasDosTemplates() recria as peças a partir dos mesmos campos.
   Ressalva: licença de SO não era espelhada no guichê — Template recuperado
   volta sem licença, e ela precisa ser reatribuída à mão.

   RODA UMA VEZ SÓ POR SESSÃO (_recuperacaoTemplatesFeita). Antes rodava a
   cada snapshot dos 2 listeners, e ERA ISSO que duplicava Template ao
   anexar: anexar grava em 2 nós separados (itSettings = vínculo do
   Template, itInventory = hardware espelhado no guichê). Entre uma
   gravação e outra existe um instante em que o guichê JÁ tem hardware e o
   Template AINDA não consta vinculado — e nesse instante esta função
   "recuperava" um Template novo do hardware do guichê. Como Template
   recuperado nasce sem partIds, ele aparecia Inativo; e como o reparo de
   duplicatas depois soltava ele do guichê, sobrava um Template órfão
   Inativo a cada anexação (3 testes = 3 órfãos, exatamente o relatado).
   Recuperação é rotina de conserto de dado corrompido — só faz sentido na
   carga inicial, nunca no meio de uma ação do usuário. */
let _recuperacaoTemplatesFeita = false;
function recuperarTemplatesDosGuiches() {
    if (_recuperacaoTemplatesFeita) return false;
    if (!Array.isArray(inventoryData) || !inventoryData.length) return false;
    if (!modelSettings.compPresets) modelSettings.compPresets = [];
    // Os 2 nós já carregaram — a partir daqui a foto está completa e a
    // recuperação pode decidir com segurança. Não roda de novo nesta sessão.
    _recuperacaoTemplatesFeita = true;
    let changed = false;

    inventoryData.forEach(unit => {
        (unit.computers || []).forEach(comp => {
            if (!_compHasHw(comp)) return;                          // guichê sem hardware: nada a recuperar
            // Guichê acabou de ser desvinculado/transferido POR ESTE cliente
            // (desvincular, transferência): itSettings (Template solto) e
            // itInventory (hardware do guichê zerado) são 2 nós que sincronizam
            // em momentos diferentes — se este listener rodar com o Template já
            // solto mas o hardware do guichê AINDA não confirmado zerado (eco
            // atrasado), recriava um Template duplicado do hardware "fantasma"
            // que já ia sumir. Essa janela evita recriar enquanto o eco não chega.
            if (_guicheRecemLimpo(comp.id)) return;
            if (_presetIndexForComp(unit.id, comp.id) > -1) return; // já tem Template ligado
            // Trava anti-loop: repararTemplatesDuplicadosGuiche() casa só por
            // compId, enquanto _presetIndexForComp casa por unitId+compId. Um
            // Template com compId certo e unitId vazio/errado passaria batido
            // ali em cima; eu criaria outro, o reparo soltaria o novo por ser
            // duplicata do mesmo compId, e a cada carga nasceria mais um.
            // Checando por compId sozinho, uso a mesma chave do reparo.
            if ((modelSettings.compPresets || []).some(p => p && p.compId === comp.id)) return;
            const code = _nextSerial();
            modelSettings.compPresets.push({
                name: code, serial: code,
                unitId: unit.id, compId: comp.id,
                unitName: unit.name, compName: comp.name,
                hw_model: comp.hw_model || '', hw_cpu: comp.hw_cpu || '', hw_mobo: comp.hw_mobo || '',
                hw_ram: comp.hw_ram || '', hw_disk: comp.hw_disk || '', hw_gpu: comp.hw_gpu || '',
                hw_monitor: comp.hw_monitor || '',
                os: comp.os || 'Windows 11', os_arch: comp.os_arch || 'x64',
                access_pc_pass:  comp.access_pc_pass  || '', access_any_id:   comp.access_any_id   || '',
                access_any_pass: comp.access_any_pass || '', access_rdp_user: comp.access_rdp_user || '',
                access_rdp_pass: comp.access_rdp_pass || '',
                lic_status: 'pirata', licenseStockId: null, license: null,
                dataEntrada: new Date().toISOString(),
                recuperado: true   // marca de auditoria: veio da reconstrução, não de cadastro manual
            });
            changed = true;
            if (typeof registrarLog === 'function') {
                registrarLog(code, 'pc', 'Template recuperado a partir do guichê',
                             `${comp.name} (${unit.name}) — hardware restaurado do proprio guiche`);
            }
        });
    });

    if (changed) saveSettings();
    return changed;
}

function migrarCodigosProduto() {
    const presets = modelSettings.compPresets || [];
    if (!presets.length) return false;
    let changed = false;
    presets.forEach(p => {
        const valido = /^TI\d{8}$/.test(p.serial || '');
        if (!valido) {
            const code = _nextSerial();
            p.serial = code;
            p.name = code; // mesma regra dos novos: o Código do Produto é o identificador
            changed = true;
        } else if (p.name !== p.serial) {
            // Corrige registros antigos onde o nome tinha ficado diferente do
            // código (de quando o campo ainda era editável) — o card sempre
            // mostra o Código do Produto, então nome e código não podem divergir.
            p.name = p.serial;
            changed = true;
        }
    });
    if (changed) saveSettings();
    return changed;
}

// Backfill: puxa os Acessos & Senhas (Guichê/AnyDesk/RDP) que já estavam
// cadastrados em cada computador pro Modelo dele em Estoque — só preenche o
// que estiver faltando/diferente, nunca apaga um valor já existente no Modelo.
function puxarAcessosCadastradosParaEstoque() {
    const presets = modelSettings.compPresets || [];
    if (!presets.length || !inventoryData.length) return false;
    let changed = false;
    const campos = ['access_pc_pass', 'access_any_id', 'access_any_pass', 'access_rdp_user', 'access_rdp_pass'];
    presets.forEach(p => {
        if (!p.unitId || !p.compId) return;
        const unit = inventoryData.find(u => u.id === p.unitId);
        const comp = unit && unit.computers && unit.computers.find(c => c.id === p.compId);
        if (!comp) return;
        campos.forEach(f => {
            const v = comp[f] || '';
            if (v && p[f] !== v) { p[f] = v; changed = true; }
        });
    });
    if (changed) saveSettings();
    return changed;
}

function gerarModeloEstoque(unitId, compId, fromEstoqueView = false) {
    const unit = inventoryData.find(u => u.id === unitId);
    if (!unit) return null;
    const comp = (unit.computers || []).find(c => c.id === compId);
    if (!comp) return null;

    if (!modelSettings.compPresets) modelSettings.compPresets = [];
    const idx = _presetIndexForComp(unitId, compId);
    // Ao atualizar um Modelo já gerado, mantém o Código do Produto que ele já
    // tem (não gera um novo a cada "Gerar do Cadastro", e respeita se o
    // usuário editou o código manualmente); só na 1ª criação sai um código novo.
    const serial = idx > -1 ? (modelSettings.compPresets[idx].serial || modelSettings.compPresets[idx].name) : _nextSerial();

    const data = {
        name: serial, serial,
        dataEntrada: (idx > -1 && modelSettings.compPresets[idx].dataEntrada) ? modelSettings.compPresets[idx].dataEntrada : new Date().toISOString(),
        hw_model: comp.hw_model || '', hw_cpu: comp.hw_cpu || '', hw_mobo: comp.hw_mobo || '',
        hw_ram: comp.hw_ram || '', hw_disk: comp.hw_disk || '', hw_gpu: comp.hw_gpu || '', hw_monitor: comp.hw_monitor || '',
        os: comp.os || '', os_arch: comp.os_arch || '',
        // Acessos & Senhas do PC são do Hardware — ficam atrelados ao Modelo também
        access_pc_pass: comp.access_pc_pass || '', access_any_id: comp.access_any_id || '',
        access_any_pass: comp.access_any_pass || '', access_rdp_user: comp.access_rdp_user || '',
        access_rdp_pass: comp.access_rdp_pass || '',
        unitId: unit.id, compId: comp.id, unitName: unit.name, compName: comp.name
    };
    // Merge (não substitui): preserva partIds/licença/dataEntrada e demais
    // campos que vivem só no Template.
    let saved;
    if (idx > -1) saved = modelSettings.compPresets[idx] = { ...modelSettings.compPresets[idx], ...data };
    else { saved = data; modelSettings.compPresets.push(data); }

    saveSettings();
    if (typeof updateCompPresetSelect === 'function') updateCompPresetSelect();
    if (fromEstoqueView) renderEstoqueComps();
    return saved;
}

// =============================================
// ESTOQUE — Impressoras / Etiquetadoras / Térmicas / Webcams / TVs / Celulares
// =============================================

const EQUIP_SERIAL_PREFIX = { printer: 'IMP', label: 'ETI', thermal: 'IMPT', webcam: 'CAM', bio: 'BIO', card: 'LTC', tv: 'TVS', mobile: 'CEL' };
const PERIF_TYPES     = ['printer', 'label', 'thermal', 'webcam', 'bio', 'card', 'tv'];
const PERIF_ARRAY_KEY = { printer: 'printers', label: 'labels', thermal: 'thermals', webcam: 'webcams', bio: 'bios', card: 'cards', tv: 'tvs' };
const PERIF_FIELD     = { printer: 'per_printer', label: 'per_label', thermal: 'per_thermal', webcam: 'per_webcam', bio: 'per_bio', card: 'per_card', tv: 'per_tv' };
const TIPO_LABEL = { printer: 'Impressora', label: 'Etiquetadora', thermal: 'Impressora Térmica', webcam: 'Webcam', bio: 'Leitor Biométrico', card: 'Leitor de Cartão', tv: 'TV', mobile: 'Celular' };
const TIPO_ICON  = { printer: 'ph-printer', label: 'ph-tag', thermal: 'ph-scroll', webcam: 'ph-camera', bio: 'ph-fingerprint', card: 'ph-credit-card', tv: 'ph-television', mobile: 'ph-device-mobile' };

// ── Peças avulsas de PC (almoxarifado da Lista) ──────────────────────────
// Cada peça é 1 item físico com código próprio; o Template de PC é montado
// escolhendo peças disponíveis (multi = RAM/Disco aceitam mais de uma).
const PART_TIPOS = {
    model:   { label: 'Modelo da Máquina', prefix: 'MDL', icon: 'ph-desktop-tower', field: 'hw_model',   multi: false },
    cpu:     { label: 'Processador',       prefix: 'CPU', icon: 'ph-cpu',           field: 'hw_cpu',     multi: false },
    mobo:    { label: 'Placa Mãe',         prefix: 'MB',  icon: 'ph-circuitry',     field: 'hw_mobo',    multi: false },
    ram:     { label: 'RAM',               prefix: 'RAM', icon: 'ph-database',      field: 'hw_ram',     multi: true  },
    disk:    { label: 'Armazenamento',     prefix: 'DSK', icon: 'ph-hard-drives',   field: 'hw_disk',    multi: true  },
    gpu:     { label: 'Placa de Vídeo',    prefix: 'GPU', icon: 'ph-cube',          field: 'hw_gpu',     multi: false },
    // Monitor: até 2 (principal + 2º monitor), escolhidos dos Disponíveis
    monitor: { label: 'Monitor',           prefix: 'MON', icon: 'ph-monitor',       field: 'hw_monitor', multi: true, max: 2 },
    nic:     { label: 'Placa de Rede',     prefix: 'NIC', icon: 'ph-network',       field: 'hw_nic',     multi: false },
    pci:     { label: 'Placa PCI',         prefix: 'PCI', icon: 'ph-cards',         field: 'hw_pci',     multi: false }
};

// partIds vazio com TODOS os tipos de peça (lista vem de PART_TIPOS: peça
// nova entra aqui sozinha). Multi = lista; único = null.
function _partIdsVazio() {
    const o = {};
    Object.entries(PART_TIPOS).forEach(([t, cfg]) => { o[t] = cfg.multi ? [] : null; });
    return o;
}
// Ids de um tipo como lista, qualquer que seja o formato salvo (monitor era
// um id só e passou a aceitar 2 — registros antigos ainda têm string).
function _idsDoTipo(partIds, tipo) {
    const v = partIds ? partIds[tipo] : null;
    if (!v) return [];
    if (Array.isArray(v)) return v.filter(Boolean);
    if (typeof v === 'object') return Object.values(v).filter(Boolean);
    return [v];
}

function _partsStore() {
    if (!modelSettings.parts) modelSettings.parts = {};
    Object.keys(PART_TIPOS).forEach(t => { if (!modelSettings.parts[t]) modelSettings.parts[t] = []; });
    return modelSettings.parts;
}

function _nextPartSerial(tipo) {
    return _nextSerialFor(PART_TIPOS[tipo].prefix, _partsStore()[tipo]);
}

function _acharPeca(tipo, id) {
    return _partsStore()[tipo].find(p => p.id === id) || null;
}

// Backfill idempotente: converte os campos hw_* de texto livre dos Templates
// já existentes em peças reais do almoxarifado (status em_uso, vinculadas ao
// template), gravando preset.partIds. Só mexe em quem ainda não tem partIds.
function migrarPecasDosTemplates() {
    const presets = modelSettings.compPresets || [];
    if (!presets.length) return false;
    const parts = _partsStore();
    let changed = false;
    presets.forEach(preset => {
        if (preset.partIds) return;
        const partIds = _partIdsVazio();
        let criouAlguma = false;
        Object.entries(PART_TIPOS).forEach(([tipo, cfg]) => {
            const valor = preset[cfg.field];
            if (!valor) return;
            const peca = {
                id: 'pt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
                serial: _nextPartSerial(tipo),
                spec: valor,
                status: 'em_uso',
                usedBy: preset.serial || preset.name,
                dataEntrada: preset.dataEntrada || new Date().toISOString()
            };
            parts[tipo].push(peca);
            if (cfg.multi) partIds[tipo].push(peca.id); else partIds[tipo] = peca.id;
            criouAlguma = true;
        });
        preset.partIds = partIds;
        changed = true;
        if (criouAlguma) changed = true;
    });
    if (changed) saveSettings();
    return changed;
}

// Modelo da Máquina agora é "MODELO - MARCA" (DESKTOP/ALL IN ONE/NOTEBOOK).
// Deriva o tipo do guichê (desktop/aio/notebook) do prefixo — é daqui que a
// contagem por tipo do dashboard passa a sair.
function _tipoFromModeloSpec(spec) {
    const s = (spec || '').toUpperCase();
    if (s.startsWith('NOTEBOOK')) return 'notebook';
    if (s.startsWith('ALL IN ONE')) return 'aio';
    return 'desktop';
}

// Backfill: converte os Modelos da Máquina antigos (que eram só a marca, ex.
// "Dell Optiplex") pro formato novo "MODELO - MARCA", usando o tipo do guichê
// vinculado quando der (senão assume DESKTOP). Idempotente.
function migrarModelosMaquina() {
    if (!modelSettings.parts || !modelSettings.parts.model) return false;
    let changed = false;
    const prefixoValido = (s) => /^(DESKTOP|ALL IN ONE|NOTEBOOK) - /.test(s || '');
    modelSettings.parts.model.forEach(peca => {
        if (prefixoValido(peca.spec)) return;
        // Tenta achar o tipo real pelo guichê do template que usa esta peça
        let tipo = 'DESKTOP';
        const preset = (modelSettings.compPresets || []).find(p => p.partIds && p.partIds.model === peca.id);
        if (preset && preset.unitId && preset.compId) {
            const comp = (inventoryData.find(u => u.id === preset.unitId)?.computers || []).find(c => c.id === preset.compId);
            if (comp) tipo = comp.type === 'notebook' ? 'NOTEBOOK' : comp.type === 'aio' ? 'ALL IN ONE' : 'DESKTOP';
        }
        peca.spec = `${tipo} - ${peca.spec || ''}`.trim();
        changed = true;
    });
    if (changed) {
        // Re-espelha as strings hw_model dos templates que usam essas peças
        (modelSettings.compPresets || []).forEach(p => { if (p.partIds) _derivarHwStringsDePecas(p); });
        saveSettings();
    }
    return changed;
}

// Re-deriva as strings hw_* de um preset a partir das peças escolhidas —
// o resto do app (saveComputer, cards, sync, relatórios) segue lendo strings.
function _derivarHwStringsDePecas(preset) {
    if (!preset.partIds) return;
    Object.entries(PART_TIPOS).forEach(([tipo, cfg]) => {
        const ids = _idsDoTipo(preset.partIds, tipo);
        const specs = ids.map(id => _acharPeca(tipo, id)?.spec).filter(Boolean);
        preset[cfg.field] = specs.join(' + ');
    });
}

// Marca em_uso as peças do preset e libera (disponivel) as que saíram dele.
function _sincronizarStatusPecas(preset, oldPartIds) {
    const flat = (pi) => {
        if (!pi) return [];
        let out = [];
        Object.entries(PART_TIPOS).forEach(([tipo, cfg]) => {
            const v = pi[tipo];
            if (cfg.multi) out = out.concat(v || []); else if (v) out.push(v);
        });
        return out;
    };
    const antigas = flat(oldPartIds);
    const novas = flat(preset ? preset.partIds : null);
    const usedByLabel = preset ? (preset.serial || preset.name) : null;
    Object.keys(PART_TIPOS).forEach(tipo => {
        _partsStore()[tipo].forEach(peca => {
            if (novas.includes(peca.id)) {
                // Danificada/manutenção/inativa não vira "em uso" sozinha
                if (!['manutencao', 'inativo', 'danificado'].includes(peca.status)) peca.status = 'em_uso';
                peca.usedBy = usedByLabel;
            } else if (antigas.includes(peca.id)) {
                if (peca.status !== 'danificado') peca.status = 'disponivel';
                if (peca.usedBy) peca.lastUsedBy = peca.usedBy; // rastro pro "Em Uso" devolver
                peca.usedBy = null;
            }
        });
    });
}

// ── UI de montagem do Template: escolher peças disponíveis da Lista ───────
// Estado das peças escolhidas enquanto o modal do Template está aberto;
// só é aplicado (status/usedBy) no Salvar.
let _pcPresetParts = _partIdsVazio();
let _partPickerTipo = null;

function abrirSeletorPeca(tipo) {
    _partPickerTipo = tipo;
    const cfg = PART_TIPOS[tipo];
    document.getElementById('part-picker-title').innerHTML = `<i class="ph ${escHTML(cfg.icon)}"></i> Selecionar ${escHTML(cfg.label)}`;
    document.getElementById('part-picker-clear').classList.toggle('hidden', cfg.multi);
    const selecionadas = cfg.multi ? _pcPresetParts[tipo] : (_pcPresetParts[tipo] ? [_pcPresetParts[tipo]] : []);
    // Multi (RAM/Disco): a já escolhida some da lista — só aparecem as que
    // ainda dá pra adicionar. Única: a escolhida aparece marcada.
    const itens = cfg.multi
        ? _partsStore()[tipo].filter(p => p.status === 'disponivel' && !selecionadas.includes(p.id))
        : _partsStore()[tipo].filter(p => p.status === 'disponivel' || selecionadas.includes(p.id));
    const list = document.getElementById('part-picker-list');
    if (!itens.length) {
        list.innerHTML = `<div class="estoque-empty">Nenhum(a) ${escHTML(cfg.label)} disponível na Lista. Registre a entrada em Estoque → Lista → Entrada de Novo Item.</div>`;
    } else {
        list.innerHTML = itens.map(p => `
            <div class="picker-item${selecionadas.includes(p.id) ? ' picker-item-selected' : ''}" onclick="_escolherPeca('${escJSAttr(p.id)}')">
                <div class="picker-item-head"><i class="ph ${escHTML(cfg.icon)}"></i> <strong>${escHTML(p.serial)}</strong></div>
                <div class="picker-item-sub">${escHTML(p.spec || '—')}</div>
            </div>`).join('');
    }
    document.getElementById('part-picker-modal').classList.remove('hidden');
}

function _escolherPeca(id) {
    const tipo = _partPickerTipo;
    const cfg = PART_TIPOS[tipo];
    if (cfg.multi) {
        const arr = _pcPresetParts[tipo];
        if (!arr.includes(id) && cfg.max && arr.length >= cfg.max) {
            return alert(`${cfg.label}: no máximo ${cfg.max}. Retire um antes de escolher outro.`);
        }
        if (arr.includes(id)) arr.splice(arr.indexOf(id), 1); else arr.push(id);
        _renderPecasDoTemplate();
        abrirSeletorPeca(tipo); // multi: modal fica aberto pra escolher mais
        return;
    }
    _pcPresetParts[tipo] = id;
    _renderPecasDoTemplate();
    document.getElementById('part-picker-modal').classList.add('hidden');
}

function _removerPeca() {
    const tipo = _partPickerTipo;
    if (tipo === 'licenca') {
        document.getElementById('inl-pc-license-stock-id').value = '';
        _renderLicencaPreviewTemplate();
        document.getElementById('part-picker-modal').classList.add('hidden');
        return;
    }
    if (!tipo || PART_TIPOS[tipo].multi) return;
    _pcPresetParts[tipo] = null;
    _renderPecasDoTemplate();
    document.getElementById('part-picker-modal').classList.add('hidden');
}

// ── Licença do Template: escolhida do depósito de licenças do estoque ──────
function abrirSeletorLicenca() {
    _partPickerTipo = 'licenca';
    document.getElementById('part-picker-title').innerHTML = `<i class="ph ph-certificate"></i> Selecionar Licença do Estoque`;
    document.getElementById('part-picker-clear').classList.remove('hidden');
    const currentId = document.getElementById('inl-pc-license-stock-id').value;
    const itens = _stockLicenses().filter(l => l.status === 'disponivel' || l.id === currentId);
    const list = document.getElementById('part-picker-list');
    if (!itens.length) {
        list.innerHTML = '<div class="estoque-empty">Nenhuma Licença disponível no estoque. Registre a entrada em Estoque → Lista → Entrada de Novo Item → Licença de Software.</div>';
    } else {
        list.innerHTML = itens.map(l => `
            <div class="picker-item${l.id === currentId ? ' picker-item-selected' : ''}" onclick="_escolherLicencaEstoque('${escJSAttr(l.id)}')">
                <div class="picker-item-head"><i class="ph ph-certificate"></i> <strong>${escHTML(l.serial)}</strong></div>
                <div class="picker-item-sub">${escHTML(l.software)} · ${escHTML(l.type)}${escHTML(l.expiry ? ' · vence ' + new Date(l.expiry).toLocaleDateString('pt-BR') : '')}</div>
            </div>`).join('');
    }
    document.getElementById('part-picker-modal').classList.remove('hidden');
}

function _escolherLicencaEstoque(id) {
    document.getElementById('inl-pc-license-stock-id').value = id;
    _renderLicencaPreviewTemplate();
    document.getElementById('part-picker-modal').classList.add('hidden');
}

function _renderLicencaPreviewTemplate() {
    const box = document.getElementById('inl-pc-license-preview');
    if (!box) return;
    const id = document.getElementById('inl-pc-license-stock-id').value;
    const l = id ? _stockLicenses().find(x => x.id === id) : null;
    if (!l) { box.innerHTML = '<span class="hw-preview-empty">Nenhuma licença selecionada.</span>'; return; }
    box.innerHTML = [
        ['Código', l.serial], ['Software', l.software], ['Tipo', l.type],
        ['Chave', l.key ? '••••••' : ''], ['Seats', l.seats], ['Validade', l.expiry ? new Date(l.expiry).toLocaleDateString('pt-BR') : '']
    ].filter(([, v]) => v).map(([lab, v]) => `<div class="hw-preview-row"><span>${escHTML(lab)}</span><b>${escHTML(v)}</b></div>`).join('');
}

// Marca em_uso a licença escolhida e libera a que saiu do Template.
function _sincronizarStatusLicenca(preset, oldId) {
    const novoId = preset ? preset.licenseStockId : null;
    if (oldId === novoId) return;
    _stockLicenses().forEach(l => {
        if (l.id === novoId) { l.status = 'em_uso'; l.usedBy = preset.serial || preset.name; }
        else if (l.id === oldId) { l.status = 'disponivel'; l.usedBy = null; }
    });
}

function _removerPecaMulti(tipo, id) {
    const arr = _pcPresetParts[tipo];
    const i = arr.indexOf(id);
    if (i > -1) arr.splice(i, 1);
    _renderPecasDoTemplate();
}

// Componentes obrigatórios pro Template poder ficar Ativo/Em Uso: Modelo da
// Máquina, Processador, Placa Mãe, RAM, Armazenamento e Software (SO) —
// todos presentes e nenhuma peça danificada/em manutenção.
function _faltasDoTemplate(p) {
    const faltas = [];
    const ids = (t) => _idsDoTipo(p.partIds, t);
    ['model', 'cpu', 'mobo', 'ram', 'disk'].forEach(t => {
        if (!ids(t).length) faltas.push(`${PART_TIPOS[t].label} — faltando`);
    });
    if (!p.os) faltas.push('Software/SO — faltando');
    Object.keys(PART_TIPOS).forEach(t => {
        ids(t).forEach(id => {
            const pc = _acharPeca(t, id);
            if (pc && (pc.status === 'danificado' || pc.status === 'manutencao')) {
                faltas.push(`${PART_TIPOS[t].label} ${pc.serial} — ${pc.status === 'danificado' ? 'danificada' : 'em manutenção'}`);
            }
        });
    });
    return faltas;
}

// Guichê do Template acompanha a saúde das peças: incompleto ou com peça
// defeituosa → Manutenção; completo e são de novo → volta pra Ativo.
function _recalcularStatusTemplate(preset) {
    if (!preset || !preset.unitId || !preset.compId) return;
    const un = inventoryData.find(u => u.id === preset.unitId);
    const cp = un && (un.computers || []).find(c => c.id === preset.compId);
    if (!cp) return;
    const idsOf = (t) => _idsDoTipo(preset.partIds, t);
    // Peças principais obrigatórias em falta → PC Inativo
    const faltando = [];
    ['model', 'cpu', 'mobo', 'ram', 'disk'].forEach(t => { if (!idsOf(t).length) faltando.push(PART_TIPOS[t].label); });
    if (!preset.os) faltando.push('Software/SO');
    // Peça com defeito ainda montada → PC em Manutenção (a peça permanece)
    const defeito = [];
    Object.keys(PART_TIPOS).forEach(t => idsOf(t).forEach(id => {
        const pc = _acharPeca(t, id);
        if (pc && (pc.status === 'danificado' || pc.status === 'manutencao')) defeito.push(`${PART_TIPOS[t].label} ${pc.serial}`);
    }));
    let novo, motivo;
    if (faltando.length) { novo = 'inativo'; motivo = 'Faltam peças principais: ' + faltando.join(', '); }
    else if (defeito.length) { novo = 'manutencao'; motivo = 'Peça com defeito montada: ' + defeito.join(', '); }
    else { novo = 'ativo'; motivo = 'Montagem completa e sem defeitos'; }
    if (cp.status === novo) return;
    // NUNCA desvincula — o Template permanece no guichê, só muda o status.
    // Desvincular é ação manual do usuário (botão Desvincular).
    const anterior = cp.status;
    cp.status = novo;
    saveToStorage(); renderUnits();
    if (currentUnitId === un.id) renderComputers();
    if (typeof registrarLog === 'function') {
        const labels = { ativo: 'Ativo / Em uso', manutencao: 'Manutenção', inativo: 'Inativo', disponivel: 'Disponível' };
        registrarLog(preset.serial || preset.name, 'pc', `Status alterado: ${labels[anterior] || anterior} → ${labels[novo] || novo}`, motivo);
    }
}

// Peça danificada num Template vinculado: o Template é DESVINCULADO do
// guichê (NUNCA apaga o guichê nem a unidade) — só o Modelo de PC sai; os
// periféricos continuam no guichê. Guarda onde estava pra religar ao consertar.
function _desvincularTemplateDoGuiche(preset, motivo) {
    if (!preset || !preset.unitId || !preset.compId) return;
    const unit = inventoryData.find(u => u.id === preset.unitId);
    const comp = unit && (unit.computers || []).find(c => c.id === preset.compId);
    // Lembra o guichê pra "voltar a mostrar" quando a peça for consertada
    preset._lastGuiche = { unitId: preset.unitId, compId: preset.compId, unitName: preset.unitName, compName: preset.compName };
    // Licença do Modelo sai da unidade (regra normal de desvincular)
    if (typeof _removerLicencaDaUnidade === 'function') _removerLicencaDaUnidade(preset, unit);
    // Limpa SÓ o hardware do guichê (Modelo de PC) — periféricos ficam, guichê
    // continua cadastrado (não é apagado).
    if (comp) {
        ['hw_model', 'hw_cpu', 'hw_mobo', 'hw_ram', 'hw_disk', 'hw_gpu', 'hw_monitor', 'hw_nic', 'hw_pci', 'os', 'os_arch',
         'access_pc_pass', 'access_any_id', 'access_any_pass', 'access_rdp_user', 'access_rdp_pass', 'license'].forEach(f => comp[f] = '');
        comp.status = 'ativo'; comp.type = 'desktop';
    }
    preset.unitId = ''; preset.compId = ''; preset.unitName = ''; preset.compName = '';
    if (typeof registrarLog === 'function') registrarLog(preset.serial || preset.name, 'pc', 'Template desvinculado do guichê', motivo || 'Peça danificada — só desvinculado, guichê preservado');
    // Persiste a mutação no inventário (comp) e atualiza as telas da unidade
    saveToStorage(); saveSettings();
    if (typeof renderUnits === 'function') renderUnits();
    if (unit && currentUnitId === unit.id && typeof renderComputers === 'function') renderComputers();
}

// Consertou a peça: religa o Template no MESMO guichê onde estava, se ele
// ainda estiver livre — é o "volta a mostrar". Se o guichê sumiu ou já foi
// ocupado por outro, o Template fica Disponível no estoque.
function _revincularTemplateSePossivel(preset) {
    const g = preset && preset._lastGuiche;
    if (!g) return false;
    const unit = inventoryData.find(u => u.id === g.unitId);
    const comp = unit && (unit.computers || []).find(c => c.id === g.compId);
    if (!unit || !comp) { delete preset._lastGuiche; return false; }
    if (_presetIndexForComp(g.unitId, g.compId) > -1) return false; // guichê já ocupado por outro Modelo
    preset.unitId = unit.id; preset.compId = comp.id; preset.unitName = unit.name; preset.compName = comp.name;
    comp.license = preset.lic_status || 'pirata';
    if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(preset);
    if (typeof _criarLicencaDoTemplate === 'function') _criarLicencaDoTemplate(preset, unit, comp);
    delete preset._lastGuiche;
    if (typeof registrarLog === 'function') registrarLog(preset.serial || preset.name, 'pc', 'Template religado ao guichê (peça consertada)', `${comp.name} (${unit.name})`);
    return true;
}

function _removerPecaSlot(tipo) { _pcPresetParts[tipo] = null; _renderPecasDoTemplate(); }

function _renderPecasDoTemplate() {
    Object.entries(PART_TIPOS).forEach(([tipo, cfg]) => {
        const box = document.getElementById(`part-preview-${tipo}`);
        if (!box) return;
        const ids = cfg.multi ? _pcPresetParts[tipo] : (_pcPresetParts[tipo] ? [_pcPresetParts[tipo]] : []);
        if (!ids.length) { box.innerHTML = '<span class="hw-preview-empty">Nenhuma</span>'; return; }
        box.innerHTML = ids.map(id => {
            const p = _acharPeca(tipo, id);
            if (!p) return '';
            // Peça danificada/em manutenção: destaque vermelho + botão de
            // retirar (o Template não salva enquanto ela estiver montada)
            const defeituosa = p.status === 'danificado' || p.status === 'manutencao';
            const removeBtn = (cfg.multi)
                ? `<button type="button" class="part-chip-remove" onclick="_removerPecaMulti('${escJSAttr(tipo)}','${escJSAttr(id)}')" title="Remover"><i class="ph ph-x"></i></button>`
                : (defeituosa ? `<button type="button" class="part-chip-remove" onclick="_removerPecaSlot('${escJSAttr(tipo)}')" title="Retirar a peça com defeito"><i class="ph ph-x"></i></button>` : '');
            const motivoTitle = defeituosa ? ` title="${p.status === 'danificado' ? 'DANIFICADA' : 'Em manutenção'}${p.motivoDano ? ': ' + p.motivoDano.replace(/"/g, '&quot;') : ''}"` : '';
            return `<div class="hw-preview-row${defeituosa ? ' part-chip-defeituosa' : ''}"${motivoTitle}><span>${escHTML(p.serial)}</span><b>${escHTML(p.spec || '—')}</b>${removeBtn}</div>`;
        }).join('');
    });
}

// Gera o próximo código sequencial (PREFIXO-########) pra um tipo de
// equipamento — mesmo esquema de 8 dígitos já usado pros PCs (TI########),
// só muda o prefixo. Olha todos os itens já cadastrados daquele tipo.
function _nextSerialFor(prefix, items, field = 'serial') {
    let max = 0;
    items.forEach(it => {
        const m = (it[field] || '').match(new RegExp(`^${prefix}-(\\d{8})$`));
        if (m) { const n = parseInt(m[1], 10); if (n > max) max = n; }
    });
    return `${prefix}-${String(max + 1).padStart(8, '0')}`;
}

// Reparo: remove equipamentos DUPLICADOS (mesmo código de série aparecendo
// mais de uma vez entre unidades e depósito) — mantém o que está vinculado
// a um guichê; senão o primeiro. Idempotente, roda no carregamento.
function repararDuplicatasEquipamentos() {
    let changed = false;
    PERIF_TYPES.forEach(type => {
        const arrKey = PERIF_ARRAY_KEY[type];
        const vistos = {};
        const locais = [];
        inventoryData.forEach(unit => (unit[arrKey] || []).forEach(reg => locais.push({ reg, arr: unit[arrKey] })));
        (_stockStore()[arrKey] || []).forEach(reg => locais.push({ reg, arr: _stockStore()[arrKey] }));
        // 1ª passada: escolhe o preferido de cada código (vinculado ganha)
        locais.forEach(({ reg }) => {
            if (!reg.serial) return;
            const atual = vistos[reg.serial];
            if (!atual || (!atual.sourceCompId && reg.sourceCompId)) vistos[reg.serial] = reg;
        });
        // 2ª passada: remove os demais
        locais.forEach(({ reg, arr }) => {
            if (!reg.serial || vistos[reg.serial] === reg) return;
            const i = arr.indexOf(reg);
            if (i > -1) { arr.splice(i, 1); changed = true; }
        });
    });
    if (changed) { saveSettings(); saveToStorage(); }
    return changed;
}

// ══════════════════════════════════════════════════════════════
// LIXEIRA — apagar um dado da Lista manda pra cá; fica 30 dias
// disponível pra restauração e depois é apagado definitivamente.
// ══════════════════════════════════════════════════════════════
const TRASH_DIAS = 30;
function _trashStore() {
    if (!modelSettings.trash) modelSettings.trash = [];
    return modelSettings.trash;
}

function _enviarParaLixeira(categoria, item, rotulo, codigo, meta) {
    _trashStore().push({
        id: 'tr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        categoria, item, rotulo, codigo: codigo || '',
        meta: meta || null, // onde estava vinculado — usado pra devolver no lugar ao restaurar
        deletedAt: new Date().toISOString()
    });
}

// Purga itens com mais de 30 dias — roda no carregamento
function purgarLixeira() {
    const lista = _trashStore();
    const limite = Date.now() - TRASH_DIAS * 24 * 60 * 60 * 1000;
    const antes = lista.length;
    modelSettings.trash = lista.filter(t => new Date(t.deletedAt).getTime() >= limite);
    if (modelSettings.trash.length !== antes) { saveSettings(); return true; }
    return false;
}

// categoria (opcional): sem ela mostra a lixeira toda (uso de Estoque, como
// sempre foi); com ela ('equip-analitico') filtra só aquele tipo — é o que a
// Lixeira de Equipamentos usa, pra não misturar peça/licença/mobile/AC do
// Estoque com o que foi apagado em Equipamentos. Guarda o filtro pra
// restaurar/apagar de vez reabrirem já filtrados do mesmo jeito.
let _trashModalFiltro = null;
const _TRASH_TITULOS = { 'equip-analitico': 'Lixeira — Equipamentos' };
function abrirLixeira(categoria) {
    _trashModalFiltro = categoria || null;
    const titleEl = document.getElementById('trash-modal-title');
    if (titleEl) {
        // O aviso dos 30 dias fica no subtítulo fixo do topo (inventario.html)
        titleEl.textContent = _TRASH_TITULOS[categoria] || 'Lixeira';
    }
    const body = document.getElementById('trash-modal-body');
    // Sem categoria (botão de Estoque) mostra tudo, MENOS equipamentos — essa
    // lixeira tem botão e lista próprios lá em Equipamentos, pra não misturar.
    const lista = categoria
        ? _trashStore().filter(t => t.categoria === categoria)
        : _trashStore().filter(t => t.categoria !== 'equip-analitico');
    const barra = document.getElementById('trash-modal-bar');
    if (!lista.length) {
        body.innerHTML = '<div class="estoque-empty">Lixeira vazia.</div>';
        if (barra) barra.classList.add('hidden');
    } else {
        if (barra) barra.classList.remove('hidden');
        body.innerHTML = [...lista].reverse().map(t => {
            const dias = TRASH_DIAS - Math.floor((Date.now() - new Date(t.deletedAt).getTime()) / 86400000);
            return `
            <div class="log-entry trash-entry">
                <label class="trash-check">
                    <input type="checkbox" class="trash-item-check" value="${escHTML(t.id)}" onchange="_syncTrashSelecao()">
                </label>
                <div class="trash-entry-body">
                    <div class="log-entry-head">
                        <strong>${escHTML(t.rotulo || 'Item')}</strong>
                        <span class="log-entry-when">apaga em ${escHTML(Math.max(dias, 0))} dia(s)</span>
                    </div>
                    ${t.codigo ? `<div class="log-entry-code">${escHTML(t.codigo)}</div>` : ''}
                    <div class="log-entry-user" style="gap:8px;">
                        <button class="btn-small" onclick="restaurarDaLixeira('${escJSAttr(t.id)}')"><i class="ph ph-arrow-counter-clockwise"></i> Restaurar</button>
                        <button class="btn-small" onclick="excluirDaLixeira('${escJSAttr(t.id)}')" style="color:var(--red);"><i class="ph ph-trash"></i> Apagar de vez</button>
                    </div>
                </div>
            </div>`;
        }).join('');
    }
    _syncTrashSelecao();
    document.getElementById('trash-modal').classList.remove('hidden');
}

// ── Seleção múltipla da lixeira ─────────────────────────────────────────
function _trashChecks() { return [...document.querySelectorAll('.trash-item-check')]; }
function _trashSelecionados() { return _trashChecks().filter(c => c.checked).map(c => c.value); }

// Mantém "selecionar todos" e o contador do botão em dia com os checkboxes
function _syncTrashSelecao() {
    const total = _trashChecks().length;
    const n = _trashSelecionados().length;
    const todos = document.getElementById('trash-check-all');
    if (todos) {
        todos.checked = total > 0 && n === total;
        todos.indeterminate = n > 0 && n < total;
    }
    const btn = document.getElementById('trash-del-sel-btn');
    if (btn) {
        btn.disabled = n === 0;
        btn.innerHTML = `<i class="ph ph-trash"></i> Apagar selecionados${escHTML(n ? ` (${n})` : '')}`;
    }
}

function _trashMarcarTodos(marcar) {
    _trashChecks().forEach(c => { c.checked = marcar; });
    _syncTrashSelecao();
}

// Apaga de vez SÓ os marcados (a lixeira já é o "definitivo" — daqui não volta)
function excluirSelecionadosDaLixeira() {
    const ids = _trashSelecionados();
    if (!ids.length) return;
    if (!confirm(`Apagar definitivamente ${ids.length} item(ns) selecionado(s)?\n\nNão dá pra restaurar depois.`)) return;
    modelSettings.trash = _trashStore().filter(t => !ids.includes(t.id));
    saveSettings();
    abrirLixeira(_trashModalFiltro);
}

function restaurarDaLixeira(trashId) {
    const lista = _trashStore();
    const idx = lista.findIndex(t => t.id === trashId);
    if (idx === -1) return;
    const t = lista[idx];
    const item = t.item;
    const meta = t.meta || {};
    let voltouProLugar = false;

    if (t.categoria.startsWith('peca:')) {
        const tipo = t.categoria.split(':')[1];
        item.serial = _nextPartSerial(tipo);
        // Estava montada num Template? Devolve pra montagem (se o slot ainda couber)
        const preset = meta.presetSerial ? (modelSettings.compPresets || []).find(p => (p.serial || p.name) === meta.presetSerial) : null;
        if (preset && preset.partIds) {
            const cfg = PART_TIPOS[tipo];
            const cabe = cfg.multi || !preset.partIds[tipo];
            if (cabe) {
                if (cfg.multi) { if (!preset.partIds[tipo]) preset.partIds[tipo] = []; preset.partIds[tipo].push(item.id); }
                else preset.partIds[tipo] = item.id;
                item.status = 'em_uso'; item.usedBy = preset.serial || preset.name;
                voltouProLugar = true;
            }
        }
        if (!voltouProLugar) { item.status = 'disponivel'; item.usedBy = null; }
        _partsStore()[tipo].push(item);
        if (voltouProLugar && preset) {
            _derivarHwStringsDePecas(preset);
            if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(preset);
        }
    } else if (t.categoria === 'licenca') {
        item.serial = _nextSerialFor('LIC', _stockLicenses());
        _stockLicenses().push(item);
        // Estava num Template? Reanexa (se ele ainda não pegou outra)
        const preset = meta.presetSerial ? (modelSettings.compPresets || []).find(p => (p.serial || p.name) === meta.presetSerial) : null;
        if (preset && !preset.licenseStockId) {
            preset.licenseStockId = item.id;
            preset.license = { key: item.key, type: item.type, seats: item.seats, expiry: item.expiry, notes: item.notes };
            preset.lic_status = 'original';
            item.status = 'em_uso'; item.usedBy = preset.serial || preset.name;
            if (preset.unitId && preset.compId) {
                const un = inventoryData.find(u => u.id === preset.unitId);
                const cp = un && (un.computers || []).find(c => c.id === preset.compId);
                if (cp) cp.license = 'original';
                _criarLicencaDoTemplate(preset, un, cp);
            }
            voltouProLugar = true;
        }
        if (!voltouProLugar) { item.status = 'disponivel'; item.usedBy = null; }
    } else if (t.categoria === 'mobile') {
        item.serial = _nextSerialFor(EQUIP_SERIAL_PREFIX.mobile, _flattenUnitArray('mobiles'));
        const un = meta.unitId ? inventoryData.find(u => u.id === meta.unitId) : null;
        if (un) {
            // Volta pra unidade onde estava, com número/usuário preservados
            if (!un.mobiles) un.mobiles = [];
            un.mobiles.push(item);
            voltouProLugar = true;
        } else {
            item.status = 'disponivel'; item.number = ''; item.user = '';
            _stockStore().mobiles.push(item);
        }
    } else if (t.categoria.startsWith('periph:')) {
        const type = t.categoria.split(':')[1];
        const arrKey = PERIF_ARRAY_KEY[type];
        item.serial = _nextSerialFor(EQUIP_SERIAL_PREFIX[type], _flattenUnitArray(arrKey));
        // Estava vinculado a um guichê? Devolve pro guichê (se o slot estiver livre)
        const un = meta.unitId ? inventoryData.find(u => u.id === meta.unitId) : null;
        const cp = un && meta.compId ? (un.computers || []).find(c => c.id === meta.compId) : null;
        const fModel = PERIF_FIELD[type], fType = fModel + '_type', fIp = 'ip_' + type;
        if (cp && !cp[fModel]) {
            cp[fModel] = item.model || '';
            cp[fType] = meta.connType || 'usb';
            cp[fIp] = meta.ip || '';
            item.sourceCompId = cp.id; item.sourceCompName = cp.name; item.unitName = un.name;
            item.status = 'em_uso'; item.connType = meta.connType || 'usb'; item.ip = meta.ip || '';
            delete item.manual;
            if (!un[arrKey]) un[arrKey] = [];
            un[arrKey].push(item);
            voltouProLugar = true;
        } else {
            item.status = 'disponivel'; item.manual = true; item.sourceCompId = null; item.sourceCompName = ''; item.unitName = ''; item.connType = ''; item.ip = '';
            _stockStore()[arrKey].push(item);
        }
    } else if (t.categoria === 'equip-analitico') {
        // Sem unidade/guichê pra devolver — o único lugar de um equipamento
        // analítico é o cadastro em Equipamentos mesmo.
        equipData.push(item);
        DB.set('itEquipamentos/' + item.id, item);
        voltouProLugar = true;
    }

    lista.splice(idx, 1);
    if (typeof registrarLog === 'function') registrarLog(t.codigo, 'lixeira', voltouProLugar ? 'Restaurado da lixeira (voltou pro lugar onde estava)' : 'Restaurado da lixeira (Disponível no estoque)', t.rotulo || '');
    if (typeof reindexarCodigos === 'function') reindexarCodigos();
    saveSettings(); saveToStorage();
    renderComputers(); renderUnits();
    if (typeof renderEquipGrid === 'function') renderEquipGrid();
    abrirLixeira(_trashModalFiltro);
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

function excluirDaLixeira(trashId) {
    if (!confirm('Apagar definitivamente? Não dá pra restaurar depois.')) return;
    modelSettings.trash = _trashStore().filter(t => t.id !== trashId);
    saveSettings();
    abrirLixeira(_trashModalFiltro);
}

// Atalho do botão de lixeira em Equipamentos — mesma lixeira, só filtrada.
function abrirLixeiraEquip() { abrirLixeira('equip-analitico'); }

// ══════════════════════════════════════════════════════════════
// REINDEXAÇÃO DE CÓDIGOS — os códigos de cada família são sempre
// sequenciais: apagar o TI00000001 faz o 02 assumir a posição 01, e assim
// por diante. Roda após exclusões e uma vez no carregamento (conserta
// buracos antigos). Idempotente.
// ══════════════════════════════════════════════════════════════
function _reindexFamilia(itens, prefix, field, comHifen, onRename) {
    const sep = comHifen ? '-' : '';
    const regex = new RegExp('^' + prefix + sep + '(\\d{8})$');
    const alvo = itens.filter(i => regex.test(i[field] || ''));
    alvo.sort((a, b) => parseInt(a[field].match(regex)[1], 10) - parseInt(b[field].match(regex)[1], 10));
    let changed = false;
    alvo.forEach((item, i) => {
        const novo = prefix + sep + String(i + 1).padStart(8, '0');
        if (item[field] !== novo) {
            const antigo = item[field];
            item[field] = novo;
            if (typeof onRename === 'function') onRename(item, antigo, novo);
            changed = true;
        }
    });
    return changed;
}

function reindexarCodigos() {
    let changed = false;
    // Templates de PC (TI########) — renomeia também as referências usedBy
    if (_reindexFamilia(modelSettings.compPresets || [], 'TI', 'serial', false, (p, antigo, novo) => {
        p.name = novo;
        Object.keys(PART_TIPOS).forEach(t => _partsStore()[t].forEach(pc => {
            if (pc.usedBy === antigo) pc.usedBy = novo;
            if (pc.lastUsedBy === antigo) pc.lastUsedBy = novo; // rastro do "voltar pro último Template"
        }));
        _stockLicenses().forEach(l => { if (l.usedBy === antigo) l.usedBy = novo; });
    })) changed = true;
    // Peças do almoxarifado
    Object.entries(PART_TIPOS).forEach(([t, cfg]) => {
        if (_reindexFamilia(_partsStore()[t], cfg.prefix, 'serial', true)) changed = true;
    });
    // Periféricos e celulares (espalhados por unidades + depósito)
    PERIF_TYPES.forEach(type => {
        if (_reindexFamilia(_flattenUnitArray(PERIF_ARRAY_KEY[type]), EQUIP_SERIAL_PREFIX[type], 'serial', true)) changed = true;
    });
    if (_reindexFamilia(_flattenUnitArray('mobiles'), EQUIP_SERIAL_PREFIX.mobile, 'serial', true)) changed = true;
    // Licenças do depósito
    if (_reindexFamilia(_stockLicenses(), 'LIC', 'serial', true)) changed = true;
    if (changed) { saveSettings(); saveToStorage(); }
    return changed;
}

// ══════════════════════════════════════════════════════════════
// LOGS / RASTREABILIDADE — todo movimento no inventário é registrado
// em itLogs com quem fez (nome + se é administrador), quando e o quê.
// ══════════════════════════════════════════════════════════════
let invLogs = [];
let _logChaves = [];     // chave no Firebase de cada item de invLogs (mesma ordem)
const LOGS_MAX = 2000;

function _usuarioAtual() {
    let nome = null;
    try {
        if (window.parent && window.parent.State && window.parent.State.adminUser) nome = window.parent.State.adminUser;
    } catch (e) {}
    if (!nome) {
        try {
            const salvo = localStorage.getItem('tic_adminUser');
            if (salvo) nome = JSON.parse(salvo).replace(/"/g, '').trim();
        } catch (e) {}
    }
    return nome && nome.trim() ? { nome: nome.trim(), admin: true } : { nome: '(não identificado)', admin: false };
}

// unitId (5º parâmetro, opcional): amarra o log à unidade — é o que permite
// o histórico "por card" no Dashboard. Parâmetro novo com default undefined,
// então as chamadas antigas (sem ele) continuam funcionando exatamente igual.
function registrarLog(equipCode, tipo, acao, detalhe, unitId) {
    const u = _usuarioAtual();
    const log = {
        ts: new Date().toISOString(),
        user: u.nome,
        admin: u.admin,
        equipCode: equipCode || '',
        tipo: tipo || '',
        acao: acao || '',
        detalhe: detalhe || '',
        unitId: unitId || null
    };
    // Grava SÓ este log, na chave dele. Antes o array inteiro era regravado
    // a cada log (e o unshift deslocava as 2000 posições): dois logs ao mesmo
    // tempo, de pessoas diferentes, e um sumia.
    const chave = 'l' + _novoId();
    invLogs.unshift(log);
    _logChaves.unshift(chave);
    DB.set('itLogs/' + chave, log);
    // O log não é mais apagado sozinho (as regras do banco só deixam o
    // administrador apagar). A tela guarda só os LOGS_MAX mais recentes.
    while (invLogs.length > LOGS_MAX) { invLogs.pop(); _logChaves.pop(); }
}

/* ── Seção de origem de cada log ─────────────────────────────────────────
   Os 3 cards de Logs (Dashboard / Equipamentos / Estoque) filtram por aqui.
   registrarLog() guarda o TIPO do equipamento, não a seção — então a seção é
   derivada: tipo fixo quando não há dúvida e, nos tipos que aparecem nas duas
   pontas (PC, celular, AC, periférico), quem decide é a ação envolver ou não
   um guichê/unidade. Derivar na leitura (em vez de gravar um campo novo) faz
   valer também pros logs que já existem. */
const LOG_SECAO_FIXA  = { guiche: 'dashboard', peca: 'estoque', licenca: 'estoque', lixeira: 'estoque', 'equip-analitico': 'equip' };
const _LOG_RE_UNIDADE = /guich|atribu[ií]|vinculad|desvinculad|movido/i;

function _secaoDoLog(l) {
    if (l.secao) return l.secao;                    // marcação explícita, se algum dia houver
    const fixa = LOG_SECAO_FIXA[l.tipo];
    if (fixa) return fixa;
    if (_LOG_RE_UNIDADE.test(l.acao || '')) return 'dashboard';   // entrou/saiu de um guichê
    // Todo o resto é movimento DENTRO do Estoque: Templates de PC, celulares,
    // Periféricos, celulares, licenças — cada equipamento de lá, como pedido.
    return 'estoque';
}

/* ── Logs de Manutenção (4º card) ────────────────────────────────────────
   Não é uma seção nova pro _secaoDoLog acima — aqueles 3 cards continuam
   classificando os MESMOS logs em dashboard/equip/estoque exatamente como
   antes (Estoque continua sendo "qualquer movimento relacionado a estoque,
   ou seja tudo"). Manutenção é uma 2ª lente, em paralelo: pega só os
   eventos que mexem na SAÚDE ou POSIÇÃO de um Template de PC já montado —
   peça com problema/consertada, desmontagem e transferência — reaproveitando
   o texto da ação já gravada por registrarLog, sem precisar mexer em nenhuma
   das chamadas existentes (zero risco de desalinhar o parâmetro unitId). */
const _LOG_MANUT_PREFIXOS = [
    'Peça trocada', 'Desvinculado (troca de guichê)', 'Movido de guichê',
    'Template desmontado', 'Hardware desvinculado do guichê',
    'Template desvinculado do guichê', 'Template religado ao guichê',
    'Peça removida da montagem', 'Peça descartada',
    'Peça voltou pro último Template', 'Peça retirada (voltou pro estoque)'
];
function _ehLogManutencao(l) {
    if (l.tipo !== 'pc' && l.tipo !== 'peca') return false;
    const a = l.acao || '';
    if (a.startsWith('Status alterado')) return true;   // saúde do Template/peça (Ativo/Manutenção/Inativo, Danificado/Consertado...)
    return _LOG_MANUT_PREFIXOS.some(pref => a.startsWith(pref));
}
function _logsManutencao() {
    return invLogs.filter(_ehLogManutencao);
}

const LOG_SECAO_TITULO = { dashboard: 'Logs do Dashboard', equip: 'Logs de Equipamentos', estoque: 'Logs do Estoque', manutencao: 'Logs de Manutenção' };

// Linhas de log de uma seção (sem seção = tudo). Usada pelo modal e pelo download.
// 'manutencao' não é uma seção do _secaoDoLog (é a 2ª lente, ver acima).
function _logsDaSecao(secao) {
    if (secao === 'manutencao') return _logsManutencao();
    return secao ? invLogs.filter(l => _secaoDoLog(l) === secao) : invLogs;
}

// Abre o modal de logs — com equipCode mostra só o histórico daquele
// equipamento; sem código mostra os movimentos da seção pedida (ou todos).
// Botão relógio do card de unidade no Dashboard
function abrirLogsUnidade(unitId) {
    const unit = inventoryData.find(u => u.id === unitId);
    abrirLogsEquipamento(null, null, unitId, unit ? unit.name : '');
}

// unitId (3º parâmetro, opcional): histórico "por card" do Dashboard — mostra
// só as ações amarradas àquela unidade (ver registrarLog/unitId).
let _logsModalFiltro = null;   // { equipCode, secao, unitId, nome } — o que o botão Baixar do modal usa
function abrirLogsEquipamento(equipCode, secao, unitId, unitName) {
    const modal = document.getElementById('logs-modal');
    if (!modal) return;
    document.getElementById('logs-modal-title').innerHTML = unitId
        ? `<i class="ph ph-clock-counter-clockwise"></i> Histórico — ${escHTML(unitName || 'Unidade')}`
        : equipCode
        ? `<i class="ph ph-clock-counter-clockwise"></i> Histórico — ${escHTML(equipCode)}`
        : `<i class="ph ph-clock-counter-clockwise"></i> ${escHTML(LOG_SECAO_TITULO[secao] || 'Logs do Inventário')}`;
    const linhas = unitId ? invLogs.filter(l => l.unitId === unitId)
                 : equipCode ? invLogs.filter(l => l.equipCode === equipCode)
                 : _logsDaSecao(secao);
    _logsModalFiltro = { equipCode, secao, unitId, nome: unitId ? (unitName || 'unidade') : (equipCode || secao || 'inventario') };
    const body = document.getElementById('logs-modal-body');
    if (!linhas.length) {
        body.innerHTML = '<div class="estoque-empty">Nenhuma modificação registrada ainda.</div>';
    } else {
        body.innerHTML = linhas.map(l => `
            <div class="log-entry">
                <div class="log-entry-head">
                    <strong>${escHTML(l.acao)}</strong>
                    <span class="log-entry-when">${escHTML(new Date(l.ts).toLocaleString('pt-BR'))}</span>
                </div>
                ${l.equipCode ? `<div class="log-entry-code">${escHTML(l.equipCode)}</div>` : ''}
                ${l.detalhe ? `<div class="log-entry-det">${escHTML(l.detalhe)}</div>` : ''}
                <div class="log-entry-user"><i class="ph ph-user"></i> ${escHTML(l.user)} ${l.admin ? '<span class="log-admin-badge">Administrador</span>' : ''}</div>
            </div>`).join('');
    }
    modal.classList.remove('hidden');
}

// Baixa os logs do inventário em CSV (mesmo formato usado no Financeiro:
// separador ';' e BOM, pro Excel abrir com acento correto).
// Exportador genérico — usado tanto pelos botões de Configurações (baixa a
// seção inteira) quanto pelo botão dentro do modal de histórico (baixa
// exatamente o que está sendo mostrado ali: por unidade, por equipamento ou
// por seção).
function _exportarLogsCSV(dados, nomeArquivo) {
    if (!dados.length) { alert('Nenhum log para baixar aqui.'); return; }
    const esc = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const linhas = [['Data/Hora', 'Quem', 'Perfil', 'Código', 'Ação', 'Detalhe'].join(';')];
    dados.slice().sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || ''))).forEach(l => {
        const dh = l.ts ? new Date(l.ts).toLocaleString('pt-BR') : '';
        linhas.push([dh, l.user || '', l.admin ? 'Administrador' : 'Usuário',
                     l.equipCode || '', l.acao || '', l.detalhe || ''].map(esc).join(';'));
    });
    const blob = new Blob(['﻿' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${nomeArquivo}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

function baixarLogsInventario(secao) {
    _exportarLogsCSV(_logsDaSecao(secao), `logs-${secao || 'inventario'}`);
}

// Baixa exatamente o que o modal de histórico está mostrando agora (unidade,
// equipamento ou seção — o que tiver sido aberto por último).
function baixarLogsModalAtual() {
    if (!_logsModalFiltro) return;
    const { equipCode, secao, unitId, nome } = _logsModalFiltro;
    const dados = unitId ? invLogs.filter(l => l.unitId === unitId)
                : equipCode ? invLogs.filter(l => l.equipCode === equipCode)
                : _logsDaSecao(secao);
    _exportarLogsCSV(dados, `logs-${nome}`);
}

// Depósito de Licenças de Software do estoque — licença nova só entra por
// aqui (Lista → Entrada de Novo Item); é atrelada a um PC na montagem do
// Template e vai pro registro de Licenças da unidade quando ele é vinculado.
function _stockLicenses() {
    if (!modelSettings.stockLicenses) modelSettings.stockLicenses = [];
    return modelSettings.stockLicenses;
}

// Backfill idempotente: licenças que já existiam nas unidades (criadas antes
// do depósito de licenças) viram itens do estoque marcados Em Uso, atribuídos
// ao computador/unidade onde estão. O registro da unidade não é mexido.
function migrarLicencasParaEstoque() {
    if (!inventoryData.length) return false;
    let changed = false;
    const stock = _stockLicenses();
    inventoryData.forEach(unit => {
        (unit.licenses || []).forEach(lic => {
            // Já migrada alguma vez? NUNCA re-migra — mesmo que o item do
            // depósito tenha sido apagado de propósito (senão ele ressuscitava
            // a cada carregamento e o registro da unidade nunca sumia).
            if (lic.stockId) return;
            const item = {
                id: 'lc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
                serial: _nextSerialFor('LIC', stock),
                software: lic.software || '',
                type: lic.type || 'oem',
                key: lic.key || '',
                seats: lic.seats || 1,
                expiry: lic.expiry || '',
                notes: lic.notes || '',
                status: 'em_uso',
                usedBy: lic.computer ? `${lic.computer} (${unit.name})` : unit.name,
                dataEntrada: new Date().toISOString()
            };
            stock.push(item);
            lic.stockId = item.id;
            changed = true;
        });
    });
    if (changed) { saveSettings(); saveToStorage(); }
    return changed;
}

/* Puxa pro depósito as licenças genuínas que só existiam como MARCA no guichê.
   O dashboard conta "genuínas" por comp.license === 'original' — uma flag no
   computador. O Estoque lista modelSettings.stockLicenses — registros de
   verdade. migrarLicencasParaEstoque() só olhava unit.licenses, então guichê
   marcado como original sem registro nenhum nunca virava licença no Estoque:
   dava 8 no dashboard e 0 no depósito.
   Cria 1 registro por guichê marcado, com o software vindo do SO do próprio
   guichê. A CHAVE não existe em lugar nenhum (a flag não guarda isso), então
   entra vazia pra ser preenchida à mão — por isso a licença nasce marcada com
   semChave. Idempotente: comp.licStockId trava a re-criação. */
function puxarLicencasGenuinasDosGuiches() {
    if (!inventoryData.length) return false;
    const stock = _stockLicenses();
    let changed = false;
    let n = 0;
    const novoId = (p) => `${p}_${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

    inventoryData.forEach(unit => {
        (unit.computers || []).forEach(comp => {
            if (comp.license !== 'original') return;
            // Já puxada antes (e o item ainda existe no depósito)
            if (comp.licStockId && stock.some(l => l.id === comp.licStockId)) return;
            // Já existe licença desta unidade amarrada a este guichê: não duplica
            if ((unit.licenses || []).some(l => l.stockId && l.computer === comp.name)) return;
            // Guichê cujo Template já carrega uma licença: nada a puxar
            const pi = _presetIndexForComp(unit.id, comp.id);
            const preset = pi > -1 ? modelSettings.compPresets[pi] : null;
            if (preset && preset.licenseStockId) return;

            const software = comp.os || 'Windows';
            const nota = 'Puxada do guichê (marcado como genuíno) — informe a chave';
            const item = {
                id: novoId('lc'), serial: _nextSerialFor('LIC', stock),
                software, type: 'oem', key: '', seats: 1, expiry: '', notes: nota,
                status: 'em_uso', usedBy: `${comp.name} (${unit.name})`,
                dataEntrada: new Date().toISOString(), semChave: true
            };
            stock.push(item);
            comp.licStockId = item.id;

            // Espelha no registro de Licenças da unidade — é o que mantém o item
            // como "Em uso" (repararLicencasEstoque solta o que ninguém usa).
            if (!unit.licenses) unit.licenses = [];
            const licUnidade = {
                id: novoId('lu'), software, type: 'oem', key: '', seats: 1,
                expiry: '', computer: comp.name, notes: nota, stockId: item.id
            };
            unit.licenses.push(licUnidade);

            // Se o guichê tem Template, amarra os dois pra não divergirem
            if (preset) {
                preset.licenseStockId = item.id;
                preset.lic_status = 'original';
                preset.license = { key: '', type: 'oem', seats: 1, expiry: '', notes: nota };
                preset.licenseId = licUnidade.id;
            }
            changed = true;
            if (typeof registrarLog === 'function') {
                registrarLog(item.serial, 'licenca', 'Licença puxada do guichê', `${comp.name} (${unit.name}) · ${software} — chave a preencher`, unit.id);
            }
        });
    });
    if (changed) { saveSettings(); saveToStorage(); }
    return changed;
}

function abrirEntradaLicenca(licId = null, editavel = false, soLeitura = false) {
    const lic = licId ? _stockLicenses().find(l => l.id === licId) : null;
    const isView = lic && !editavel;
    document.getElementById('add-equip-chooser-modal')?.classList.add('hidden');
    document.getElementById('lic-entry-title').textContent = lic ? (isView ? 'Licença de Software' : 'Editar Licença') : 'Entrada de Licença de Software';
    document.getElementById('lic-entry-id').value = lic ? lic.id : '';
    document.getElementById('lic-entry-serial').value = lic ? lic.serial : _nextSerialFor('LIC', _stockLicenses());
    document.getElementById('lic-entry-software').value = lic ? (lic.software || '') : '';
    document.getElementById('lic-entry-key').value = lic ? (lic.key || '') : '';
    document.getElementById('lic-entry-expiry').value = lic ? (lic.expiry || '') : '';
    document.getElementById('lic-entry-notes').value = lic ? (lic.notes || '') : '';
    document.getElementById('lic-entry-type').value = lic ? (lic.type || 'oem') : 'oem';
    document.getElementById('lic-entry-seats').value = lic ? (lic.seats || 1) : 1;

    // View-first: só edita depois do lápis
    const ro = (i, on) => { const e = document.getElementById(i); if (e) { e.readOnly = on; e.disabled = (on && e.tagName === 'SELECT'); e.style.background = on ? 'var(--surface-2)' : ''; } };
    ['lic-entry-software', 'lic-entry-key', 'lic-entry-expiry', 'lic-entry-notes', 'lic-entry-seats'].forEach(i => ro(i, !!isView));
    ro('lic-entry-type', !!isView);
    // soLeitura (Gráfico): sem lápis — edição só pela Lista
    document.getElementById('lic-entry-edit-btn').classList.toggle('hidden', !isView || soLeitura);
    document.getElementById('lic-entry-save-btn').classList.toggle('hidden', !!isView);
    document.getElementById('lic-entry-nova-hint').style.display = lic ? 'none' : '';

    // Em qual Template de PC está conectada
    const tplInfo = document.getElementById('lic-entry-template-info');
    if (lic && lic.status === 'em_uso') {
        const preset = (modelSettings.compPresets || []).find(p => p.licenseStockId === lic.id);
        const local = preset && preset.compName ? ` — ${preset.compName} (${preset.unitName})` : '';
        tplInfo.style.display = '';
        tplInfo.innerHTML = `<i class="ph ph-desktop-tower"></i> Conectada ao Template: <strong>${escHTML((preset && (preset.serial || preset.name)) || lic.usedBy || '—')}</strong>${escHTML(local)}`;
    } else {
        tplInfo.style.display = 'none';
    }

    document.getElementById('license-entry-modal').classList.remove('hidden');
    if (!isView) setTimeout(() => document.getElementById('lic-entry-software').focus(), 80);
}

function _editarLicencaModal() {
    const id = document.getElementById('lic-entry-id').value;
    abrirEntradaLicenca(id, true);
}

function _salvarEntradaLicenca() {
    const licId = document.getElementById('lic-entry-id').value;
    const software = document.getElementById('lic-entry-software').value.trim();
    if (!software) return alert('Informe o Software.');
    const key = document.getElementById('lic-entry-key').value.trim();
    if (!key) return alert('Informe a Chave / Código de Licença.');
    const dados = {
        software,
        type: document.getElementById('lic-entry-type').value,
        key,
        seats: parseInt(document.getElementById('lic-entry-seats').value) || 1,
        expiry: document.getElementById('lic-entry-expiry').value,
        notes: document.getElementById('lic-entry-notes').value
    };
    if (licId) {
        // Edição: mantém código/status/vínculo; re-propaga pros Templates que a usam
        const lic = _stockLicenses().find(l => l.id === licId);
        if (!lic) return;
        Object.assign(lic, dados);
        (modelSettings.compPresets || []).forEach(p => {
            if (p.licenseStockId !== licId) return;
            p.license = { key: lic.key, type: lic.type, seats: lic.seats, expiry: lic.expiry, notes: lic.notes };
            if (p.unitId && p.compId) {
                const unit = inventoryData.find(u => u.id === p.unitId);
                const comp = unit && (unit.computers || []).find(c => c.id === p.compId);
                _criarLicencaDoTemplate(p, unit, comp);
            }
        });
        if (typeof registrarLog === 'function') registrarLog(lic.serial, 'licenca', 'Licença editada', software);
    } else {
        const serialLic = _nextSerialFor('LIC', _stockLicenses());
        if (typeof registrarLog === 'function') registrarLog(serialLic, 'licenca', 'Entrada de Licença', software);
        _stockLicenses().push({
            id: 'lc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
            serial: serialLic,
            ...dados,
            status: 'disponivel',
            usedBy: null,
            dataEntrada: new Date().toISOString()
        });
    }
    saveSettings();
    document.getElementById('license-entry-modal').classList.add('hidden');
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// Depósito global do estoque: equipamento novo entra AQUI (sem unidade) e só
// ganha unidade quando for vinculado a um Guichê/Unidade. Vive em itSettings.
const STOCK_EQUIP_KEYS = ['printers', 'labels', 'thermals', 'webcams', 'bios', 'cards', 'tvs', 'mobiles'];
function _stockStore() {
    if (!modelSettings.stockEquip) modelSettings.stockEquip = {};
    STOCK_EQUIP_KEYS.forEach(k => { if (!modelSettings.stockEquip[k]) modelSettings.stockEquip[k] = []; });
    return modelSettings.stockEquip;
}

// Achata um array por unidade (ex: 'mobiles', 'printers') numa lista única —
// inclui também o depósito global, pra códigos sequenciais nunca repetirem.
function _flattenUnitArray(key) {
    let out = [];
    inventoryData.forEach(u => { if (u[key]) out = out.concat(u[key]); });
    if (modelSettings.stockEquip && modelSettings.stockEquip[key]) out = out.concat(modelSettings.stockEquip[key]);
    return out;
}

// Traduz os 2 vocabulários de status já usados no app (ativo/manutencao/inativo
// dos PCs; em_uso/manutencao/sem_uso dos demais periféricos) pro
// semáforo de 3 cores.
function _statusToLed(status) {
    if (status === 'disponivel') return 'azul';
    if (status === 'ativo' || status === 'em_uso') return 'verde';
    if (status === 'manutencao') return 'amarelo';
    // danificado, inativo, descartado → vermelho
    return 'vermelho';
}

// Rótulo legível de qualquer status — usado nos logs pra descrever a mudança
// ("de X para Y") de forma uniforme em todos os tipos de dado.
function _LABEL_STATUS(status) {
    const map = {
        disponivel: 'Disponível', em_uso: 'Em uso', ativo: 'Em uso',
        manutencao: 'Manutenção', danificado: 'Danificado', inativo: 'Inativo',
        descartado: 'Descartado'
    };
    return map[status] || status || '—';
}

// Traduz o semáforo (verde/amarelo/vermelho) pra classe do dot de status —
// mesmo indicador visual (pontinho) já usado nos cards de Equipamentos.
function _ledToDotClass(led) {
    if (led === 'azul') return 'dot-disp';
    if (led === 'verde') return 'dot-uso';
    if (led === 'amarelo') return 'dot-manut';
    return 'dot-inativo';
}

// ── Consolidação: transforma os campos per_X/ip_X/host_X que já existem nos
// computadores em registros próprios de estoque (1 registro = 1 unidade
// física), respeitando a mesma regra de "mesmo IP = mesma unidade física"
// que o Relatório (openReport) já usa. Idempotente — só marca `changed`
// quando algo precisa mudar; nunca mexe em id/serial/status/notes de um
// registro que já existe.
function consolidarEquipamentosPeriféricos() {
    if (!inventoryData.length) return false;
    let changed = false;
    PERIF_TYPES.forEach(type => { if (_consolidarTipo(type)) changed = true; });
    return changed;
}

function _consolidarTipo(type) {
    const arrKey = PERIF_ARRAY_KEY[type];
    const fModel = PERIF_FIELD[type], fType = fModel + '_type', fIp = 'ip_' + type, fHost = 'host_' + type;
    let changed = false;
    inventoryData.forEach(unit => { if (!unit[arrKey]) { unit[arrKey] = []; changed = true; } });

    // Prefere manter o mesmo "dono" de antes pra uma chave modelo+IP, evitando
    // trocar de código à toa quando a ordem de iteração muda.
    const preferredOwner = {};
    inventoryData.forEach(u => (u[arrKey] || []).forEach(r => {
        if (r.model && r.ip && r.sourceCompId) preferredOwner[r.model + '|' + r.ip] = r.sourceCompId;
    }));

    const candidates = [];
    inventoryData.forEach(unit => {
        (unit.computers || []).forEach(comp => {
            const model = comp[fModel];
            if (!model) return;
            const connType = comp[fType] || 'usb';
            if (connType === 'shared') return;
            let netKey = null;
            if ((connType === 'network' || connType === 'chromecast') && comp[fIp]) {
                netKey = model + '|' + comp[fIp].trim();
            }
            candidates.push({ unit, comp, connType, netKey });
        });
    });

    const ownerByNetKey = {};
    const owners = [];
    const sharedNetCandidates = [];
    candidates.forEach(c => {
        if (c.netKey && preferredOwner[c.netKey] === c.comp.id && !ownerByNetKey[c.netKey]) {
            ownerByNetKey[c.netKey] = c; owners.push(c);
        }
    });
    candidates.forEach(c => {
        if (!c.netKey) { owners.push(c); return; }
        if (ownerByNetKey[c.netKey]) { if (ownerByNetKey[c.netKey] !== c) sharedNetCandidates.push(c); return; }
        ownerByNetKey[c.netKey] = c; owners.push(c);
    });

    const sharedByHost = [];
    inventoryData.forEach(unit => {
        (unit.computers || []).forEach(comp => {
            const connType = comp[fType] || 'usb';
            if (connType === 'shared' && comp[fModel]) sharedByHost.push({ unit, comp, hostName: comp[fHost] });
        });
    });

    const registroPorCompId = {};
    owners.forEach(({ unit, comp, connType }) => {
        const arr = unit[arrKey];
        let reg = arr.find(r => r.sourceCompId === comp.id);
        if (!reg) {
            // ANTES de criar um registro novo, reaproveita um item avulso do
            // depósito com o MESMO modelo — evita duplicar o equipamento
            // quando um guichê ficou com os campos e o item voltou pro estoque.
            const dep = _stockStore()[arrKey];
            const idxDep = dep.findIndex(r => r.manual && r.model === comp[fModel] && r.status === 'disponivel');
            if (idxDep > -1) {
                reg = dep.splice(idxDep, 1)[0];
                delete reg.manual;
                reg.status = 'em_uso';
                arr.push(reg);
                changed = true;
            }
        }
        if (!reg) {
            reg = { id: 'eq_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), status: 'em_uso', sharedBy: [], dataEntrada: new Date().toISOString() };
            arr.push(reg);
            changed = true;
        }
        if (!reg.dataEntrada) { reg.dataEntrada = new Date().toISOString(); changed = true; }
        if (!reg.sharedBy) reg.sharedBy = [];
        if (!reg.serial) { reg.serial = _nextSerialFor(EQUIP_SERIAL_PREFIX[type], _flattenUnitArray(arrKey)); changed = true; }
        const ip = comp[fIp] || '';
        registroPorCompId[comp.id] = reg;
        if (reg.model !== comp[fModel])       { reg.model = comp[fModel]; changed = true; }
        if (reg.connType !== connType)        { reg.connType = connType; changed = true; }
        if (reg.ip !== ip)                    { reg.ip = ip; changed = true; }
        if (reg.sourceCompId !== comp.id)     { reg.sourceCompId = comp.id; changed = true; }
        if (reg.sourceCompName !== comp.name) { reg.sourceCompName = comp.name; changed = true; }
        if (reg.unitName !== unit.name)       { reg.unitName = unit.name; changed = true; }
    });

    const wantedSharedBy = {};
    sharedNetCandidates.forEach(c => {
        const ownerReg = registroPorCompId[ownerByNetKey[c.netKey].comp.id];
        if (!ownerReg) return;
        (wantedSharedBy[ownerReg.id] = wantedSharedBy[ownerReg.id] || []).push(c.comp.id);
    });
    sharedByHost.forEach(({ unit, comp, hostName }) => {
        const hostComp = (unit.computers || []).find(c2 => c2.name === hostName);
        const ownerReg = hostComp && registroPorCompId[hostComp.id];
        if (!ownerReg) { console.warn(`Consolidação ${type}: sem dono encontrado pro compartilhamento de "${comp.name}" (host "${hostName}")`); return; }
        (wantedSharedBy[ownerReg.id] = wantedSharedBy[ownerReg.id] || []).push(comp.id);
    });
    Object.values(registroPorCompId).forEach(reg => {
        const wanted = wantedSharedBy[reg.id] || [];
        const cur = reg.sharedBy || [];
        if (cur.length !== wanted.length || wanted.some(id => !cur.includes(id))) { reg.sharedBy = wanted; changed = true; }
    });

    inventoryData.forEach(unit => {
        const arr = unit[arrKey];
        const validIds = owners.filter(o => o.unit === unit).map(o => o.comp.id);
        const before = arr.length;
        // Preserva quem é avulso (manual:true, sem computador dono) — só limpa
        // sobra de vínculo automático que já não bate com nenhum computador atual.
        unit[arrKey] = arr.filter(r => r.manual || validIds.includes(r.sourceCompId));
        if (unit[arrKey].length !== before) changed = true;
    });

    return changed;
}

// Backfill: garante que todo Celular já cadastrado tenha código de série
// (CEL-########) e status — só preenche quem ainda não tem.
function migrarCodigosCelular() {
    if (!inventoryData.length) return false;
    let changed = false;
    const all = _flattenUnitArray('mobiles');
    inventoryData.forEach(u => {
        (u.mobiles || []).forEach(m => {
            if (!new RegExp(`^${EQUIP_SERIAL_PREFIX.mobile}-\\d{8}$`).test(m.serial || '')) {
                m.serial = _nextSerialFor(EQUIP_SERIAL_PREFIX.mobile, all);
                changed = true;
            }
            if (!m.status) { m.status = 'em_uso'; changed = true; }
        });
    });
    return changed;
}

// Card compartilhado do Estoque pra Impressora/Etiquetadora/Térmica/Webcam/TV/Celular
function _renderEquipCard(reg, type, unit, soLeitura = false) {
    const dotClass = _ledToDotClass(_statusToLed(reg.status));
    const serial = reg.serial;
    const titulo = reg.model || '';
    const localizacao = unit
        ? unit.name + (reg.sourceCompName ? ' · ' + reg.sourceCompName : '')
        : 'Estoque';
    const unitId = unit ? unit.id : '';
    // soLeitura (Gráfico): abre em visualização sem lápis e sem lixeira —
    // edição e exclusão são pela Lista
    let clickAction, delAction;
    if (type === 'mobile') { clickAction = `_openMobileFromEstoque('${escJS(unitId)}','${escJS(reg.id)}',${soLeitura})`; delAction = `_deleteMobileFromEstoque('${escJS(unitId)}','${escJS(reg.id)}')`; }
    else { clickAction = `openEquipPresetModal('${escJS(type)}','${escJS(unitId)}','${escJS(reg.id)}',false,${soLeitura})`; delAction = `_deleteEquipRegistro('${escJS(type)}','${escJS(unitId)}','${escJS(reg.id)}')`; }
    return `
    <div class="estoque-modelo-card${soLeitura ? ' card-grafico' : ''}" onclick="${escHTML(clickAction)}" title="${soLeitura ? 'Visualização (somente leitura — editar é pela Lista)' : 'Clique para ver / editar'}">
        <div class="equip-status-dot ${dotClass}"></div>
        <button class="btn-icon estoque-modelo-log" onclick="event.stopPropagation(); abrirLogsEquipamento('${escJSAttr(serial || '')}')" title="Histórico de modificações"><i class="ph ph-clock-counter-clockwise"></i></button>
        ${!soLeitura ? `<button class="btn-icon btn-delete estoque-modelo-del" onclick="event.stopPropagation(); ${escHTML(delAction)}" title="Excluir (vai pra lixeira, 30 dias pra restaurar)"><i class="ph ph-trash"></i></button>` : ''}
        <div class="estoque-comp-head">
            <div class="estoque-comp-icon-box"><i class="ph ${escHTML(TIPO_ICON[type])}"></i></div>
            <strong>${escHTML(serial || titulo || '—')}</strong>
        </div>
        <ul class="estoque-modelo-specs">
            <li><span>Modelo</span><b>${escHTML(titulo || '—')}</b></li>
            ${reg.connType ? `<li><span>Conexão</span><b>${escHTML(reg.connType)}${escHTML(reg.ip ? ' · ' + reg.ip : '')}</b></li>` : ''}
        </ul>
        <div class="estoque-origem-badge"><i class="ph ph-map-pin"></i> ${escHTML(localizacao)}</div>
    </div>`;
}

// Card de um Modelo de PC (modelSettings.compPresets) — usado no catálogo
// "Todos os equipamentos". O pontinho de status só aparece quando o Modelo
// está atrelado a um computador de verdade (reflete comp.status).
// Cor do semáforo (bolinha) do Template no Gráfico, por prioridade:
// 1- peça danificada/manutenção montada → amarelo (manutenção)
// 2- falta peça principal [Modelo/CPU/Placa Mãe/RAM/Armazenamento/SO] → vermelho (inativo)
// 3- vinculado a um guichê → status do guichê
// 4- completo e livre → azul (disponível)
function _dotLedTemplate(preset) {
    const idsOf = (t) => _idsDoTipo(preset.partIds, t);
    let temDefeito = false;
    Object.keys(PART_TIPOS).forEach(t => idsOf(t).forEach(id => {
        const pc = _acharPeca(t, id);
        if (pc && (pc.status === 'danificado' || pc.status === 'manutencao')) temDefeito = true;
    }));
    if (temDefeito) return 'amarelo';
    let faltaPrincipal = !preset.os;
    ['model', 'cpu', 'mobo', 'ram', 'disk'].forEach(t => { if (!idsOf(t).length) faltaPrincipal = true; });
    if (faltaPrincipal) return 'vermelho';
    const comp = (preset.unitId && preset.compId) ? (inventoryData.find(u => u.id === preset.unitId)?.computers || []).find(c => c.id === preset.compId) : null;
    return comp ? _statusToLed(comp.status) : 'azul';
}

function _renderPcPresetCard(p, idx) {
    const specs = [
        ['Modelo', p.hw_model], ['CPU', p.hw_cpu], ['Placa Mãe', p.hw_mobo],
        ['RAM', p.hw_ram], ['Disco', p.hw_disk], ['Vídeo', p.hw_gpu], ['Monitor', p.hw_monitor],
        ['SO', p.os], ['Arquitetura', p.os_arch]
    ].filter(([, v]) => v);
    const origem = (p.unitName && p.compName) ? `${p.unitName} · ${p.compName}` : '';
    // Semáforo só na bolinha (sem tag/moldura) — peça danificada = amarelo
    const dotClass = _ledToDotClass(_dotLedTemplate(p));
    // Diferente dos outros dados (só-leitura no Gráfico), o Template PRECISA
    // ser editável aqui — é onde se troca/retira a peça danificada. Clicar
    // abre as Informações (mostra a peça danificada); o lápis abre a edição.
    return `
    <div class="estoque-modelo-card card-pc-preset" onclick="openInlineForm('compPreset', ${escHTML(idx)})" title="Editar Template — trocar ou retirar peça">
        <div class="equip-status-dot ${dotClass}"></div>
        <button class="btn-icon estoque-modelo-info" onclick="event.stopPropagation(); abrirInfoTemplate(${escHTML(idx)})" title="Informações (peças, licença, danos)"><i class="ph ph-info"></i></button>
        <button class="btn-icon estoque-modelo-log" onclick="event.stopPropagation(); abrirLogsEquipamento('${escJSAttr(p.serial || p.name)}')" title="Histórico de modificações"><i class="ph ph-clock-counter-clockwise"></i></button>
        <button class="btn-icon btn-delete estoque-modelo-del" onclick="event.stopPropagation(); deleteCompPreset(${escHTML(idx)})" title="Desmontar Template — peças voltam pro Estoque"><i class="ph ph-trash"></i></button>
        <div class="estoque-comp-head">
            <div class="estoque-comp-icon-box"><i class="ph ph-cube"></i></div>
            <strong>${escHTML(p.serial || p.name)}</strong>
        </div>
        <ul class="estoque-modelo-specs">
            ${specs.length ? specs.map(([l, v]) => `<li><span>${escHTML(l)}</span><b>${escHTML(v)}</b></li>`).join('') : '<li class="estoque-modelo-specs-empty">Sem dados de hardware</li>'}
        </ul>
        ${origem ? `<div class="estoque-origem-badge"><i class="ph ph-map-pin"></i> ${escHTML(origem)}</div>` : ''}
    </div>`;
}

// Informações do Template: peças montadas com status (danificadas em
// destaque com o motivo), licença vinculada e as últimas alterações do log.
function abrirInfoTemplate(idx) {
    const p = modelSettings.compPresets[idx];
    if (!p) return;
    const codigo = p.serial || p.name;
    document.getElementById('logs-modal-title').innerHTML = `<i class="ph ph-info"></i> Informações — ${escHTML(codigo)}`;
    let html = '';

    // Aviso de pendências (peça faltando ou com defeito) — mostra o motivo
    const problemas = (typeof _faltasDoTemplate === 'function') ? _faltasDoTemplate(p) : [];
    if (problemas.length) {
        html += `<div class="info-alerta-defeito"><i class="ph ph-warning-circle"></i> <strong>PC com pendência:</strong><ul>${problemas.map(f => `<li>${escHTML(f)}</li>`).join('')}</ul></div>`;
    }

    // Peças montadas
    const pecasHtml = [];
    Object.entries(PART_TIPOS).forEach(([t, cfg]) => {
        const ids = _idsDoTipo(p.partIds, t);
        ids.forEach(pid => {
            const pc = _acharPeca(t, pid);
            if (!pc) return;
            const dot = _ledToDotClass(_statusToLed(pc.status));
            const danificada = pc.status === 'danificado';
            const emManut = pc.status === 'manutencao';
            const defeito = danificada || emManut;
            pecasHtml.push(`
            <div class="log-entry${danificada ? ' lista-row-danificada' : (emManut ? ' lista-row-manutencao' : '')}">
                <div class="log-entry-head">
                    <strong><i class="ph ${escHTML(cfg.icon)}"></i> ${escHTML(cfg.label)}</strong>
                    <span class="equip-status-dot equip-status-dot-inline ${dot}"></span>
                </div>
                <div class="log-entry-code">${escHTML(pc.serial)}</div>
                <div class="log-entry-det">${escHTML(pc.spec || '—')}</div>
                ${defeito ? `<div class="log-entry-det" style="color:var(--red);font-weight:600;">⚠ ${danificada ? 'Danificada' : 'Em manutenção'}: ${escHTML(pc.motivoDano || 'sem motivo informado')}</div>` : ''}
            </div>`);
        });
    });
    html += pecasHtml.length ? pecasHtml.join('') : '<div class="estoque-empty">Nenhuma peça montada.</div>';

    // Licença
    if (p.licenseStockId) {
        const lic = _stockLicenses().find(l => l.id === p.licenseStockId);
        if (lic) html += `
        <div class="log-entry">
            <div class="log-entry-head"><strong><i class="ph ph-certificate"></i> Licença</strong></div>
            <div class="log-entry-code">${escHTML(lic.serial)}</div>
            <div class="log-entry-det">${escHTML(lic.software)} · ${escHTML(lic.type)}${escHTML(lic.expiry ? ' · vence ' + new Date(lic.expiry).toLocaleDateString('pt-BR') : '')}</div>
        </div>`;
    }

    document.getElementById('logs-modal-body').innerHTML = html;
    document.getElementById('logs-modal').classList.remove('hidden');
}

// Catálogo único — TODOS os equipamentos de TODAS as unidades juntos
// (PCs + Impressoras/Etiquetadoras/Térmicas/Webcams/TVs + Celulares).
// Coleta os PCs (Modelos de compPresets) que passam pelo filtro de Status —
// reaproveitado pelo Gráfico (1 card por PC) e pela Lista (6 linhas de
// componente por PC). Filtro de Status olha o status do computador de
// verdade (comp.status), não existe status próprio no Modelo.
function _coletarPcsFiltrados(statusFiltro) {
    const presets = modelSettings.compPresets || [];
    // String(...) obrigatório: um único preset sem `name` fazia o sort estourar
    // e derrubava o render inteiro do Estoque (todos os Templates sumiam da tela).
    const sorted = presets.map((p, idx) => ({ p, idx }))
        .sort((a, b) => String(a.p.name || a.p.serial || '').localeCompare(String(b.p.name || b.p.serial || ''), undefined, { numeric: true, sensitivity: 'base' }));
    if (statusFiltro === 'todos') return sorted;
    return sorted.filter(({ p }) => {
        // Mesma regra da bolinha do card (defeito→amarelo, falta principal→vermelho)
        const led = _dotLedTemplate(p);
        return led === statusFiltro;
    });
}

// Coleta os registros de Impressora/Etiquetadora/Térmica/Webcam/TV/Celular
// que passam pelos filtros de Tipo e Status — reaproveitado pelo Gráfico e pela Lista.
function _coletarPerifericosMobileAc(tipoFiltro, statusFiltro) {
    const todosOsTipos = [
        ['printer', 'printers'], ['label', 'labels'], ['thermal', 'thermals'],
        ['webcam', 'webcams'], ['bio', 'bios'], ['card', 'cards'], ['tv', 'tvs'], ['mobile', 'mobiles']
    ];
    const tiposParaMostrar = tipoFiltro === 'todos' ? todosOsTipos : todosOsTipos.filter(([type]) => type === tipoFiltro);
    const out = [];
    tiposParaMostrar.forEach(([type, arrKey]) => {
        inventoryData.forEach(unit => (unit[arrKey] || []).forEach(reg => {
            if (statusFiltro !== 'todos' && _statusToLed(reg.status) !== statusFiltro) return;
            out.push({ type, reg, unit });
        }));
        // Itens do depósito global (ainda sem unidade)
        (_stockStore()[arrKey] || []).forEach(reg => {
            if (statusFiltro !== 'todos' && _statusToLed(reg.status) !== statusFiltro) return;
            out.push({ type, reg, unit: null });
        });
    });
    return out;
}

let _graficoBusca = '';
/* Conta por cor do semáforo respeitando o TIPO filtrado no Gráfico, usando as
   mesmas fontes que montam os cards — Templates de PC, periféricos/celulares/
   celulares e licenças. Sempre ignora o filtro de status: os números mostram a
   composição completa daquele tipo, que é o que o usuário clica pra filtrar. */
function _contarPorLedGrafico(tipoFiltro) {
    const c = { azul: 0, verde: 0, amarelo: 0, vermelho: 0 };
    const add = led => { if (c[led] !== undefined) c[led]++; };

    if (tipoFiltro === 'todos' || tipoFiltro === 'pc') {
        (modelSettings.compPresets || []).forEach(p => add(_dotLedTemplate(p)));
    }
    if (tipoFiltro !== 'pc' && tipoFiltro !== 'licenca') {
        _coletarPerifericosMobileAc(tipoFiltro, 'todos').forEach(({ reg }) => add(_statusToLed(reg.status)));
    }
    if (tipoFiltro === 'todos' || tipoFiltro === 'licenca') {
        _stockLicenses().forEach(l => add(_statusToLed(l.status)));
    }
    return c;
}

// Clique nos contadores do Gráfico: filtra por status e mantém os chips do
// popover em sincronia. Clicar no que já está ativo volta pra "todos".
function setFiltroStatusGrafico(val) {
    _filtrosGrafico.status = (_filtrosGrafico.status === val && val !== 'todos') ? 'todos' : val;
    if (typeof _aplicarChipsDoFiltro === 'function') _aplicarChipsDoFiltro();
    renderEstoqueCatalogo();
}

function renderEstoqueCatalogo() {
    const panel = document.getElementById('estoque-comps-panel');
    if (!panel) return;

    const tipoFiltro = _filtrosGrafico.tipo || 'todos';
    const statusFiltro = _filtrosGrafico.status || 'todos';
    const q = _graficoBusca.trim().toLowerCase();
    const bate = (...campos) => !q || campos.some(c => (c || '').toLowerCase().includes(q));
    // Cada card carrega o led do status — com um Tipo escolhido no filtro, o
    // Gráfico agrupa por status (Disponíveis / Em uso / Manutenção / Danificados)
    let cards = [];

    if (tipoFiltro === 'todos' || tipoFiltro === 'pc') {
        _coletarPcsFiltrados(statusFiltro).forEach(({ p, idx }) => {
            if (!bate(p.serial, p.name, p.hw_model, p.compName, p.unitName)) return;
            const compPc = (p.unitId && p.compId) ? (inventoryData.find(u => u.id === p.unitId)?.computers || []).find(c => c.id === p.compId) : null;
            cards.push({ led: compPc ? _statusToLed(compPc.status) : 'azul', html: _renderPcPresetCard(p, idx) });
        });
    }

    if (tipoFiltro !== 'pc' && tipoFiltro !== 'licenca') {
        _coletarPerifericosMobileAc(tipoFiltro, statusFiltro).forEach(({ type, reg, unit }) => {
            if (!bate(reg.serial, reg.model, reg.brand, unit ? unit.name : 'Estoque')) return;
            cards.push({ led: _statusToLed(reg.status), html: _renderEquipCard(reg, type, unit, true) });
        });
    }

    // Licenças de Software também entram no Gráfico (somente leitura)
    if (tipoFiltro === 'todos' || tipoFiltro === 'licenca') {
        _stockLicenses().forEach(l => {
            if (statusFiltro !== 'todos' && _statusToLed(l.status) !== statusFiltro) return;
            if (!bate(l.serial, l.software, l.key)) return;
            cards.push({ led: _statusToLed(l.status), html: _renderLicencaCard(l) });
        });
    }

    // Contadores do Gráfico — contam exatamente o TIPO que está filtrado
    // (antes contavam só Templates de PC, então escolher "Impressoras" mantinha
    // os números dos PCs na tela). Cada um é clicável e filtra por status;
    // clicar no que já está ativo volta pra "todos".
    const tCounts = _contarPorLedGrafico(tipoFiltro);
    const totalG = tCounts.azul + tCounts.verde + tCounts.amarelo + tCounts.vermelho;
    const chipCont = (val, dotCls, rotulo, n) =>
        `<button type="button" class="lista-counter lista-counter-btn${statusFiltro === val ? ' active' : ''}"
                 onclick="setFiltroStatusGrafico('${escJSAttr(val)}')" title="${escHTML(val === 'todos' ? 'Mostrar todos os status' : 'Filtrar por ' + rotulo)}">
            ${dotCls ? `<span class="equip-status-dot equip-status-dot-inline ${escHTML(dotCls)}"></span>` : ''} ${escHTML(n)} ${escHTML(rotulo)}
         </button>`;
    const contadores = `
    <div class="estoque-lista-counters" style="margin-bottom:12px; justify-content:flex-end;">
        ${chipCont('todos', '', 'todos', totalG)}
        ${chipCont('azul', 'dot-disp', 'disponíveis', tCounts.azul)}
        ${chipCont('verde', 'dot-uso', 'em uso', tCounts.verde)}
        ${chipCont('amarelo', 'dot-manut', 'manutenção', tCounts.amarelo)}
        ${chipCont('vermelho', 'dot-inativo', 'inativos', tCounts.vermelho)}
    </div>`;

    if (!cards.length) {
        panel.innerHTML = contadores + '<div class="estoque-empty">Nenhum equipamento encontrado com esse filtro.</div>';
        return;
    }
    // "Todos": grade única. Tipo escolhido: filtro responsivo — seções por status.
    if (tipoFiltro === 'todos') {
        panel.innerHTML = contadores + `<div class="estoque-comps-grid">${cards.map(c => c.html).join('')}</div>`;
        return;
    }
    const ordemStatus = [
        ['azul', 'Disponíveis', 'dot-disp'],
        ['verde', 'Em uso', 'dot-uso'],
        ['amarelo', 'Manutenção', 'dot-manut'],
        ['vermelho', 'Danificados / Inativos', 'dot-inativo']
    ];
    const secoes = ordemStatus.map(([led, titulo, dot]) => {
        const grupo = cards.filter(c => c.led === led);
        if (!grupo.length) return '';
        return `
        <div class="estoque-grupo-status">
            <div class="picker-section-title"><span class="equip-status-dot equip-status-dot-inline ${escHTML(dot)}"></span> ${escHTML(titulo)} (${escHTML(grupo.length)})</div>
            <div class="estoque-comps-grid">${grupo.map(c => c.html).join('')}</div>
        </div>`;
    }).join('');
    panel.innerHTML = contadores + secoes;
}

// Card de Licença no Gráfico — somente leitura (edição é pela Lista)
function _renderLicencaCard(l) {
    const dotClass = _ledToDotClass(_statusToLed(l.status));
    const preset = l.status === 'em_uso' ? (modelSettings.compPresets || []).find(p => p.licenseStockId === l.id) : null;
    const local = preset ? `${preset.serial || preset.name}${preset.compName ? ' · ' + preset.compName + ' (' + preset.unitName + ')' : ''}` : 'Estoque';
    return `
    <div class="estoque-modelo-card card-grafico" onclick="abrirEntradaLicenca('${escJSAttr(l.id)}', false, true)" title="Visualização (somente leitura — editar é pela Lista)">
        <div class="equip-status-dot ${dotClass}"></div>
        <button class="btn-icon estoque-modelo-log" onclick="event.stopPropagation(); abrirLogsEquipamento('${escJSAttr(l.serial || '')}')" title="Histórico de modificações"><i class="ph ph-clock-counter-clockwise"></i></button>
        <div class="estoque-comp-head">
            <div class="estoque-comp-icon-box"><i class="ph ph-certificate"></i></div>
            <strong>${escHTML(l.serial || '—')}</strong>
        </div>
        <ul class="estoque-modelo-specs">
            <li><span>Software</span><b>${escHTML(l.software || '—')}</b></li>
            <li><span>Tipo</span><b>${escHTML(l.type || '—')}</b></li>
        </ul>
        <div class="estoque-origem-badge"><i class="ph ph-map-pin"></i> ${escHTML(local)}</div>
    </div>`;
}

// Peças do almoxarifado (modelSettings.parts) que passam pelo filtro de status
function _coletarPecas(statusFiltro) {
    const out = [];
    Object.entries(PART_TIPOS).forEach(([tipo, cfg]) => {
        _partsStore()[tipo].forEach(peca => {
            if (statusFiltro !== 'todos' && _statusToLed(peca.status) !== statusFiltro) return;
            out.push({ tipo, cfg, peca });
        });
    });
    return out;
}

// Lista (planilha) — registro de entrada de cada item físico do estoque, 1
// linha por item: Tipo, Código, Especificação, Status. As linhas de PC são as
// PEÇAS reais do almoxarifado (com status próprio, inclusive Disponível).
// Respeita os chips de filtro Tipo/Status + busca digitada + contadores.
let _listaBusca = '';
function renderEstoqueLista() {
    const panel = document.getElementById('estoque-comps-panel');
    if (!panel) return;
    // Busca fica FORA (na subbar, igual ao Gráfico); aqui só os contadores.
    panel.innerHTML = `
    <div class="estoque-lista-toolbar" style="justify-content:flex-end;">
        <div class="estoque-lista-counters" id="estoque-lista-counters"></div>
    </div>
    <div id="estoque-lista-body"></div>`;
    _renderListaBody();
}

// Linha da Lista colorida pelo status: danificado = vermelho; manutenção =
// amarelo sutil — vale pra TODOS os tipos de dado.
function _rowClassPorStatus(status) {
    if (status === 'danificado' || status === 'descartado') return 'lista-row-danificada';
    if (status === 'manutencao') return 'lista-row-manutencao';
    return '';
}

function _coletarLinhasLista() {
    const tipoFiltro = _filtrosLista.tipo || 'todos';
    const statusFiltro = _filtrosLista.status || 'todos';
    const out = [];

    // Peças: "todos" mostra todas; um tipo de peça específico (Processador,
    // RAM, etc.) filtra só aquela peça. (O chip "PCs" existe só no Gráfico.)
    const partFilter = PART_TIPOS[tipoFiltro] ? tipoFiltro : null;
    if (tipoFiltro === 'todos' || tipoFiltro === 'pc' || partFilter) {
        _coletarPecas(statusFiltro).forEach(({ tipo, cfg, peca }) => {
            if (partFilter && tipo !== partFilter) return;
            const statusLabel = peca.status === 'danificado' ? 'Danificada'
                : (peca.status === 'descartado' ? 'Descartada' : null);
            out.push({
                icon: cfg.icon, label: cfg.label, codigo: peca.serial,
                especificacao: peca.spec, led: _statusToLed(peca.status),
                statusLabel,
                rowClass: _rowClassPorStatus(peca.status),
                onClick: `abrirEntradaPeca('${escJS(tipo)}','${escJS(peca.id)}')`,
                onDelete: `_deletePecaLista('${escJS(tipo)}','${escJS(peca.id)}')`
            });
        });
    }

    if (tipoFiltro !== 'pc') {
        _coletarPerifericosMobileAc(tipoFiltro, statusFiltro).forEach(({ type, reg }) => {
            const especificacao = reg.model || '';
            const codigo = reg.serial;
            let onClick, onDelete;
            if (type === 'mobile') { onClick = `openMobileModal('${escJS(reg.id)}','estoque')`; onDelete = `deleteMobile('${escJS(reg.id)}')`; }
            else { onClick = `openEquipPresetModal('${escJS(type)}','','${escJS(reg.id)}')`; onDelete = `_deleteEquipRegistro('${escJS(type)}','','${escJS(reg.id)}')`; }
            out.push({
                icon: TIPO_ICON[type], label: TIPO_LABEL[type], codigo,
                especificacao, led: _statusToLed(reg.status),
                rowClass: _rowClassPorStatus(reg.status),
                onClick, onDelete
            });
        });
    }

    // Licenças de Software do depósito
    if (tipoFiltro === 'todos' || tipoFiltro === 'licenca') {
        _stockLicenses().forEach(l => {
            if (statusFiltro !== 'todos' && _statusToLed(l.status) !== statusFiltro) return;
            out.push({
                icon: 'ph-certificate', label: 'Licença', codigo: l.serial,
                especificacao: `${l.software} · ${l.type}`, led: _statusToLed(l.status),
                rowClass: _rowClassPorStatus(l.status),
                onClick: `abrirEntradaLicenca('${escJS(l.id)}')`,
                onDelete: `_deleteLicencaLista('${escJS(l.id)}')`
            });
        });
    }
    return out;
}

// Lixeira da Lista: apaga a peça — se estiver montada num Template, é
// removida da montagem em TODOS os lugares; restaurar devolve pro Template.
function _deletePecaLista(tipo, pecaId) {
    const peca = _acharPeca(tipo, pecaId);
    if (!peca) return;
    const aviso = peca.usedBy
        ? `Mandar ${PART_TIPOS[tipo].label} ${peca.serial} (${peca.spec || '—'}) pra lixeira?\n\nEla está montada no Template ${peca.usedBy} — será REMOVIDA da montagem. Restaurar dentro de ${TRASH_DIAS} dias devolve ela pro mesmo Template.`
        : `Mandar ${PART_TIPOS[tipo].label} ${peca.serial} (${peca.spec || '—'}) pra lixeira?\n\nFica ${TRASH_DIAS} dias disponível pra restaurar.`;
    if (!confirm(aviso)) return;

    const meta = {};
    if (peca.usedBy) {
        const preset = (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.usedBy);
        if (preset && preset.partIds) {
            meta.presetSerial = preset.serial || preset.name;
            meta.slot = tipo;
            if (PART_TIPOS[tipo].multi) preset.partIds[tipo] = (preset.partIds[tipo] || []).filter(x => x !== pecaId);
            else if (preset.partIds[tipo] === pecaId) preset.partIds[tipo] = null;
            _derivarHwStringsDePecas(preset);
            if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(preset);
            if (typeof registrarLog === 'function') registrarLog(meta.presetSerial, 'pc', `Peça removida da montagem (foi pra lixeira)`, `${peca.serial} (${peca.spec || '—'})`);
        }
    }

    modelSettings.parts[tipo] = _partsStore()[tipo].filter(p => p.id !== pecaId);
    _enviarParaLixeira('peca:' + tipo, peca, `${PART_TIPOS[tipo].label} — ${peca.spec || ''}`, peca.serial, meta);
    if (typeof registrarLog === 'function') registrarLog(peca.serial, 'peca', `${PART_TIPOS[tipo].label} enviado(a) pra lixeira`, peca.spec || '');
    if (typeof reindexarCodigos === 'function') reindexarCodigos();
    saveSettings(); saveToStorage();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// Lixeira da Lista: apaga a licença — se estiver num Template, é desanexada
// de tudo; restaurar devolve pro mesmo Template.
function _deleteLicencaLista(licId) {
    const lic = _stockLicenses().find(l => l.id === licId);
    if (!lic) return;
    const aviso = lic.status === 'em_uso'
        ? `Mandar a licença ${lic.serial} (${lic.software}) pra lixeira?\n\nEla está em uso${lic.usedBy ? ` em ${lic.usedBy}` : ''} — será DESANEXADA de tudo. Restaurar dentro de ${TRASH_DIAS} dias devolve ela pro mesmo lugar.`
        : `Mandar a licença ${lic.serial} (${lic.software}) pra lixeira?\n\nFica ${TRASH_DIAS} dias disponível pra restaurar.`;
    if (!confirm(aviso)) return;

    const meta = {};
    const preset = (modelSettings.compPresets || []).find(p => p.licenseStockId === licId);
    if (preset) {
        meta.presetSerial = preset.serial || preset.name;
        preset.licenseStockId = null;
        preset.license = null;
        preset.lic_status = 'pirata';
        if (preset.unitId && preset.compId) {
            const un = inventoryData.find(u => u.id === preset.unitId);
            const cp = un && (un.computers || []).find(c => c.id === preset.compId);
            if (cp) cp.license = 'pirata';
            _removerLicencaDaUnidade(preset, un);
        }
        if (typeof registrarLog === 'function') registrarLog(meta.presetSerial, 'pc', 'Licença desanexada (foi pra lixeira)', lic.serial);
    }

    // Remove também das unidades os registros amarrados a este item do
    // depósito (licenças migradas/criadas com stockId) — apagou no estoque,
    // sai da unidade junto.
    inventoryData.forEach(u => {
        if (!u.licenses) return;
        const antes = u.licenses.length;
        u.licenses = u.licenses.filter(l => l.stockId !== licId);
        if (u.licenses.length !== antes) {
            meta.unidadesRemovidas = meta.unidadesRemovidas || [];
            meta.unidadesRemovidas.push(u.id);
        }
    });

    modelSettings.stockLicenses = _stockLicenses().filter(l => l.id !== licId);
    _enviarParaLixeira('licenca', lic, `Licença — ${lic.software || ''}`, lic.serial, meta);
    if (typeof registrarLog === 'function') registrarLog(lic.serial, 'licenca', 'Licença enviada pra lixeira', lic.software || '');
    if (typeof reindexarCodigos === 'function') reindexarCodigos();
    saveSettings(); saveToStorage();
    renderLicenses(); renderUnits();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// Reparo profundo: (1) remove licenças DUPLICADAS no depósito (mesmo
// software+chave), remapeando as referências pro item que sobrou; (2) remove
// das unidades registros órfãos — stockId apontando pra item inexistente OU
// sem stockId e sem nenhum Template mantendo o registro.
function repararLicencasDuplicadasEstoque() {
    let changed = false;
    const stock = _stockLicenses();
    const porChave = {};
    const remover = [];
    stock.forEach(l => {
        const chave = `${(l.software || '').trim().toLowerCase()}|${(l.key || '').trim().toLowerCase()}`;
        if (!porChave[chave]) { porChave[chave] = l; return; }
        // Duplicada: mantém a que algum Template referencia; senão a primeira
        const atual = porChave[chave];
        const atualUsada = (modelSettings.compPresets || []).some(p => p.licenseStockId === atual.id);
        const novaUsada = (modelSettings.compPresets || []).some(p => p.licenseStockId === l.id);
        const mantida = (!atualUsada && novaUsada) ? l : atual;
        const descartada = mantida === l ? atual : l;
        porChave[chave] = mantida;
        remover.push(descartada.id);
        // Remapeia referências da descartada pra mantida
        (modelSettings.compPresets || []).forEach(p => { if (p.licenseStockId === descartada.id) p.licenseStockId = mantida.id; });
        inventoryData.forEach(u => (u.licenses || []).forEach(ul => { if (ul.stockId === descartada.id) ul.stockId = mantida.id; }));
        changed = true;
    });
    if (remover.length) modelSettings.stockLicenses = stock.filter(l => !remover.includes(l.id));
    if (changed) { saveSettings(); saveToStorage(); }
    return changed;
}

// Reparo unificado dos DEMAIS dados — mesmos padrões de erro das licenças:
// duplicatas por código (peças/celulares) e referências quebradas
// (template apontando pra peça/licença apagada; peça presa a template que
// não existe mais). Idempotente, roda no carregamento.
function repararReferenciasQuebradas() {
    let changed = false;

    // 1. Duplicatas por código: peças por tipo e celulares
    const dedup = (itens, campo, onDescartar) => {
        const vistos = {};
        const remover = [];
        itens.forEach(({ reg, arr }) => {
            const cod = reg[campo];
            if (!cod) return;
            if (!vistos[cod]) { vistos[cod] = reg; return; }
            // Mantém o que está em uso/vinculado; descarta o outro
            const atual = vistos[cod];
            const atualEmUso = atual.usedBy || atual.sourceCompId || atual.status === 'em_uso' || atual.status === 'ativo';
            const novoEmUso = reg.usedBy || reg.sourceCompId || reg.status === 'em_uso' || reg.status === 'ativo';
            const mantido = (!atualEmUso && novoEmUso) ? reg : atual;
            const descartado = mantido === reg ? atual : reg;
            vistos[cod] = mantido;
            if (onDescartar) onDescartar(mantido, descartado);
            remover.push(descartado);
        });
        remover.forEach(reg => {
            itens.forEach(({ reg: r, arr }) => {
                if (r !== reg) return;
                const i = arr.indexOf(reg);
                if (i > -1) { arr.splice(i, 1); changed = true; }
            });
        });
    };
    Object.keys(PART_TIPOS).forEach(t => {
        // Remapeia partIds dos templates: id da cópia descartada → id da mantida,
        // senão a peça sumiria do template no passo 2
        const remapa = (mantido, descartado) => {
            (modelSettings.compPresets || []).forEach(p => {
                if (!p.partIds) return;
                if (PART_TIPOS[t].multi) {
                    p.partIds[t] = [...new Set((p.partIds[t] || []).map(id => id === descartado.id ? mantido.id : id))];
                } else if (p.partIds[t] === descartado.id) {
                    p.partIds[t] = mantido.id;
                }
            });
        };
        dedup(_partsStore()[t].map(reg => ({ reg, arr: _partsStore()[t] })), 'serial', remapa);
    });
    const coletaGlobal = (key) => {
        const out = [];
        inventoryData.forEach(u => (u[key] || []).forEach(reg => out.push({ reg, arr: u[key] })));
        (_stockStore()[key] || []).forEach(reg => out.push({ reg, arr: _stockStore()[key] }));
        return out;
    };
    dedup(coletaGlobal('mobiles'), 'serial');

    // 2. Template apontando pra peça apagada — partIds pendurado
    (modelSettings.compPresets || []).forEach(p => {
        if (!p.partIds) return;
        let mexeu = false;
        Object.entries(PART_TIPOS).forEach(([t, cfg]) => {
            if (cfg.multi) {
                const antes = (p.partIds[t] || []).length;
                p.partIds[t] = (p.partIds[t] || []).filter(id => _acharPeca(t, id));
                if (p.partIds[t].length !== antes) mexeu = true;
            } else if (p.partIds[t] && !_acharPeca(t, p.partIds[t])) {
                p.partIds[t] = null;
                mexeu = true;
            }
        });
        // Template apontando pra licença apagada
        if (p.licenseStockId && !_stockLicenses().some(l => l.id === p.licenseStockId)) {
            p.licenseStockId = null; p.license = null; p.lic_status = 'pirata';
            mexeu = true;
        }
        if (mexeu) {
            _derivarHwStringsDePecas(p);
            if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(p);
            changed = true;
        }
    });

    // 3. Peça presa a Template que não existe mais → volta Disponível
    const seriaisTemplates = new Set((modelSettings.compPresets || []).map(p => p.serial || p.name));
    Object.keys(PART_TIPOS).forEach(t => {
        _partsStore()[t].forEach(peca => {
            if (peca.usedBy && !seriaisTemplates.has(peca.usedBy)) {
                peca.usedBy = null;
                if (peca.status === 'em_uso') peca.status = 'disponivel';
                changed = true;
            }
        });
    });

    if (changed) { saveSettings(); saveToStorage(); }
    return changed;
}

/* Limpa os Templates órfãos que o bug de recuperação criava a cada anexação
   (ver comentário em recuperarTemplatesDosGuiches). A assinatura é bem
   específica pra não pegar Template legítimo:
     - recuperado: true      → veio da rotina de recuperação, não de cadastro
     - sem unitId/compId     → não está em guichê nenhum (recuperação SEMPRE
                               cria vinculado; se está solto, é porque o
                               reparo de duplicatas soltou ele)
     - sem peça montada      → nunca foi montado por ninguém
     - sem licença atrelada  → não tem nada de valor pendurado
   Um Template recuperado de verdade continua no guichê dele, então não entra
   aqui. Um Template montado à mão não tem recuperado:true. */
function limparTemplatesOrfaosDaRecuperacao() {
    const presets = modelSettings.compPresets || [];
    if (!presets.length) return false;
    const temPeca = (p) => Object.keys(PART_TIPOS).some(t => {
        const v = p.partIds && p.partIds[t];
        return PART_TIPOS[t].multi ? (v && v.length) : !!v;
    });
    const orfaos = presets.filter(p =>
        p && p.recuperado === true && !p.unitId && !p.compId &&
        !p.licenseStockId && !temPeca(p)
    );
    if (!orfaos.length) return false;
    orfaos.forEach(p => {
        if (typeof registrarLog === 'function') {
            registrarLog(p.serial || p.name, 'pc', 'Template órfão removido (limpeza)',
                         'Sobra do bug de recuperação — sem guichê, sem peça e sem licença');
        }
    });
    modelSettings.compPresets = presets.filter(p => !orfaos.includes(p));
    saveSettings();
    return true;
}

/* Licença "fantasma": o guichê está VAZIO (sem hardware nenhum) mas continua
   aparecendo com 1 licença nas Licenças da unidade. Acontecia quando o
   Template que trouxe a licença foi desvinculado/removido numa das corridas
   do bug acima e o registro da unidade ficou pra trás.
   Critério bem apertado, pra não apagar licença legítima:
     - a licença aponta pra um guichê (campo computer) que existe NESTA unidade
     - esse guichê está sem hardware nenhum (guichê vazio)
     - nenhum Template reivindica ela (nem por licenseId nem por licenseStockId)
     - nenhum guichê da unidade reivindica ela por licStockId
   Licença digitada à mão na aba Licenças não tem computer apontando pra guichê
   vazio (ou tem computer em branco), então não entra aqui. */
function limparLicencasFantasmaDeGuicheVazio() {
    let changed = false;
    const presets = modelSettings.compPresets || [];
    inventoryData.forEach(u => {
        if (!u.licenses || !u.licenses.length) return;
        const antes = u.licenses.length;
        u.licenses = u.licenses.filter(l => {
            if (!l.computer) return true;                                  // sem guichê apontado: não é este caso
            const comp = (u.computers || []).find(c => c.name === l.computer);
            if (!comp) return true;                                        // guichê nem existe mais: outro reparo cuida
            if (_compHasHw(comp)) return true;                             // guichê tem hardware: licença é legítima
            const reivindicadaPorTemplate = presets.some(p =>
                (p.licenseId && p.licenseId === l.id) ||
                (l.stockId && p.licenseStockId === l.stockId));
            if (reivindicadaPorTemplate) return true;
            const reivindicadaPorGuiche = (u.computers || []).some(c => c.licStockId && c.licStockId === l.stockId);
            if (reivindicadaPorGuiche) return true;
            if (typeof registrarLog === 'function') {
                registrarLog('', 'licenca', 'Licença fantasma removida da unidade',
                             `${l.software || 'Licença'} apontava pro guichê vazio ${l.computer} (${u.name})`, u.id);
            }
            return false;
        });
        if (u.licenses.length !== antes) changed = true;
    });
    if (changed) saveToStorage();
    return changed;
}

// Repara guichês com MAIS de um Modelo vinculado (bug antigo que exigia
// desvincular 2x): mantém o 1º, solta os demais e tira as licenças deles.
function repararTemplatesDuplicadosGuiche() {
    let changed = false;
    const vistos = {};
    (modelSettings.compPresets || []).forEach(p => {
        if (!p.compId) return;
        const chave = p.compId; // id de guichê é único — chave por compId sozinho
        if (!vistos[chave]) { vistos[chave] = p; return; }
        if (vistos[chave] === p) return; // mesmo objeto — não solta o que foi mantido
        const unit = inventoryData.find(u => u.id === p.unitId);
        if (unit) _removerLicencaDaUnidade(p, unit);
        p.unitId = ''; p.compId = ''; p.unitName = ''; p.compName = '';
        changed = true;
    });
    if (changed) { saveSettings(); saveToStorage(); }
    return changed;
}

function repararLicencasUnidades() {
    let changed = false;
    const idsValidos = new Set(_stockLicenses().map(l => l.id));
    const mantidasPorTemplate = new Set((modelSettings.compPresets || []).map(p => p.licenseId).filter(Boolean));
    inventoryData.forEach(u => {
        if (!u.licenses) return;
        const antes = u.licenses.length;
        u.licenses = u.licenses.filter(l => {
            if (l.stockId) return idsValidos.has(l.stockId);
            // Sem stockId: só sobrevive se algum Template ainda mantém este registro
            return mantidasPorTemplate.has(l.id);
        });
        // Carimba o stockId nas mantidas por Template (evita re-migração futura)
        u.licenses.forEach(l => {
            if (l.stockId) return;
            const preset = (modelSettings.compPresets || []).find(p => p.licenseId === l.id);
            if (preset && preset.licenseStockId) { l.stockId = preset.licenseStockId; changed = true; }
        });
        if (u.licenses.length !== antes) changed = true;
    });
    if (changed) saveToStorage();
    return changed;
}

function _renderListaBody() {
    const body = document.getElementById('estoque-lista-body');
    if (!body) return;
    let linhas = _coletarLinhasLista();

    // Contadores de controle do estoque (antes da busca, pra refletir o todo do filtro de Tipo)
    const counts = { azul: 0, verde: 0, amarelo: 0, vermelho: 0 };
    linhas.forEach(l => { if (counts[l.led] !== undefined) counts[l.led]++; });
    const countersEl = document.getElementById('estoque-lista-counters');
    if (countersEl) {
        countersEl.innerHTML = `
        <span class="lista-counter lc-disp"><span class="equip-status-dot equip-status-dot-inline dot-disp"></span> ${escHTML(counts.azul)} disponíveis</span>
        <span class="lista-counter lc-uso"><span class="equip-status-dot equip-status-dot-inline dot-uso"></span> ${escHTML(counts.verde)} em uso</span>
        <span class="lista-counter lc-danif"><span class="equip-status-dot equip-status-dot-inline dot-inativo"></span> ${escHTML(counts.vermelho)} danificados</span>
        <span class="lista-counter lc-manut"><span class="equip-status-dot equip-status-dot-inline dot-manut"></span> ${escHTML(counts.amarelo)} manutenção</span>`;
    }

    const q = _listaBusca.trim().toLowerCase();
    if (q) {
        linhas = linhas.filter(l =>
            (l.codigo || '').toLowerCase().includes(q) ||
            (l.especificacao || '').toLowerCase().includes(q) ||
            (l.label || '').toLowerCase().includes(q)
        );
    }

    if (!linhas.length) {
        body.innerHTML = '<div class="estoque-empty">Nenhum item encontrado com esse filtro.</div>';
        return;
    }
    body.innerHTML = `
    <table class="estoque-lista-table">
        <thead><tr><th></th><th>Tipo</th><th>Código</th><th>Especificação</th><th>Status</th><th></th></tr></thead>
        <tbody>${escHTML(linhas.map(_renderListaRow).join(''))}</tbody>
    </table>`;
}

function _renderListaRow({ icon, label, codigo, especificacao, led, onClick, onDelete, statusLabel, rowClass }) {
    const dotClass = _ledToDotClass(led);
    const rotulo = statusLabel || (led === 'azul' ? 'Disponível' : led === 'verde' ? 'Em uso' : led === 'amarelo' ? 'Manutenção' : 'Danificado');
    return `
    <tr class="${escHTML(rowClass || '')}" ${onClick ? `onclick="${escHTML(onClick)}" title="Clique para ver / editar"` : ''}>
        <td class="estoque-lista-dot-cell"><span class="equip-status-dot equip-status-dot-inline ${dotClass}"></span></td>
        <td><i class="ph ${escHTML(icon)}"></i> ${escHTML(label)}</td>
        <td class="estoque-lista-codigo">${escHTML(codigo || '—')}</td>
        <td>${escHTML(especificacao || '—')}</td>
        <td>${escHTML(rotulo)}</td>
        <td class="estoque-lista-del-cell">${onDelete ? `<button class="btn-icon btn-delete" onclick="event.stopPropagation(); ${escHTML(onDelete)}" title="Apagar do estoque"><i class="ph ph-trash"></i></button>` : ''}</td>
    </tr>`;
}

// Popup de edição de Impressora/Etiquetadora/Térmica/Webcam/TV — Modelo/
// Conexão/IP ficam somente-leitura (podem ter mais de 1 computador "dono"
// quando compartilhados); só Status e Observações são editáveis aqui.
// regId nulo = criação de item avulso — entra direto no depósito do estoque,
// sem unidade. Item existente abre em modo VISUALIZAÇÃO: só edita depois do lápis.
function openEquipPresetModal(type, unitId, regId, editavel = false, soLeitura = false) {
    const arrKey = PERIF_ARRAY_KEY[type];
    const isNew = !regId;
    const found = !isNew ? _acharRegistroGlobal(arrKey, regId) : null;
    if (!isNew && !found) return;
    const reg = found ? found.reg : null;
    const isView = !isNew && !editavel;
    // soLeitura (Gráfico): sem lápis — edição só pela Lista
    document.getElementById('eq-preset-edit-btn').classList.toggle('hidden', !isView || soLeitura);
    const roCampos = (on) => {
        ['eq-preset-model', 'eq-preset-notes', 'eq-preset-motivo'].forEach(i => { const e = document.getElementById(i); if (!e) return; e.readOnly = on; e.style.background = on ? 'var(--surface-2)' : ''; });
        document.getElementById('eq-preset-status').disabled = on;
        document.querySelector('#equip-preset-modal .btn-primary').classList.toggle('hidden', on);
        const locSec = document.getElementById('eq-loc-section');
        if (locSec) locSec.style.pointerEvents = on ? 'none' : '';
    };
    roCampos(isView);

    // Ícone do cabeçalho (caixinha) muda por tipo de periférico; o texto é só o nome.
    const eqPresetTitleIcon = document.getElementById('equip-preset-title-icon');
    if (eqPresetTitleIcon) eqPresetTitleIcon.className = `ph ${TIPO_ICON[type]}`;
    document.getElementById('equip-preset-title').textContent = isNew ? 'Novo(a) ' + TIPO_LABEL[type] : TIPO_LABEL[type];
    document.getElementById('eq-preset-type').value = type;
    document.getElementById('eq-preset-id').value = isNew ? '' : regId;
    document.getElementById('eq-preset-serial').value = isNew ? _nextSerialFor(EQUIP_SERIAL_PREFIX[type], _flattenUnitArray(arrKey)) : (reg.serial || '');
    document.getElementById('eq-preset-status').value = isNew ? 'disponivel' : (reg.status || 'disponivel');
    // Motivo (dano/manutenção) + trava do Danificado + botão Consertado
    document.getElementById('eq-preset-motivo').value = isNew ? '' : (reg.motivoDano || '');
    _toggleMotivoEquip();
    const eqSt = document.getElementById('eq-preset-status');
    eqSt.title = '';
    if (!isNew && reg.status === 'danificado' && !isView) {
        eqSt.disabled = true;
        eqSt.title = 'Danificado: use Consertado pra voltar ao guichê/Disponível';
    }
    // Consertado aparece em Manutenção E Danificado (volta ao guichê onde estava)
    document.getElementById('eq-preset-consertado-btn')?.classList.toggle('hidden', !(!isNew && ['manutencao', 'danificado'].includes(reg.status) && !soLeitura));

    // No estoque só se edita Modelo e Status; conexão e unidade são definidas
    // ao vincular a um Guichê — aqui aparecem só como informação.
    document.getElementById('eq-preset-model').value = isNew ? '' : (reg.model || '');
    // Sugestões com os modelos pré-definidos do tipo (Configurações)
    const sugestoes = document.getElementById('eq-preset-model-suggestions');
    if (sugestoes) sugestoes.innerHTML = (modelSettings[type] || []).map(m => `<option value="${escHTML(m)}">`).join('');

    const connInfo = document.getElementById('eq-preset-conn-info');
    if (!isNew && reg.sourceCompId && reg.connType) {
        connInfo.style.display = '';
        connInfo.textContent = `Conexão (definida no Guichê): ${reg.connType}${reg.ip ? ' · IP ' + reg.ip : ''}`;
    } else {
        connInfo.style.display = 'none';
    }

    document.getElementById('eq-preset-notes').value = isNew ? '' : (reg.notes || '');

    const locGroup = document.getElementById('eq-preset-location-group');
    locGroup.classList.toggle('hidden', isNew);
    if (!isNew) {
        document.getElementById('eq-preset-location').value = found.unit
            ? found.unit.name + (reg.sourceCompName ? ' · ' + reg.sourceCompName : '')
            : 'Estoque (sem unidade)';
    }

    // Localização (mudar de guichê/unidade) — só quando já está vinculado
    const locSection = document.getElementById('eq-loc-section');
    const vinculado = !isNew && reg.sourceCompId && found.unit;
    locSection.classList.toggle('hidden', !vinculado);
    if (vinculado) {
        document.getElementById('eq-loc-atual').innerHTML = `Localização atual: <strong style="color:var(--blue);">${escHTML(reg.sourceCompName || '')} · ${escHTML(found.unit.name)}</strong>`;
        const unitSel = document.getElementById('eq-loc-unit');
        unitSel.innerHTML = inventoryData.map(u => `<option value="${escHTML(u.id)}">${escHTML(u.name)}</option>`).join('');
        unitSel.value = found.unit.id;
        _eqLocAtualizarGuiches();
    }

    document.getElementById('equip-preset-modal').classList.remove('hidden');
}

function _editarEquipModal() {
    const type = document.getElementById('eq-preset-type').value;
    const regId = document.getElementById('eq-preset-id').value;
    openEquipPresetModal(type, '', regId, true);
}

// Manutenção tem reversão: Consertado → Em Uso (se está num guichê) ou
// Disponível (depósito). Danificado não reverte.
function _consertarEquip() {
    const type = document.getElementById('eq-preset-type').value;
    const regId = document.getElementById('eq-preset-id').value;
    const arrKey = PERIF_ARRAY_KEY[type];
    const found = _acharRegistroGlobal(arrKey, regId);
    if (!found || !['manutencao', 'danificado'].includes(found.reg.status)) return;
    const reg = found.reg;
    reg.motivoDano = '';
    // Volta ao guichê onde estava (se ainda livre) → Em Uso; senão Disponível
    const religou = _religarPerifericoAoGuiche(reg, type, found);
    if (!religou) reg.status = 'disponivel';
    if (typeof registrarLog === 'function') registrarLog(reg.serial, type, `${TIPO_LABEL[type]} consertado(a)`, religou ? 'Voltou pro guichê onde estava' : 'Voltou pra Disponível');
    saveToStorage(); saveSettings();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    renderComputers(); renderUnits();
    openEquipPresetModal(type, '', regId);
}

// Religa um periférico (impressora/etiquetadora/etc) ao guichê onde estava
// (reg._lastGuiche), se o guichê ainda não tem esse tipo. Move do depósito
// pra unidade, restaura conexão/IP e grava o modelo no comp. Retorna true se religou.
function _religarPerifericoAoGuiche(reg, type, found) {
    const g = reg._lastGuiche;
    if (!g) return false;
    const arrKey = PERIF_ARRAY_KEY[type];
    const unit = inventoryData.find(u => u.id === g.unitId);
    const owner = unit && (unit.computers || []).find(c => c.id === g.ownerCompId);
    if (!unit || !owner) { delete reg._lastGuiche; return false; }
    // Guichê dono já ocupado por outro deste tipo? Não força — fica Disponível.
    if ((unit[arrKey] || []).some(r => r.sourceCompId === g.ownerCompId && r.id !== reg.id)) return false;
    // Tira do lugar atual e põe na unidade destino
    const loc = _acharRegistroGlobal(arrKey, reg.id);
    if (loc) { loc.arr.splice(loc.idx, 1); if (!unit[arrKey]) unit[arrKey] = []; unit[arrKey].push(reg); }
    const fModel = PERIF_FIELD[type], fType = fModel + '_type', fIp = 'ip_' + type, fHost = 'host_' + type;
    // Restaura EXATAMENTE os campos de cada guichê do snapshot (dono + rede +
    // compartilhados) — cada um volta com sua conexão original (network/shared).
    const sharedIds = [];
    (g.comps || []).forEach(s => {
        const c = (unit.computers || []).find(x => x.id === s.compId);
        if (!c) return;
        c[fModel] = s.model; c[fType] = s.connType; c[fIp] = s.ip || ''; c[fHost] = s.host || '';
        if (s.compId !== g.ownerCompId) sharedIds.push(s.compId);
    });
    reg.sourceCompId = owner.id; reg.sourceCompName = owner.name; reg.unitName = unit.name;
    reg.connType = owner[fType] || 'usb'; reg.ip = owner[fIp] || '';
    reg.sharedBy = sharedIds;
    reg.status = 'em_uso'; delete reg.manual;
    delete reg._lastGuiche;
    return true;
}

function _toggleMotivoEquip() {
    const v = document.getElementById('eq-preset-status')?.value;
    document.getElementById('eq-preset-motivo-group')?.classList.toggle('hidden', v !== 'danificado' && v !== 'manutencao');
}

// Guichês da unidade escolhida na Localização do periférico — os que já têm
// um equipamento deste tipo aparecem marcados (escolher = troca confirmada).
function _eqLocAtualizarGuiches() {
    const type = document.getElementById('eq-preset-type').value;
    const regId = document.getElementById('eq-preset-id').value;
    const arrKey = PERIF_ARRAY_KEY[type];
    const unitId = document.getElementById('eq-loc-unit').value;
    const unit = inventoryData.find(u => u.id === unitId);
    const sel = document.getElementById('eq-loc-comp');
    const atual = _acharRegistroGlobal(arrKey, regId);
    const origCompId = atual?.reg?.sourceCompId || '';
    sel.innerHTML = (unit?.computers || []).map(c => {
        const ocupante = (unit[arrKey] || []).find(r => r.sourceCompId === c.id && r.id !== regId);
        return `<option value="${escHTML(c.id)}">${escHTML(c.name)}${escHTML(ocupante ? ` — ocupado (${ocupante.serial})` : '')}</option>`;
    }).join('');
    if ([...sel.options].some(o => o.value === origCompId)) sel.value = origCompId;
}

function _saveEquipModal() {
    const type = document.getElementById('eq-preset-type').value;
    const regId = document.getElementById('eq-preset-id').value;
    const arrKey = PERIF_ARRAY_KEY[type];
    const isNew = !regId;

    if (isNew) {
        const modelo = document.getElementById('eq-preset-model').value.trim();
        if (!modelo) return alert('Informe o Modelo.');
        const serialNovo = _nextSerialFor(EQUIP_SERIAL_PREFIX[type], _flattenUnitArray(arrKey));
        if (typeof registrarLog === 'function') registrarLog(serialNovo, type, `Entrada de ${TIPO_LABEL[type]}`, modelo);
        _stockStore()[arrKey].push({
            id: 'eq_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
            serial: serialNovo,
            model: modelo,
            connType: '', // conexão é definida dentro da unidade, ao vincular a um Guichê
            ip: '',
            status: document.getElementById('eq-preset-status').value,
            notes: document.getElementById('eq-preset-notes').value,
            manual: true,
            sourceCompId: null,
            sourceCompName: '',
            unitName: '',
            sharedBy: [],
            dataEntrada: new Date().toISOString()
        });
        saveSettings();
        document.getElementById('equip-preset-modal').classList.add('hidden');
        if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
        return;
    }

    const found = _acharRegistroGlobal(arrKey, regId);
    if (!found) return;
    const reg = found.reg;
    const statusAntigoEq = reg.status || 'disponivel';
    // Regras de status: Danificado/Manutenção exigem motivo; Em Uso só
    // vinculado a um Guichê; Disponível estando vinculado = desvincular.
    const novoStatusEq = document.getElementById('eq-preset-status').value;
    if (novoStatusEq === 'danificado' || novoStatusEq === 'manutencao') {
        const motivoEq = document.getElementById('eq-preset-motivo').value.trim();
        if (!motivoEq) return alert((novoStatusEq === 'danificado' ? 'Danificado' : 'Manutenção') + ': descreva o motivo pra concluir.');
        reg.motivoDano = motivoEq;
    } else {
        reg.motivoDano = '';
    }
    if (novoStatusEq === 'em_uso' && !reg.sourceCompId) return alert('Pra ficar Em Uso, vincule este equipamento a um Guichê (na unidade).');
    // Disponível/Manutenção/Danificado estando num guichê = SOLTA do guichê.
    // - Disponível → volta pro depósito global (livre pra qualquer unidade).
    // - Manutenção/Danificado → FICA na unidade (não some de Estoque>Unidades),
    //   só solta do guichê; guarda o guichê pra voltar no Consertado.
    const desvinculaEq = ['disponivel', 'manutencao', 'danificado'].includes(novoStatusEq);
    if (desvinculaEq && reg.sourceCompId && found.unit) {
        const fModelD = PERIF_FIELD[type], fTypeD = fModelD + '_type', fIpD = 'ip_' + type, fHostD = 'host_' + type;
        // Acha TODOS os guichês que usam ESTA impressora (não confia em
        // reg.sharedBy, que pode estar desatualizado): o dono + os em rede
        // (mesmo modelo/IP) + os compartilhados (host = dono). Guarda snapshot
        // exato dos campos de cada um pra Consertar religar em TODOS.
        const ownerComp = (found.unit.computers || []).find(c => c.id === reg.sourceCompId);
        const ownerName = ownerComp ? ownerComp.name : '';
        const afetados = (found.unit.computers || []).filter(c => {
            if (c.id === reg.sourceCompId) return true;
            if (!c[fModelD] || c[fModelD] !== reg.model) return false;
            const ct = c[fTypeD] || 'usb';
            if ((ct === 'network' || ct === 'chromecast') && reg.ip && (c[fIpD] || '').trim() === (reg.ip || '').trim()) return true;
            if (ct === 'shared' && c[fHostD] === ownerName) return true;
            return false;
        });
        const snapshot = afetados.map(c => ({ compId: c.id, model: c[fModelD] || '', connType: c[fTypeD] || 'usb', ip: c[fIpD] || '', host: c[fHostD] || '' }));
        const guicheAntigo = { unitId: found.unit.id, ownerCompId: reg.sourceCompId, comps: snapshot };
        afetados.forEach(c => { c[fModelD] = ''; c[fTypeD] = 'usb'; c[fIpD] = ''; c[fHostD] = ''; });
        if (typeof registrarLog === 'function') registrarLog(reg.serial, type, `${TIPO_LABEL[type]} desvinculado(a) do guichê (${_LABEL_STATUS(novoStatusEq)})`, `Saiu de ${afetados.length} guichê(s) em ${found.unit.name}`, found.unit.id);
        reg.sourceCompId = null; reg.sourceCompName = ''; reg.connType = ''; reg.ip = ''; reg.sharedBy = [];
        if (novoStatusEq === 'disponivel') {
            // vai pro depósito global (fica livre)
            reg.manual = true; reg.unitName = '';
            found.arr.splice(found.idx, 1);
            _stockStore()[arrKey].push(reg);
        } else {
            // Manutenção/Danificado: PERMANECE na unidade, mas como item AVULSO
            // (manual:true) — senão a consolidação no reload apaga o reg (por
            // não ter mais sourceCompId) e o Consertar perdia pra onde voltar.
            reg.manual = true;
            reg._lastGuiche = guicheAntigo;
        }
    }
    reg.status = novoStatusEq;
    reg.notes = document.getElementById('eq-preset-notes').value;
    reg.model = document.getElementById('eq-preset-model').value.trim() || reg.model;
    // Responsividade Estoque → Dashboard: se está vinculado a guichê(s), o
    // modelo novo é gravado também nos campos do(s) computador(es) da unidade
    // (dono e quem compartilha), e as telas da unidade são re-renderizadas.
    if (found.unit && reg.sourceCompId) {
        const fModel = PERIF_FIELD[type];
        const atualiza = (compId) => {
            const comp = (found.unit.computers || []).find(c => c.id === compId);
            if (comp && comp[fModel]) comp[fModel] = reg.model;
        };
        atualiza(reg.sourceCompId);
        (reg.sharedBy || []).forEach(atualiza);
    }

    // Localização: mudar de guichê/unidade — mesma regra do Template de PC,
    // com troca confirmada quando o guichê de destino já tem este tipo.
    if (found.unit && reg.sourceCompId && !document.getElementById('eq-loc-section').classList.contains('hidden')) {
        const novoUnitId = document.getElementById('eq-loc-unit').value;
        const novoCompId = document.getElementById('eq-loc-comp').value;
        if (novoCompId && (novoUnitId !== found.unit.id || novoCompId !== reg.sourceCompId)) {
            const fModel = PERIF_FIELD[type], fType = fModel + '_type', fIp = 'ip_' + type, fHost = 'host_' + type;
            const novaUnit = inventoryData.find(u => u.id === novoUnitId);
            const novoComp = novaUnit && (novaUnit.computers || []).find(c => c.id === novoCompId);
            if (novoComp) {
                const ocupante = (novaUnit[arrKey] || []).find(r => r.sourceCompId === novoCompId && r.id !== regId);
                if (ocupante) {
                    if (!confirm(`Já existe ${TIPO_LABEL[type]} nesse guichê (${ocupante.serial} em ${novoComp.name} · ${novaUnit.name}).\n\nContinuar? O que estava lá fica DISPONÍVEL no estoque e este assume o lugar.`)) {
                        return;
                    }
                    ocupante.manual = true; ocupante.sourceCompId = null; ocupante.sourceCompName = '';
                    ocupante.status = 'disponivel'; ocupante.connType = ''; ocupante.ip = ''; ocupante.unitName = '';
                    const locOc = _acharRegistroGlobal(arrKey, ocupante.id);
                    if (locOc && locOc.unit) { locOc.arr.splice(locOc.idx, 1); _stockStore()[arrKey].push(ocupante); }
                    if (typeof registrarLog === 'function') registrarLog(ocupante.serial, type, `${TIPO_LABEL[type]} desvinculado(a) (troca)`, `Saiu de ${novoComp.name} (${novaUnit.name}) — substituído por ${reg.serial}`, novaUnit.id);
                }
                // Limpa o guichê antigo e grava no novo
                const antigoComp = (found.unit.computers || []).find(c => c.id === reg.sourceCompId);
                const origem = `${reg.sourceCompName || ''} (${found.unit.name})`;
                if (antigoComp) { antigoComp[fModel] = ''; antigoComp[fType] = 'usb'; antigoComp[fIp] = ''; antigoComp[fHost] = ''; }
                novoComp[fModel] = reg.model;
                novoComp[fType] = reg.connType || 'usb';
                novoComp[fIp] = reg.ip || '';
                // Move o registro pra unidade nova e re-aponta o dono
                const locReg = _acharRegistroGlobal(arrKey, regId);
                if (locReg) {
                    locReg.arr.splice(locReg.idx, 1);
                    if (!novaUnit[arrKey]) novaUnit[arrKey] = [];
                    novaUnit[arrKey].push(reg);
                }
                reg.sourceCompId = novoComp.id;
                reg.sourceCompName = novoComp.name;
                reg.unitName = novaUnit.name;
                reg.sharedBy = [];
                if (typeof registrarLog === 'function') registrarLog(reg.serial, type, 'Movido de guichê', `${origem} → ${novoComp.name} (${novaUnit.name})`, novaUnit.id);
                alert(`${reg.serial} movido:\n\nSaindo de: ${origem}\nIndo para: ${novoComp.name} (${novaUnit.name})`);
            }
        }
    }
    if (typeof registrarLog === 'function') {
        if (statusAntigoEq !== novoStatusEq) {
            const motivoTxt = (novoStatusEq === 'danificado' || novoStatusEq === 'manutencao')
                ? `Motivo: ${reg.motivoDano}`
                : (novoStatusEq === 'disponivel' ? 'Desvinculado — voltou pro estoque' : (novoStatusEq === 'em_uso' ? 'Vinculado a um guichê' : ''));
            registrarLog(reg.serial, type, `Status alterado: ${_LABEL_STATUS(statusAntigoEq)} → ${_LABEL_STATUS(novoStatusEq)}`, `${reg.model}${motivoTxt ? ' · ' + motivoTxt : ''}`);
        } else {
            registrarLog(reg.serial, type, `${TIPO_LABEL[type]} editado(a) no Estoque`, reg.model);
        }
    }
    // Salva os dois lados: o desvincular (status Disponível) mexe na unidade
    // E no depósito do estoque ao mesmo tempo
    saveToStorage(); saveSettings();
    renderComputers();
    renderUnits();
    document.getElementById('equip-preset-modal').classList.add('hidden');
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// Apaga o registro do Estoque (unidade ou depósito) e limpa os campos
// per_X/ip_X/host_X do(s) computador(es) que apontavam pra ele, pra não
// recriar sozinho na próxima consolidação.
function _deleteEquipRegistro(type, unitId, regId) {
    const arrKey = PERIF_ARRAY_KEY[type];
    const found = _acharRegistroGlobal(arrKey, regId);
    if (!found) return;
    const reg = found.reg;
    if (!confirm(`Excluir este(a) ${TIPO_LABEL[type]}?\n\nIsso também remove o vínculo com o(s) computador(es) que o(a) usava.`)) return;
    if (found.unit) {
        const fModel = PERIF_FIELD[type], fType = fModel + '_type', fIp = 'ip_' + type, fHost = 'host_' + type;
        const limpa = (compId) => {
            const comp = (found.unit.computers || []).find(c => c.id === compId);
            if (comp) { comp[fModel] = ''; comp[fType] = 'usb'; comp[fIp] = ''; comp[fHost] = ''; }
        };
        limpa(reg.sourceCompId);
        (reg.sharedBy || []).forEach(limpa);
    }
    // Guarda onde estava vinculado — restaurar devolve pro mesmo guichê
    const meta = (found.unit && reg.sourceCompId)
        ? { unitId: found.unit.id, compId: reg.sourceCompId, connType: reg.connType || '', ip: reg.ip || '' }
        : null;
    found.arr.splice(found.idx, 1);
    _enviarParaLixeira('periph:' + type, reg, `${TIPO_LABEL[type]} — ${reg.model || ''}`, reg.serial, meta);
    if (typeof registrarLog === 'function') registrarLog(reg.serial, type, `${TIPO_LABEL[type]} enviado(a) pra lixeira`, reg.model || '');
    if (typeof reindexarCodigos === 'function') reindexarCodigos();
    saveToStorage();
    saveSettings();
    renderComputers();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

// Wrappers pra abrir/apagar Celular a partir do Estoque — os registros são
// achados globalmente (unidade OU depósito), sem depender da unidade atual.
function _openMobileFromEstoque(unitId, id, soLeitura = false) { openMobileModal(id, 'estoque', false, soLeitura); }
function _deleteMobileFromEstoque(unitId, id) { deleteMobile(id); }

// ── "Adicionar Equipamento" — chooser que roteia pro formulário que já
// existe de cada tipo (nenhum formulário novo é criado aqui). ──────────────
function abrirEscolhaNovoEquipamento() {
    // No Gráfico só se adiciona PC MONTADO (Template) — o resto entra pela
    // Lista (Entrada de Novo Item) e aparece no Gráfico automaticamente.
    if (_estoqueCatalogView === 'grafico') {
        openInlineForm('compPreset', null);
        return;
    }
    document.getElementById('add-equip-chooser-step1')?.classList.remove('hidden');
    document.getElementById('add-equip-parts-step')?.classList.add('hidden');
    document.getElementById('add-equip-chooser-modal')?.classList.remove('hidden');
}

// Reabre o chooser da Lista num passo específico (usado pelo ESC "voltar")
function _reabrirChooser(step) {
    document.getElementById('add-equip-chooser-step1')?.classList.toggle('hidden', step === 'parts');
    document.getElementById('add-equip-parts-step')?.classList.toggle('hidden', step !== 'parts');
    document.getElementById('add-equip-chooser-modal')?.classList.remove('hidden');
}

function _novoEquipamentoEscolher(tipo) {
    if (tipo === 'pc') {
        // Na Lista, "PC / Notebook" = entrada de PEÇAS individuais no
        // almoxarifado; no Gráfico = montar um Template (PC completo).
        if (_estoqueCatalogView === 'lista') {
            document.getElementById('add-equip-chooser-step1')?.classList.add('hidden');
            document.getElementById('add-equip-parts-step')?.classList.remove('hidden');
            return;
        }
        document.getElementById('add-equip-chooser-modal')?.classList.add('hidden');
        openInlineForm('compPreset', null);
        return;
    }
    // Impressora/Etiquetadora/Térmica/Webcam/TV: cadastra direto e avulso no
    // estoque (a própria tela já tem seletor de Unidade) — não precisa mais
    // passar por "escolher computador".
    if (PERIF_TYPES.includes(tipo)) {
        document.getElementById('add-equip-chooser-modal')?.classList.add('hidden');
        openEquipPresetModal(tipo, null, null);
        return;
    }
    // Celular: entra direto no depósito do estoque (sem unidade) — a unidade
    // só é definida quando for atribuído lá no dashboard.
    document.getElementById('add-equip-chooser-modal')?.classList.add('hidden');
    if (tipo === 'mobile') openMobileModal(null, 'estoque');
}

function _novoEquipamentoVoltar() {
    document.getElementById('add-equip-parts-step')?.classList.add('hidden');
    document.getElementById('add-equip-chooser-step1')?.classList.remove('hidden');
}

// ── Entrada de peça nova no almoxarifado (Lista) ─────────────────────────
// "Modelo da Máquina" é especial: escolhe DESKTOP/ALL IN ONE/NOTEBOOK e
// digita a marca — fica salvo como "MODELO - MARCA" (a contagem por tipo do
// dashboard sai daqui).
// Bolinha de cor ao lado do Status, no popup de Entrada de Peça — Disponível
// azul, Em Uso verde, Manutenção amarela, Danificada vermelha, Descartada
// preta (dot-descartado é só dessa tela; os outros 4 já existiam em
// .equip-status-dot pro resto do app).
const PART_STATUS_DOT = { disponivel: 'dot-disp', em_uso: 'dot-uso', manutencao: 'dot-manut', danificado: 'dot-inativo', descartado: 'dot-descartado' };
function _syncPartEntryStatusDot() {
    const val = document.getElementById('part-entry-status')?.value || 'disponivel';
    const dot = document.getElementById('part-entry-status-dot');
    if (dot) dot.className = 'equip-status-dot equip-status-dot-inline ' + (PART_STATUS_DOT[val] || 'dot-disp');
}

// Popup de peça: peça existente abre em modo VISUALIZAÇÃO (código, spec,
// status e em qual Template está) com o lápis liberando a edição; entrada
// nova abre direto editável.
function abrirEntradaPeca(tipo, pecaId = null, editavel = null) {
    const cfg = PART_TIPOS[tipo];
    const isModel = tipo === 'model';
    const peca = pecaId ? _acharPeca(tipo, pecaId) : null;
    const isView = peca && editavel !== true;
    document.getElementById('add-equip-chooser-modal')?.classList.add('hidden');
    // Ícone do cabeçalho (caixinha) muda por tipo de peça; o texto é só o nome.
    const partTitleIcon = document.getElementById('part-entry-title-icon');
    if (partTitleIcon) partTitleIcon.className = `ph ${cfg.icon}`;
    document.getElementById('part-entry-title').textContent = peca ? (isView ? '' : 'Editar ') + cfg.label : 'Entrada de ' + cfg.label;
    document.getElementById('part-entry-tipo').value = tipo;
    document.getElementById('part-entry-id').value = peca ? peca.id : '';
    document.getElementById('part-entry-serial').value = peca ? peca.serial : _nextPartSerial(tipo);
    document.getElementById('part-entry-model-group').classList.toggle('hidden', !isModel);
    document.getElementById('part-entry-spec-group').classList.toggle('hidden', isModel);
    if (isModel) {
        // Spec guardada como "MODELO - MARCA"
        const m = (peca?.spec || '').match(/^(DESKTOP|ALL IN ONE|NOTEBOOK) - (.*)$/);
        document.getElementById('part-entry-modelo').value = m ? m[1] : 'DESKTOP';
        document.getElementById('part-entry-marca').value = m ? m[2] : (peca?.spec || '');
    } else {
        document.getElementById('part-entry-spec').value = peca ? (peca.spec || '') : '';
    }

    // Status + motivo (dano/manutenção) — só em peça existente
    document.getElementById('part-entry-status-group').classList.toggle('hidden', !peca);
    const statusVal = peca
        ? ((peca.status === 'danificado' || peca.status === 'manutencao' || peca.status === 'descartado') ? peca.status : (peca.usedBy ? 'em_uso' : 'disponivel'))
        : 'disponivel';
    document.getElementById('part-entry-status').value = statusVal;
    _syncPartEntryStatusDot();
    document.getElementById('part-entry-motivo-group').classList.toggle('hidden', !['danificado', 'manutencao', 'descartado'].includes(statusVal));
    document.getElementById('part-entry-motivo').value = peca ? (peca.motivoDano || '') : '';

    // Em qual Template de PC a peça está montada
    const tplInfo = document.getElementById('part-entry-template-info');
    if (peca && peca.usedBy) {
        const preset = (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.usedBy);
        const local = preset && preset.compName ? ` — ${preset.compName} (${preset.unitName})` : '';
        tplInfo.style.display = '';
        tplInfo.innerHTML = `Montada no Template: <strong style="color:var(--blue);">${escHTML(peca.usedBy)}</strong>${escHTML(local)}`;
    } else {
        tplInfo.style.display = 'none';
    }
    document.getElementById('part-entry-nova-hint').style.display = peca ? 'none' : '';

    // View x Edição
    const ro = (i, on) => { const e = document.getElementById(i); if (!e) return; e.readOnly = on; e.disabled = (on && (e.tagName === 'SELECT' || e.tagName === 'TEXTAREA' && false)); if (e.tagName === 'TEXTAREA') e.readOnly = on; e.style.background = on ? 'var(--surface-2)' : ''; };
    ['part-entry-spec', 'part-entry-marca', 'part-entry-motivo'].forEach(i => ro(i, isView));
    document.getElementById('part-entry-modelo').disabled = isView;
    const stPeca = document.getElementById('part-entry-status');
    stPeca.disabled = isView;
    stPeca.title = '';
    // Danificada/Descartada não revertem pelo select — usam os botões
    if (peca && (peca.status === 'danificado' || peca.status === 'descartado') && !isView) {
        stPeca.disabled = true;
        stPeca.title = 'Use Consertado (volta ao uso)' + (peca.status === 'danificado' ? ' ou Descartado (sai do Template)' : '');
    }
    // Consertado/Descartado aparecem mesmo em VISUALIZAÇÃO (sem clicar em editar).
    // Consertado: Danificada/Manutenção/Descartada. Descartado: só na Danificada.
    const podeConsertar = peca && ['danificado', 'manutencao', 'descartado'].includes(peca.status);
    document.getElementById('part-entry-consertado-btn')?.classList.toggle('hidden', !podeConsertar);
    document.getElementById('part-entry-descartado-btn')?.classList.toggle('hidden', !(peca && peca.status === 'danificado'));
    document.getElementById('part-entry-edit-btn').classList.toggle('hidden', !isView);
    document.getElementById('part-entry-save-btn').classList.toggle('hidden', !!isView);

    document.getElementById('part-entry-modal').classList.remove('hidden');
    if (!isView) setTimeout(() => document.getElementById(isModel ? 'part-entry-marca' : 'part-entry-spec').focus(), 80);
}

function _editarPecaModal() {
    const tipo = document.getElementById('part-entry-tipo').value;
    const id = document.getElementById('part-entry-id').value;
    abrirEntradaPeca(tipo, id, true);
}

// Consertado (vale pra Danificada E Manutenção): peça volta pra Em Uso (se
// ainda montada num Template) ou Disponível. Se o Template estava
// desvinculado por causa do dano, religa no MESMO guichê (se ainda livre) —
// é o "volta a mostrar".
function _consertarPeca() {
    const tipo = document.getElementById('part-entry-tipo').value;
    const pecaId = document.getElementById('part-entry-id').value;
    const peca = _acharPeca(tipo, pecaId);
    if (!peca || !['manutencao', 'danificado', 'descartado'].includes(peca.status)) return;
    const antes = peca.status;
    peca.status = peca.usedBy ? 'em_uso' : 'disponivel';
    peca.motivoDano = '';
    if (typeof registrarLog === 'function') registrarLog(peca.serial, 'peca', `Status alterado: ${_LABEL_STATUS(antes)} → ${_LABEL_STATUS(peca.status)}`, `Peça consertada${peca.usedBy ? ` — voltou pro Template ${peca.usedBy}` : ' — voltou pra Disponível'}`);
    if (peca.usedBy) {
        const preset = (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.usedBy);
        if (preset) {
            // Estava desvinculado pelo dano? Religa no guichê onde estava.
            if (!preset.unitId && preset._lastGuiche) _revincularTemplateSePossivel(preset);
            _recalcularStatusTemplate(preset);
        }
    }
    saveSettings(); saveToStorage();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    abrirEntradaPeca(tipo, pecaId);
}

// Descartado: a peça SAI do Template (removida da montagem), mas CONTINUA na
// Lista com status Descartado (pra histórico/informação). O Template que
// ficou sem a peça principal fica Inativo até colocarem outra no lugar.
function _descartarPeca() {
    const tipo = document.getElementById('part-entry-tipo').value;
    const pecaId = document.getElementById('part-entry-id').value;
    const peca = _acharPeca(tipo, pecaId);
    if (!peca) return;
    if (!confirm(`Descartar ${PART_TIPOS[tipo].label} ${peca.serial}?\n\nEla sai do Template mas CONTINUA na Lista como Descartada (pra histórico). O Template fica Inativo até você montar outra peça no lugar.`)) return;
    // Tira do Template onde estava montada
    if (peca.usedBy) {
        const preset = (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.usedBy);
        if (preset && preset.partIds) {
            if (PART_TIPOS[tipo].multi) preset.partIds[tipo] = (preset.partIds[tipo] || []).filter(x => x !== pecaId);
            else if (preset.partIds[tipo] === pecaId) preset.partIds[tipo] = null;
            _derivarHwStringsDePecas(preset);
            if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(preset);
            if (typeof registrarLog === 'function') registrarLog(preset.serial || preset.name, 'pc', 'Peça descartada — retirada da montagem', `${peca.serial} (${peca.spec || '—'})`);
            _recalcularStatusTemplate(preset); // fica Inativo se faltar peça principal
        }
        peca.usedBy = null;
    }
    peca.status = 'descartado';
    if (typeof registrarLog === 'function') registrarLog(peca.serial, 'peca', `Status alterado: Danificado → Descartado`, `${peca.spec || '—'}${peca.motivoDano ? ' · Motivo: ' + peca.motivoDano : ''}`);
    saveSettings(); saveToStorage();
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
    abrirEntradaPeca(tipo, pecaId); // reabre mostrando Descartado
}

function _salvarEntradaPeca() {
    const tipo = document.getElementById('part-entry-tipo').value;
    const pecaId = document.getElementById('part-entry-id').value;
    let spec;
    if (tipo === 'model') {
        const marca = document.getElementById('part-entry-marca').value.trim();
        if (!marca) return alert('Informe a Marca da Máquina.');
        spec = `${document.getElementById('part-entry-modelo').value} - ${marca}`;
    } else {
        spec = document.getElementById('part-entry-spec').value.trim();
        if (!spec) return alert('Informe a especificação da peça.');
    }
    if (pecaId) {
        // Edição: mantém código/vínculo, troca especificação e status —
        // e re-espelha nos Templates (e guichês) que usam esta peça.
        const peca = _acharPeca(tipo, pecaId);
        if (!peca) return;
        const novoStatus = document.getElementById('part-entry-status').value;
        const statusAntigo = peca.status;
        if (novoStatus === 'danificado' || novoStatus === 'manutencao') {
            const motivo = document.getElementById('part-entry-motivo').value.trim();
            if (!motivo) return alert((novoStatus === 'danificado' ? 'Danificada' : 'Manutenção') + ': descreva o motivo pra concluir.');
            peca.motivoDano = motivo;
        } else {
            peca.motivoDano = '';
        }

        // →Em Uso sem estar montada: volta pro ÚLTIMO Template em que esteve
        if (novoStatus === 'em_uso' && !peca.usedBy) {
            const alvo = peca.lastUsedBy ? (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.lastUsedBy) : null;
            if (!alvo) return alert('Esta peça não tem Template anterior pra voltar — monte ela num Template pra ficar Em Uso.');
            if (!alvo.partIds) alvo.partIds = {};
            if (PART_TIPOS[tipo].multi) {
                alvo.partIds[tipo] = alvo.partIds[tipo] || [];
                if (!alvo.partIds[tipo].includes(pecaId)) alvo.partIds[tipo].push(pecaId);
            } else {
                if (alvo.partIds[tipo] && alvo.partIds[tipo] !== pecaId) return alert(`O Template ${peca.lastUsedBy} já tem outra ${PART_TIPOS[tipo].label} montada — faça a troca por lá.`);
                alvo.partIds[tipo] = pecaId;
            }
            peca.usedBy = alvo.serial || alvo.name;
            _derivarHwStringsDePecas(alvo);
            if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(alvo);
            if (typeof registrarLog === 'function') registrarLog(peca.serial, 'peca', 'Peça voltou pro último Template', peca.usedBy);
        }

        // →Disponível estando montada: sai do Template (que entra em
        // Manutenção por ficar incompleto) e volta pro estoque
        if (novoStatus === 'disponivel' && peca.usedBy) {
            const preset = (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.usedBy);
            peca.lastUsedBy = peca.usedBy; // rastreia pra "Em Uso" devolver pro lugar
            peca.usedBy = null;
            if (preset && preset.partIds) {
                if (PART_TIPOS[tipo].multi) preset.partIds[tipo] = (preset.partIds[tipo] || []).filter(x => x !== pecaId);
                else if (preset.partIds[tipo] === pecaId) preset.partIds[tipo] = null;
                _derivarHwStringsDePecas(preset);
                if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(preset);
                if (typeof registrarLog === 'function') registrarLog(preset.serial || preset.name, 'pc', 'Peça retirada (voltou pro estoque)', `${peca.serial} (${spec})`);
                _recalcularStatusTemplate(preset);
            }
        }

        // →Danificada OU Manutenção estando montada num Template vinculado: o
        // Template é DESVINCULADO do guichê (guichê PRESERVADO — nunca apagado;
        // periféricos ficam). A peça continua montada no Template. Consertar
        // religa no mesmo guichê (se ainda livre).
        if ((novoStatus === 'danificado' || novoStatus === 'manutencao') && peca.usedBy) {
            const preset = (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.usedBy);
            if (preset && preset.unitId && preset.compId) {
                _desvincularTemplateDoGuiche(preset, `Peça ${peca.serial} (${spec}) em ${novoStatus === 'danificado' ? 'dano' : 'manutenção'}`);
            }
        }

        peca.status = novoStatus;
        peca.spec = spec;
        (modelSettings.compPresets || []).forEach(p => {
            if (!p.partIds) return;
            const usa = _idsDoTipo(p.partIds, tipo).includes(pecaId);
            if (usa) { _derivarHwStringsDePecas(p); if (typeof _syncPresetToComputer === 'function') _syncPresetToComputer(p); }
        });
        if (typeof registrarLog === 'function') {
            if (statusAntigo !== novoStatus) {
                // Log de mudança de status: de X → para Y, com o motivo quando houver
                const motivoTxt = (novoStatus === 'danificado' || novoStatus === 'manutencao')
                    ? `Motivo: ${peca.motivoDano}`
                    : (novoStatus === 'em_uso' ? `Voltou pro Template ${peca.usedBy || peca.lastUsedBy || '—'}` : (novoStatus === 'disponivel' ? 'Retirada do Template — voltou pro estoque' : ''));
                registrarLog(peca.serial, 'peca', `Status alterado: ${_LABEL_STATUS(statusAntigo)} → ${_LABEL_STATUS(novoStatus)}`, `${spec}${motivoTxt ? ' · ' + motivoTxt : ''}`);
            } else {
                registrarLog(peca.serial, 'peca', `${PART_TIPOS[tipo].label} editado(a)`, spec);
            }
        }
        // Peça com defeito (ou consertada) dentro de Template montado: o
        // guichê acompanha — Manutenção com defeito, Ativo quando tudo são.
        if (peca.usedBy) {
            const preset = (modelSettings.compPresets || []).find(p => (p.serial || p.name) === peca.usedBy);
            if (preset) _recalcularStatusTemplate(preset);
        }
        saveSettings();
        if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
        // Salvou: volta pro modo visualização (show) com tudo atualizado
        abrirEntradaPeca(tipo, pecaId);
        return;
    } else {
        const serial = _nextPartSerial(tipo);
        _partsStore()[tipo].push({
            id: 'pt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
            serial,
            spec,
            status: 'disponivel',
            usedBy: null,
            dataEntrada: new Date().toISOString()
        });
        if (typeof registrarLog === 'function') registrarLog(serial, 'peca', `Entrada de ${PART_TIPOS[tipo].label}`, spec);
    }
    saveSettings();
    document.getElementById('part-entry-modal').classList.add('hidden');
    if (typeof _refreshEstoquePanel === 'function') _refreshEstoquePanel();
}

function _populateEquipUnidades() {
    const sel = document.getElementById('equip-unidade');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">— Selecione —</option>';
    inventoryData.forEach(u => {
        const o = document.createElement('option');
        o.value = o.textContent = u.name;
        if (u.name === cur) o.selected = true;
        sel.appendChild(o);
    });
}

function renderEquipGrid() {
    const grid  = document.getElementById('equip-grid');
    const query = (document.getElementById('equip-search-input')?.value || '').toLowerCase();
    if (!grid) return;

    const lista = equipData.filter(e => {
        if (!_equipPassesFilters(e)) return false;
        if (!query) return true;
        return (e.nome||'').toLowerCase().includes(query)
            || (e.fabricante||'').toLowerCase().includes(query)
            || (e.modelo||'').toLowerCase().includes(query)
            || (e.categoria||'').toLowerCase().includes(query)
            || (e.unidade||'').toLowerCase().includes(query);
    });

    if (!lista.length) {
        grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:60px 20px;color:var(--text-muted);">
            <i class="ph ph-desktop-tower" style="font-size:3rem;display:block;margin-bottom:12px;opacity:.35;"></i>
            <strong style="display:block;font-size:1.05rem;color:var(--navy);margin-bottom:4px;">Nenhum equipamento cadastrado</strong>
            <span style="font-size:.85rem;">Clique em "+ Novo Equipamento" para começar</span>
        </div>`;
        return;
    }

    grid.innerHTML = '';
    lista.forEach(e => {
        // Todas as linhas pedidas pelo usuário — mesmos ícones do popup de detalhe
        const fields = [
            { lbl: 'CÓDIGO / PATRIMÔNIO', val: e.codigo,     icon: 'ph-barcode'   },
            { lbl: 'MARCA',               val: e.fabricante, icon: 'ph-buildings' },
            { lbl: 'MODELO',              val: e.modelo,     icon: 'ph-package'   },
            { lbl: 'Nº SÉRIE',            val: e.serie,      icon: 'ph-hash'      },
            { lbl: 'FORNECEDOR',          val: e.fornecedor, icon: 'ph-storefront'},
            { lbl: 'LOCALIZAÇÃO',         val: e.unidade,    icon: 'ph-map-pin'   }
        ];

        const rows = fields.map(f => `
            <div class="equip-row">
                <span class="equip-row-lbl"><i class="ph ${escHTML(f.icon)}"></i> ${escHTML(f.lbl)}</span>
                <span class="equip-row-val">${escHTML(f.val || '—')}</span>
            </div>`).join('');

        // Setor (categoria) em azul, Tipo/Subtipo em roxo — cores diferentes
        // pra distinguir os dois de relance
        const tags = [
            e.categoria ? `<span class="equip-tag equip-tag-categoria">${escHTML(e.categoria)}</span>` : '',
            e.tipo      ? `<span class="equip-tag equip-tag-tipo">${escHTML(e.tipo)}</span>`            : ''
        ].join('');

        const dotClass = e.status === 'Em Manutenção' ? 'dot-manut'
                       : e.status === 'Inativo'       ? 'dot-inativo' : 'dot-uso';

        const card = document.createElement('div');
        card.className = 'equip-card';
        const _snap = Object.assign({}, e);
        card.onclick   = () => openEquipDetail(e.id, _snap);
        card.innerHTML = `
            <div class="equip-status-dot ${dotClass}"></div>
            <div class="card-actions">
                <button class="btn-icon" title="Histórico" onclick="event.stopPropagation();abrirLogsEquipamento('${escJSAttr(e.codigo || e.serie || '')}')"><i class="ph ph-clock-counter-clockwise"></i></button>
                <button class="btn-icon" title="Editar" onclick="event.stopPropagation();openEquipModal('${escJSAttr(e.id)}')"><i class="ph ph-pencil-simple"></i></button>
                <button class="btn-icon btn-delete" title="Excluir" onclick="event.stopPropagation();deleteEquip('${escJSAttr(e.id)}')"><i class="ph ph-trash"></i></button>
            </div>
            <div class="equip-card-body">
                <div class="equip-card-top">
                    <div class="equip-card-icon-box"><i class="ph ph-monitor"></i></div>
                    <div class="equip-card-name" style="text-transform:uppercase;">${escHTML(e.nome || '—')}</div>
                </div>
                <div class="equip-card-rows">${rows}</div>
                ${tags ? `<div class="equip-card-tags">${tags}</div>` : ''}
            </div>`;
        grid.appendChild(card);
    });
}

function filterEquipamentos() { renderEquipGrid(); }

// Verifica se equipamento passa pelos filtros ativos
function _equipPassesFilters(e) {
    if (_equipFilters.categoria && e.categoria !== _equipFilters.categoria) return false;
    if (_equipFilters.status    && e.status    !== _equipFilters.status)    return false;
    return true;
}

// Status do Equipamento — 3 botões no lugar do select; equip-status continua
// um input (agora hidden) com o mesmo valor de sempre, então tudo que já lia
// document.getElementById('equip-status').value (salvar, filtro, detecção de
// mudança) não precisou mudar.
function setEquipStatus(val) {
    const inp = document.getElementById('equip-status');
    if (inp) inp.value = val;
    _syncEquipStatusBtns();
    if (typeof _checkEquipChanges === 'function') _checkEquipChanges();
}
function _syncEquipStatusBtns() {
    const val = document.getElementById('equip-status')?.value || 'Em Uso';
    document.querySelectorAll('#equip-status-btns .equip-status-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.val === val);
    });
}

// ── Abrir modal criar/editar ──────────────────────────────────
function openEquipModal(id) {
    _populateEquipUnidades();
    const e      = id ? equipData.find(x => x.id === id) : null;
    const titleEl = document.getElementById('equip-modal-title');
    if (titleEl) titleEl.textContent = (e ? 'Editar' : 'Novo') + ' Equipamento';

    document.getElementById('equip-id').value         = e?.id         || '';
    document.getElementById('equip-nome').value       = (e?.nome || '').toUpperCase();
    document.getElementById('equip-codigo').value     = e?.codigo     || '';
    document.getElementById('equip-modelo').value     = e?.modelo || '';
    document.getElementById('equip-serie').value      = e?.serie  || '';
    document.getElementById('equip-unidade').value    = e?.unidade || '';
    document.getElementById('equip-status').value     = e?.status  || 'Em Uso';
    _syncEquipStatusBtns();
    document.getElementById('equip-observacoes').value = e?.observacoes || '';

    // Categoria: select
    document.getElementById('equip-categoria').value = e?.categoria || '';

    // Tipo/Fabricante/Fornecedor: escopados pela categoria do equipamento
    _populateEquipScopedSelects(e?.categoria || '', { tipo: e?.tipo || '', fabricante: e?.fabricante || '', fornecedor: e?.fornecedor || '' });

    // Código: sempre readonly (imutável)
    const codInp = document.getElementById('equip-codigo');
    if (codInp) codInp.readOnly = true;

    // Carrega imagens existentes (array ou compat. com imagemB64)
    if (e?.imagens && Array.isArray(e.imagens)) {
        _equipImagens = [...e.imagens];
    } else if (e?.imagemB64) {
        _equipImagens = [e.imagemB64];
    } else {
        _equipImagens = [];
    }
    _renderEquipThumbs();

    // Reseta estado de documentos
    _docFilePending = null;
    _removedDocIds  = [];
    cancelarDocPendente();
    _renderEquipDocsEdit();

    // Captura snapshot e ativa detecção de mudanças
    setTimeout(() => {
        _captureEquipSnapshot();
        const modal = document.getElementById('equip-modal');
        modal.querySelectorAll('input,select,textarea').forEach(el => {
            el.addEventListener('input',  _checkEquipChanges);
            el.addEventListener('change', _checkEquipChanges);
        });
    }, 50);

    document.getElementById('equip-modal').classList.remove('hidden');
}


// ── Salvar equipamento ────────────────────────────────────────
function saveEquipamento() {
    const nome   = document.getElementById('equip-nome').value.trim().toUpperCase();
    const modelo = document.getElementById('equip-modelo').value.trim();
    const serie  = document.getElementById('equip-serie').value.trim();
    if (!nome)   return alert('O nome do equipamento é obrigatório!');
    if (!modelo) return alert('O modelo é obrigatório!');
    if (!serie)  return alert('O número de série é obrigatório!');
    if (_imgsEnviando > 0) return alert('Aguarde: ainda há imagem sendo enviada.');

    const id   = document.getElementById('equip-id').value || _novoId();
    const data = {
        id,
        nome,
        codigo     : document.getElementById('equip-codigo').value.trim(),
        fabricante : document.getElementById('equip-fabricante').value.trim(),
        modelo,
        fornecedor : document.getElementById('equip-fornecedor').value.trim(),
        serie,
        categoria  : document.getElementById('equip-categoria').value.trim(),
        tipo       : document.getElementById('equip-tipo').value.trim(),
        unidade    : document.getElementById('equip-unidade').value,
        status     : document.getElementById('equip-status').value,
        observacoes: document.getElementById('equip-observacoes').value.trim(),
        imagens    : [..._equipImagens],
        // Preserva os anexos existentes — DB.set substitui o objeto inteiro
        // sem isso, salvar o equipamento apagaria todos os anexos
        anexos     : equipData.find(e => e.id === id)?.anexos || undefined
    };
    // Remove o campo se for undefined para não poluir o Firebase
    if (!data.anexos) delete data.anexos;

    // Atualiza o array local imediatamente (não espera o Firebase)
    const idx = equipData.findIndex(e => e.id === id);
    const isEdit = idx !== -1;
    if (isEdit) equipData[idx] = { ...equipData[idx], ...data };
    else        equipData.push(data);

    // Log: só agora existe. saveEquipamento/deleteEquip nunca chamavam
    // registrarLog, então o card "Logs de Equipamentos" das Configurações
    // sempre esteve vazio, sem fonte nenhuma.
    if (typeof registrarLog === 'function') {
        registrarLog(data.codigo || data.serie, 'equip-analitico',
            isEdit ? 'Equipamento editado' : 'Equipamento cadastrado',
            `${data.nome}${data.unidade ? ' · ' + data.unidade : ''}`);
    }

    // Fecha o modal
    document.getElementById('equip-modal').classList.add('hidden');

    // Garante que a view de equipamentos continua visível e re-renderiza
    const ev = document.getElementById('equip-view');
    if (ev) {
        ev.classList.remove('hidden');
        ev.classList.add('active');
    }
    renderEquipGrid();

    // Envia docs pendentes e processa remoções ANTES de salvar o equipamento
    const btnSalvar = document.getElementById('btn-salvar-equip');
    if (btnSalvar) { btnSalvar.disabled = true; btnSalvar.textContent = '⏳ Enviando...'; }

    _flushDocChanges(id).then(() => {
        // Persiste no Firebase
        DB.set('itEquipamentos/' + id, data)
            .catch(err => console.error('[Firebase] Erro ao salvar equipamento:', err))
            .finally(() => {
                if (btnSalvar) { btnSalvar.disabled = false; btnSalvar.innerHTML = '<i class="ph ph-floppy-disk"></i> Salvar Equipamento'; }
            });
    });
}

// ── Excluir direto pelo card ──────────────────────────────────
function deleteEquip(id) {
    const e = equipData.find(x => x.id === id);
    if (!e || !confirm(`Mandar "${e.nome}" pra lixeira?\n\nFica ${TRASH_DIAS} dias disponível pra restaurar.`)) return;
    equipData = equipData.filter(x => x.id !== id); // eco local ignorado — atualiza aqui
    renderEquipGrid();
    DB.remove('itEquipamentos/' + id);
    _enviarParaLixeira('equip-analitico', e, e.nome || 'Equipamento', e.codigo || e.serie || '');
    saveSettings();
    if (typeof registrarLog === 'function') {
        registrarLog(e.codigo || e.serie, 'equip-analitico', 'Equipamento enviado pra lixeira', `${e.nome}${e.unidade ? ' · ' + e.unidade : ''}`);
    }
}

// Abas do popup de detalhe (Informações/Documentos/Atividades) — Atividades
// por enquanto é só a estrutura (placeholder), o checklist de manutenção
// entra depois.
function setEqdTab(tab) {
    document.querySelectorAll('#eqd-tabs .eqd-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.eqd-tab-panel').forEach(p => p.classList.toggle('active', p.id === 'eqd-panel-' + tab));
}

// ── Detalhe ao clicar no card ─────────────────────────────────
function openEquipDetail(id, equipSnap) {
    // Usa o snapshot passado pelo card, ou tenta buscar no array (fallback)
    const e = equipSnap || equipData.find(x => x.id === id);
    if (!e) { console.warn('[openEquipDetail] Equipamento não encontrado:', id); return; }
    equipDetailId = id;
    setEqdTab('info'); // sempre abre em Informações, mesmo se saiu em outra aba da última vez

    try {
        const _set = (elId, val) => { const el = document.getElementById(elId); if (el) el.textContent = val; };

        // Cabeçalho
        _set('eqd-nome', e.nome || '—');
        _set('eqd-sub',  [e.categoria, e.tipo].filter(Boolean).join(' · ') || e.unidade || '—');

        // Carrossel de imagens (suporta array ou compat. com imagemB64)
        const imgs = e.imagens && Array.isArray(e.imagens) && e.imagens.length
            ? e.imagens
            : (e.imagemB64 ? [e.imagemB64] : []);
        _initEquipCarousel(imgs);

        // Tags
        const tagsWrap = document.getElementById('eqd-hero-tags');
        if (tagsWrap) {
            tagsWrap.innerHTML = '';
            [e.categoria, e.tipo].filter(Boolean).forEach(t => {
                const sp = document.createElement('span');
                sp.className = 'eqd-tag'; sp.textContent = t;
                tagsWrap.appendChild(sp);
            });
            if (e.status) {
                const st = document.createElement('span');
                const isMaint   = e.status.toLowerCase().includes('manut') || e.status.toLowerCase().includes('calibra');
                const isInativo = e.status.toLowerCase().includes('inati');
                st.className = 'eqd-status-tag' + (isMaint ? ' manut' : isInativo ? ' inativo' : '');
                st.textContent = e.status;
                tagsWrap.appendChild(st);
            }
        }

        // Grid de informações
        _set('eqd-fabricante', e.fabricante || '—');
        _set('eqd-modelo',     e.modelo     || '—');
        _set('eqd-serie',      e.serie      || '—');
        _set('eqd-fornecedor', e.fornecedor || '—');
        _set('eqd-unidade',    e.unidade    || '—');

        // Observações — campo novo; card só aparece pra quem já tem preenchido
        // (equipamento antigo, cadastrado antes desse campo existir, fica sem)
        _set('eqd-observacoes', e.observacoes || '');
        const obsCard = document.getElementById('eqd-observacoes-card');
        if (obsCard) obsCard.style.display = e.observacoes ? '' : 'none';

        // Documentos
        renderEquipDocs(e.anexos || {});

    } catch(err) {
        console.error('[openEquipDetail] Erro ao preencher modal:', err);
    }

    // Abre o modal INDEPENDENTEMENTE de erros acima
    const modal = document.getElementById('equip-detail-modal');
    if (modal) modal.classList.remove('hidden');
    else console.error('[openEquipDetail] Modal não encontrado no DOM');
}

function editEquipFromDetail() {
    if (!equipDetailId) return;
    _docFilePending = null; // limpa pendente ao fechar
    closeModals();
    setTimeout(() => openEquipModal(equipDetailId), 80);
}

function deleteEquipFromDetail() {
    if (!equipDetailId) return;
    const e = equipData.find(x => x.id === equipDetailId);
    if (!e || !confirm(`Mandar "${e.nome}" pra lixeira?\n\nFica ${TRASH_DIAS} dias disponível pra restaurar.`)) return;
    equipData = equipData.filter(x => x.id !== equipDetailId); // eco local ignorado — atualiza aqui
    renderEquipGrid();
    DB.remove('itEquipamentos/' + equipDetailId);
    _enviarParaLixeira('equip-analitico', e, e.nome || 'Equipamento', e.codigo || e.serie || '');
    saveSettings();
    if (typeof registrarLog === 'function') {
        registrarLog(e.codigo || e.serie, 'equip-analitico', 'Equipamento enviado pra lixeira', `${e.nome}${e.unidade ? ' · ' + e.unidade : ''}`);
    }
    closeModals();
}

// ============================================================
// GOOGLE DRIVE VIA APPS SCRIPT — UPLOAD DE ANEXOS
// ============================================================
// Preencha com a URL do seu Apps Script após implantá-lo:
const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbx9a_URwrXRNITZ91rafz45MyD068dHoiuf6lG8KCkhKdyu4livvCXKe0BgN-GC70BQ/exec';   // ← cole aqui a URL do deployment

// ══════════════════════════════════════════════════════════════
// BLOCO LIMPO — ANEXOS + CONTROLE DO BOTÃO SALVAR
// ══════════════════════════════════════════════════════════════

// ── Controle do botão Salvar (habilitado só com alterações) ───
let _equipFormSnapshot = '';
function _captureEquipSnapshot() {
    const ids = ['equip-nome','equip-codigo','equip-status','equip-fabricante',
                 'equip-modelo','equip-fornecedor','equip-serie','equip-categoria',
                 'equip-tipo','equip-unidade','equip-observacoes'];
    _equipFormSnapshot = ids.map(id => document.getElementById(id)?.value || '').join('|');
    _setEquipSaveBtn(false);
}
function _checkEquipChanges() {
    const ids = ['equip-nome','equip-codigo','equip-status','equip-fabricante',
                 'equip-modelo','equip-fornecedor','equip-serie','equip-categoria',
                 'equip-tipo','equip-unidade','equip-observacoes'];
    const current = ids.map(id => document.getElementById(id)?.value || '').join('|');
    _setEquipSaveBtn(current !== _equipFormSnapshot || _equipImagens.length > 0);
}
function _setEquipSaveBtn(enabled) {
    const btn = document.getElementById('btn-salvar-equip');
    if (btn) btn.disabled = !enabled;
}
function _enableSaveDueToDoc() { _setEquipSaveBtn(true); }

// ── Arquivo pendente para anexar (1 de cada vez) ──────────────
let _docFilePending = null; // { file }
let _removedDocIds  = [];

function selecionarDocParaAnexar(input) {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    _docFilePending = file;

    // Mostra painel de nome
    const panel    = document.getElementById('equip-doc-name-panel');
    const nameInp  = document.getElementById('equip-doc-display-name');
    const fnLabel  = document.getElementById('equip-doc-panel-filename');
    const iconEl   = document.getElementById('equip-doc-panel-icon');
    const selectBtn= document.getElementById('equip-docs-select-btn');

    // Nome padrão = nome do arquivo sem extensão
    const defaultName = file.name.replace(/\.[^.]+$/, '');
    if (nameInp)  { nameInp.value = defaultName; }
    if (fnLabel)  { fnLabel.textContent = file.name + ' (' + (file.size > 1024*1024 ? (file.size/(1024*1024)).toFixed(1)+' MB' : Math.round(file.size/1024)+' KB') + ')'; }
    if (iconEl)   { iconEl.className = _fileIcon(file.type); iconEl.style.fontSize = '1.5rem'; iconEl.style.color = 'var(--blue)'; }
    if (panel)    panel.style.display = 'flex';
    if (selectBtn) selectBtn.style.display = 'none';
    toggleDocSendBtn();
}

function toggleDocSendBtn() {
    const name = (document.getElementById('equip-doc-display-name')?.value || '').trim();
    const btn  = document.getElementById('equip-doc-send-btn');
    if (btn) btn.disabled = !name;
}

function cancelarDocPendente() {
    _docFilePending = null;
    const panel    = document.getElementById('equip-doc-name-panel');
    const selectBtn= document.getElementById('equip-docs-select-btn');
    if (panel)     panel.style.display = 'none';
    if (selectBtn) selectBtn.style.display = 'inline-flex';
}

async function enviarDocPendente() {
    if (!_docFilePending) return;
    const displayName = (document.getElementById('equip-doc-display-name')?.value || '').trim();
    if (!displayName) { alert('Digite um nome de exibição.'); return; }

    const file    = _docFilePending;
    const equipId = document.getElementById('equip-id')?.value || equipDetailId;
    if (!equipId) { alert('Salve o equipamento primeiro antes de adicionar documentos.'); return; }

    // Oculta painel, mostra progress
    cancelarDocPendente();
    const prog    = document.getElementById('equip-docs-progress');
    const progLbl = document.getElementById('equip-docs-progress-label');
    if (prog) prog.style.display = 'flex';
    if (progLbl) progLbl.textContent = `Enviando "${displayName}"...`;

    await _uploadViaScript(file, equipId, displayName);

    if (prog) prog.style.display = 'none';
    _renderEquipDocsEdit();
    _enableSaveDueToDoc();
}

// Renderiza docs no modal de edição (salvos no Drive)
function _renderEquipDocsEdit() {
    const list = document.getElementById('equip-docs-edit-list');
    if (!list) return;
    const equipId = document.getElementById('equip-id')?.value || '';
    const eq      = equipData.find(e => e.id === equipId);
    const saved   = eq?.anexos ? Object.values(eq.anexos).filter(a => a && !_removedDocIds.includes(a.id)) : [];
    list.innerHTML = '';

    if (!saved.length) {
        list.innerHTML = '<div style="font-size:.78rem;color:var(--text-muted);padding:8px 0;">Nenhum documento anexado</div>';
        return;
    }

    saved.forEach(a => {
        const item = document.createElement('div');
        item.className = 'equip-docs-edit-item';
        item.innerHTML = `<i class="ph ph-folder edc-icon"></i>
            <span class="edc-name">${escHTML(a.nomeExibicao || a.nome)}</span>
            <button class="btn-icon btn-delete" title="Remover" onclick="_markDocRemoved('${escJSAttr(a.id)}')"><i class="ph ph-x"></i></button>`;
        list.appendChild(item);
    });
}

function _markDocRemoved(id) {
    _removedDocIds.push(id);
    const equipId = document.getElementById('equip-id')?.value || equipDetailId;
    const eq = equipData.find(e => e.id === equipId);
    const driveId = eq?.anexos?.[id]?.driveId;
    if (driveId && APPS_SCRIPT_URL) {
        fetch(`${APPS_SCRIPT_URL}?action=delete&id=${driveId}`, { redirect: 'follow' }).catch(() => {});
    }
    DB.remove(`itEquipamentos/${equipId}/anexos/${id}`);
    if (eq?.anexos) delete eq.anexos[id];
    _renderEquipDocsEdit();
    _enableSaveDueToDoc(); // ativa botão Salvar ao remover anexo
}

async function _flushDocChanges(equipId) { /* uploads feitos imediatamente ao clicar Enviar */ }

function closeEquipModal() {
    _docFilePending = null;
    _removedDocIds  = [];
    cancelarDocPendente();
    closeModals();
}

function initGDriveAndUpload() {}
async function enviarAnexosPendentes() {}

// Resposta do Apps Script: vem por redirect e nem sempre é JSON puro
function _lerRespostaDrive(text) {
    // Tentativa 1: parse direto
    try { return JSON.parse(text); } catch(_) {}
    // Tentativa 2: procura JSON com campo "id" dentro da resposta
    const m = text.match(/\{[^{}]*"id"\s*:\s*"([^"]{10,})"[^{}]*\}/);
    if (m) {
        try { return JSON.parse(m[0]); }
        catch(_) { return { id: m[1] }; }
    }
    // Tentativa 3: procura apenas o id isolado
    const idMatch = text.match(/"id"\s*:\s*"([A-Za-z0-9_\-]{10,})"/);
    return idMatch ? { id: idMatch[1] } : {};
}

// Erro de permissão de compartilhamento: o arquivo foi criado mesmo assim
function _ehErroDeCompartilhamento(msg) {
    return msg.includes('Acesso negado') || msg.includes('setSharing') ||
           msg.includes('Access denied') || msg.includes('DriveApp');
}

// Envia um arquivo (base64 sem o prefixo data:) pro Drive; devolve o id ou null
async function _enviarParaDrive(nome, mime, base64) {
    const res = await fetch(APPS_SCRIPT_URL, {
        method: 'POST', redirect: 'follow',
        body: JSON.stringify({ name: nome, mimeType: mime, data: base64 })
    });
    const result = _lerRespostaDrive(await res.text());
    if (result.error && !_ehErroDeCompartilhamento(result.error)) throw new Error(result.error);
    return result.id || null;
}

function _uploadViaScript(file, targetEquipId, displayName) {
    const eqId = targetEquipId || equipDetailId;
    return new Promise((resolve) => {
        const progressWrap = document.getElementById('equip-docs-progress');
        const progressBar  = document.getElementById('equip-docs-progress-bar');
        const progressLbl  = document.getElementById('equip-docs-progress-label');

        if (progressWrap) progressWrap.style.display = 'flex';
        if (progressLbl)  progressLbl.textContent = `Lendo "${file.name}"...`;

        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = async () => {
            const base64 = reader.result.split(',')[1];
            if (progressLbl) progressLbl.textContent = `Enviando "${file.name}" para o Drive...`;
            if (progressBar) progressBar.style.setProperty('--pct', '30%');

            try {
                const res = await fetch(APPS_SCRIPT_URL, {
                    method: 'POST', redirect: 'follow',
                    body: JSON.stringify({
                        name:     file.name,
                        mimeType: file.type || 'application/octet-stream',
                        data:     base64
                    })
                });

                // Lê como texto — Apps Script faz redirect e response pode não ser JSON puro
                const text = await res.text();
                console.log('[Apps Script] Resposta bruta:', text.slice(0, 400));

                const result = _lerRespostaDrive(text);
                console.log('[Apps Script] Resultado:', result);
                if (result.error && !_ehErroDeCompartilhamento(result.error)) throw new Error(result.error);

                if (progressBar) progressBar.style.setProperty('--pct', '100%');

                const driveId = result.id || null;
                if (!driveId) console.warn('[Apps Script] ID do arquivo não encontrado na resposta. Clique para abrir não funcionará.');
                const id = driveId || (Date.now().toString(36) + Math.random().toString(36).slice(2,5));

                const anexo = {
                    id,
                    nome:         file.name,
                    nomeExibicao: displayName || file.name,
                    mime:         file.type || 'application/octet-stream',
                    driveId,
                    viewUrl:    driveId ? `https://drive.google.com/file/d/${driveId}/view`    : '',
                    previewUrl: driveId ? `https://drive.google.com/file/d/${driveId}/preview` : '',
                    uploadAt:   new Date().toISOString()
                };

                // Persiste no Firebase
                await DB.set(`itEquipamentos/${eqId}/anexos/${id}`, anexo);

                // Atualiza em memória
                const eq = equipData.find(e => e.id === eqId);
                if (eq) {
                    if (!eq.anexos) eq.anexos = {};
                    eq.anexos[id] = anexo;
                }

            } catch(err) {
                console.error('[Upload Drive]', err);
                // Mostra erro somente para falhas reais de rede/upload
                if (err.name !== 'SyntaxError' && err.message && !err.message.includes('JSON')) {
                    alert('Erro ao enviar: ' + err.message);
                }
            } finally {
                if (progressWrap) progressWrap.style.display = 'none';
                resolve();
            }
        };
        reader.onerror = () => {
            alert('Erro ao ler o arquivo.');
            if (progressWrap) progressWrap.style.display = 'none';
            resolve();
        };
    }); // fecha new Promise
}

function renderEquipDocs(anexos) {
    const list = document.getElementById('eqd-docs-list');
    if (!list) return;
    const uploaded = anexos ? Object.values(anexos).filter(Boolean) : [];
    list.innerHTML  = '';

    if (!uploaded.length) {
        list.innerHTML = '<div class="eqd-docs-empty"><i class="ph ph-files"></i><span>Nenhum documento</span></div>';
        return;
    }

    // Somente leitura — clique abre no Drive em nova aba
    uploaded.forEach(a => {
        const icon    = _fileIcon(a.mime);
        const date    = a.uploadAt ? new Date(a.uploadAt).toLocaleDateString('pt-BR') : '';
        const viewUrl = a.viewUrl || (a.driveId ? `https://drive.google.com/file/d/${a.driveId}/view` : '');
        // Reconstrói viewUrl a partir de driveId se vier vazio
        const finalUrl = urlSegura(viewUrl || (a.driveId ? `https://drive.google.com/file/d/${a.driveId}/view` : ''));

        const div = document.createElement('div');
        div.className = 'eqd-doc-view-item';
        div.title     = finalUrl ? 'Clique para abrir no Drive' : 'Arquivo sem link (ID não capturado)';
        if (finalUrl) div.onclick = () => window.open(finalUrl, '_blank');
        div.innerHTML = `
            <i class="ph ph-folder-simple edc-icon" style="color:#f59e0b;font-size:1.6rem;"></i>
            <div class="edc-info">
                <div class="edc-name">${escHTML(a.nomeExibicao || a.nome)}</div>
                <div class="edc-meta">${escHTML(date)}${finalUrl ? ' · Clique para abrir no Drive' : ' · Link indisponível'}</div>
            </div>
            ${finalUrl ? '<i class="ph ph-arrow-square-out" style="color:var(--blue);font-size:1rem;flex-shrink:0;"></i>' : '<i class="ph ph-warning" style="color:var(--amber);font-size:1rem;flex-shrink:0;"></i>'}`;
        list.appendChild(div);
    });
}


function _fileIcon(mime = '') {
    if (mime.includes('pdf'))   return 'ph ph-file-pdf';
    if (mime.includes('image')) return 'ph ph-image';
    if (mime.includes('spreadsheet') || mime.includes('excel') || mime.includes('csv')) return 'ph ph-file-xls';
    if (mime.includes('word') || mime.includes('document')) return 'ph ph-file-doc';
    if (mime.includes('zip') || mime.includes('compressed')) return 'ph ph-file-zip';
    return 'ph ph-file';
}

function openFilePreview(previewUrl, nome, viewUrl) {
    const modal    = document.getElementById('file-preview-modal');
    const iframe   = document.getElementById('file-preview-iframe');
    const title    = document.getElementById('file-preview-title');
    const openLink = document.getElementById('file-preview-open');

    title.innerHTML = `<i class="ph ph-file"></i> ${escHTML(nome)}`;
    openLink.href   = urlSegura(viewUrl || previewUrl);
    // Usa a URL de preview do Google Drive — renderiza PDF, imagem, doc, etc.
    iframe.src = urlSegura(previewUrl);
    modal.classList.remove('hidden');
}

function deleteEquipDoc(id, driveId) {
    if (!confirm('Remover este documento?')) return;

    // Opcional: mover para lixeira do Drive via Apps Script
    if (driveId && APPS_SCRIPT_URL) {
        fetch(`${APPS_SCRIPT_URL}?action=delete&id=${driveId}`, { redirect: 'follow' })
            .catch(() => {}); // fire-and-forget
    }

    // Remove do Firebase Database
    DB.remove(`itEquipamentos/${equipDetailId}/anexos/${id}`);
    const eq = equipData.find(e => e.id === equipDetailId);
    if (eq?.anexos) {
        delete eq.anexos[id];
        renderEquipDocs(eq.anexos);
    }
}

// ============================================================
// CARROSSEL DE IMAGENS DO EQUIPAMENTO
// ============================================================

let _carImgs  = [];   // array de src (filename ou dataURL)
let _carIdx   = 0;

function _imgSrc(v) {
    if (!v) return '';
    if (v.startsWith('data:') || v.startsWith('http') || v.startsWith('blob:')) return v;
    return 'img/' + v;
}

function initCarousel(imgs) {
    _carImgs = Array.isArray(imgs) ? [...imgs] : [];
    _carIdx  = 0;
    _renderCarousel();
}

function _renderCarousel() {
    const track = document.getElementById('eqd-car-track');
    const dots  = document.getElementById('eqd-car-dots');
    const prev  = document.getElementById('eqd-car-prev');
    const next  = document.getElementById('eqd-car-next');
    if (!track) return;

    track.innerHTML = '';
    dots.innerHTML  = '';

    if (!_carImgs.length) {
        track.innerHTML = `<div class="eqd-car-empty">
            <i class="ph ph-image"></i>
            <span>Clique <i class="ph ph-plus" style="font-size:.85rem;"></i> para adicionar imagem</span>
        </div>`;
        if (prev) prev.style.display = 'none';
        if (next) next.style.display = 'none';
        return;
    }

    const src = _imgSrc(_carImgs[_carIdx]);
    track.innerHTML = `
        <img src="${escURL(src)}" class="eqd-car-img" onerror="this.style.display='none'">
        <button class="eqd-car-del" title="Remover imagem" onclick="event.stopPropagation();removeCarouselImg(${escHTML(_carIdx)})">
            <i class="ph ph-trash"></i>
        </button>`;

    // Dots
    _carImgs.forEach((_, i) => {
        const d = document.createElement('button');
        d.className = 'eqd-car-dot' + (i === _carIdx ? ' active' : '');
        d.onclick   = ev => { ev.stopPropagation(); _carIdx = i; _renderCarousel(); };
        dots.appendChild(d);
    });

    if (prev) prev.style.display = _carImgs.length > 1 ? 'flex' : 'none';
    if (next) next.style.display = _carImgs.length > 1 ? 'flex' : 'none';
}

function carouselPrev() {
    _carIdx = (_carIdx - 1 + _carImgs.length) % _carImgs.length;
    _renderCarousel();
}
function carouselNext() {
    _carIdx = (_carIdx + 1) % _carImgs.length;
    _renderCarousel();
}

function removeCarouselImg(idx) {
    if (!confirm('Remover esta imagem?')) return;
    _carImgs.splice(idx, 1);
    _carIdx = Math.max(0, _carIdx - 1);
    _saveCarouselImgs();
    _renderCarousel();
}

function _saveCarouselImgs() {
    const eq = equipData.find(e => e.id === equipDetailId);
    if (eq) eq.imagens = [..._carImgs];
    DB.set(`itEquipamentos/${equipDetailId}/imagens`, _carImgs.length ? _carImgs : null);
}

// Click no carrossel (área vazia) abre o painel
function _onCarouselClick(ev) {
    if (!ev.target.closest('.eqd-car-add') &&
        !ev.target.closest('.eqd-car-del') &&
        !ev.target.closest('.eqd-car-btn') &&
        !ev.target.closest('.eqd-car-dot')) {
        toggleImgPanel();
    }
}

function toggleImgPanel() {
    const panel = document.getElementById('eqd-img-panel');
    if (panel) panel.classList.toggle('hidden');
}

function addImgFromFilename() {
    const val = (document.getElementById('eqd-img-filename')?.value || '').trim();
    if (!val) return;
    _carImgs.push(val);
    _carIdx = _carImgs.length - 1;
    _saveCarouselImgs();
    _renderCarousel();
    document.getElementById('eqd-img-filename').value = '';
    toggleImgPanel();
}

function uploadNewImg(input) {
    const file = input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
        const dataUrl = ev.target.result;
        _carImgs.push(dataUrl);
        _carIdx = _carImgs.length - 1;
        _saveCarouselImgs();
        _renderCarousel();
        input.value = '';
        toggleImgPanel();
    };
    reader.readAsDataURL(file);
}

// ── CONFIGURAÇÃO DO BOTÃO HAMBÚRGUER (Recolher / Expandir) ──
// A escolha fica salva no localStorage ('inv_sidebar_recolhida') e é restaurada
// pelo script logo depois de <main id="app"> (inventario.html), antes da 1ª pintura.
// No celular (até 768px) a barra é uma gaveta: o hambúrguer de dentro dela só fecha.
window.App = {
  toggleSidebar: function() {
    const sidebar = document.getElementById('main-sidebar');
    const mainContent = document.getElementById('app');

    if (!sidebar) return;

    if (window.matchMedia('(max-width: 768px)').matches) {
      if (typeof invMenuCelular === 'function') invMenuCelular(false);
      return;
    }

    // Barra recolhida e conteúdo expandido andam sempre juntos
    const recolhida = sidebar.classList.toggle('sb-collapsed');
    if (mainContent) mainContent.classList.toggle('main-expanded', recolhida);

    try { localStorage.setItem('inv_sidebar_recolhida', recolhida ? '1' : '0'); } catch (_) {}
    if (typeof invSidebarAria === 'function') invSidebarAria();
    if (typeof closeInvUserMenu === 'function') closeInvUserMenu();
    if (typeof _sbTipEsconder === 'function') _sbTipEsconder();
  }
};

// ============================================================
// TELA DA UNIDADE — NOVO LAYOUT (só visual)
// ============================================================
/* Lê os MESMOS dados das tabelas antigas (unit.computers, mobiles,
   licenses) e desenha o layout novo: faixa com o botão Dashboard + os
   guichês → Dashboard da unidade OU cabeçalho do guichê + abas, Métricas,
   Alertas e Logs.
   Todo botão chama a função que já existia (editComputer, desvincularGuiche,
   openMobileModal...). As tabelas antigas continuam no HTML,
   ocultas em #unit-legacy, e seguem sendo preenchidas por renderComputers()
   — por isso nada da lógica precisou mudar. O único dado novo é o status da
   unidade (unit.status: ativa | inativa | fechada). */

const UV_STATUS_UNIDADE = {
    ativa:   { rotulo: 'Ativa',                    cls: 'uv-st-ativa' },
    inativa: { rotulo: 'Inativa',                  cls: 'uv-st-inativa' },
    fechada: { rotulo: 'Fechada temporariamente',  cls: 'uv-st-fechada' }
};
const UV_ABAS = [
    { id: 'geral',       rotulo: 'Geral' },
    { id: 'hardware',    rotulo: 'Hardware' },
    { id: 'perif',       rotulo: 'Periféricos' },
    { id: 'perifericos', rotulo: 'Impressoras' },
    { id: 'sistema',     rotulo: 'Sistema' },
    { id: 'acessos',     rotulo: 'Acessos' },
    { id: 'celulares',   rotulo: 'Celulares' },
    { id: 'status',      rotulo: 'Status' }
];

const _uvGuicheSel = {};     // unitId → compId do guichê aberto
let _uvAba = 'geral';
let _uvLogBusca = '';
// A faixa do topo tem o botão Dashboard ao lado dos guichês: 'dash' mostra os
// números da unidade inteira, 'guiche' a ficha do guichê selecionado.
let _uvModo = 'dash';

const _uvEsc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// Para valores que vão dentro de onclick="fn('...')"
const _uvJs = s => _uvEsc(String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'"));

function _uvUnidade() { return inventoryData.find(u => u.id === currentUnitId) || null; }
function _uvStatusUnidade(u) { return UV_STATUS_UNIDADE[u && u.status] ? u.status : 'ativa'; }
function _uvIconeTipo(comp) {
    return comp.type === 'notebook' ? 'ph-laptop' : (comp.type === 'aio' ? 'ph-monitor' : 'ph-desktop-tower');
}
function _uvTemHw(c) { return !!(c.hw_model || c.hw_cpu || c.hw_mobo || c.hw_ram || c.hw_disk || c.hw_gpu || c.hw_monitor); }
function _uvTemplateDo(comp) { return (modelSettings.compPresets || []).find(p => p && p.compId === comp.id) || null; }

// Linha "rótulo : valor" dos painéis
function _uvLinha(rotulo, valor, html) {
    const v = html ? valor : _uvEsc(valor);
    return `<div class="uv-row"><span>${_uvEsc(rotulo)}</span><b>${(valor === '' || valor == null) ? '<i class="uv-vazio">—</i>' : v}</b></div>`;
}
// Senha mascarada (mesmo padrão das tabelas: togglePass / copyValue)
function _uvSenha(p) {
    if (!p) return '<i class="uv-vazio">—</i>';
    return `<span class="password-mask inline"><span class="pass-text" data-pass="${_uvEsc(p)}">••••••</span>` +
        `<button class="btn-mini btn-mini-eye" onclick="togglePass(this)" title="Mostrar/Ocultar"><i class="ph ph-eye"></i></button>` +
        `<button class="btn-mini btn-mini-copy" onclick="copyValue('${_uvJs(p)}')" title="Copiar"><i class="ph ph-copy"></i></button></span>`;
}
function _uvVazio(icone, texto) {
    return `<div class="uv-empty"><i class="ph ${escHTML(icone)}"></i><p>${_uvEsc(texto)}</p></div>`;
}

/* ── Render principal ─────────────────────────────────────────── */
let _uvAgendado = false;
function _uvAgendarRender() {
    if (_uvAgendado) return;
    _uvAgendado = true;
    requestAnimationFrame(() => { _uvAgendado = false; _uvRender(); });
}

function _uvRender() {
    const u = _uvUnidade();
    const faixa = document.getElementById('uv-guiches');
    const area  = document.getElementById('uv-guiche-area');
    if (!faixa || !area) return;
    _uvRenderStatusUnidade(u);
    if (!u) { faixa.innerHTML = ''; area.innerHTML = ''; return; }

    const busca = (document.getElementById('unit-search-input')?.value || '').trim().toLowerCase();
    const comps = [...(u.computers || [])].filter(Boolean).sort(_pcCompare);
    let sel = comps.find(c => c.id === _uvGuicheSel[u.id]) || comps[0] || null;
    if (sel) _uvGuicheSel[u.id] = sel.id;

    // Barra da unidade, no mesmo desenho da barra lilás das Configurações
    // (.cf-segbar): rótulo + controle segmentado + dica do que está aberto +
    // "Novo guichê". No começo do controle, presos (não rolam com a lista):
    // Logs e Wi-Fi (só o ícone) e o Dashboard; depois um botão por guichê.
    // Os botões dos guichês e o "Novo guichê" chamam as mesmas funções de antes.
    const visiveis = busca ? comps.filter(c => JSON.stringify(c).toLowerCase().includes(busca)) : comps;
    const navAntes = faixa.querySelector('.uv-seg');
    const rolagem = navAntes ? navAntes.scrollLeft : 0;   // ao redesenhar, a lista de guichês não volta para o começo
    const modo = _uvModo;
    const tiposDica = { desktop: 'Desktop', notebook: 'Notebook', aio: 'All in One' };
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
    let dica;
    if (modo === 'logs') {
        const n = _uvLogsDaUnidade(u).length;
        dica = n ? `${plural(n, 'registro', 'registros')} de atividade.` : 'Nenhuma atividade registrada.';
    } else if (modo === 'wifi') {
        const n = (u.wifis || []).filter(Boolean).length;
        dica = n ? `${plural(n, 'rede Wi-Fi cadastrada', 'redes Wi-Fi cadastradas')}.` : 'Nenhuma rede Wi-Fi cadastrada.';
    } else if (modo === 'guiche') {
        dica = !sel ? ''
            : !_uvTemHw(sel) ? 'Sem equipamento vinculado.'
            : ([tiposDica[sel.type] || sel.type, sel.hw_model].filter(Boolean).join(' · ') || sel.name);
    } else {
        dica = `${plural(comps.length, 'guichê cadastrado', 'guichês cadastrados')}.`;
    }
    const botaoFixo = (m, ico, rotulo, fn) =>
        `<button type="button" class="uv-chip uv-chip-ico ${modo === m ? 'active' : ''}"${modo === m ? ' aria-current="page"' : ''} onclick="${escHTML(fn)}" title="${escHTML(rotulo)}" aria-label="${escHTML(rotulo)}"><i class="ph ${escHTML(ico)}"></i></button>`;
    faixa.innerHTML =
        `<span class="cf-seg-rotulo" id="uv-seg-rotulo">Unidade</span>
        <nav class="uv-seg" aria-labelledby="uv-seg-rotulo">
            <span class="uv-seg-fixos">
                ${botaoFixo('logs', 'ph-clock-counter-clockwise', 'Logs de atividade da unidade', '_uvAbrirLogs()')}
                ${botaoFixo('wifi', 'ph-wifi-high', 'Redes Wi-Fi da unidade', '_uvAbrirWifiTela()')}
                <button type="button" class="uv-chip uv-chip-dash ${modo === 'dash' ? 'active' : ''}"${modo === 'dash' ? ' aria-current="page"' : ''} onclick="_uvAbrirDashboard()" title="Números da unidade inteira">
                    <i class="ph ph-squares-four"></i><span class="uv-chip-nome">Dashboard</span>
                </button>
            </span><span class="uv-chip-div"></span>` +
    visiveis.map(c => {
        const st = c.status || 'ativo';
        const vazio = !_uvTemHw(c);
        const ativo = modo === 'guiche' && sel && c.id === sel.id;
        return `<button type="button" class="uv-chip ${ativo ? 'active' : ''} ${vazio ? 'uv-chip-vazio' : ''}"${ativo ? ' aria-current="page"' : ''} onclick="_uvSelecionarGuiche('${_uvJs(c.id)}')" title="${_uvEsc(c.name)}${vazio ? ' · sem equipamento' : ''}">
            <i class="ph ${_uvIconeTipo(c)}"></i>
            <span class="uv-chip-nome">${_uvEsc(c.name)}</span>
            <span class="uv-dot uv-dot-${escHTML(st)}" title="${_uvEsc(getStatusLabel(st))}"></span>
        </button>`;
    }).join('') + (busca && !visiveis.length ? '<span class="uv-chip-nada">Nenhum guichê encontrado</span>' : '') +
        `</nav>
        <span class="cf-seg-dica uv-seg-dica" title="${_uvEsc(dica)}">${_uvEsc(dica)}</span>
        <button type="button" class="uv-seg-novo" onclick="openComputerModal()" title="Novo Guichê"><i class="ph ph-plus"></i>Novo guichê</button>`;
    // Muitos guichês: a lista rola de lado. Mantém onde estava e garante que o
    // aberto apareça (descontando Logs, Wi-Fi e Dashboard, presos no começo).
    const nav = faixa.querySelector('.uv-seg');
    if (nav) {
        nav.scrollLeft = rolagem;
        const at = nav.querySelector('.uv-chip.active:not(.uv-chip-dash):not(.uv-chip-ico)');
        const fixo = nav.querySelector('.uv-seg-fixos')?.offsetWidth || 0;
        if (at && (at.offsetLeft < nav.scrollLeft + fixo + 8 || at.offsetLeft + at.offsetWidth > nav.scrollLeft + nav.clientWidth)) {
            nav.scrollLeft = Math.max(0, at.offsetLeft - fixo - 16);
        }
    }

    // Dashboard = o que é da unidade inteira. Os cards de Convênios aceitos e
    // Dados da unidade saíram do guichê e vivem lá: no guichê fica só o que
    // é dele. Logs e Wi-Fi da unidade têm tela própria (botões da barra).
    if (modo === 'dash') { area.innerHTML = _uvHtmlDashboard(u); return; }
    if (modo === 'logs') { area.innerHTML = _uvHtmlLogs(u); return; }
    if (modo === 'wifi') { area.innerHTML = _uvHtmlWifiTela(u); return; }

    // Guichê: os dados (abas) ocupam a coluna da esquerda inteira e mostram
    // tudo; Métricas e Alertas ficam na da direita.
    area.innerHTML =
        _uvHtmlCabecalhoGuiche(u, sel) +
        `<div class="uv-grid">
            <div class="uv-col-main">
                ${_uvHtmlAbas(u, sel)}
            </div>
            <div class="uv-col-side">
                ${_uvHtmlMetricas(u, sel)}
                ${_uvHtmlAlertas(u, sel)}
            </div>
        </div>`;
}

/* ── Status da unidade (ao lado do título) ────────────────────── */
function _uvRenderStatusUnidade(u) {
    const wrap = document.getElementById('uv-status-wrap');
    if (!wrap) return;
    if (!u) { wrap.innerHTML = ''; return; }
    const st = _uvStatusUnidade(u);
    wrap.innerHTML = `
        <button class="uv-status-pill ${escHTML(UV_STATUS_UNIDADE[st].cls)}" onclick="_uvToggleMenuStatus(event)" title="Alterar status da unidade">
            <span class="uv-status-bolinha"></span>${escHTML(UV_STATUS_UNIDADE[st].rotulo)}<i class="ph ph-caret-down"></i>
        </button>
        <div class="uv-menu hidden" id="uv-status-menu">
            ${Object.keys(UV_STATUS_UNIDADE).map(k => `
                <button class="uv-menu-item ${k === st ? 'active' : ''}" onclick="_uvDefinirStatusUnidade('${escJSAttr(k)}')">
                    <span class="uv-status-bolinha ${escHTML(UV_STATUS_UNIDADE[k].cls)}"></span>${escHTML(UV_STATUS_UNIDADE[k].rotulo)}
                </button>`).join('')}
        </div>`;
}
function _uvToggleMenuStatus(ev) {
    if (ev) ev.stopPropagation();
    document.getElementById('uv-status-menu')?.classList.toggle('hidden');
}
function _uvDefinirStatusUnidade(st) {
    const u = _uvUnidade();
    if (!u || !UV_STATUS_UNIDADE[st]) return;
    const antes = _uvStatusUnidade(u);
    document.getElementById('uv-status-menu')?.classList.add('hidden');
    if (antes === st) return;
    u.status = st;
    saveToStorage();
    if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Status da unidade alterado',
        `${u.name}: ${UV_STATUS_UNIDADE[antes].rotulo} → ${UV_STATUS_UNIDADE[st].rotulo}`, u.id);
    _uvRender();
    if (typeof renderUnits === 'function') renderUnits();
}

/* ── Seleção de Dashboard, guichê e abas ──────────────────────── */
function _uvSelecionarGuiche(compId) {
    const u = _uvUnidade(); if (!u) return;
    _uvGuicheSel[u.id] = compId;
    _uvModo = 'guiche';
    _uvRender();
}
function _uvAbrirDashboard() { _uvModo = 'dash'; _uvRender(); }
function _uvAbrirLogs()      { _uvModo = 'logs'; _uvRender(); }   // botão de Logs (só o ícone) da barra da unidade
function _uvAbrirWifiTela()  { _uvModo = 'wifi'; _uvRender(); }   // botão de Wi-Fi (só o ícone) da barra da unidade
function _uvSelecionarAba(aba) { _uvAba = aba; _uvRender(); }

/* ── Cabeçalho do guichê: nome, status e ações ────────────────── */
function _uvHtmlCabecalhoGuiche(u, comp) {
    if (!comp) {
        return `<div class="uv-card uv-guiche-head">${_uvVazio('ph-desktop-tower', 'Nenhum guichê cadastrado nesta unidade. Use "Novo Guichê" para começar.')}</div>`;
    }
    const st = comp.status || 'ativo';
    const tpl = _uvTemplateDo(comp);
    const id = _uvJs(comp.id);
    return `
    <div class="uv-guiche-head">
        <div class="uv-gh-titulo">
            <i class="ph ${_uvIconeTipo(comp)} uv-gh-ico"></i>
            <h3>${_uvEsc(comp.name)}</h3>
            <span class="uv-gh-status uv-gh-${escHTML(st)}"><span class="uv-dot uv-dot-${escHTML(st)}"></span>${_uvEsc(getStatusLabel(st))}</span>
            ${tpl ? `<span class="uv-gh-sep">|</span><span class="uv-gh-tpl" title="Template (hardware montado)">${_uvEsc(tpl.serial || tpl.name || '')}</span>` : ''}
            <button class="uv-icon-btn" onclick="editComputer('${id}')" title="Editar guichê"><i class="ph ph-pencil-simple"></i></button>
        </div>
        <div class="uv-gh-acoes">
            <button class="uv-btn uv-btn-acoes" onclick="_uvAbrirAcoes('${id}')" title="Ações remotas neste PC"><i class="ph ph-terminal-window"></i> Ações</button>
            <div class="uv-drop">
                <button class="uv-btn" onclick="_uvToggleDrop(event, 'uv-drop-connect')"><i class="ph ph-plugs-connected"></i> Conectar <i class="ph ph-caret-down"></i></button>
                <div class="uv-menu uv-menu-dir hidden" id="uv-drop-connect">
                    ${comp.access_any_id
                        ? `<button class="uv-menu-item" onclick="_uvConectarAnyDesk('${id}')"><i class="ph ph-desktop"></i> Conectar via AnyDesk</button>`
                        : `<button class="uv-menu-item" disabled title="Cadastre o ID do AnyDesk no Template do PC"><i class="ph ph-desktop"></i> AnyDesk <small>sem ID</small></button>`}
                    <button class="uv-menu-item" onclick="_uvEmBreve('Acesso remoto pelo sistema')"><i class="ph ph-monitor-play"></i> Acesso remoto (pelo sistema) <small>em breve</small></button>
                    ${comp.access_rdp_user ? `<button class="uv-menu-item" onclick="copyValue('${_uvJs(comp.access_rdp_user)}')"><i class="ph ph-copy"></i> Copiar usuário RDP</button>` : ''}
                </div>
            </div>
            <div class="uv-drop">
                <button class="uv-btn" onclick="_uvToggleDrop(event, 'uv-drop-manage')">Gerenciar <i class="ph ph-caret-down"></i></button>
                <div class="uv-menu uv-menu-dir hidden" id="uv-drop-manage">
                    <button class="uv-menu-item" onclick="editComputer('${id}')"><i class="ph ph-pencil-simple"></i> Editar guichê</button>
                    ${_uvTemHw(comp) ? `<button class="uv-menu-item" onclick="desvincularGuiche('${id}')"><i class="ph ph-arrow-u-up-left"></i> Desvincular equipamentos</button>` : ''}
                    <button class="uv-menu-item" onclick="_uvAbrirSenhaUnidade()"><i class="ph ph-key"></i> Senha de ações da unidade</button>
                    <button class="uv-menu-item" onclick="abrirLogsUnidade('${_uvJs(u.id)}')"><i class="ph ph-clock-counter-clockwise"></i> Histórico da unidade</button>
                </div>
            </div>
            <button class="uv-btn" onclick="_uvEmBreve('Abrir chamado')"><i class="ph ph-ticket"></i> Abrir chamado</button>
        </div>
    </div>`;
}
function _uvToggleDrop(ev, id) {
    if (ev) ev.stopPropagation();
    document.querySelectorAll('#uv-root .uv-menu').forEach(m => { if (m.id !== id) m.classList.add('hidden'); });
    document.getElementById(id)?.classList.toggle('hidden');
}
// Aviso rápido no mesmo estilo do "Copiado!" (.copy-toast)
function _uvAviso(html, ms) {
    document.querySelectorAll('#uv-root .uv-menu').forEach(m => m.classList.add('hidden'));
    document.querySelectorAll('.copy-toast').forEach(t => t.remove());
    const t = document.createElement('div');
    t.className = 'copy-toast';
    t.innerHTML = html;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms || 2200);
}
function _uvEmBreve(nome) { _uvAviso(`<i class="ph ph-info"></i> ${_uvEsc(nome)} — em desenvolvimento`); }

/* ── Conectar via AnyDesk ─────────────────────────────────────────
   O AnyDesk instalado no computador do TI registra o endereço
   "anydesk:<ID>" no Windows: abrir esse endereço abre o AnyDesk já
   chamando o PC do guichê. O navegador NÃO consegue digitar a senha
   dentro do AnyDesk (ele não deixa passar senha pelo endereço), então a
   senha vai para a área de transferência: quando o AnyDesk pedir, Ctrl+V.
   Marcando "Entrar automaticamente" no AnyDesk na 1ª vez, das próximas
   ele nem pede. O acesso fica no log e em "Último acesso" do guichê. */
async function _uvConectarAnyDesk(compId) {
    const u = _uvUnidade();
    const comp = u && (u.computers || []).find(c => c.id === compId);
    if (!comp || !comp.access_any_id) return;
    const idAny = String(comp.access_any_id).replace(/\s+/g, '');

    let senhaCopiada = false;
    if (comp.access_any_pass) {
        try { await navigator.clipboard.writeText(comp.access_any_pass); senhaCopiada = true; } catch (e) {}
    }

    // Abre o AnyDesk (link com o protocolo anydesk:)
    const a = document.createElement('a');
    a.href = 'anydesk:' + encodeURIComponent(idAny);
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();

    _uvAviso(`<i class="ph ph-desktop"></i> Abrindo AnyDesk em ${_uvEsc(comp.name)} (${_uvEsc(comp.access_any_id)})` +
        (senhaCopiada ? ' — senha copiada: cole com <b>Ctrl+V</b>' : (comp.access_any_pass ? '' : ' — sem senha cadastrada')), 6000);

    comp.ultimo_acesso = new Date().toISOString();
    if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Acesso remoto via AnyDesk', `${comp.name} (${u.name}) · ID ${comp.access_any_id}`, u.id);
    saveToStorage();
}
// Clique fora fecha os menus da tela da unidade
document.addEventListener('click', e => {
    if (e.target.closest('.uv-drop') || e.target.closest('.uv-status-wrap')) return;
    document.querySelectorAll('.uv-menu').forEach(m => m.classList.add('hidden'));
});

/* ══ DASHBOARD DA UNIDADE ══════════════════════════════════════════
   Botão "Dashboard" na faixa, ao lado dos guichês. Junta aqui tudo que é
   da UNIDADE INTEIRA — convênios atendidos, totais de equipamento e os
   contadores de alertas e de ações somando todos os guichês. Assim o
   guichê fica só com o que é dele.

   Lê os mesmos dados de sempre (u.computers, u.licenses, u.mobiles,
   u.wifis e o agente de cada PC), então vale igual pra toda unidade —
   não tem nada pra cadastrar por unidade.

   Dois cards abrem pop-up: Redes Wi-Fi (as redes da unidade) e
   Instalador de agente (os arquivos da pasta agente/ + a chave desta
   unidade). */

// Tudo que o Dashboard conta, num lugar só.
function _uvTotaisUnidade(u) {
    const comps = (u.computers || []).filter(Boolean);
    const conta = f => comps.filter(f).length;

    // Um item por convênio CADASTRADO, com quantos guichês da unidade autorizam
    const porConvenio = _conveniosOrdenados().map(c => ({
        ...c, n: comps.filter(x => Array.isArray(x.plans) && x.plans.includes(c.key)).length
    }));

    // Guichê com hardware vinculado = computador que existe de verdade.
    // Guichê vazio (desvinculado) não entra na contagem de máquinas.
    const comHw = comps.filter(_uvTemHw);
    const porTipo = { desktop: 0, notebook: 0, aio: 0 };
    comHw.forEach(c => {
        const t = c.type === 'notebook' ? 'notebook' : (c.type === 'aio' ? 'aio' : 'desktop');
        porTipo[t]++;
    });

    // Alertas e ações de TODOS os guichês. Só PC com agente instalado tem o
    // que somar — os outros não entram na conta nem como zero.
    let alertas = 0, acoes = 0, comAgente = 0;
    comps.forEach(c => {
        const ag = _uvAgenteDo(c);
        if (!ag) return;
        comAgente++;
        alertas += _uvAlertasVisiveis(_uvAlertasDo(u, c, ag)).length;   // so o que esta a mostra
        acoes   += _uvAcoesDoPC(ag).length;
    });

    return {
        guiches:       comps.length,
        computadores:  comHw.length,
        porTipo,
        porConvenio,
        convAtendidos: porConvenio.filter(c => c.n > 0).length,
        convCadastrados: porConvenio.length,
        // Leitor biométrico: guichê novo grava em per_bio; o antigo, em bio_reader
        bios:          conta(c => c.per_bio || c.bio_reader),
        webcams:       conta(c => c.per_webcam),
        impressoras:   conta(c => c.per_printer) + conta(c => c.per_label) + conta(c => c.per_thermal),
        licencas:      (u.licenses || []).filter(Boolean).length,
        celulares:     (u.mobiles  || []).filter(Boolean).length,
        wifis:         (u.wifis    || []).filter(Boolean).length,
        alertas, acoes, comAgente
    };
}

/* ── Desempenho da unidade ────────────────────────────────────────
   Responde "os equipamentos estão dando conta?". Carga alta e sustentada
   em vários guichês é o sinal de que o parque precisa de melhoria geral.

   Por PC: quando o histórico de 24h (itAgenteHist) já carregou, vale a
   MÉDIA das 24h de CPU e de memória; sem histórico, vale a leitura atual.
   Índice do PC  = média de CPU e memória, peso igual.
   Índice da unidade = média dos índices dos PCs com agente.

   PC sem agente não entra na conta (não tem como medir) — o card diz
   quantos ficaram de fora. */
const UV_DESEMPENHO_FAIXAS = [
    { ate: 50,       cls: 'folga',   rotulo: 'Folgado',  frase: 'Os equipamentos dão conta com sobra.' },
    { ate: 75,       cls: 'ok',      rotulo: 'Adequado', frase: 'Uso saudável — sem necessidade de upgrade.' },
    { ate: 90,       cls: 'aperto',  rotulo: 'Apertado', frase: 'Já trabalha perto do limite. Vale avaliar upgrade nos guichês mais carregados.' },
    { ate: Infinity, cls: 'critico', rotulo: 'Saturado', frase: 'O parque está no limite do que entrega — precisa de melhoria geral.' }
];

const _uvMedia = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

/* ── Diagnóstico de upgrade de um guichê ──────────────────────────
   O índice de carga sozinho é AMBÍGUO: 90% de uso num PC de 4 GB e num de
   16 GB pedem coisas diferentes — um é hardware curto, o outro é software
   pesado. Aqui a carga é cruzada com os números ABSOLUTOS que o agente já
   manda hoje (memTotalGB, discos, so), então nada muda nos PCs: nenhum
   campo novo, nenhuma reinstalação.

   O que NÃO entra aqui, de propósito: disco cheio e memória estourada no
   momento já são Alertas. Isto é decisão de troca/ampliação, não plantão.

   Níveis: trocar (vermelho) · atencao (amarelo) · ok (verde) */
const UV_RAM_MINIMA    = 4;     // GB — igual ou abaixo disso não dá conta
const UV_RAM_JUSTA     = 8;     // GB — dá conta, mas satura fácil
const UV_DISCO_PEQUENO = 128;   // GB — disco de sistema apertado

const UV_DIAG_VEREDITO = {
    trocar:  { rotulo: 'Precisa de melhoria', cls: 'critico' },
    atencao: { rotulo: 'Vale acompanhar',     cls: 'aperto' },
    ok:      { rotulo: 'Dá conta da rotina',  cls: 'folga' }
};

function _uvDiagnosticoPC(ag, carga, mem) {
    const motivos = [];
    let nivel = 'ok';
    // Só sobe de nível, nunca desce: o pior motivo manda no veredito
    const sobe = n => { if (n === 'trocar' || (n === 'atencao' && nivel === 'ok')) nivel = n; };

    const ram      = Number(ag.memTotalGB);
    const temRam   = Number.isFinite(ram) && ram > 0;
    const memUso   = mem == null ? null : Math.round(mem);
    const cargaPct = carga == null ? null : Math.round(carga);

    // 1. RAM — o gargalo mais comum num guichê e o mais barato de resolver
    if (temRam) {
        if (ram <= UV_RAM_MINIMA) {
            sobe('trocar');
            motivos.push({ ico: 'ph-memory', txt: `Só ${ram} GB de RAM — abaixo do mínimo para o Windows de hoje. Ampliar a memória já resolve boa parte.` });
        } else if (ram <= UV_RAM_JUSTA && memUso != null && memUso >= 85) {
            sobe('trocar');
            motivos.push({ ico: 'ph-memory', txt: `${ram} GB de RAM com ${memUso}% em uso na média — está faltando memória. Ampliar resolve sem trocar o PC.` });
        } else if (ram <= UV_RAM_JUSTA && memUso != null && memUso >= 70) {
            sobe('atencao');
            motivos.push({ ico: 'ph-memory', txt: `${ram} GB de RAM com ${memUso}% em uso na média — no limite, sem folga para crescer.` });
        } else if (memUso != null && memUso >= 90) {
            sobe('atencao');
            motivos.push({ ico: 'ph-memory', txt: `Memória em ${memUso}% na média mesmo com ${ram} GB — vale ver o que está consumindo.` });
        }
    }

    // 2. Disco de SISTEMA pequeno — limitação de hardware, diferente de
    //    disco cheio (que é limpeza e já está nos Alertas).
    const disco = (ag.discos || []).find(d => d && d.letra === 'C:') || (ag.discos || [])[0];
    const discoGB = disco ? Number(disco.totalGB) : NaN;
    if (Number.isFinite(discoGB) && discoGB > 0 && discoGB <= UV_DISCO_PEQUENO) {
        sobe('atencao');
        motivos.push({ ico: 'ph-hard-drives', txt: `Disco de sistema de só ${discoGB} GB — aperta para Windows mais programas.` });
    }

    // 3. Windows sem suporte — gatilho objetivo, não depende de carga
    const so = String(ag.so || '').trim();
    if (/Windows\s*(XP|Vista|7|8)\b/i.test(so)) {
        sobe('trocar');
        motivos.push({ ico: 'ph-windows-logo', txt: `${so} não recebe mais atualização de segurança.` });
    } else if (/Windows\s*10\b/i.test(so)) {
        sobe('atencao');
        motivos.push({ ico: 'ph-windows-logo', txt: 'Windows 10 saiu do suporte em outubro de 2025 — planejar a migração para o 11.' });
    }

    // 4. Carga alta: o que decide é se SOBRA hardware ou não.
    //    É esta combinação que desfaz a ambiguidade do índice.
    if (cargaPct != null && cargaPct >= 75) {
        if (!temRam) {
            sobe('atencao');
            motivos.push({ ico: 'ph-magnifying-glass', txt: `${cargaPct}% de uso na média. Sem a RAM total não dá para dizer se o gargalo é hardware.` });
        } else if (ram > UV_RAM_JUSTA) {
            sobe('atencao');
            motivos.push({ ico: 'ph-magnifying-glass', txt: `${cargaPct}% de uso com ${ram} GB de RAM — o hardware não parece ser o gargalo. Ver o que está rodando antes de trocar.` });
        } else {
            sobe('trocar');
            motivos.push({ ico: 'ph-trend-up', txt: `${cargaPct}% de uso na média sem folga de hardware — a máquina não dá conta da rotina.` });
        }
    }

    return { nivel, ...UV_DIAG_VEREDITO[nivel], motivos };
}

/* Médias de UM PC. Usa a janela de 24h do histórico quando ela já chegou;
   sem histórico ainda, vale a leitura atual — e aí `janela` fica false, que
   é como quem exibe sabe que não é média de verdade.
   Compartilhado pelo Dashboard (média da unidade) e pela ficha do guichê,
   pra não existirem duas contas diferentes do mesmo número. */
function _uvMediasDoPC(ag) {
    const hist = ag ? _uvHistDo(ag.chave) : null;
    let cpu = null, mem = null, janela = false;
    if (hist && hist.length) {
        cpu = _uvMedia(hist.map(p => p.c).filter(Number.isFinite));
        mem = _uvMedia(hist.map(p => p.m).filter(Number.isFinite));
        janela = cpu != null || mem != null;
    }
    if (cpu == null && Number.isFinite(Number(ag && ag.cpuPct))) cpu = Number(ag.cpuPct);
    if (mem == null && Number.isFinite(Number(ag && ag.memPct))) mem = Number(ag.memPct);
    const indice = (cpu != null && mem != null) ? (cpu + mem) / 2 : (cpu != null ? cpu : mem);
    return { cpu, mem, indice, janela };
}

// Diagnóstico de um guichê só — a ficha dele usa isto; o Dashboard faz a
// mesma coisa para todos dentro de _uvDesempenhoUnidade().
function _uvDiagnosticoDoGuiche(comp) {
    const ag = _uvAgenteDo(comp);
    if (!ag) return null;
    const m = _uvMediasDoPC(ag);
    if (m.indice == null) return null;
    return { ag, ...m, diag: _uvDiagnosticoPC(ag, m.indice, m.mem) };
}

function _uvDesempenhoUnidade(u) {
    const comps = (u.computers || []).filter(Boolean);
    const pcs = [];
    let semAgente = 0;

    comps.forEach(c => {
        const ag = _uvAgenteDo(c);
        if (!ag) { if (_uvTemHw(c)) semAgente++; return; }
        const { cpu, mem, indice, janela } = _uvMediasDoPC(ag);
        if (indice == null) return;
        pcs.push({
            nome: c.name, id: c.id, cpu, mem, indice, janela,
            ramGB: Number.isFinite(Number(ag.memTotalGB)) ? Number(ag.memTotalGB) : null,
            diag: _uvDiagnosticoPC(ag, indice, mem)
        });
    });

    const indice = _uvMedia(pcs.map(p => p.indice));
    const faixa = indice == null ? null : UV_DESEMPENHO_FAIXAS.find(f => indice < f.ate);
    return {
        pcs: pcs.sort((a, b) => b.indice - a.indice),
        semAgente,
        indice,
        faixa,
        cpu: _uvMedia(pcs.map(p => p.cpu).filter(v => v != null)),
        mem: _uvMedia(pcs.map(p => p.mem).filter(v => v != null)),
        trocar:  pcs.filter(p => p.diag.nivel === 'trocar').length,
        atencao: pcs.filter(p => p.diag.nivel === 'atencao').length
    };
}

/* Série de 24h da UNIDADE: junta o histórico de todos os PCs em faixas de
   30 min e tira a média de cada faixa. Devolve null enquanto algum
   histórico ainda está chegando (aí o gráfico mostra "Carregando"). */
function _uvSerieUnidade(u) {
    const PASSO = 30 * 60000;
    const fim = Date.now(), ini = fim - 24 * 3600 * 1000;
    const baldes = new Map();
    let algum = false, carregando = false;

    (u.computers || []).filter(Boolean).forEach(cp => {
        const ag = _uvAgenteDo(cp);
        if (!ag) return;
        const hist = _uvHistDo(ag.chave);
        if (hist == null) { carregando = true; return; }   // ainda buscando
        if (!hist.length) return;
        algum = true;
        hist.forEach(p => {
            if (!(p.t >= ini)) return;
            const k = Math.floor((p.t - ini) / PASSO);
            const b = baldes.get(k) || { c: 0, m: 0, nc: 0, nm: 0 };
            if (Number.isFinite(p.c)) { b.c += p.c; b.nc++; }
            if (Number.isFinite(p.m)) { b.m += p.m; b.nm++; }
            baldes.set(k, b);
        });
    });

    if (!algum) return carregando ? null : [];
    return [...baldes.entries()].sort((a, b) => a[0] - b[0]).map(([k, b]) => ({
        t: ini + k * PASSO + PASSO / 2,
        c: b.nc ? b.c / b.nc : 0,
        m: b.nm ? b.m / b.nm : 0
    }));
}

// Card do Dashboard. Com `onclick` vira botão e ganha a setinha de "abre algo".
function _uvDashCard({ ico, rotulo, valor, sub, cls, onclick, texto }) {
    const tag = onclick ? 'button' : 'div';
    return `<${tag} class="uv-dc ${escHTML(cls || '')}${onclick ? ' uv-dc-click' : ''}"${onclick ? ` onclick="${escHTML(onclick)}"` : ''}>
        <span class="uv-dc-ico"><i class="ph ${escHTML(ico)}"></i></span>
        <span class="uv-dc-corpo">
            <span class="uv-dc-rot">${_uvEsc(rotulo)}</span>
            <strong class="uv-dc-val${texto ? ' uv-dc-val-txt' : ''}">${_uvEsc(valor)}</strong>
            ${sub ? `<small class="uv-dc-sub">${_uvEsc(sub)}</small>` : ''}
        </span>
        ${onclick ? '<i class="ph ph-arrow-up-right uv-dc-seta"></i>' : ''}
    </${tag}>`;
}

/* Card 1 de "Equipamentos da unidade": quantas máquinas tem, por tipo, e o
   desempenho médio delas. Notebook e All in One só aparecem se existirem. */
function _uvCardComputadores(u, t) {
    const d = _uvDesempenhoUnidade(u);

    const tipo = (rotulo, n, ico) => !n ? '' : `
        <div class="uv-tipo">
            <i class="ph ${escHTML(ico)}"></i>
            <span class="uv-tipo-n">${escHTML(n)}</span>
            <span class="uv-tipo-rot">${escHTML(rotulo)}</span>
        </div>`;
    const tipos = tipo('Desktops', t.porTipo.desktop, 'ph-desktop-tower') +
                  tipo('Notebooks', t.porTipo.notebook, 'ph-laptop') +
                  tipo('All in One', t.porTipo.aio, 'ph-monitor');

    let desempenho;
    if (!t.computadores) {
        desempenho = _uvVazio('ph-desktop-tower', 'Nenhum computador vinculado aos guichês desta unidade.');
    } else if (d.indice == null) {
        desempenho = _uvVazio('ph-chart-line', t.comAgente
            ? 'O agente ainda não enviou métricas destes PCs.'
            : 'Instale o agente nos PCs para medir o desempenho da unidade.');
    } else {
        const pct = Math.round(d.indice);
        const lista = d.pcs.map(p => {
            const v = Math.round(p.indice);
            const cls = v >= 90 ? 'critico' : (v >= 75 ? 'aperto' : (v >= 50 ? 'ok' : 'folga'));
            return `<div class="uv-desemp-pc">
                <span class="uv-desemp-nome" title="${_uvEsc(p.nome)}">${_uvEsc(p.nome)}</span>
                <span class="uv-desemp-tr"><span class="uv-desemp-fill uv-df-${cls}" style="width:${escHTML(v)}%"></span></span>
                <b class="uv-desemp-v">${escHTML(v)}%</b>
                <span class="uv-desemp-ram">${escHTML(p.ramGB != null ? p.ramGB + ' GB' : '—')}</span>
                <span class="uv-diag-pin uv-dt-${escHTML(p.diag.cls)}" title="${_uvEsc(p.diag.rotulo)}"></span>
            </div>`;
        }).join('');

        // Diagnóstico: só os PCs que pedem alguma coisa, pior primeiro
        const ordem = { trocar: 0, atencao: 1 };
        const pedem = d.pcs.filter(p => p.diag.nivel !== 'ok')
            .sort((a, b) => ordem[a.diag.nivel] - ordem[b.diag.nivel]);
        const diagLista = pedem.map(p => `
            <div class="uv-diag uv-diag-${escHTML(p.diag.cls)}">
                <div class="uv-diag-top">
                    <strong>${_uvEsc(p.nome)}</strong>
                    <span class="uv-desemp-tag uv-dt-${escHTML(p.diag.cls)}">${escHTML(p.diag.rotulo)}</span>
                </div>
                ${p.diag.motivos.map(m => `<div class="uv-diag-motivo"><i class="ph ${escHTML(m.ico)}"></i><span>${_uvEsc(m.txt)}</span></div>`).join('')}
            </div>`).join('');
        const diagnostico = `
            <div class="uv-diag-bloco">
                <div class="uv-desemp-lista-tit">Diagnóstico de upgrade
                    <small>${escHTML(d.trocar ? `${d.trocar} precisa de melhoria` : '')}${d.trocar && d.atencao ? ' · ' : ''}${escHTML(d.atencao ? `${d.atencao} para acompanhar` : '')}${!d.trocar && !d.atencao ? 'nenhum PC pedindo melhoria' : ''}</small>
                </div>
                ${pedem.length ? diagLista : `<div class="uv-alerta-ok"><i class="ph ph-check-circle"></i> Todos os ${escHTML(d.pcs.length)} PC(s) medidos dão conta da rotina.</div>`}
                ${d.semAgente ? `<p class="uv-nota">${escHTML(d.semAgente)} PC(s) sem agente não entram no diagnóstico — instale o agente neles para serem avaliados.</p>` : ''}
            </div>`;
        desempenho = `
            <div class="uv-desemp-topo">
                <div class="uv-desemp-aro uv-da-${escHTML(d.faixa.cls)}">
                    <strong>${escHTML(pct)}%</strong>
                    <small>de uso</small>
                </div>
                <div class="uv-desemp-txt">
                    <span class="uv-desemp-tag uv-dt-${escHTML(d.faixa.cls)}">${escHTML(d.faixa.rotulo)}</span>
                    <p>${escHTML(d.faixa.frase)}</p>
                    <small>Média de ${escHTML(d.pcs.length)} PC(s) com agente${escHTML(d.semAgente ? ` · ${d.semAgente} sem agente ficaram de fora` : '')}</small>
                </div>
            </div>
            <div class="uv-met-grid uv-met-grid-2">
                ${_uvBarra('CPU média', d.cpu == null ? null : Math.round(d.cpu))}
                ${_uvBarra('Memória média', d.mem == null ? null : Math.round(d.mem))}
            </div>
            <div class="uv-desemp-graf">
                <div class="uv-graf-leg"><span class="cpu">CPU</span><span class="mem">Memória</span></div>
                ${_uvGrafico(_uvSerieUnidade(u))}
            </div>
            <div class="uv-desemp-lista">
                <div class="uv-desemp-lista-tit">Por guichê <small>uso · RAM · situação</small></div>
                ${lista}
            </div>
            ${diagnostico}`;
    }

    return `<div class="uv-card uv-dash-pcs">
        <div class="uv-card-title">Computadores da unidade <small>${escHTML(t.computadores)} com hardware vinculado</small></div>
        ${tipos ? `<div class="uv-tipos">${tipos}</div>` : ''}
        <div class="uv-desemp">
            <div class="uv-desemp-tit">Desempenho <small>média das últimas 24h</small></div>
            ${desempenho}
        </div>
    </div>`;
}

// Card 2: o resto dos totais de todos os guichês
function _uvCardOutrosEquip(t) {
    // Só aparece o que a unidade tem (valor 0 não entra); sem nada, o card some.
    // O Wi-Fi não entra aqui: tem tela própria (botão de Wi-Fi da barra da unidade).
    const lista = [
        { ico: 'ph-fingerprint',   rotulo: 'Leitores biométricos', valor: t.bios,        sub: 'nos guichês' },
        { ico: 'ph-webcam',        rotulo: 'Webcams',              valor: t.webcams,     sub: 'nos guichês' },
        { ico: 'ph-printer',       rotulo: 'Impressoras',          valor: t.impressoras, sub: 'comum, etiqueta e térmica' },
        { ico: 'ph-certificate',   rotulo: 'Licenças',             valor: t.licencas,    sub: 'de software' },
        { ico: 'ph-device-mobile', rotulo: 'Celulares',            valor: t.celulares,   sub: 'da unidade' }
    ].filter(c => Number(c.valor) > 0);
    if (!lista.length) return '';
    const cards = lista.map(_uvDashCard).join('');
    return `<div class="uv-card">
        <div class="uv-card-title">Outros equipamentos <small>todos os guichês somados</small></div>
        <div class="uv-dc-grid uv-dc-grid-2">${escHTML(cards)}</div>
    </div>`;
}

/* Card compacto de convênios — fica embaixo de "Outros equipamentos", na
   coluna da direita. Só os que algum guichê da unidade atende, com quantos
   guichês autorizam cada um; o total vai no subtítulo e clicar num chip abre o
   cadastro dele (nome e cor). */
function _uvCardConvenios(t) {
    // Só os convênios que algum guichê da unidade atende. Nenhum? Fica só o
    // título com o botão Adicionar (cadastrar também dá em Configurações › Convênios).
    const tiles = t.porConvenio.filter(c => c.n > 0).map(c => _uvTileConvenio(c, {
        n: c.n,
        onclick: `_uvAbrirConvenio('${_uvJs(c.key)}')`,
        title: `${c.n} guichê(s) desta unidade atendem ${c.nome} — clique para editar nome/cor`
    })).join('');
    return `<div class="uv-card uv-dash-conv${tiles ? '' : ' uv-dash-conv-vazio'}">
        <div class="uv-card-title">Convênios atendidos
            ${tiles ? `<small>${escHTML(t.convAtendidos)} de ${escHTML(t.convCadastrados)}</small>` : ''}
            <button class="uv-btn uv-btn-sm uv-conv-add" onclick="_uvAbrirConvenio()" title="Cadastrar um convênio novo"><i class="ph ph-plus"></i> Adicionar</button>
        </div>
        ${tiles ? `<div class="uv-cvt-grid">${tiles}</div>` : ''}
    </div>`;
}

// Alertas + ações + instalador do agente — último card da coluna da direita
function _uvCardMonitoramento(t) {
    const cards =
        _uvDashCard({
            ico: 'ph-bell-ringing', rotulo: 'Alertas', valor: t.alertas,
            sub: t.comAgente ? `somando ${t.comAgente} PC(s) com agente` : 'nenhum PC com agente ainda',
            cls: t.alertas ? 'uv-dc-alerta' : 'uv-dc-ok'
        }) +
        _uvDashCard({
            ico: 'ph-terminal-window', rotulo: 'Ações remotas', valor: t.acoes,
            sub: 'enviadas nos últimos 30 dias', cls: 'uv-dc-acoes'
        }) +
        _uvDashCard({
            // Só primeira instalação: PC já instalado se atualiza pela ação
            // "Atualizar agente", então aqui não se fala em desatualizado.
            ico: 'ph-download-simple', rotulo: 'Instalador de agente', valor: `v${AGENTE_VERSAO}`, texto: true,
            sub: 'primeira instalação no PC', cls: 'uv-dc-agente', onclick: '_uvAbrirInstalador()'
        });
    return `<div class="uv-card">
        <div class="uv-card-title">Agente e monitoramento <small>todos os guichês somados</small></div>
        <div class="uv-dc-grid uv-dc-grid-2">${cards}</div>
    </div>`;
}

/* Duas colunas: Computadores manda na altura e os três cards da direita
   (Outros equipamentos, Convênios, Agente e monitoramento) dividem essa
   mesma altura entre si — quem não couber rola por dentro do card. */
function _uvHtmlDashboard(u) {
    const t = _uvTotaisUnidade(u);
    return `
    <div class="uv-dash">
        <div class="uv-dash-equip">
            ${_uvCardComputadores(u, t)}
            <div class="uv-dash-col">
                ${_uvCardOutrosEquip(t)}
                ${_uvCardConvenios(t)}
                ${_uvCardMonitoramento(t)}
            </div>
        </div>
    </div>`;   // logs da unidade: tela própria, no botão de Logs da barra
}

/* ── Card grande com abas ─────────────────────────────────────── */
function _uvHtmlAbas(u, comp) {
    const abas = UV_ABAS.map(a => `<button class="uv-tab ${a.id === _uvAba ? 'active' : ''}" onclick="_uvSelecionarAba('${escJSAttr(a.id)}')">${escHTML(a.rotulo)}</button>`).join('');
    let corpo;
    // Celulares é da unidade; as demais abas, do guichê. Wi-Fi saiu daqui
    // pro pop-up do Dashboard (é da unidade, não do guichê).
    if (_uvAba === 'celulares') corpo = _uvAbaCelulares(u);
    else if (!comp) corpo = _uvVazio('ph-desktop-tower', 'Selecione ou cadastre um guichê.');
    else corpo = ({
        geral: _uvAbaGeral, hardware: _uvAbaHardware, perif: _uvAbaPerif, perifericos: _uvAbaPerifericos, status: _uvAbaStatus,
        sistema: _uvAbaSistema, acessos: _uvAbaAcessos
    }[_uvAba] || _uvAbaGeral)(u, comp);
    return `<div class="uv-card uv-card-tabs"><div class="uv-tabs">${abas}</div><div class="uv-tab-body">${corpo}</div></div>`;
}

function _uvPainel(titulo, conteudo, acaoHtml) {
    return `<div class="uv-panel"><div class="uv-panel-head"><h4>${_uvEsc(titulo)}</h4>${acaoHtml || ''}</div>${conteudo}</div>`;
}

// Link do WhatsApp: número com DDD vira wa.me/55DDDNÚMERO
function _uvLinkWhats(numero) {
    let d = String(numero || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.length <= 11) d = '55' + d;
    return 'https://wa.me/' + d;
}
function _uvData(iso) {
    if (!iso) return '';
    const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(iso + 'T00:00:00') : new Date(iso);
    return isNaN(d) ? String(iso) : d.toLocaleDateString('pt-BR');
}
function _uvIndiceTemplate(tpl) { return (modelSettings.compPresets || []).indexOf(tpl); }

function _uvAbaGeral(u, comp) {
    const tpl = _uvTemplateDo(comp);
    const tipos = { desktop: 'Desktop', notebook: 'Notebook', aio: 'All in One' };
    const zap = _uvLinkWhats(u.whatsapp);
    const zapHtml = zap
        ? `<a class="uv-a uv-a-zap" href="${_uvEsc(zap)}" target="_blank" rel="noopener"><i class="ph ph-whatsapp-logo"></i>${_uvEsc(u.whatsapp)}</a>`
        : `<button class="uv-a" onclick="editUnit('${_uvJs(u.id)}')">cadastrar número</button>`;
    // Último acesso vem do agente de acesso remoto (comp.ultimo_acesso) — por enquanto ninguém grava
    const ultAcesso = comp.ultimo_acesso ? _uvEsc(new Date(comp.ultimo_acesso).toLocaleString('pt-BR')) : '<i class="uv-vazio">automático (agente de acesso)</i>';
    // Com o agente instalado, IPv4 / MAC / formatação vêm do próprio PC
    // (automático); sem ele, vale o que foi digitado no Template.
    const ag = _uvAgenteDo(comp);
    const online = _uvAgenteOnline(ag);
    const situacao = ag
        ? `<span class="uv-online ${online ? 'on' : 'off'}"><span class="uv-dot"></span>${online ? 'Online' : 'Offline'}</span> <small class="uv-vazio">visto ${_uvEsc(_uvHa(ag.visto))}</small>`
        : '<i class="uv-vazio">agente não instalado</i>';
    const formatacao = (tpl && tpl.ultima_formatacao) ? _uvData(tpl.ultima_formatacao) : (ag && ag.instaladoEm ? _uvData(ag.instaladoEm) : '');
    const info =
        _uvLinha('Nome do guichê', comp.name) +
        _uvLinha('Situação', situacao, true) +
        _uvLinha('Tipo', tipos[comp.type] || comp.type || '') +
        _uvLinha('Modelo', comp.hw_model) +
        _uvLinha('Sistema', [comp.os, comp.os_arch].filter(Boolean).join(' · ')) +
        _uvLinha('Windows', comp.license ? (comp.license === 'original' ? 'Original' : 'Não genuíno') : '') +
        _uvLinha('AnyDesk ID', comp.access_any_id) +
        _uvLinha('IPv4', (ag && ag.ipv4) || (tpl && tpl.net_ipv4)) +
        _uvLinha('MAC', (ag && ag.mac) || (tpl && tpl.net_mac)) +
        _uvLinha('Usuário logado', ag && ag.usuario) +
        _uvLinha('Último acesso', ultAcesso, true) +
        _uvLinha('Última formatação', formatacao) +
        _uvLinha('WhatsApp', zapHtml, true);

    const idxTpl = tpl ? _uvIndiceTemplate(tpl) : -1;
    const local =
        _uvLinha('Unidade', `<button class="uv-a" onclick="editUnit('${_uvJs(u.id)}')" title="Editar unidade">${_uvEsc(u.name)}</button>`, true) +
        _uvLinha('Guichê', comp.name) +
        _uvLinha('Template', idxTpl > -1
            ? `<button class="uv-a" onclick="openInlineForm('compPreset', ${escHTML(idxTpl)})" title="Editar / atualizar o Template">${_uvEsc(tpl.serial || tpl.name)}<i class="ph ph-pencil-simple"></i></button>`
            : '', true) +
        _uvLinha('Entrada no estoque', tpl && tpl.dataEntrada ? _uvData(tpl.dataEntrada) : '');

    /* Esquerda: Informações do PC e, logo abaixo, o Diagnóstico de upgrade —
       o diagnóstico é lido a partir do hardware que está acima dele, então
       os dois juntos contam a mesma história. Direita: Localização e
       Convênios, que são do guichê e não da máquina. */
    return `<div class="uv-two">
        <div class="uv-stack">
            ${_uvPainel('Informações do PC', info)}
            ${_uvPainelDiagnostico(comp)}
        </div>
        <div class="uv-stack">
            ${_uvPainel('Localização', local)}
            ${_uvPainelConveniosGuiche(u, comp)}
        </div>
    </div>`;
}

/* Diagnóstico de upgrade DESTE PC. É o mesmo cálculo do Dashboard
   (_uvDiagnosticoPC), só que de um guichê — antes só dava pra ver no
   Dashboard, que é justamente onde não se está olhando o guichê. */
function _uvPainelDiagnostico(comp) {
    const r = _uvDiagnosticoDoGuiche(comp);
    if (!r) {
        return _uvPainel('Diagnóstico de upgrade',
            _uvVazio('ph-chart-line', 'Precisa do agente instalado neste PC para avaliar.'));
    }
    const { diag } = r;
    const ram = Number(r.ag.memTotalGB);
    const resumo = [
        Number.isFinite(ram) && ram > 0 ? `${ram} GB de RAM` : null,
        r.indice != null ? `${Math.round(r.indice)}% de uso${r.janela ? ' na média de 24h' : ' agora'}` : null
    ].filter(Boolean).join(' · ');

    const corpo = `
        <div class="uv-diag-head">
            <span class="uv-desemp-tag uv-dt-${escHTML(diag.cls)}">${escHTML(diag.rotulo)}</span>
            ${resumo ? `<small>${_uvEsc(resumo)}</small>` : ''}
        </div>
        ${diag.motivos.length
            ? diag.motivos.map(mo => `<div class="uv-diag-motivo"><i class="ph ${escHTML(mo.ico)}"></i><span>${_uvEsc(mo.txt)}</span></div>`).join('')
            : `<div class="uv-alerta-ok"><i class="ph ph-check-circle"></i> Este PC dá conta da rotina — nada a trocar ou ampliar.</div>`}
        ${r.janela ? '' : '<p class="uv-nota">Baseado na leitura atual: a média de 24h ainda está sendo juntada.</p>'}`;
    return _uvPainel('Diagnóstico de upgrade', corpo);
}

/* Convênios que ESTE guichê atende. O total da unidade fica no Dashboard;
   aqui é a autorização do guichê, que é onde ela é cadastrada (Editar
   guichê › Autorizações). */
function _uvPainelConveniosGuiche(u, comp) {
    const meus = _conveniosDoGuiche(comp);
    const editar = `<button class="uv-btn uv-btn-sm" onclick="editComputer('${_uvJs(comp.id)}')" title="Editar as autorizações deste guichê"><i class="ph ph-pencil-simple"></i> Alterar</button>`;
    const corpo = meus.length
        ? `<div class="uv-cvt-grid">${meus.map(c => _uvTileConvenio(c)).join('')}</div>`
        : _uvVazio('ph-identification-badge', 'Este guichê não atende nenhum convênio ainda.');
    return _uvPainel(`Convênios atendidos${meus.length ? ` (${meus.length})` : ''}`, corpo, editar);
}

// Status do guichê (aba própria, depois do Wi-Fi)
function _uvAbaStatus(u, comp) {
    const tpl = _uvTemplateDo(comp);
    const st = comp.status || 'ativo';
    const faltas = tpl && typeof _faltasDoTemplate === 'function' ? _faltasDoTemplate(tpl) : [];
    const selos = [
        comp.per_thermal ? '<span class="uv-tag uv-tag-red">Servidor Unisenhas</span>' : '',
        comp.per_tv ? '<span class="uv-tag uv-tag-purple">Painel de senhas</span>' : ''
    ].join('');
    const status =
        _uvLinha('Status do guichê', `<span class="status-badge status-${escHTML(st)}">${_uvEsc(getStatusLabel(st))}</span>`, true) +
        _uvLinha('Equipamento', _uvTemHw(comp) ? 'Montado' : 'Guichê vazio') +
        _uvLinha('Template', tpl ? (tpl.serial || tpl.name) : '') +
        _uvLinha('Pendências do Template', Array.isArray(faltas) && faltas.length ? faltas.map(_uvEsc).join('<br>') : (tpl ? 'Nenhuma' : ''), true) +
        (selos ? _uvLinha('Função', selos, true) : '');
    return _uvPainel('Status', status);
}

/* Hardware: o Modelo da máquina é o título; abaixo, um bloco por peça.
   RAM, armazenamento e monitor podem ter mais de uma (o Template junta as
   peças com " + " em hw_ram/hw_disk/hw_monitor) — cada uma vira um bloco
   próprio (Memória RAM 1, Memória RAM 2...). Sempre aparecem pelo menos 2
   blocos desses; o que não tiver fica cinza, "Não informado". */
function _uvAbaHardware(u, comp) {
    const partes = s => String(s || '').split(' + ').map(x => x.trim()).filter(Boolean);
    const bloco = (ico, rot, val) => `
        <div class="uv-spec ${val ? '' : 'uv-spec-vazio'}">
            <span class="uv-spec-ico"><i class="ph ${escHTML(ico)}"></i></span>
            <span class="uv-spec-txt"><small>${_uvEsc(rot)}</small><strong>${val ? _uvEsc(val) : 'Não informado'}</strong></span>
        </div>`;
    // Blocos numerados: mínimo `min`, ou quantos houver
    const serie = (ico, nomes, lista, min) => {
        const n = Math.max(min, lista.length);
        let h = '';
        for (let i = 0; i < n; i++) h += bloco(ico, nomes(i), lista[i]);
        return h;
    };
    const monitores = partes(comp.hw_monitor);
    const rams = partes(comp.hw_ram);
    const discos = partes(comp.hw_disk);
    const blocos =
        bloco('ph-circuitry', 'Placa-mãe', comp.hw_mobo) +
        bloco('ph-cpu', 'Processador', comp.hw_cpu) +
        serie('ph-memory', i => `Memória RAM ${i + 1}`, rams, 2) +
        serie('ph-hard-drives', i => `Armazenamento ${i + 1}`, discos, 2) +
        serie('ph-monitor', i => i === 0 ? 'Monitor' : `${i + 1}º Monitor`, monitores, 2) +
        bloco('ph-graphics-card', 'Placa de vídeo', comp.hw_gpu) +
        bloco('ph-network', 'Placa de rede (Ethernet)', comp.hw_nic) +
        bloco('ph-cards', 'Placa PCI', comp.hw_pci);
    const aviso = _uvTemHw(comp) ? '' : '<p class="uv-nota uv-nota-topo">Guichê sem hardware vinculado — edite o guichê e escolha um Template do Estoque.</p>';
    const titulo = `<div class="uv-hw-titulo"><i class="ph ph-desktop"></i><div><small>Modelo</small><h4>${comp.hw_model ? _uvEsc(comp.hw_model) : 'Não informado'}</h4></div></div>`;
    return `${aviso}${titulo}<div class="uv-spec-grid">${blocos}</div>`;
}

const _UV_CONEXAO = {
    usb: ['USB', 'bg-usb'], network: ['REDE', 'bg-net'], shared: ['COMPART.', 'bg-shared'],
    hdmi: ['HDMI', 'bg-hdmi'], vga: ['VGA', 'bg-vga'], chromecast: ['CHROMECAST', 'bg-chromecast']
};
// Um cartão de periférico do guichê (modelo + conexão + IP/origem)
function _uvCardPerif(comp, type, sempre) {
    const f = PERIF_FIELD[type];
    const modelo = comp[f];
    if (!modelo && !sempre) return '';
    const t = comp[f + '_type'];
    const cx = modelo ? _UV_CONEXAO[t] : null;
    const extra = !modelo ? '' : ((t === 'network' || t === 'chromecast') && comp['ip_' + type] ? `<span class="ip-display">${_uvEsc(comp['ip_' + type])}</span>`
        : (t === 'shared' && comp['host_' + type] ? `<span class="host-display">De: ${_uvEsc(comp['host_' + type])}</span>` : ''));
    return `<div class="uv-perif ${modelo ? '' : 'uv-perif-vazio'}">
        <i class="ph ${escHTML(TIPO_ICON[type] || 'ph-plug')} uv-perif-ico"></i>
        <div class="uv-perif-info"><small>${_uvEsc(TIPO_LABEL[type] || type)}</small><strong>${modelo ? _uvEsc(modelo) : 'Não possui'}</strong></div>
        <div class="uv-perif-cx">${cx ? `<span class="conn-badge ${escHTML(cx[1])}">${escHTML(cx[0])}</span>` : ''}${extra}</div>
    </div>`;
}

// Impressoras: impressora, etiquetadora e térmica
function _uvAbaPerifericos(u, comp) {
    const cards = ['printer', 'label', 'thermal'].map(t => _uvCardPerif(comp, t, false)).join('');
    return cards ? `<div class="uv-perif-grid">${cards}</div>` : _uvVazio('ph-printer', 'Nenhuma impressora neste guichê.');
}

// Periféricos do GUICHÊ: webcam, leitor biométrico e leitor de cartão (e TV
// do painel, se houver). Vêm do Estoque pelo mesmo seletor e ficam no guichê
// mesmo quando o PC/Template é trocado.
function _uvAbaPerif(u, comp) {
    // Guichê salvo com o leitor em texto solto (versão anterior): mostra igual
    const c = (!comp.per_bio && comp.bio_reader) ? { ...comp, per_bio: comp.bio_reader, per_bio_type: 'usb' } : comp;
    const cards = _uvCardPerif(c, 'webcam', true) + _uvCardPerif(c, 'bio', true) +
                  _uvCardPerif(c, 'card', true) + _uvCardPerif(c, 'tv', false);
    return `<div class="uv-perif-grid">${cards}</div>`;
}

function _uvAbaSistema(u, comp) {
    const so =
        _uvLinha('Sistema operacional', comp.os) + _uvLinha('Arquitetura', comp.os_arch) +
        _uvLinha('Licença do Windows', comp.license ? (comp.license === 'original' ? '<span class="license-badge lic-original">Original</span>' : '<span class="license-badge lic-pirata">Não Genuíno</span>') : '', true);
    const lics = (u.licenses || []).filter(l => l && (l.computer === comp.name || !l.computer));
    const lista = lics.length ? lics.map(l => `
        <div class="uv-lic">
            <div><strong>${_uvEsc(l.software || '—')}</strong><small>${_uvEsc(l.type || '')}${l.computer ? '' : ' · uso geral da unidade'}</small></div>
            <div class="uv-lic-key">${l.key ? _uvSenha(l.key) : '<i class="uv-vazio">sem chave</i>'}</div>
            <div class="uv-lic-val">${l.expiry ? 'Validade: ' + _uvEsc(formatDate(l.expiry)) : ''}</div>
        </div>`).join('') : _uvVazio('ph-certificate', 'Nenhuma licença atribuída a este guichê.');
    return `<div class="uv-two">${_uvPainel('Sistema', so)}${_uvPainel('Licenças de software', lista)}</div>`;
}

// Acessos: um cartão por tipo (guichê, AnyDesk, RDP)
function _uvCampoAcesso(rotulo, valor, secreto) {
    let corpo;
    if (!valor) corpo = '<i class="uv-vazio">não cadastrado</i>';
    else if (secreto) corpo = _uvSenha(valor);
    else corpo = `<span class="uv-acc-val">${_uvEsc(valor)}</span>
        <button class="btn-mini btn-mini-copy" onclick="copyValue('${_uvJs(valor)}')" title="Copiar"><i class="ph ph-copy"></i></button>`;
    return `<div class="uv-acc-campo"><small>${_uvEsc(rotulo)}</small><div class="uv-acc-linha">${corpo}</div></div>`;
}
function _uvAbaAcessos(u, comp) {
    const card = (cls, ico, titulo, campos) => `
        <div class="uv-acc ${escHTML(cls)}">
            <div class="uv-acc-head"><span class="uv-acc-ico"><i class="ph ${escHTML(ico)}"></i></span><h4>${escHTML(titulo)}</h4></div>
            ${campos}
        </div>`;
    return `<div class="uv-acc-grid">
        ${card('uv-acc-pc',   'ph-lock-key',        'Guichê', _uvCampoAcesso('Senha do Windows', comp.access_pc_pass, true))}
        ${card('uv-acc-any',  'ph-desktop',         'AnyDesk', _uvCampoAcesso('ID', comp.access_any_id) + _uvCampoAcesso('Senha', comp.access_any_pass, true))}
        ${card('uv-acc-rdp',  'ph-terminal-window', 'Área de Trabalho Remota (RDP)', _uvCampoAcesso('Usuário', comp.access_rdp_user) + _uvCampoAcesso('Senha', comp.access_rdp_pass, true))}
    </div>
    <p class="uv-nota">Os acessos seguem o Template do PC — para trocar, edite o guichê ou o Template.</p>`;
}

// Máscaras dos campos novos (WhatsApp da unidade, MAC do Template)
function _mascaraTelefone(el) {
    const d = el.value.replace(/\D/g, '').slice(0, 11);
    let v = d;
    if (d.length > 2)  v = `(${d.slice(0, 2)}) ${d.slice(2)}`;
    if (d.length > 3)  v = `(${d.slice(0, 2)}) ${d.slice(2, 3)} ${d.slice(3)}`;
    if (d.length > 7)  v = `(${d.slice(0, 2)}) ${d.slice(2, 3)} ${d.slice(3, 7)}-${d.slice(7)}`;
    el.value = v;
}
function _mascaraMac(el) {
    const h = el.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 12).toUpperCase();
    el.value = h.match(/.{1,2}/g)?.join(':') || '';
}

function _uvAbaCelulares(u) {
    const lista = (u.mobiles || []).filter(Boolean);
    const add = `<button class="uv-btn uv-btn-sm" onclick="openMobileModal()"><i class="ph ph-plus"></i> Novo celular</button>`;
    if (!lista.length) return _uvPainel('Celulares da unidade', _uvVazio('ph-device-mobile', 'Nenhum celular nesta unidade.'), add);
    const cards = lista.map(m => `
        <div class="uv-item">
            <i class="ph ph-device-mobile uv-item-ico"></i>
            <div class="uv-item-info">
                <strong>${_uvEsc(m.model || '—')}</strong>
                <small>${_uvEsc(m.user || 'sem usuário')} · ${_uvEsc(m.number || 'sem número')}</small>
                <small class="uv-item-sub">${escHTML([m.cpu && 'CPU ' + m.cpu, m.ram && 'RAM ' + m.ram, m.rom && 'ROM ' + m.rom].filter(Boolean).map(_uvEsc).join(' · '))}</small>
            </div>
            ${m.wa_temp ? '<span class="wa-badge">WhatsApp 90 Dias</span>' : ''}
            <div class="uv-item-acoes">
                <button class="uv-icon-btn" onclick="openMobileModal('${_uvJs(m.id)}')" title="Editar"><i class="ph ph-pencil-simple"></i></button>
                <button class="uv-icon-btn" onclick="desvincularMobile('${_uvJs(m.id)}')" title="Desvincular — volta pro estoque"><i class="ph ph-arrow-u-up-left"></i></button>
            </div>
        </div>`).join('');
    return _uvPainel('Celulares da unidade', `<div class="uv-list">${cards}</div>`, add);
}

/* ── Pop-up das redes Wi-Fi (card de Wi-Fi do Dashboard) ──────────
   Era uma aba do guichê, mas Wi-Fi é da unidade: agora abre daqui, com
   todas as informações de cada rede. */
function _uvAbrirWifi() {
    const u = _uvUnidade(); if (!u) return;
    invJanela({
        id: 'uv-wifi-modal', tamanho: 'g', classe: 'uv-wifi-box',
        titulo: 'Redes Wi-Fi', sub: u.name,
        fechar: "_uvFecharModal('uv-wifi-modal')",
        conteudo: _uvHtmlWifi(u),
        acoes: `
            <button class="btn-secondary" onclick="_uvFecharModal('uv-wifi-modal'); openWifiModal()"><i class="ph ph-gear"></i> Configurar redes</button>
            <button class="btn-primary" onclick="_uvFecharModal('uv-wifi-modal')">Fechar</button>`
    });
}

function _uvHtmlWifi(u) {
    const redes = (u.wifis || []).filter(Boolean);
    if (!redes.length) return _uvVazio('ph-wifi-slash', 'Nenhuma rede configurada nesta unidade.');
    return `<div class="uv-wifi-grid">${redes.map(w => `
        <div class="uv-wifi">
            <div class="uv-wifi-top">
                <span class="uv-wifi-ssid"><i class="ph ph-wifi-high"></i>${_uvEsc(w.ssid || '—')}</span>
                ${w.access ? `<span class="uv-tag ${w.access === 'Público' ? 'uv-tag-amber' : 'uv-tag-blue'}">${_uvEsc(w.access)}</span>` : ''}
            </div>
            ${_uvLinha('Provedor', w.isp)}
            ${_uvLinha('Plano', w.plan)}
            ${_uvLinha('Função', w.func)}
            ${_uvLinha('Equipamento', w.equip)}
            ${_uvLinha('Localização', w.loc)}
            ${_uvLinha('Senha', _uvSenha(w.pass), true)}
        </div>`).join('')}</div>`;
}

/* QR code do Wi-Fi: a câmera do celular lê e conecta direto. Formato padrão
   WIFI:T:WPA;S:<rede>;P:<senha>;; — o cadastro não guarda o tipo de
   segurança, então vale WPA/WPA2 (o de quase toda rede); rede sem senha
   sai como nopass. Gerado no próprio navegador pela biblioteca
   qrcode-generator (carregada no inventario.html): a senha não vai para
   nenhum servidor. */
function _uvQrWifi(w, i) {
    if (typeof qrcode !== 'function') {
        return '<span class="uv-wifi-qr-off"><i class="ph ph-qr-code"></i>QR code indisponível: o gerador não carregou (sem internet?).</span>';
    }
    const esc = v => String(v || '').replace(/([\\;,:"])/g, '\\$1');
    const texto = `WIFI:T:${w.pass ? 'WPA' : 'nopass'};S:${esc(w.ssid)};${w.pass ? `P:${esc(w.pass)};` : ''};`;
    try {
        if (qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];   // rede com acento
        const qr = qrcode(0, 'M');
        qr.addData(texto);
        qr.make();
        return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true,
            title: { text: `QR code da rede ${w.ssid || ''}`, id: `uv-qr-tit-${i}` } });
    } catch (e) {
        return '<span class="uv-wifi-qr-off"><i class="ph ph-qr-code"></i>Não foi possível gerar o QR code desta rede.</span>';
    }
}

/* Tela de Wi-Fi da unidade (botão de Wi-Fi da barra): um cartão por rede,
   com os dados e o QR code para conectar. Cadastrar e editar continuam no
   pop-up de sempre (openWifiModal). */
function _uvHtmlWifiTela(u) {
    const redes = (u.wifis || []).filter(Boolean);
    const cab = `<div class="uv-card-title">Redes Wi-Fi <small>${escHTML(redes.length)} ${redes.length === 1 ? 'rede' : 'redes'}</small>
            <button class="uv-btn uv-btn-sm uv-wifi-config" onclick="openWifiModal()"><i class="ph ph-gear"></i> Configurar redes</button>
        </div>`;
    if (!redes.length) {
        return `<div class="uv-card uv-wifi-tela">${cab}
            ${_uvVazio('ph-wifi-slash', 'Nenhuma rede Wi-Fi cadastrada nesta unidade. Use "Configurar redes" para cadastrar.')}
        </div>`;
    }
    return `<div class="uv-card uv-wifi-tela">${cab}
        <div class="uv-wifi-cards">${redes.map((w, i) => `
            <article class="uv-wifi-card">
                <div class="uv-wifi-card-top">
                    <span class="uv-wifi-card-ico"><i class="ph ph-wifi-high"></i></span>
                    <span class="uv-wifi-card-nome"><strong>${_uvEsc(w.ssid || '—')}</strong>${w.func ? `<small>${_uvEsc(w.func)}</small>` : ''}</span>
                    ${w.access ? `<span class="uv-tag ${w.access === 'Público' ? 'uv-tag-amber' : 'uv-tag-blue'}">${_uvEsc(w.access)}</span>` : ''}
                </div>
                <div class="uv-wifi-card-corpo">
                    <!-- Senha num bloco próprio, na largura toda do cartão: cabe a senha inteira à mostra -->
                    <div class="uv-wifi-senha">
                        <span class="uv-wifi-senha-rot">Senha</span>
                        ${w.pass ? _uvSenha(w.pass) : '<span class="uv-wifi-senha-sem">Sem senha cadastrada</span>'}
                    </div>
                    <div class="uv-wifi-card-dados">
                        ${_uvLinha('Provedor', w.isp)}
                        ${_uvLinha('Plano', w.plan)}
                        ${_uvLinha('Equipamento', w.equip)}
                        ${_uvLinha('Localização', w.loc)}
                    </div>
                    <figure class="uv-wifi-qr">
                        <div class="uv-wifi-qr-img">${_uvQrWifi(w, i)}</div>
                        <figcaption>Aponte a câmera do celular para conectar</figcaption>
                    </figure>
                </div>
            </article>`).join('')}
        </div>
    </div>`;
}

/* ── Pop-up do Instalador de agente ───────────────────────────────
   O sistema é só front-end, não tem servidor pra montar um .zip na hora:
   o pop-up entrega os arquivos da pasta agente/ um a um, mais o
   chave-publica.txt DESTA unidade (que é o que decide quais ações o PC
   aceita) e o passo a passo. */
/* Versão do agente que está na pasta agente/ deste projeto.
   ────────────────────────────────────────────────────────────────
   ATENÇÃO AO MEXER NO AGENTE: ao editar agente/lamic-agente.ps1,
   suba o $VERSAO lá E este número aqui, sempre os dois juntos.
   Os downloads do pop-up "Instalador de agente" apontam direto pros
   arquivos da pasta, então já servem a versão nova sozinhos — mas é
   daqui que sai o aviso de "PC com agente desatualizado". Se os dois
   números saírem de sincronia, ou nenhum PC aparece desatualizado
   (número velho aqui) ou todos aparecem (número novo sem o .ps1
   atualizado na pasta). */
const AGENTE_VERSAO = '4.0';

const AGENTE_ARQUIVOS = [
    { arq: 'instalar.bat',     ico: 'ph-play-circle', txt: 'Instala — é só dar duplo clique (pede administrador sozinho)' },
    { arq: 'instalar.ps1',     ico: 'ph-file-code',   txt: 'Usado pelo instalar.bat' },
    { arq: 'lamic-agente.ps1', ico: 'ph-file-code',   txt: 'O agente em si' },
    { arq: 'desinstalar.bat',  ico: 'ph-trash',       txt: 'Remove o agente do PC' },
    { arq: 'LEIA-ME.txt',      ico: 'ph-file-text',   txt: 'Manual completo' }
];

function _uvAbrirInstalador() {
    const u = _uvUnidade(); if (!u) return;

    /* O href aponta pro arquivo da pasta do projeto, não pra uma cópia:
       editar agente/lamic-agente.ps1 já faz este botão servir a versão
       nova, sem passar por aqui. */
    const arquivos = AGENTE_ARQUIVOS.map(a => `
        <a class="uv-ag-arq" href="agente/${escHTML(a.arq)}" download>
            <i class="ph ${escHTML(a.ico)} uv-ag-ico"></i>
            <span class="uv-ag-txt"><strong>${escHTML(a.arq)}</strong><small>${_uvEsc(a.txt)}</small></span>
            <i class="ph ph-download-simple uv-ag-dl"></i>
        </a>`).join('');
    const chave = acoesChaves[u.id]
        ? `<button class="uv-btn uv-btn-sm" onclick="_uvBaixarCodigo()"><i class="ph ph-key"></i> Baixar chave-publica.txt desta unidade</button>`
        : `<p class="uv-nota uv-nota-aviso"><i class="ph ph-warning"></i> Esta unidade ainda não tem senha de ações, então não tem chave.
             Sem o <b>chave-publica.txt</b> o PC só envia dados — não aceita ação remota nenhuma.
             Cadastre em <b>Gerenciar › Senha de ações da unidade</b>.</p>`;
    // Conta do agente: a mesma em todos os PCs (sem ela o agente não entra no banco)
    const conta = `<button class="uv-btn uv-btn-sm" onclick="_uvBaixarConta()"><i class="ph ph-user-circle"></i> Baixar conta-agente.txt</button>`;
    invJanela({
        id: 'uv-agente-modal', tamanho: 'm', classe: 'uv-ag-box',
        titulo: 'Instalador de agente', sub: `${u.name} · versão ${AGENTE_VERSAO}`,
        fechar: "_uvFecharModal('uv-agente-modal')",
        conteudo: `
        <div class="modal-body">
            <p class="uv-nota uv-nota-topo">Os arquivos abaixo são sempre a <b>versão mais recente (v${AGENTE_VERSAO})</b>.
                Baixe os ${escHTML(AGENTE_ARQUIVOS.length)} para uma pasta só, junte o <b>conta-agente.txt</b> e o
                <b>chave-publica.txt</b> desta unidade e leve a pasta pro PC.</p>
            <div class="uv-ag-lista">${arquivos}</div>
            <div class="uv-ag-chave">${conta} ${chave}</div>
            <hr class="uv-sep">
            <h4 class="uv-sn-tit">Passo a passo</h4>
            <ol class="uv-ag-passos">
                <li>Baixe os arquivos acima numa pasta — uma pasta <b>por unidade</b>.</li>
                <li>Baixe o <b>conta-agente.txt</b> e o <b>chave-publica.txt</b> desta unidade e coloque os dois dentro dessa pasta.</li>
                <li>Leve a pasta pro PC (pendrive, rede ou AnyDesk) e dê duplo clique em <b>instalar.bat</b> → "Sim" no pedido de administrador.</li>
                <li>Em uns 30 segundos aparece "OK" e "Acoes remotas: ATIVAS". O PC aparece no guichê no próximo envio (até 5 min).</li>
            </ol>
            <p class="uv-nota">Instalar com a chave da unidade errada não quebra nada: o sistema avisa no guichê
                ("PC com o código de OUTRA unidade"). O passo a passo completo está no <b>LEIA-ME.txt</b>.</p>
        </div>
        <div class="modal-actions">
            <button class="btn-primary" onclick="_uvFecharModal('uv-agente-modal')">Fechar</button>
        </div>`
    });
}

/* ── Agente do PC (agente/lamic-agente.ps1) ────────────────────────
   Cada PC com o agente grava itAgente/<NOME-DO-PC> a cada 5 min. O guichê
   é ligado ao PC pelo ID do AnyDesk (cadastrado no Template); se não
   houver, pelo MAC ou IPv4 do Template. */
const AGENTE_ONLINE_MIN = 12;    // sem notícia há mais que isso = offline
const _soDigitos = s => String(s || '').replace(/\D/g, '');

function _uvAgenteDo(comp) {
    if (!comp) return null;
    const tpl = _uvTemplateDo(comp);
    const any = _soDigitos(comp.access_any_id);
    const mac = String((tpl && tpl.net_mac) || '').toUpperCase();
    const ip  = String((tpl && tpl.net_ipv4) || '').trim();
    const lista = Object.entries(agenteData || {}).filter(([, a]) => a && typeof a === 'object');
    const achar = teste => { const e = lista.find(([, a]) => teste(a)); return e ? { chave: e[0], ...e[1] } : null; };
    return (any && achar(a => _soDigitos(a.anydeskId) === any))
        || (mac && achar(a => String(a.mac || '').toUpperCase() === mac))
        || (ip && achar(a => a.ipv4 === ip))
        || null;
}
function _uvAgenteOnline(ag) {
    return !!(ag && ag.visto && (Date.now() - Date.parse(ag.visto)) < AGENTE_ONLINE_MIN * 60000);
}
function _uvHa(iso) {
    if (!iso) return '';
    const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    if (min < 1) return 'agora';
    if (min < 60) return `há ${min} min`;
    const h = Math.round(min / 60);
    if (h < 48) return `há ${h} h`;
    return `há ${Math.round(h / 24)} dias`;
}

// Histórico de 24h (itAgenteHist/<PC>): lido sob demanda, guardado por 1 min
const _uvHistCache = {};
function _uvHistDo(chave) {
    const c = _uvHistCache[chave];
    if (c && (c.carregando || Date.now() - c.t < 60000)) return c.pontos || null;
    if (typeof window._get !== 'function') return null;   // Firebase ainda não pronto
    _uvHistCache[chave] = { t: Date.now(), carregando: true, pontos: c ? c.pontos : null };
    window._get(window._ref(window._db, 'itAgenteHist/' + chave)).then(s => {
        const limite = Date.now() - 24 * 3600 * 1000;
        const pontos = Object.values(s.val() || {})
            .filter(p => p && p.t)
            .map(p => ({ t: Date.parse(p.t), c: Number(p.c), m: Number(p.m) }))
            .filter(p => p.t >= limite)
            .sort((a, b) => a.t - b.t);
        _uvHistCache[chave] = { t: Date.now(), pontos };
        _uvAgendarRender();
    }).catch(() => { _uvHistCache[chave] = { t: Date.now(), pontos: [] }; });
    return c ? c.pontos : null;
}

/* Gráfico de linha — CPU e memória nas últimas 24h (guichê e Dashboard).
   Para ler sem esforço: eixo de % à esquerda (0/50/100), o valor de agora
   escrito no fim de cada linha e, passando o mouse, uma linha-guia com a
   hora e os dois números daquele momento. O SVG estica (preserveAspectRatio
   none), por isso todo texto fica em HTML por cima, nunca dentro dele. */
function _uvGrafico(pontos) {
    if (!pontos || pontos.length < 2) {
        return `<div class="uv-graf-vazio">${pontos ? 'Juntando dados — o gráfico aparece após alguns envios.' : 'Carregando…'}</div>`;
    }
    const W = 300, H = 96, fim = Date.now(), ini = fim - 24 * 3600 * 1000;
    const lim = v => Math.max(0, Math.min(100, Number(v) || 0));
    const x = t => ((t - ini) / (fim - ini) * W).toFixed(1);
    const y = v => (H - (lim(v) / 100) * H).toFixed(1);
    const linha = k => pontos.map((p, i) => `${i ? 'L' : 'M'}${x(p.t)},${y(p[k])}`).join(' ');
    const grade = [0, 25, 50, 75, 100].map(v =>
        `<line x1="0" x2="${W}" y1="${escHTML(y(v))}" y2="${escHTML(y(v))}" class="uv-graf-grade${v === 0 ? ' uv-graf-base' : ''}"/>`).join('');
    // Valor de agora no fim de cada linha; se os dois ficarem colados, abre espaço
    const ult = pontos[pontos.length - 1];
    const cpu = Math.round(lim(ult.c)), mem = Math.round(lim(ult.m));
    let topoCpu = 100 - cpu, topoMem = 100 - mem;
    const MIN = 22;   // % da altura entre os dois rótulos
    if (Math.abs(topoCpu - topoMem) < MIN) {
        const meio = (topoCpu + topoMem) / 2, cpuEmCima = topoCpu <= topoMem;
        topoCpu = meio + (cpuEmCima ? -MIN / 2 : MIN / 2);
        topoMem = meio + (cpuEmCima ? MIN / 2 : -MIN / 2);
        const desloca = Math.max(0, -Math.min(topoCpu, topoMem)) - Math.max(0, Math.max(topoCpu, topoMem) - 100);
        topoCpu += desloca; topoMem += desloca;
    }
    const dados = pontos.map(p => [p.t, Math.round(lim(p.c)), Math.round(lim(p.m))]);
    return `<div class="uv-graf-wrap">
        <div class="uv-graf-y" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
        <div class="uv-graf-plot" data-pontos='${escHTML(JSON.stringify(dados))}' data-ini="${ini}" data-fim="${escHTML(fim)}"
             onmousemove="_uvGrafHover(event, this)" onmouseleave="_uvGrafSair(this)">
            <svg class="uv-graf" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
                 aria-label="CPU e memória nas últimas 24 horas. Agora: CPU ${escHTML(cpu)}%, memória ${escHTML(mem)}%.">
                ${grade}
                <path d="${escHTML(linha('m'))}" class="uv-graf-mem"/>
                <path d="${escHTML(linha('c'))}" class="uv-graf-cpu"/>
            </svg>
            <span class="uv-graf-guia"></span>
            <span class="uv-graf-pt cpu"></span><span class="uv-graf-pt mem"></span>
            <div class="uv-graf-dica"></div>
        </div>
        <div class="uv-graf-fim" aria-hidden="true">
            <span class="cpu" style="top:${escHTML(topoCpu.toFixed(1))}%">CPU <b>${escHTML(cpu)}%</b></span>
            <span class="mem" style="top:${escHTML(topoMem.toFixed(1))}%">Memória <b>${escHTML(mem)}%</b></span>
        </div>
        <div class="uv-graf-eixo"><span>24h atrás</span><span>12h</span><span>agora</span></div>
    </div>`;
}
// Mouse sobre o gráfico: guia vertical no ponto mais próximo + hora e valores
function _uvGrafHover(ev, el) {
    const dados = el._dados || (el._dados = JSON.parse(el.dataset.pontos || '[]'));
    if (!dados.length) return;
    const r = el.getBoundingClientRect();
    const ini = Number(el.dataset.ini), fim = Number(el.dataset.fim);
    const t = ini + Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * (fim - ini);
    let p = dados[0];
    for (const d of dados) if (Math.abs(d[0] - t) < Math.abs(p[0] - t)) p = d;
    const left = Math.max(0, Math.min(100, (p[0] - ini) / (fim - ini) * 100));
    el.querySelector('.uv-graf-guia').style.left = left + '%';
    const pc = el.querySelector('.uv-graf-pt.cpu'), pm = el.querySelector('.uv-graf-pt.mem');
    pc.style.left = pm.style.left = left + '%';
    pc.style.top = (100 - p[1]) + '%';
    pm.style.top = (100 - p[2]) + '%';
    const dica = el.querySelector('.uv-graf-dica');
    const quando = new Date(p[0]).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    dica.innerHTML = `<b>${_uvEsc(quando)}</b><span class="cpu">CPU ${escHTML(p[1])}%</span><span class="mem">Memória ${escHTML(p[2])}%</span>`;
    // Perto das bordas a dica não sai do gráfico
    dica.style.left = left + '%';
    dica.style.transform = `translateX(${left < 22 ? '0' : left > 78 ? '-100%' : '-50%'})`;
    el.classList.add('uv-graf-hover');
}
function _uvGrafSair(el) { el.classList.remove('uv-graf-hover'); }

/* Medidor redondo (Métricas do guichê): o número grande no meio, o estado
   escrito embaixo com ícone — a cor nunca diz o estado sozinha. As faixas
   são as mesmas da barra de sempre (_uvBarra): 75% atenção, 90% alto.
     media   — média das 24h: um risco no anel e o número embaixo;
     inativa — PC offline: anel cinza, porque o número é do último envio. */
const UV_MEDIDOR_ESTADO = [
    { ate: 75,       cls: 'ok',      rotulo: 'Normal',  ico: 'ph-check-circle' },
    { ate: 90,       cls: 'atencao', rotulo: 'Atenção', ico: 'ph-warning' },
    { ate: Infinity, cls: 'alto',    rotulo: 'Alto',    ico: 'ph-warning-octagon' }
];
function _uvMedidor(rotulo, pct, detalhe, opts) {
    const o = opts || {};
    const tem = pct != null && pct !== '' && Number.isFinite(Number(pct));
    const v = tem ? Math.max(0, Math.min(100, Math.round(Number(pct)))) : 0;
    const est = tem ? UV_MEDIDOR_ESTADO.find(e => v < e.ate) : null;
    const R = 34, C = 2 * Math.PI * R;
    const med = (o.media == null || !tem) ? null : Math.max(0, Math.min(100, Math.round(o.media)));
    let marca = '';
    if (med != null) {
        const a = (med / 100) * 2 * Math.PI - Math.PI / 2;
        const p = r => `${(44 + r * Math.cos(a)).toFixed(1)},${(44 + r * Math.sin(a)).toFixed(1)}`;
        const [x1, y1] = p(R - 5).split(','), [x2, y2] = p(R + 5).split(',');   // curto: não encosta no número do meio
        marca = `<line class="uv-med-marca" x1="${escHTML(x1)}" y1="${escHTML(y1)}" x2="${escHTML(x2)}" y2="${escHTML(y2)}"><title>Média das últimas 24h: ${escHTML(med)}%</title></line>`;
    }
    const aria = `${rotulo}: ${tem ? v + '%' : 'sem dado'}${est ? ', ' + est.rotulo : ''}${med != null ? `, média de 24 horas ${med}%` : ''}`;
    return `<div class="uv-medidor ${escHTML(est ? 'uv-med-' + est.cls : 'uv-med-vazio')}${o.inativa ? ' uv-med-off' : ''}">
        <div class="uv-med-anel">
            <svg viewBox="0 0 88 88" role="img" aria-label="${_uvEsc(aria)}">
                <circle class="uv-med-trilho" cx="44" cy="44" r="${R}"/>
                ${tem && v > 0 ? `<circle class="uv-med-arco" cx="44" cy="44" r="${R}" stroke-dasharray="${escHTML((v / 100 * C).toFixed(1))} ${escHTML(C.toFixed(1))}" transform="rotate(-90 44 44)"/>` : ''}
                ${marca}
            </svg>
            <span class="uv-med-valor">${tem ? `${escHTML(v)}<small>%</small>` : '—'}</span>
        </div>
        <span class="uv-med-nome">${_uvEsc(rotulo)}</span>
        <span class="uv-med-estado">${est ? `<i class="ph ${escHTML(est.ico)}"></i>${escHTML(est.rotulo)}` : 'Sem dado'}</span>
        ${detalhe ? `<small class="uv-med-det">${_uvEsc(detalhe)}</small>` : ''}
        ${med != null ? `<small class="uv-med-det">média 24h: ${escHTML(med)}%</small>` : ''}
    </div>`;
}

/* Barra de métrica. `opts` é opcional:
     media   — média das 24h daquele número: sai ao lado do valor e marca um
               risquinho na barra, pra dizer se o valor de agora é o normal
               daquele PC ou um pico fora do padrão;
     inativa — PC offline: a barra fica cinza, porque o número NÃO é de
               agora, é do último envio (podem ser dias). */
function _uvBarra(rotulo, pct, detalhe, opts) {
    const o = opts || {};
    const v = Math.max(0, Math.min(100, Number(pct) || 0));
    const carga = v >= 90 ? 'uv-barra-red' : (v >= 75 ? 'uv-barra-amber' : '');
    const cls = o.inativa ? 'uv-barra-off' : carga;
    const med = (o.media == null || pct == null) ? null : Math.max(0, Math.min(100, Math.round(o.media)));
    return `<div class="uv-met">
        <div class="uv-met-top">
            <span>${escHTML(rotulo)}</span>
            <b>${escHTML(pct == null ? '—' : v + '%')}${med != null ? `<i class="uv-met-med">· 24h ${escHTML(med)}%</i>` : ''}</b>
        </div>
        <div class="uv-barra ${cls}">
            <span style="width:${escHTML(v)}%"></span>
            ${med != null ? `<em class="uv-barra-marca" style="left:${escHTML(med)}%" title="Média das últimas 24h: ${escHTML(med)}%"></em>` : ''}
        </div>
        ${detalhe ? `<small>${escHTML(detalhe)}</small>` : ''}
    </div>`;
}

function _uvHtmlMetricas(u, comp) {
    const ag = _uvAgenteDo(comp);
    if (!ag) {
        return `<div class="uv-card uv-card-metricas">
            <div class="uv-card-title">Métricas</div>
            <div class="uv-metricas-vazio">
                <div class="uv-met-linhas"><span></span><span></span><span></span><span></span></div>
                <p>${comp ? 'Agente não instalado neste PC (ou o ID do AnyDesk do Template não confere).' : 'Selecione um guichê.'}</p>
            </div>
        </div>`;
    }
    const online = _uvAgenteOnline(ag);
    const discoC = (ag.discos || []).find(d => d && d.letra === 'C:') || (ag.discos || [])[0];
    // Memória: total e o que está em uso (total - livre)
    const memUsoGB = (ag.memTotalGB != null && ag.memLivreGB != null) ? Math.round((ag.memTotalGB - ag.memLivreGB) * 10) / 10 : null;
    const memDet = ag.memTotalGB != null ? `${memUsoGB != null ? memUsoGB + ' de ' : ''}${ag.memTotalGB} GB em uso` : '';
    // Disco: total e livre
    const discoDet = discoC ? `${discoC.livreGB} GB livres de ${discoC.totalGB} GB` : '';
    // Médias de 24h deste PC. Só valem como "média" depois que o histórico
    // chega (janela); antes disso elas seriam só a leitura atual repetida.
    const m = _uvMediasDoPC(ag);
    const opts = { inativa: !online };
    // Três medidores redondos (CPU, Memória, Disco) e, embaixo, o gráfico de
    // 24h. O card tem a altura do conteúdo; offline, entra o aviso e os anéis
    // ficam cinza (.uv-med-off): os números são do último envio.
    return `<div class="uv-card uv-card-metricas${online ? '' : ' uv-met-off'}">
        <div class="uv-card-title">Métricas
            <span class="uv-online ${online ? 'on' : 'off'}"><span class="uv-dot"></span>${online ? 'Online' : 'Offline'}</span>
            <small class="uv-met-visto">${_uvEsc(_uvHa(ag.visto))}</small>
        </div>
        ${online ? '' : `<p class="uv-met-aviso"><i class="ph ph-plugs"></i> PC offline — os números abaixo são do último envio, ${_uvEsc(_uvHa(ag.visto))}.</p>`}
        <div class="uv-medidores">
            ${_uvMedidor('CPU', ag.cpuPct, '', { ...opts, media: m.janela ? m.cpu : null })}
            ${_uvMedidor('Memória', ag.memPct, memDet, { ...opts, media: m.janela ? m.mem : null })}
            ${_uvMedidor('Disco ' + (discoC ? discoC.letra : ''), discoC ? discoC.usoPct : null, discoDet, opts)}
        </div>
        <div class="uv-graf-cab"><span>Últimas 24 horas</span>
            <span class="uv-graf-leg"><span class="cpu">CPU</span><span class="mem">Memória</span></span></div>
        ${_uvGrafico(_uvHistDo(ag.chave))}
    </div>`;
}

// Alertas calculados a partir do agente (nada é gravado — só leitura)
/* Alertas calculados a partir do agente (nada é gravado — só leitura).
   Cores por categoria:
     crit    (vermelho) — crítico: PC offline, ação recusada
     hw      (amarelo)  — hardware: disco, memória, driver, tela azul,
                          desligamento inesperado, reinício (com o motivo)
     info    (azul)     — Windows não ativado, muitos dias sem reiniciar
     laranja (laranja)  — ações expiradas */
const _uvDataHora = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };

function _uvAlertasDo(u, comp, ag) {
    const al = [];
    if (!ag) return al;
    const online = _uvAgenteOnline(ag);
    const unidadeAtiva = _uvStatusUnidade(u) === 'ativa';

    /* Cada alerta leva um id ESTÁVEL e um tipo. Sem o id não há como saber
       que o alerta de agora é o mesmo de cinco minutos atrás: o texto muda
       junto com o valor ("Disco C 91% cheio" → "92% cheio") e toda leitura
       pareceria um problema novo, o que estragaria o histórico.
         tipo 'cond'   = condição do PC agora (spooler parado, agente
                         desatualizado, disco cheio). Fica FIXA no painel
                         até ser sanada; sanada, sai na hora. O que resta
                         dela é um log de "Problema resolvido".
         tipo 'evento' = aconteceu no passado (tela azul, queda). Não se
                         resolve. Aparece no painel por 24h — tempo de você
                         ver que houve — e no log fica para sempre.

       Esta função devolve TUDO, inclusive evento antigo: é ela que a
       reconciliação usa para registrar o que aconteceu enquanto ninguém
       olhava (o agente carrega 7 dias de eventos). O corte de 24h é só de
       exibição e mora em _uvAlertasVisiveis — filtrar aqui cegaria a
       reconciliação justamente para o que ela precisa ver. */

    // ── Crítico ──
    if (!online && unidadeAtiva && (comp.status || 'ativo') === 'ativo')
        al.push({ id: 'offline', tipo: 'cond', nivel: 'crit', ico: 'ph-plugs', txt: `PC offline — sem sinal ${_uvHa(ag.visto)}` });

    // ── Hardware ──
    (ag.discos || []).forEach(d => {
        if (d && d.usoPct >= 90) al.push({ id: 'disco:' + d.letra, tipo: 'cond', nivel: 'hw', ico: 'ph-hard-drives', txt: `Disco ${d.letra} ${d.usoPct}% cheio (${d.livreGB} GB livres)` });
    });
    if (online && ag.memPct >= 90) al.push({ id: 'memoria', tipo: 'cond', nivel: 'hw', ico: 'ph-memory', txt: `Memória RAM alta: ${ag.memPct}% em uso` });
    const drivers = (ag.drivers || []).filter(Boolean);
    if (drivers.length) al.push({ id: 'drivers', tipo: 'cond', nivel: 'hw', ico: 'ph-plug', txt: `Problema de driver em ${drivers.length} dispositivo(s): ${drivers.slice(0, 3).map(d => `${d.nome} (código ${d.codigo})`).join(', ')}${drivers.length > 3 ? '…' : ''}` });

    // ── Serviços vigiados (spooler de impressão e cia) ──
    // Só reclama do que está marcado pra subir sozinho: serviço em Manual
    // parado é o normal dele. Spooler parado trava a impressão do guichê,
    // então é crítico; os outros atrapalham mas não param o atendimento.
    (ag.servicos || []).forEach(s => {
        if (!s || !/^auto/i.test(s.modo || '')) return;
        if (/^running$/i.test(s.status || '')) return;
        const spooler = /spooler/i.test(s.nome || '');
        al.push({
            id: 'servico:' + (s.nome || '?'), tipo: 'cond',
            nivel: spooler ? 'crit' : 'hw',
            ico: spooler ? 'ph-printer' : 'ph-gear-six',
            txt: `${s.rotulo || s.nome} parado${spooler ? ' — este PC não imprime' : ''} (deveria iniciar sozinho)`
        });
    });

    // Eventos do Windows (últimos 7 dias). O Windows grava cada queda duas
    // vezes (eventos 41 e 6008, com segundos de diferença) — viram um alerta só.
    const eventos = (ag.eventos || []).filter(e => e && e.quando).sort((a, b) => String(b.quando).localeCompare(String(a.quando)));
    const inesperados = [];
    eventos.filter(e => e.tipo === 'inesperado').forEach(e => {
        if (!inesperados.some(x => Math.abs(Date.parse(x.quando) - Date.parse(e.quando)) < 10 * 60000)) inesperados.push(e);
    });
    // Tela azul é CRÍTICO (vermelho), com o código do erro
    eventos.filter(e => e.tipo === 'telaazul').slice(0, 3).forEach(e =>
        al.push({ id: 'telaazul:' + e.quando, tipo: 'evento', quando: e.quando, nivel: 'crit', ico: 'ph-warning-octagon', txt: `Tela azul em ${_uvDataHora(e.quando)} — ${e.detalhe}` }));
    // Tela preta: o Windows não caiu, mas travou o vídeo (LiveKernelEvent ou
    // driver de vídeo que se recuperou). Para quem está no guichê é a mesma
    // dor da tela azul, então também é crítico e também vem com o código.
    eventos.filter(e => e.tipo === 'telapreta').slice(0, 3).forEach(e =>
        al.push({ id: 'telapreta:' + e.quando, tipo: 'evento', quando: e.quando, nivel: 'crit', ico: 'ph-monitor-x', txt: `Tela preta em ${_uvDataHora(e.quando)} — ${e.detalhe}` }));
    // Serviço que caiu sozinho (evento 7031/7034 do Windows)
    eventos.filter(e => e.tipo === 'servico').slice(0, 3).forEach(e =>
        al.push({ id: 'servcaiu:' + e.quando, tipo: 'evento', quando: e.quando, nivel: 'hw', ico: 'ph-gear-six', txt: `Serviço caiu em ${_uvDataHora(e.quando)} — ${e.detalhe}` }));
    inesperados.slice(0, 3).forEach(e =>
        al.push({ id: 'queda:' + e.quando, tipo: 'evento', quando: e.quando, nivel: 'hw', ico: 'ph-lightning-slash', txt: `Desligou/reiniciou sem aviso em ${_uvDataHora(e.quando)} — queda de energia ou travamento` }));
    eventos.filter(e => e.tipo === 'reinicio' && Date.now() - Date.parse(e.quando) < 24 * 3600000).slice(0, 2).forEach(e =>
        al.push({ id: 'reinicio:' + e.quando, tipo: 'evento', quando: e.quando, nivel: 'hw', ico: 'ph-arrow-clockwise', txt: `Reiniciou/desligou em ${_uvDataHora(e.quando)} — motivo: ${e.detalhe || 'não informado'}` }));

    // ── Informativos ──
    /* Agente defasado. Não é falha do PC — é tarefa do TI: o agente não se
       atualiza sozinho, então quem instalou uma versão antiga continua com
       ela (sem os alertas novos) até alguém rodar o instalar.bat de novo. */
    if (ag.versao && String(ag.versao) !== AGENTE_VERSAO)
        al.push({ id: 'versao', tipo: 'cond', nivel: 'info', ico: 'ph-arrow-circle-up', txt: `Agente desatualizado: v${ag.versao} neste PC, v${AGENTE_VERSAO} disponível — use a ação "Atualizar o agente"` });
    /* "Agente atualizado" NÃO entra aqui. Alertas é lista de pendência:
       o que está nela é o que ainda pede mão. Uma atualização concluída é
       o DESFECHO de um alerta ("Agente desatualizado"), e desfecho mora na
       aba Ações — onde o próprio agente registra "Agente atualizado: v3.0
       para v3.3". Mostrar nos dois lugares duplicava a informação e ainda
       somava +1 no contador de Problemas, que não é o que ela é. */
    if (ag.windowsAtivado === false) al.push({ id: 'windows', tipo: 'cond', nivel: 'info', ico: 'ph-windows-logo', txt: 'Windows não ativado' });
    if (ag.ligadoDesde) {
        const dias = Math.floor((Date.now() - Date.parse(ag.ligadoDesde)) / 86400000);
        if (dias >= 15) al.push({ id: 'semreiniciar', tipo: 'cond', nivel: 'info', ico: 'ph-clock-countdown', txt: `Sem reiniciar há ${dias} dias` });
    }
    // Ações recusadas/expiradas NÃO entram aqui — são "problema de ação",
    // aparecem na aba Ações (situação de cada uma).

    // Mais graves primeiro
    const ordem = { crit: 0, hw: 1, laranja: 2, info: 3 };
    return al.sort((a, b) => ordem[a.nivel] - ordem[b.nivel]);
}

/* ── Histórico de ações remotas do PC (itAgenteCmd/<PC>) ──
   O agente responde cada ação no próprio registro e guarda 30 dias.
   Ação ainda "pendente" com mais de 10 min = expirou (PC não recebeu). */
let acoesCmds = {};
const UV_SITUACAO_ACAO = {
    ok:        { rotulo: 'Concluído', cls: 'ok',     ico: 'ph-check-circle' },   // verde
    erro:      { rotulo: 'Erro no PC', cls: 'erro',  ico: 'ph-warning' },
    recusada:  { rotulo: 'Recusado',  cls: 'erro',   ico: 'ph-x-circle' },       // vermelho, X
    expirada:  { rotulo: 'Expirado',  cls: 'espera', ico: 'ph-hourglass' },      // amarelo, ampulheta
    aguardando:{ rotulo: 'Aguardando', cls: 'info',  ico: 'ph-hourglass-medium' }
};
function _uvAcoesDoPC(ag) {
    if (!ag || !ag.chave) return [];
    const dez = 10 * 60000;
    return Object.entries(acoesCmds[ag.chave] || {})
        .filter(([, c]) => c && c.acao && c.criado)
        .map(([id, c]) => {
            let situacao;
            if (c.status === 'ok') situacao = 'ok';
            else if (c.status === 'erro') situacao = 'erro';
            else if (c.status === 'rejeitado') situacao = /expirad/i.test(c.resultado || '') ? 'expirada' : 'recusada';
            else situacao = (Date.now() - Date.parse(c.criado) > dez) ? 'expirada' : 'aguardando';
            const def = UV_ACOES.find(a => a.id === c.acao);
            return { id, ...c, situacao, rotulo: def ? def.rotulo : c.acao, ico: def ? def.ico : 'ph-lightning' };
        })
        .sort((a, b) => String(b.criado).localeCompare(String(a.criado)));
}

/* ══ HISTÓRICO DE PROBLEMAS ════════════════════════════════════════
   Os alertas de Problemas são CALCULADOS do que o agente manda — some o
   motivo, some o alerta, na hora. Isso dava uma tela sempre atual mas sem
   memória: não havia como mostrar "resolvido nas últimas 24h" nem abrir um
   histórico. Este bloco dá memória a eles.

   O próprio log é o estado — não existe um segundo lugar para
   desincronizar. Para cada alerta, o último registro diz se ele está
   'aberto' ou 'resolvido'; comparar isso com o que está calculado agora é o
   que revela as transições.

   Fica em itAlertasLog (nó próprio) e não no itLogs porque o itLogs é
   podado em 2000 registros: um disco oscilando em volta dos 90% geraria
   muitas entradas e iria empurrando os logs de atividade para fora.

   A chave de cada registro é <id>_<estado>_<minuto>, de propósito: se duas
   pessoas estiverem com o sistema aberto, as duas detectam a mesma
   transição e gravam a MESMA chave — a segunda sobrescreve a primeira em
   vez de criar um registro repetido.

   Limitação honesta: quem grava é o navegador, então as transições são
   anotadas enquanto alguém tem o módulo aberto (qualquer unidade — o
   listener do itAgente recebe todos os PCs). Se o problema aparecer e
   sumir de madrugada, com tudo fechado, ninguém viu e não há registro.
   Para não depender disso o agente teria que avaliar os alertas sozinho,
   o que duplicaria em PowerShell as regras que vivem aqui. */
let alertasLog = {};              // itAlertasLog: { <chavePC>: { <chave>: {...} } }
let _alertasLogCarregado = false; // trava: só reconcilia depois de ler o nó
const UV_ALERTA_EVENTO_H = 24;    // evento crítico fica este tempo no painel
const UV_ALERTA_HIST_DIAS = 90;   // além disso, sai do histórico detalhado

// Firebase não aceita . # $ [ ] / em chave; os ids de evento têm data ISO
const _uvChaveAlerta = s => String(s).replace(/[.#$\[\]/]/g, '_');

// Último registro de um alerta (o histórico guarda a transição, não o estado)
function _uvUltimoAlerta(chavePC, id) {
    const regs = alertasLog[chavePC] || {};
    let melhor = null;
    Object.values(regs).forEach(r => {
        if (!r || r.id !== id) return;
        if (!melhor || String(r.ts || '') > String(melhor.ts || '')) melhor = r;
    });
    return melhor;
}

function _uvGravarAlerta(chavePC, a, estado) {
    const agora = new Date();
    const minuto = Math.floor(agora.getTime() / 60000);
    const k = `${_uvChaveAlerta(a.id)}_${estado}_${minuto}`;
    window._set(window._ref(window._db, `itAlertasLog/${chavePC}/${k}`), {
        ts: agora.toISOString(), id: a.id, tipo: a.tipo || 'cond',
        nivel: a.nivel || 'hw', txt: a.txt || '', estado
    });
}

let _uvReconciliando = false;
function _uvReconciliarAlertas() {
    // Sem o histórico em mãos não dá para saber o que já estava aberto, e
    // gravar nesse estado só produz duplicata (ver o listener do itAlertasLog)
    if (!_alertasLogCarregado) return;
    if (_uvReconciliando || !window._set || !Array.isArray(inventoryData)) return;
    _uvReconciliando = true;
    try {
        inventoryData.forEach(u => {
            if (!u) return;
            (u.computers || []).forEach(comp => {
                const ag = _uvAgenteDo(comp);
                if (!ag || !ag.chave) return;
                const ativos = _uvAlertasDo(u, comp, ag);
                const vistos = {};
                ativos.forEach(a => {
                    if (!a.id) return;
                    vistos[a.id] = true;
                    const ult = _uvUltimoAlerta(ag.chave, a.id);
                    // Abriu agora, ou reabriu depois de resolvido
                    if (!ult || ult.estado === 'resolvido') {
                        _uvGravarAlerta(ag.chave, a, 'aberto');
                        /* Só EVENTO entra no log ao aparecer. Condição não:
                           ela já está visível no painel enquanto dura, e
                           registrar toda abertura encheria os Logs de
                           atividade com disco oscilando em volta dos 90%.
                           De condição interessa o desfecho, e ele vem
                           abaixo, quando é sanada. */
                        if ((a.tipo || 'cond') === 'evento') _uvLogAlerta(u, comp, a, 'aberto');
                    }
                });
                // O que estava aberto e não está mais: sanado.
                // Só CONDIÇÃO. Evento (tela azul, queda) não se resolve —
                // ele só envelhece, e anunciar isso como "resolvido" seria
                // mentira: ninguém consertou nada.
                Object.values(alertasLog[ag.chave] || {}).forEach(r => {
                    if (!r || r.estado !== 'aberto' || vistos[r.id]) return;
                    if ((r.tipo || 'cond') !== 'cond') return;
                    const ult = _uvUltimoAlerta(ag.chave, r.id);
                    if (!ult || ult.estado !== 'aberto') return;
                    _uvGravarAlerta(ag.chave, r, 'resolvido');
                    _uvLogAlerta(u, comp, r, 'resolvido');
                });
            });
        });
    } finally { _uvReconciliando = false; }
}

/* O que o painel mostra. Condição fica enquanto durar — é o que ainda
   precisa de mão. Evento sai depois de 24h: passado isso já não é notícia,
   e a memória dele está no log, que não expira. */
function _uvAlertasVisiveis(al) {
    const corte = Date.now() - UV_ALERTA_EVENTO_H * 3600000;
    return (al || []).filter(a => (a.tipo !== 'evento') || !a.quando || Date.parse(a.quando) >= corte);
}

/* Registro permanente no itLogs — a rastreabilidade que o painel não dá,
   porque o painel esquece de propósito.
     · condição sanada  → tipo 'acao', igual ao log da atualização do agente:
       aparece nos Logs de atividade E na aba Ações;
     · evento crítico   → tipo 'problema', com a data em que ACONTECEU (não
       a de agora), para o histórico ficar na ordem real dos fatos.

   A chave é determinística: duas abas abertas gravam a MESMA chave e a
   segunda sobrescreve, em vez de duplicar o registro. */
function _uvLogAlerta(u, comp, a, estado) {
    const resolvido = estado === 'resolvido';
    const quando = (!resolvido && a.quando) ? new Date(a.quando) : new Date();
    const minuto = Math.floor(quando.getTime() / 60000);
    const k = 'la' + _uvChaveAlerta(`${comp.name}_${a.id}_${estado}_${minuto}`);
    window._set(window._ref(window._db, 'itLogs/' + k), {
        ts: quando.toISOString(),
        user: 'sistema', admin: false,
        equipCode: comp.name,
        tipo: resolvido ? 'acao' : 'problema',
        acao: resolvido ? `Problema resolvido: ${a.txt}` : a.txt,
        detalhe: `${comp.name} (${u.name})`,
        unitId: u.id
    });
}

let _uvAlertaAba = 'problemas';
function _uvAbaAlerta(aba) { _uvAlertaAba = aba; _uvRender(); }

/* Histórico completo da aba Ações: junta as DUAS fontes, porque nenhuma
   das duas conta a história sozinha.
     · itAgenteCmd/<PC> — as ações que saíram daqui, com a situação que o
       agente devolveu (concluído, erro no PC, recusado, expirado);
     · itLogs com tipo 'acao' — o que acontece ANTES de a ação existir e
       por isso nunca chega no agente: senha de ações errada (com quem
       digitou) e falha ao gravar a ação no banco.
   As duas viram a mesma forma de 3 linhas e são ordenadas pelo horário,
   então a aba mostra também as tentativas que não viraram ação. */
function _uvHistoricoAcoes(u, comp, ag) {
    const contexto = `${comp.name} (${u.name})`;
    const itens = _uvAcoesDoPC(ag).map(a => {
        const extras = [];
        if (a.param) extras.push({ rot: 'Mensagem enviada', val: `"${a.param}"`, azul: true });
        if (a.resultado) extras.push({ rot: 'Resultado', val: a.resultado });
        return {
            ts: a.criado, ico: a.ico, badge: UV_SITUACAO_ACAO[a.situacao],
            titulo: `Ação remota enviada: ${a.rotulo}`,
            contexto, quem: a.por || '', extras, falha: false
        };
    });
    const chave = ag && ag.chave;
    if (chave) (invLogs || []).forEach(l => {
        if (!l || l.tipo !== 'acao' || l.equipCode !== chave) return;
        const det = String(l.detalhe || '');
        itens.push({
            ts: l.ts, badge: null, extras: [], falha: true,
            ico: /senha/i.test(l.acao || '') ? 'ph-key' : 'ph-warning',
            titulo: l.acao || '',
            contexto: det.includes(`(${u.name})`) ? det : (det ? `${contexto} · ${det}` : contexto),
            quem: l.user || ''
        });
    });
    return itens.sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')));
}

function _uvHtmlAlertas(u, comp) {
    const ag = _uvAgenteDo(comp);
    let corpo, nProb = 0, nAc = 0;
    if (!comp) corpo = _uvVazio('ph-bell-simple', 'Selecione um guichê.');
    else if (!ag) corpo = _uvVazio('ph-bell-simple', 'Instale o agente neste PC para receber alertas.');
    else {
        const al = _uvAlertasVisiveis(_uvAlertasDo(u, comp, ag));
        const hist = _uvHistoricoAcoes(u, comp, ag);
        nProb = al.length; nAc = hist.length;
        if (_uvAlertaAba === 'acoes') {
            // Mesmas 3 linhas dos Logs de atividade: o que foi feito,
            // em qual guichê (unidade), quando e por quem.
            corpo = hist.length ? `<div class="uv-acoes-hist">${hist.map(h => {
                const d = new Date(h.ts);
                return `<div class="uv-log uv-log-acao${h.falha ? ' uv-log-falha' : ''}">
                    <i class="ph ${escHTML(h.ico)}"></i>
                    <div class="uv-ah-corpo">
                        <strong>${_uvEsc(h.titulo)}${h.badge ? ` <span class="uv-ah-st uv-ah-${escHTML(h.badge.cls)}"><i class="ph ${escHTML(h.badge.ico)}"></i>${escHTML(h.badge.rotulo)}</span>` : ''}</strong>
                        <small class="uv-log-det">${_uvEsc(h.contexto)}</small>
                        ${h.extras.map(e => `<div class="uv-ah-linha">${_uvEsc(e.rot)}: ${e.azul ? `<span class="uv-ah-azul">${_uvEsc(e.val)}</span>` : _uvEsc(e.val)}</div>`).join('')}
                        <small>${isNaN(d) ? '' : _uvEsc(d.toLocaleString('pt-BR'))}${h.quem ? ' · por ' + _uvEsc(h.quem) : ''}</small>
                    </div>
                </div>`;
            }).join('')}</div>` : _uvVazio('ph-terminal-window', 'Nenhuma ação nem tentativa registrada neste PC nos últimos 30 dias.');
        } else {
            /* Só o que está pendente. Condição sanada sai na hora; evento
               sai depois de 24h. O que foi resolvido não fica aqui — fica
               no log, como "Problema resolvido: ...". */
            corpo = al.length
                ? `<div class="uv-alertas">${al.map(a => `<div class="uv-alerta uv-al-${escHTML(a.nivel)}"><i class="ph ${escHTML(a.ico)}"></i><span>${_uvEsc(a.txt)}</span></div>`).join('')}</div>`
                : `<div class="uv-alerta-ok"><i class="ph ph-check-circle"></i> Nenhum problema — tudo certo com este PC.</div>`;
        }
    }
    const aba = (id, rot, n) => `<button class="uv-al-tab ${_uvAlertaAba === id ? 'active' : ''}" onclick="_uvAbaAlerta('${escJSAttr(id)}')">${escHTML(rot)}${ag ? ` <span>${escHTML(n)}</span>` : ''}</button>`;
    /* "ver todos" segue a aba selecionada: em Problemas abre o histórico de
       problemas deste PC, em Ações abre o de ações. Um botão, dois destinos
       — é a mesma pergunta ("e o que veio antes?") feita sobre a lista que
       está na tela. */
    const verTodos = ag
        ? `<button class="uv-link" onclick="_uvAbrirHistAlertas('${_uvJs(comp.id)}')">ver todos</button>`
        : '';
    return `<div class="uv-card uv-card-alertas">
        <div class="uv-card-title">Alertas
            <div class="uv-al-tabs">${aba('problemas', 'Problemas', nProb)}${aba('acoes', 'Ações', nAc)}</div>
            ${verTodos}
        </div>
        ${corpo}
    </div>`;
}

/* Histórico completo da aba de Alertas que está aberta, com busca.
   Problemas → tudo que já abriu e fechou neste PC (sem a janela de 24h).
   Ações     → tudo que já foi enviado e tentado (sem o corte de 30 dias,
               porque os logs de tentativa não são apagados como os
               comandos do itAgenteCmd). */
let _uvHistBusca = '';
let _uvHistComp = null;
function _uvAbrirHistAlertas(compId) {
    _uvHistComp = compId; _uvHistBusca = '';
    _uvRenderHistAlertas(true);
}
function _uvBuscarHist(v) { _uvHistBusca = v; _uvRenderHistAlertas(false); }

function _uvRenderHistAlertas(abrir) {
    const u = _uvUnidade();
    const comp = u && (u.computers || []).find(c => c.id === _uvHistComp);
    if (!comp) return;
    const ag = _uvAgenteDo(comp);
    const q = _uvHistBusca.trim().toLowerCase();
    const problemas = _uvAlertaAba !== 'acoes';
    const contexto = `${comp.name} (${u.name})`;

    let linhas;
    if (problemas) {
        /* Uma linha por OCORRÊNCIA, não por transição. O histórico guarda
           "abriu" e "resolveu" separados, mas ler isso como duas entradas
           soltas obriga a pessoa a cruzar as duas na cabeça. Aqui cada
           abertura puxa a resolução que veio depois dela (a primeira
           resolução com data maior) e ganha a linha RESOLVIDO embaixo. */
        const corte = Date.now() - UV_ALERTA_HIST_DIAS * 86400000;
        const regs = Object.values((ag && alertasLog[ag.chave]) || {}).filter(Boolean);
        const resolucoes = regs.filter(r => r.estado === 'resolvido')
            .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
        linhas = regs
            .filter(r => r.estado === 'aberto' && Date.parse(r.ts) >= corte)
            .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
            .map(r => {
                const fim = resolucoes.find(x => x.id === r.id && String(x.ts) > String(r.ts));
                return {
                    ico: fim ? 'ph-check-circle' : 'ph-warning',
                    cls: fim ? 'uv-log-res' : '',
                    titulo: 'Problema: ' + (r.txt || ''),
                    contexto, quando: r.ts, quem: '',
                    resolvido: fim ? fim.ts : null
                };
            });
    } else {
        linhas = _uvHistoricoAcoes(u, comp, ag).map(h => ({
            ico: h.ico, cls: h.falha ? 'uv-log-falha' : '',
            titulo: h.titulo + (h.badge ? ` — ${h.badge.rotulo}` : ''),
            contexto: h.contexto, quando: h.ts, quem: h.quem
        }));
    }
    const filtradas = linhas.filter(x => !q || `${x.titulo} ${x.contexto} ${x.quem}`.toLowerCase().includes(q));


    const itens = filtradas.length ? filtradas.map(x => {
        const d = new Date(x.quando);
        return `<div class="uv-log ${escHTML(x.cls)}">
            <i class="ph ${escHTML(x.ico)}"></i>
            <div>
                <strong>${_uvEsc(x.titulo)}</strong>
                <small class="uv-log-det">${_uvEsc(x.contexto)}</small>
                <small>${isNaN(d) ? '' : _uvEsc(d.toLocaleString('pt-BR'))}${x.quem ? ' · por ' + _uvEsc(x.quem) : ''}</small>
                ${x.resolvido ? `<small class="uv-hist-res"><i class="ph ph-check"></i> RESOLVIDO ${_uvEsc(new Date(x.resolvido).toLocaleString('pt-BR'))}</small>` : ''}
            </div>
        </div>`;
    }).join('') : _uvVazio('ph-list-dashes', q ? 'Nada encontrado com esse texto.' : 'Nenhum registro ainda.');

    // Com o modal já aberto, troca só a lista — o campo de busca não perde o foco
    if (!abrir) {
        const alvo = document.getElementById('uv-hist-lista');
        if (alvo) { alvo.innerHTML = itens; return; }
    }
    invJanela({
        id: 'uv-hist-modal', classe: 'uv-hist-box',
        titulo: `Histórico de ${problemas ? 'problemas' : 'ações'}`, sub: comp.name,
        fechar: "_uvFecharModal('uv-hist-modal')",
        conteudo: `
        <div class="modal-body">
            <p class="uv-nota uv-nota-topo">${problemas
                ? `Tudo que abriu e foi sanado neste PC nos últimos ${UV_ALERTA_HIST_DIAS} dias — inclusive o que já saiu do painel.`
                : 'Todas as ações e tentativas registradas neste PC, incluindo senha errada e falha de envio.'}</p>
            <div class="uv-log-busca"><i class="ph ph-magnifying-glass"></i>
                <input type="text" id="uv-hist-q" placeholder="Buscar no histórico" value="${_uvEsc(_uvHistBusca)}" oninput="_uvBuscarHist(this.value)"></div>
            <div class="uv-log-lista uv-hist-lista" id="uv-hist-lista">${itens}</div>
        </div>
        <div class="modal-actions">
            <button class="btn-primary" onclick="_uvFecharModal('uv-hist-modal')">Fechar</button>
        </div>`
    });
}

/* ── Logs da unidade ────────────────────────────────────────────
   Mostra praticamente tudo que acontece dentro dos guichês da unidade.

   O filtro não é só l.unitId === u.id: boa parte dos registrarLog() do
   sistema não recebe unitId (Template de PC editado, peça trocada, status
   alterado…), e esses logs tratam justamente de equipamento que está num
   guichê daqui. Então a unidade é reconhecida por três caminhos, e basta
   um deles: unitId explícito, o nome da unidade dentro do detalhe (que é
   como quase todo log de guichê é gravado) ou o código do equipamento
   bater com o Template de PC de um guichê desta unidade. */
function _uvLogsDaUnidade(u) {
    const alvo = `(${u.name})`;
    const seriais = new Set();
    (u.computers || []).forEach(c => {
        const p = _uvTemplateDo(c);
        if (p && p.serial) seriais.add(p.serial);
        if (p && p.name) seriais.add(p.name);
        if (c && c.name) seriais.add(c.name);     // agente/ações usam o hostname
    });
    return (invLogs || []).filter(l => l && (
        l.unitId === u.id ||
        (l.detalhe && String(l.detalhe).includes(alvo)) ||
        (l.equipCode && seriais.has(l.equipCode))
    ));
}

/* Cada log vira as 3 linhas pedidas:
     1. o que foi feito                      (negrito)
     2. em qual guichê (unidade) · complemento
     3. data e hora · por quem
   A linha 2 quase sempre já está pronta no detalhe, porque registrarLog()
   grava "GUICHE01-PC (Un01 - NTO Juazeiro) · usb". Quando o detalhe não
   traz o guichê, ele é derivado do Template de PC pelo código do
   equipamento — e, sem isso, sobra o nome da unidade, nunca uma linha vazia. */
function _uvGuicheDoLog(l, u) {
    if (!l.equipCode) return '';
    const direto = (u.computers || []).find(c => c && c.name === l.equipCode);
    if (direto) return direto.name;
    const pres = (modelSettings.compPresets || []).find(p => p && (p.serial === l.equipCode || p.name === l.equipCode));
    if (pres) {
        const c = (u.computers || []).find(x => x.id === pres.compId);
        if (c) return c.name;
    }
    return '';
}
function _uvLogLinhas(l, u) {
    const detalhe = String(l.detalhe || '').trim();
    let contexto;
    /* Dois formatos já trazem a unidade e são usados como estão:
         "GUICHE01-PC (Un01 - NTO Juazeiro) · usb"   e
         "Un01 - NTO Juazeiro · usuário fulano"      (ou só o nome da unidade).
       Sem o segundo caso a linha sairia "Un01 - NTO Juazeiro · Un01 - NTO
       Juazeiro · usuário fulano", porque o cabeçalho seria somado de novo. */
    if (detalhe.includes(`(${u.name})`) || detalhe.startsWith(u.name)) {
        contexto = detalhe;
    } else {
        const g = _uvGuicheDoLog(l, u);
        const cabeca = g ? `${g} (${u.name})` : u.name;
        contexto = detalhe ? `${cabeca} · ${detalhe}` : cabeca;
    }
    return {
        titulo: l.acao || '',
        contexto,
        quando: l.ts ? new Date(l.ts).toLocaleString('pt-BR') : '',
        quem: l.user || '',
        acao: /^(Ação|Senha de ações|Erro ao executar|Falha ao enviar ação)/.test(l.acao || '') || l.tipo === 'acao'
    };
}

function _uvHtmlLogs(u) {
    // Tela própria (botão de Logs da barra da unidade): TODOS os logs da
    // unidade, não só os 30 últimos do card que ficava no guichê e no Dashboard.
    const q = _uvLogBusca.trim().toLowerCase();
    const todos = _uvLogsDaUnidade(u);
    const linhas = todos
        .map(l => _uvLogLinhas(l, u))
        .filter(x => !q || `${x.titulo} ${x.contexto} ${x.quem}`.toLowerCase().includes(q));
    const itens = linhas.length ? linhas.map(x => `
        <div class="uv-log ${x.acao ? 'uv-log-acao' : ''}">
            <i class="ph ${x.acao ? 'ph-terminal-window' : 'ph-clock-counter-clockwise'}"></i>
            <div class="uv-log-txt">
                <strong>${_uvEsc(x.titulo)}</strong>
                <small class="uv-log-det">${_uvEsc(x.contexto)}</small>
            </div>
            <small class="uv-log-quando">${_uvEsc(x.quando)}${x.quem ? `<span>por ${_uvEsc(x.quem)}</span>` : ''}</small>
        </div>`).join('') : _uvVazio('ph-list-dashes', q ? 'Nenhum log encontrado.' : 'Nenhuma atividade registrada nesta unidade.');
    return `<div class="uv-card uv-card-logs uv-logs-tela">
        <div class="uv-card-title">Logs de atividade <small>${escHTML(todos.length)} ${todos.length === 1 ? 'registro' : 'registros'}</small>
            <button class="uv-btn uv-btn-sm uv-logs-pdf" onclick="_uvBaixarRelatorioLogs()" title="Baixa um relatório em PDF com os logs desta unidade (se houver busca, só os encontrados)"><i class="ph ph-file-pdf"></i> Baixar relatório</button>
        </div>
        <div class="uv-log-busca"><i class="ph ph-magnifying-glass"></i>
            <input type="text" placeholder="Buscar atividade" value="${_uvEsc(_uvLogBusca)}" oninput="_uvBuscarLog(this.value)"></div>
        <div class="uv-log-lista" id="uv-log-lista">${itens}</div>
    </div>`;
}
// Busca nos logs sem redesenhar a tela toda (o campo não perde o foco)
function _uvBuscarLog(v) {
    _uvLogBusca = v;
    const u = _uvUnidade(); if (!u) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = _uvHtmlLogs(u);
    const nova = tmp.querySelector('#uv-log-lista');
    const atual = document.getElementById('uv-log-lista');
    if (nova && atual) atual.innerHTML = nova.innerHTML;
}

/* ══ RELATÓRIO DE LOGS EM PDF (botão "Baixar relatório" da tela de Logs) ══
   Segue o padrão de relatório da LAMIC: faixa azul-marinho só na 1ª página
   com a logo branca e o título; seções numeradas com linha azul-clara;
   tabela com cabeçalho azul-marinho (repetido em cada página) e linha que
   nunca se parte entre duas páginas; rodapé "LAMIC © ano — Documento de uso
   interno" e "Página X de Y" em todas. Sai o que a tela mostra: todos os
   logs da unidade, ou só os da busca, se houver uma digitada.
   O gerador (jsPDF 2.5.1, o mesmo do módulo Financeiro) e a logo só são
   carregados no primeiro clique — não pesam na abertura do inventário. */
const UV_PDF_LIB = {
    src: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
    sri: 'sha512-qZvrmS2ekKPF2mSznTQsxqPgnpkI4DNTlrdUmTzrDgektczlKNRRhy5X5AAOnx5S09ydFYWWNSfcEqDTTHgtNA=='
};
const UV_PDF_COR = { navy: '#081E44', azul: '#3897BB', tinta: '#1A1A1A', cinza: '#6B7280', borda: '#D7DEE3', laranja: '#B6740E', sub: '#AFC7DA' };

function _uvCarregarScript(src, sri) {
    return new Promise((ok, falha) => {
        const s = document.createElement('script');
        s.src = src;
        if (sri) { s.integrity = sri; s.crossOrigin = 'anonymous'; s.referrerPolicy = 'no-referrer'; }
        s.onload = () => ok();
        s.onerror = () => { s.remove(); falha(new Error('Não carregou: ' + src)); };
        document.head.appendChild(s);
    });
}
let _uvPdfCarregando = null;
function _uvPrepararPdf() {
    if (window.jspdf && window.LAMIC_LOGO_PDF) return Promise.resolve();
    if (!_uvPdfCarregando) {
        _uvPdfCarregando = Promise.all([
            window.jspdf ? null : _uvCarregarScript(UV_PDF_LIB.src, UV_PDF_LIB.sri),
            window.LAMIC_LOGO_PDF ? null : _uvCarregarScript('js/logo_lamic_pdf.js')
        ]).catch(e => { _uvPdfCarregando = null; throw e; });
    }
    return _uvPdfCarregando;
}

// As fontes padrão do PDF (Helvetica) só têm os caracteres do Windows
// ocidental: acento passa, mas símbolo fora disso vira caixinha.
function _uvPdfTxt(s) {
    return String(s ?? '')
        .replace(/[\u2192\u203A]/g, '>').replace(/\u2190/g, '<')
        .replace(/[^\x00-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/g, '')
        .replace(/\s+/g, ' ').trim();
}

/* Monta o documento (sem baixar) — separado do clique para dar pra testar. */
function _uvMontarRelatorioLogs(u, linhas, busca) {
    const { jsPDF } = window.jspdf;
    const C = UV_PDF_COR;
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    const M = 42, CW = W - M * 2, FAIXA = 80, BASE = H - 54;
    const agora = new Date();
    let y = 0;

    const fonte = (peso, tam, cor) => { doc.setFont('helvetica', peso); doc.setFontSize(tam); doc.setTextColor(cor); };
    const novaPagina = () => { doc.addPage(); y = M + 4; };
    const caber = alt => { if (y + alt > BASE) novaPagina(); };

    // 1ª página: faixa azul-marinho de ponta a ponta, logo à esquerda, título à direita
    doc.setFillColor(C.navy); doc.rect(0, 0, W, FAIXA, 'F');
    const logo = window.LAMIC_LOGO_PDF, lh = 34, lw = lh * logo.w / logo.h;
    doc.addImage(logo.data, 'PNG', M, (FAIXA - lh) / 2, lw, lh);
    const larguraTitulo = W - M - (M + lw + 24);
    fonte('bold', 13, '#FFFFFF');
    doc.text('RELATÓRIO DE LOGS DE ATIVIDADE', W - M, 37, { align: 'right', maxWidth: larguraTitulo });
    fonte('normal', 8.5, C.sub);
    doc.text(doc.splitTextToSize(_uvPdfTxt(`${u.name} · Inventário de TI`), larguraTitulo)[0], W - M, 52, { align: 'right' });
    y = FAIXA + 34;

    // Título de seção: nunca fica sozinho no fim da página
    const secao = txt => {
        caber(64);
        fonte('bold', 12, C.navy); doc.text(txt, M, y);
        doc.setDrawColor(C.azul); doc.setLineWidth(1.2); doc.line(M, y + 6, W - M, y + 6);
        y += 24;
    };
    const info = (rot, val) => {
        fonte('bold', 9.5, C.navy);
        const r = `${rot}: `, rw = doc.getTextWidth(r);
        fonte('normal', 9.5, C.tinta);
        const ls = doc.splitTextToSize(_uvPdfTxt(val) || '—', CW - rw);
        caber(ls.length * 13 + 2);
        fonte('bold', 9.5, C.navy); doc.text(r, M, y);
        fonte('normal', 9.5, C.tinta); doc.text(ls, M + rw, y, { lineHeightFactor: 1.35 });
        y += ls.length * 13 + 2;
    };
    // Selo: texto colorido com barra fina da mesma cor à esquerda, sem fundo
    const selo = (txt, cor) => {
        caber(18);
        doc.setDrawColor(cor); doc.setLineWidth(2.2); doc.line(M + 1.1, y - 8, M + 1.1, y + 3);
        fonte('bold', 8.5, cor); doc.text(txt, M + 9, y);
        y += 18;
    };

    // 1. Dados do relatório
    const tss = linhas.map(x => new Date(x.ts).getTime()).filter(n => n > 0);   // aceita número ou texto ISO
    const dia = ts => new Date(ts).toLocaleDateString('pt-BR');
    const nAcoes = linhas.filter(x => x.acao).length;
    secao('1. Dados do relatório');
    info('Unidade', u.name);
    info('Gerado em', agora.toLocaleString('pt-BR'));
    info('Gerado por', _uvUsuarioNome() || 'não identificado');
    info('Período dos registros', tss.length ? `${dia(Math.min(...tss))} a ${dia(Math.max(...tss))}` : 'sem registros');
    info('Total de registros', `${linhas.length}${nAcoes ? ` (${nAcoes} ${nAcoes === 1 ? 'ação remota' : 'ações remotas'})` : ''}`);
    if (busca) info('Busca aplicada', `"${busca}" (só os registros encontrados)`);
    y += 12;

    // 2. Registros
    secao('2. Registros');
    if (!linhas.length) {
        fonte('normal', 9.5, C.tinta);
        doc.text(busca ? 'Nenhum registro encontrado para a busca.' : 'Nenhuma atividade registrada nesta unidade.', M, y);
        y += 16;
    } else {
        if (nAcoes) selo('Barra laranja à esquerda da linha: registro de ação remota.', C.laranja);
        const cols = [
            { t: 'Data e hora', w: .16 }, { t: 'Atividade', w: .30 },
            { t: 'Guichê e detalhe', w: .39 }, { t: 'Por', w: .15 }
        ];
        let x0 = M; cols.forEach(c => { c.x = x0; c.px = c.w * CW; x0 += c.px; });
        const LH = 10.5, PAD = 7;
        const cabecalho = () => {
            doc.setFillColor(C.navy); doc.rect(M, y, CW, 20, 'F');
            fonte('bold', 8.5, '#FFFFFF');
            cols.forEach(c => doc.text(c.t, c.x + 6, y + 13.5));
            y += 20;
        };
        caber(20 + 34);
        cabecalho();
        linhas.forEach(x => {
            const d = x.ts ? new Date(x.ts) : null;
            fonte('normal', 8.5, C.tinta);
            const celData = d ? [d.toLocaleDateString('pt-BR'), d.toLocaleTimeString('pt-BR')] : [x.quando || '—'];
            const celCtx = doc.splitTextToSize(_uvPdfTxt(x.contexto) || '—', cols[2].px - 12);
            const celQuem = doc.splitTextToSize(_uvPdfTxt(x.quem) || '—', cols[3].px - 12);
            fonte('bold', 8.5, C.tinta);
            const celTit = doc.splitTextToSize(_uvPdfTxt(x.titulo) || '—', cols[1].px - 12);
            const cel = [celData, celTit, celCtx, celQuem];
            const alt = Math.max(...cel.map(l => l.length)) * LH + PAD * 2 - 2;
            // A linha inteira vai junto: se não cabe, pula de página e repete o cabeçalho
            if (y + alt > BASE) { novaPagina(); cabecalho(); }
            cel.forEach((ls, i) => {
                fonte(i === 1 ? 'bold' : 'normal', 8.5, i === 0 || i === 3 ? C.cinza : C.tinta);
                doc.text(ls, cols[i].x + 6, y + PAD + 6.5, { lineHeightFactor: LH / 8.5 });
            });
            if (x.acao) { doc.setDrawColor(C.laranja); doc.setLineWidth(2.4); doc.line(M + 1.2, y + 3, M + 1.2, y + alt - 3); }
            y += alt;
            doc.setDrawColor(C.borda); doc.setLineWidth(.5); doc.line(M, y, W - M, y);
        });
    }

    // Rodapé em todas as páginas
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
        doc.setPage(i);
        doc.setDrawColor(C.borda); doc.setLineWidth(.6); doc.line(M, H - 38, W - M, H - 38);
        fonte('normal', 7.5, C.cinza);
        doc.text(`LAMIC © ${agora.getFullYear()} — Documento de uso interno`, M, H - 26);
        doc.text(`Página ${i} de ${n}`, W - M, H - 26, { align: 'right' });
    }
    doc.setProperties({ title: `Relatório de logs de atividade - ${_uvPdfTxt(u.name)}`, author: 'LAMIC', creator: 'Inventário de TI' });
    return doc;
}

async function _uvBaixarRelatorioLogs() {
    const u = _uvUnidade(); if (!u) return;
    const btn = document.querySelector('#uv-root .uv-logs-pdf');
    if (btn) btn.disabled = true;
    try {
        await _uvPrepararPdf();
    } catch (e) {
        if (btn) btn.disabled = false;
        _uvAviso('<i class="ph ph-warning"></i> Não deu para carregar o gerador de PDF. Confira a internet e tente de novo.', 4000);
        return;
    }
    // Os mesmos registros que a tela mostra (com a busca, se houver), do mais novo pro mais antigo
    const busca = _uvLogBusca.trim(), q = busca.toLowerCase();
    const linhas = _uvLogsDaUnidade(u)
        // ts vem como texto ISO (registrarLog e agente): vira número para ordenar
        .map(l => ({ ..._uvLogLinhas(l, u), ts: new Date(l.ts || 0).getTime() || 0 }))
        .filter(x => !q || `${x.titulo} ${x.contexto} ${x.quem}`.toLowerCase().includes(q))
        .sort((a, b) => b.ts - a.ts);
    try {
        const doc = _uvMontarRelatorioLogs(u, linhas, busca);
        const hoje = new Date().toLocaleDateString('pt-BR').split('/').reverse().join('-');
        doc.save(`Relatório de logs - ${String(u.name).replace(/[\\/:*?"<>|]+/g, '-')} - ${hoje}.pdf`);
        _uvAviso('<i class="ph ph-check-circle"></i> Relatório baixado');
    } catch (e) {
        console.error(e);
        _uvAviso('<i class="ph ph-warning"></i> Não deu para gerar o relatório.', 4000);
    } finally {
        if (btn) btn.disabled = false;
    }
}

/* ══ AÇÕES REMOTAS (agente/lamic-agente.ps1) ══════════════════════
   O sistema grava a ação em itAgenteCmd/<PC>/<id>; o agente confere a cada
   15 s, executa e devolve o resultado no mesmo registro.

   Segurança — chave PÚBLICA por unidade (o banco é aberto):
     · cada unidade tem um par de chaves ECDSA P-256, criado aqui no navegador
       quando o TI cadastra a "senha de ações" da unidade;
     · a chave PRIVADA vai pro banco (itAcoesChaves/<unidade>) CRIPTOGRAFADA
       com essa senha (AES-GCM, chave derivada por PBKDF2 600 mil rodadas).
       Sem a senha ela é só um bloco ilegível — a senha em si não é gravada;
     · cada PC guarda só a chave PÚBLICA da sua unidade ("código de
       instalação"): confere assinaturas, mas não consegue criar nenhuma.
       Roubar o arquivo de um guichê não dá poder nenhum;
     · o agente só conhece uma LISTA FECHADA de ações; cada ação vale uma
       vez e expira em 10 minutos. */
const ACOES_PBKDF2_RODADAS = 600000;
const ACOES_SENHA_MIN = 12;
const UV_ACOES = [
    { id: 'reiniciar',   rotulo: 'Reiniciar o PC',                ico: 'ph-arrow-clockwise', desc: 'Reinicia em 1 minuto — o usuário vê o aviso na tela.', confirmar: true },
    { id: 'desligar',    rotulo: 'Desligar o PC',                 ico: 'ph-power',           desc: 'Desliga em 1 minuto — só religa indo até o PC.', confirmar: true },
    { id: 'cancelar',    rotulo: 'Cancelar reinício/desligamento', ico: 'ph-prohibit',       desc: 'Cancela um reinício ou desligamento ainda na contagem.' },
    { id: 'spooler',     rotulo: 'Destravar impressão (spooler)', ico: 'ph-printer',         desc: 'Reinicia o serviço de impressão e limpa a fila travada.' },
    { id: 'limpar_temp', rotulo: 'Limpar arquivos temporários',   ico: 'ph-broom',           desc: 'Apaga temporários com mais de 1 dia (Windows e usuários).' },
    { id: 'mensagem',    rotulo: 'Mostrar mensagem na tela',      ico: 'ph-chat-text',       desc: 'Abre um aviso na tela de quem está usando o PC.', param: true },
    /* publica: o param NÃO é digitado, é montado pelo sistema (versão + hash
       do script). Diferente de param:true, que abre a caixa de texto. */
    { id: 'atualizar_agente', rotulo: 'Atualizar o agente',       ico: 'ph-arrow-circle-up', desc: 'Troca o agente deste PC pela versão nova, sem precisar ir até ele.', confirmar: true, publica: true }
];

let acoesChaves = {};            // itAcoesChaves: { <unitId>: { pub, priv, salt, iv, iter, criado, por } }
let _uvAcoesChave = null;        // { unitId, k: CryptoKey, ate } — chave privada aberta, só na memória, 10 min
let _uvAcoesOuvinte = null;
let _uvAcoesComp = null;

// ── utilitários de bytes ──
const _b64  = u8 => btoa(String.fromCharCode(...new Uint8Array(u8)));
const _b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const _b64url  = u8 => _b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const _b64urld = s => _b64d(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));

// Código de instalação = "LAMIC1-" + base64url(X || Y) da chave pública (raw 0x04||X||Y)
function _acCodigoDaPublica(pubRawB64) {
    const raw = _b64d(pubRawB64);
    return 'LAMIC1-' + _b64url(raw.slice(1));
}

async function _acChaveAes(senha, salt, iter, usos) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(senha), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, usos);
}

// Tranca a chave privada (pkcs8) com a senha → campos pro banco
async function _acTrancar(pkcs8, senha) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aes = await _acChaveAes(senha, salt, ACOES_PBKDF2_RODADAS, ['encrypt']);
    const cifrada = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, pkcs8);
    return { priv: _b64(cifrada), salt: _b64(salt), iv: _b64(iv), iter: ACOES_PBKDF2_RODADAS };
}

// Abre a chave privada da unidade com a senha. Senha errada → erro.
// Confere também se a privada bate com a pública gravada (registro adulterado → erro).
async function _acAbrir(reg, senha) {
    const aes = await _acChaveAes(senha, _b64d(reg.salt), reg.iter || ACOES_PBKDF2_RODADAS, ['decrypt']);
    let pkcs8;
    try { pkcs8 = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: _b64d(reg.iv) }, aes, _b64d(reg.priv)); }
    catch (e) { throw new Error('Senha de ações incorreta para esta unidade.'); }
    const priv = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    const jwk = await crypto.subtle.exportKey('jwk', priv);
    const codigo = 'LAMIC1-' + _b64url(new Uint8Array([..._b64urld(jwk.x), ..._b64urld(jwk.y)]));
    if (codigo !== _acCodigoDaPublica(reg.pub)) throw new Error('A chave desta unidade no banco não confere (registro alterado). Gere uma nova chave.');
    const k = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    return { k, codigo };
}

// Cria o par de chaves da unidade, trancado com a senha
async function _acCriarRegistro(senha, por) {
    const par = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const pub = await crypto.subtle.exportKey('raw', par.publicKey);
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', par.privateKey);
    return { v: 1, alg: 'ECDSA-P256', pub: _b64(pub), ...(await _acTrancar(pkcs8, senha)), criado: new Date().toISOString(), por: por || '' };
}

function _acSenhaForte(s) {
    return typeof s === 'string' && s.length >= ACOES_SENHA_MIN && /[A-Za-z]/.test(s) && /\d/.test(s);
}

// Monta a ação assinada — o texto assinado é o MESMO que o agente confere (v2)
/* base64 de um arquivo grande. Em pedaços porque
   String.fromCharCode(...30 mil bytes) estoura o limite de argumentos. */
function _b64Grande(buf) {
    const u8 = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
    return btoa(s);
}

/* Publica o script do agente no banco e devolve o param da ação:
   "<versão>|<sha256>".

   Esse param entra no texto ASSINADO com a chave privada da unidade (ver
   _uvMontarAcao), e é só por isso que o conteúdo pode viajar pelo banco
   aberto: o agente confere o SHA-256 do que baixou contra o hash assinado
   e recusa se não bater. Quem não tem a senha de ações não assina a ação,
   logo não faz código novo rodar no PC.

   O campo sha256 gravado junto é informativo, para quem for olhar o banco —
   o agente NÃO confia nele, justamente porque está no mesmo lugar que o
   conteúdo e cairia junto numa adulteração. */
async function _uvPublicarAgente() {
    let buf;
    try {
        const resp = await fetch('agente/lamic-agente.ps1', { cache: 'no-store' });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        buf = await resp.arrayBuffer();
    } catch (e) {
        if (location.protocol === 'file:')
            throw new Error('O sistema está aberto como arquivo (file://) e o navegador não deixa ler o agente para publicar. Abra por um servidor (http://) para usar a atualização remota.');
        throw new Error('Não consegui ler agente/lamic-agente.ps1 para publicar (' + (e.message || e) + ').');
    }
    if (buf.byteLength < 5000) throw new Error('O arquivo do agente veio pequeno demais — publicação cancelada.');
    const hash = await crypto.subtle.digest('SHA-256', buf);
    const sha = Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
    await window._set(window._ref(window._db, `itAgenteScript/${AGENTE_VERSAO.replace(/\./g, '_')}`), {
        versao: AGENTE_VERSAO, sha256: sha, b64: _b64Grande(buf),
        bytes: buf.byteLength, criado: new Date().toISOString(), por: _uvUsuarioNome()
    });
    return `${AGENTE_VERSAO}|${sha}`;
}

async function _uvMontarAcao(chavePC, acao, param, chavePriv, por) {
    const rnd = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
    const id = 'a' + Date.now().toString(36) + rnd(6);
    const criado = new Date().toISOString();
    const nonce = rnd(16);
    const p = param || '';
    const texto = `v2|${chavePC}|${id}|${acao}|${p}|${criado}|${nonce}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, chavePriv, new TextEncoder().encode(texto));
    return { id, obj: { acao, param: p, criado, nonce, por: por || '', assinatura: _b64(sig), status: 'pendente' } };
}

function _uvUsuarioNome() { return (typeof _usuarioAtual === 'function' ? _usuarioAtual().nome : '') || ''; }

/* ── Senha de ações da UNIDADE ─────────────────────────────────── */
function _uvAbrirSenhaUnidade() {
    const u = _uvUnidade(); if (!u) return;
    document.querySelectorAll('#uv-root .uv-menu').forEach(m => m.classList.add('hidden'));
    const reg = acoesChaves[u.id];

    const corpo = !reg ? `
        <p class="uv-nota uv-nota-topo">Esta unidade ainda não tem senha de ações. Ao cadastrar, o sistema cria a chave da unidade e mostra o <b>código de instalação</b> pra usar no agente dos PCs dela.</p>
        <div class="form-group"><label>Nova senha de ações (mín. ${ACOES_SENHA_MIN} caracteres, letras e números)</label><input type="password" id="uv-sn-nova" autocomplete="new-password"></div>
        <div class="form-group"><label>Repita a senha</label><input type="password" id="uv-sn-nova2" autocomplete="new-password"></div>
        <div id="uv-sn-status" class="uv-acao-status hidden"></div>
        <div class="modal-actions">
            <button class="btn-secondary" onclick="_uvFecharModal('uv-senha-modal')">Cancelar</button>
            <button class="btn-primary" id="uv-sn-btn" onclick="_uvCadastrarSenhaUnidade(false)"><i class="ph ph-key"></i> Cadastrar senha</button>
        </div>` : `
        <p class="uv-nota uv-nota-topo">Senha cadastrada em ${_uvEsc(_uvData(reg.criado))}${reg.por ? ' por ' + _uvEsc(reg.por) : ''}.
            Código de instalação desta unidade (chave pública):</p>
        <div class="uv-acc-linha uv-codigo"><span class="uv-acc-val" id="uv-sn-codigo">${_uvEsc(_acCodigoDaPublica(reg.pub))}</span>
            <button class="btn-mini btn-mini-copy" onclick="copyValue(document.getElementById('uv-sn-codigo').textContent)" title="Copiar"><i class="ph ph-copy"></i></button></div>
        <div class="uv-sn-acoes">
            <button class="uv-btn uv-btn-sm" onclick="_uvBaixarCodigo()"><i class="ph ph-download-simple"></i> Baixar chave-publica.txt</button>
        </div>
        <p class="uv-nota">O código não é segredo: pode ir em pendrive, pasta de rede ou AnyDesk. Coloque o <b>chave-publica.txt</b> na pasta do agente antes de instalar nos PCs <b>desta</b> unidade.</p>
        <hr class="uv-sep">
        <h4 class="uv-sn-tit">Trocar a senha</h4>
        <p class="uv-nota">Não precisa reinstalar nada nos PCs — a chave continua a mesma, só a senha que abre ela muda.</p>
        <div class="form-group"><label>Senha atual</label><input type="password" id="uv-sn-atual" autocomplete="current-password"></div>
        <div class="form-group"><label>Nova senha (mín. ${ACOES_SENHA_MIN}, letras e números)</label><input type="password" id="uv-sn-nova" autocomplete="new-password"></div>
        <div class="form-group"><label>Repita a nova senha</label><input type="password" id="uv-sn-nova2" autocomplete="new-password"></div>
        <div id="uv-sn-status" class="uv-acao-status hidden"></div>
        <div class="modal-actions">
            <button class="btn-secondary uv-btn-perigo" onclick="_uvCadastrarSenhaUnidade(true)" title="Use se achar que a senha ou a chave vazou"><i class="ph ph-arrows-counter-clockwise"></i> Gerar nova chave</button>
            <button class="btn-secondary" onclick="_uvFecharModal('uv-senha-modal')">Fechar</button>
            <button class="btn-primary" id="uv-sn-btn" onclick="_uvTrocarSenhaUnidade()"><i class="ph ph-key"></i> Trocar senha</button>
        </div>`;
    invJanela({
        id: 'uv-senha-modal', tamanho: 'm', classe: 'uv-acoes-box',
        titulo: 'Senha de ações', sub: u.name,
        fechar: "_uvFecharModal('uv-senha-modal')",
        conteudo: corpo
    });
}
function _uvFecharModal(id) { document.getElementById(id)?.classList.add('hidden'); }
function _uvStatusSenha(html, cls) {
    const el = document.getElementById('uv-sn-status'); if (!el) return;
    el.className = 'uv-acao-status ' + (cls || ''); el.innerHTML = html;
}
/* Conta do agente (login no banco): uma só para todos os PCs, em
   itAgenteConta {email, senha}. Só quem usa o Inventário lê, e só o
   administrador troca (database.rules.json). Vai para o PC como uma linha
   "LAMICA-" + base64url do JSON {e, s}; o instalar.ps1 guarda o arquivo na
   pasta protegida do agente, e o lamic-agente.ps1 entra com ela. */
async function _uvBaixarConta() {
    let c = null;
    try { c = (await window._get(window._ref(window._db, 'itAgenteConta'))).val(); } catch (e) {}
    if (!c || !c.email || !c.senha) { alert('A conta do agente ainda não existe no banco (itAgenteConta). Fale com o administrador do sistema.'); return; }
    const linha = 'LAMICA-' + _b64url(new TextEncoder().encode(JSON.stringify({ e: c.email, s: c.senha })));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([linha], { type: 'text/plain' }));
    a.download = 'conta-agente.txt';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function _uvBaixarCodigo() {
    const u = _uvUnidade(); const reg = u && acoesChaves[u.id]; if (!reg) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([_acCodigoDaPublica(reg.pub)], { type: 'text/plain' }));
    a.download = 'chave-publica.txt';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Primeira senha da unidade — ou "gerar nova chave" (substitui o par inteiro)
async function _uvCadastrarSenhaUnidade(novaChave) {
    const u = _uvUnidade(); if (!u) return;
    const reg = acoesChaves[u.id];
    const nova = document.getElementById('uv-sn-nova')?.value || '';
    const nova2 = document.getElementById('uv-sn-nova2')?.value || '';
    if (novaChave) {
        // Gerar nova chave: precisa da senha atual (ou de uma nova digitada 2x)
        if (!confirm(`Gerar uma NOVA chave para ${u.name}?\n\nTodos os PCs desta unidade param de aceitar ações até receberem o novo código de instalação (rodar o instalar.bat de novo com o chave-publica.txt novo).\n\nUse isso só se achar que a senha vazou.`)) return;
    }
    if (!_acSenhaForte(nova)) return _uvStatusSenha(`Senha fraca: use ${ACOES_SENHA_MIN}+ caracteres, com letras e números.`, 'erro');
    if (nova !== nova2) return _uvStatusSenha('As senhas não conferem.', 'erro');
    if (!window.crypto || !crypto.subtle) return _uvStatusSenha('Este navegador não permite criptografia segura.', 'erro');
    if (novaChave && reg) {
        const atual = document.getElementById('uv-sn-atual')?.value || '';
        if (!atual) return _uvStatusSenha('Para gerar nova chave, digite a senha atual (e a nova nos campos abaixo).', 'erro');
        try { await _acAbrir(reg, atual); } catch (e) { return _uvStatusSenha(_uvEsc(e.message), 'erro'); }
    }
    const btn = document.getElementById('uv-sn-btn'); if (btn) btn.disabled = true;
    _uvStatusSenha('<i class="ph ph-spinner"></i> Criando a chave da unidade…', 'andamento');
    try {
        const novoReg = await _acCriarRegistro(nova, _uvUsuarioNome());
        await window._set(window._ref(window._db, 'itAcoesChaves/' + u.id), novoReg);
        acoesChaves[u.id] = novoReg;
        _uvAcoesChave = null;
        if (typeof registrarLog === 'function') registrarLog('', 'guiche', novaChave ? 'Nova chave de ações gerada' : 'Senha de ações cadastrada', u.name, u.id);
        _uvAbrirSenhaUnidade();   // reabre já mostrando o código de instalação
    } catch (e) {
        _uvStatusSenha('Falha: ' + _uvEsc(e.message || e), 'erro');
        if (btn) btn.disabled = false;
    }
}

// Troca só a senha: a mesma chave privada é trancada de novo com a senha nova
async function _uvTrocarSenhaUnidade() {
    const u = _uvUnidade(); const reg = u && acoesChaves[u.id]; if (!reg) return;
    const atual = document.getElementById('uv-sn-atual')?.value || '';
    const nova = document.getElementById('uv-sn-nova')?.value || '';
    const nova2 = document.getElementById('uv-sn-nova2')?.value || '';
    if (!atual) return _uvStatusSenha('Digite a senha atual.', 'erro');
    if (!_acSenhaForte(nova)) return _uvStatusSenha(`Senha nova fraca: use ${ACOES_SENHA_MIN}+ caracteres, com letras e números.`, 'erro');
    if (nova !== nova2) return _uvStatusSenha('As senhas novas não conferem.', 'erro');
    const btn = document.getElementById('uv-sn-btn'); if (btn) btn.disabled = true;
    _uvStatusSenha('<i class="ph ph-spinner"></i> Conferindo…', 'andamento');
    try {
        const aes = await _acChaveAes(atual, _b64d(reg.salt), reg.iter || ACOES_PBKDF2_RODADAS, ['decrypt']);
        let pkcs8;
        try { pkcs8 = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: _b64d(reg.iv) }, aes, _b64d(reg.priv)); }
        catch (e) { throw new Error('Senha atual incorreta.'); }
        await _acAbrir(reg, atual);   // confere também se privada e pública batem
        const novoReg = { ...reg, ...(await _acTrancar(pkcs8, nova)), senhaTrocadaEm: new Date().toISOString(), senhaTrocadaPor: _uvUsuarioNome() };
        await window._set(window._ref(window._db, 'itAcoesChaves/' + u.id), novoReg);
        acoesChaves[u.id] = novoReg;
        _uvAcoesChave = null;
        if (typeof registrarLog === 'function') registrarLog('', 'guiche', 'Senha de ações trocada', u.name, u.id);
        _uvStatusSenha('<i class="ph ph-check-circle"></i> Senha trocada. Os PCs continuam funcionando sem reinstalar.', 'ok');
        ['uv-sn-atual', 'uv-sn-nova', 'uv-sn-nova2'].forEach(i => { const e = document.getElementById(i); if (e) e.value = ''; });
    } catch (e) {
        _uvStatusSenha(_uvEsc(e.message || e), 'erro');
    } finally { if (btn) btn.disabled = false; }
}

/* ── Ações remotas (modal em estilo terminal) ──────────────────────
   Mesma lógica de antes (_uvEnviarAcao); só a cara mudou: as opções
   viram "comandos" numerados (teclas 1–7 escolhem) e o andamento aparece
   como linhas de saída do terminal. */
function _uvAbrirAcoes(compId) {
    const u = _uvUnidade();
    const comp = u && (u.computers || []).find(c => c.id === compId);
    if (!comp) return;
    document.querySelectorAll('#uv-root .uv-menu').forEach(m => m.classList.add('hidden'));
    const ag = _uvAgenteDo(comp);
    const reg = acoesChaves[u.id];
    _uvAcoesComp = compId;

    const online = _uvAgenteOnline(ag);
    const codigoUnidade = reg ? _acCodigoDaPublica(reg.pub) : null;
    let aviso = '';
    let pode = true;
    if (!reg) { pode = false; aviso = 'Esta unidade não tem senha de ações. Cadastre em Gerenciar › Senha de ações da unidade.'; }
    else if (!ag) { pode = false; aviso = 'Agente não instalado neste PC — ações indisponíveis.'; }
    else if (!ag.acoes) { pode = false; aviso = 'Este PC foi instalado SEM o código de instalação — ele recusa ações. Reinstale o agente com o chave-publica.txt desta unidade.'; }
    else if (ag.acoesCodigo && ag.acoesCodigo !== codigoUnidade) { pode = false; aviso = 'Este PC está com o código de OUTRA unidade (ou de uma chave antiga). Reinstale o agente com o chave-publica.txt desta unidade.'; }
    else if (!online) aviso = `PC offline (visto ${_uvHa(ag.visto)}). A ação só roda se ele voltar em até 10 min.`;
    const lembrada = _uvAcoesChave && _uvAcoesChave.unitId === u.id && _uvAcoesChave.ate > Date.now();
    const host = ag ? (ag.hostname || ag.chave) : 'sem-agente';
    invJanela({
        id: 'uv-acoes-modal', classe: 'uv-term',
        titulo: 'Ações remotas', sub: `${comp.name} (${host})`,
        extras: !ag ? '<span class="jan-etq">Sem agente</span>'
            : online ? '<span class="jan-etq jan-etq-ok">Online</span>'
            : '<span class="jan-etq jan-etq-erro">Offline</span>',
        fechar: '_uvFecharAcoes()',
        conteudo: `
        <div class="uv-term-corpo">
            <div class="tl tl-mudo">LAMIC Ações Remotas · ${_uvEsc(u.name)} · ${ag ? (online ? '<span class="tl-ok">● online</span>' : '<span class="tl-erro">● offline</span>') : '<span class="tl-erro">● sem agente</span>'}</div>
            ${aviso ? `<div class="tl ${pode ? 'tl-aviso' : 'tl-erro'}">! ${_uvEsc(aviso)}</div>` : ''}
            <div class="tl tl-mudo">Escolha o comando (clique ou tecla 1–${escHTML(UV_ACOES.length)}):</div>
            <div class="uv-term-lista">
                ${UV_ACOES.map((a, i) => `
                <label class="uv-term-op">
                    <input type="radio" name="uv-acao" value="${escHTML(a.id)}" ${i === 0 ? 'checked' : ''} onchange="_uvAcaoMudou()">
                    <span class="uv-term-num">[${escHTML(i + 1)}]</span>
                    <span class="uv-term-cmd">${escHTML(a.id)}</span>
                    <span class="uv-term-desc">${escHTML(a.rotulo)} — ${escHTML(a.desc)}</span>
                </label>`).join('')}
            </div>
            <div class="uv-term-linha hidden" id="uv-acao-msg-wrap">
                <span class="tl-prompt">mensagem&gt;</span>
                <input type="text" id="uv-acao-msg" maxlength="250" autocomplete="off" placeholder="texto que vai aparecer na tela do PC">
            </div>
            <div class="uv-term-linha">
                <span class="tl-prompt">senha ${_uvEsc(u.name)}&gt;</span>
                <input type="password" id="uv-acao-senha" autocomplete="off"
                    placeholder="${lembrada ? '(lembrada nesta sessão — Enter para enviar)' : 'senha de ações desta unidade'}"
                    onkeydown="if(event.key==='Enter'){event.preventDefault();_uvEnviarAcao();}">
            </div>
            <div class="uv-term-saida" id="uv-acao-status"></div>
        </div>
        <div class="uv-term-rodape">
            <button class="uv-term-btn" onclick="_uvFecharAcoes()">fechar</button>
            <button class="uv-term-btn uv-term-exec" id="uv-acao-enviar" onclick="_uvEnviarAcao()" ${pode ? '' : 'disabled'}>▶ executar</button>
        </div>`
    });
    setTimeout(() => document.getElementById('uv-acao-senha')?.focus(), 50);
}
function _uvAcaoMudou() {
    const a = document.querySelector('input[name="uv-acao"]:checked')?.value;
    document.getElementById('uv-acao-msg-wrap')?.classList.toggle('hidden', a !== 'mensagem');
    if (a === 'mensagem') setTimeout(() => document.getElementById('uv-acao-msg')?.focus(), 30);
}
// Teclas 1–7 escolhem o comando (fora dos campos de texto)
document.addEventListener('keydown', e => {
    const m = document.getElementById('uv-acoes-modal');
    if (!m || m.classList.contains('hidden')) return;
    if (e.target && (e.target.id === 'uv-acao-msg' || e.target.id === 'uv-acao-senha')) return;
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= UV_ACOES.length) {
        const r = m.querySelectorAll('input[name="uv-acao"]')[n - 1];
        if (r) { r.checked = true; _uvAcaoMudou(); }
    }
});
function _uvFecharAcoes() {
    if (_uvAcoesOuvinte) { try { _uvAcoesOuvinte(); } catch (e) {} _uvAcoesOuvinte = null; }
    _uvFecharModal('uv-acoes-modal');
}
// Cada chamada vira uma linha de saída no terminal (não apaga as anteriores)
function _uvStatusAcao(html, cls) {
    const el = document.getElementById('uv-acao-status');
    if (!el || !html) return;
    const hora = new Date().toLocaleTimeString('pt-BR');
    const linha = document.createElement('div');
    linha.className = 'tl ' + ({ ok: 'tl-ok', erro: 'tl-erro', andamento: 'tl-info' }[cls] || '');
    linha.innerHTML = `<span class="tl-hora">${escHTML(hora)}</span> ${html}`;
    el.appendChild(linha);
    el.scrollTop = el.scrollHeight;
}

async function _uvEnviarAcao() {
    const u = _uvUnidade();
    const comp = u && (u.computers || []).find(c => c.id === _uvAcoesComp);
    const ag = _uvAgenteDo(comp);
    const reg = u && acoesChaves[u.id];
    if (!comp || !ag || !ag.acoes || !reg) return;
    /* A mesma checagem que a tela faz para desabilitar o "executar" precisa
       estar AQUI: o Enter no campo de senha chama esta função direto, e o
       botão desabilitado não barra nada nesse caminho. Sem isto a ação sai,
       o PC recusa por assinatura inválida e a mensagem que sobra ("chave de
       outra unidade ou acao adulterada") não diz o que fazer. */
    if (ag.acoesCodigo && ag.acoesCodigo !== _acCodigoDaPublica(reg.pub))
        return _uvStatusAcao('Este PC está com uma chave ANTIGA desta unidade (a senha de ações foi trocada depois que ele foi instalado). Nenhuma ação funciona até reinstalar o agente com o <b>chave-publica.txt</b> atual — baixe em Dashboard › Instalador de agente.', 'erro');
    const acaoId = document.querySelector('input[name="uv-acao"]:checked')?.value;
    const acao = UV_ACOES.find(a => a.id === acaoId);
    if (!acao) return;
    let param = acao.param ? (document.getElementById('uv-acao-msg')?.value || '').trim() : '';
    if (acao.param && !param) return _uvStatusAcao('Escreva a mensagem.', 'erro');
    /* Nada a fazer se o PC já está na versão da pasta agente/. O agente
       recusaria sozinho (ele nunca aceita versão igual ou menor), mas aí a
       recusa entraria no histórico como se algo tivesse dado errado. */
    if (acao.publica && String(ag.versao || '') === AGENTE_VERSAO)
        return _uvStatusAcao(`Este PC já está na v${AGENTE_VERSAO} — não há atualização pendente.`, 'ok');
    if (!window.crypto || !crypto.subtle) return _uvStatusAcao('Este navegador não permite assinatura segura.', 'erro');

    const senha = document.getElementById('uv-acao-senha')?.value || '';
    const btn = document.getElementById('uv-acao-enviar');
    try {
        let chave;
        if (senha) {
            _uvStatusAcao('<i class="ph ph-spinner"></i> Conferindo a senha…', 'andamento');
            try {
                chave = (await _acAbrir(reg, senha)).k;
            } catch (err) {
                /* Senha errada fica registrada, com quem digitou e qual ação
                   tentou: é tentativa de ação remota, não erro de digitação
                   qualquer. Entra na aba Ações (tipo 'acao') e, por ter
                   unitId, aparece também nos Logs de atividade. */
                if (typeof registrarLog === 'function')
                    registrarLog(ag.chave, 'acao', 'Senha de ações incorreta',
                        `${comp.name} (${u.name}) · tentativa de "${acao.rotulo}"`, u.id);
                return _uvStatusAcao(_uvEsc(err.message || err), 'erro');
            }
        } else if (_uvAcoesChave && _uvAcoesChave.unitId === u.id && _uvAcoesChave.ate > Date.now()) chave = _uvAcoesChave.k;
        else return _uvStatusAcao('Digite a senha de ações desta unidade.', 'erro');
        if (acao.confirmar && !confirm(`${acao.rotulo} — ${comp.name} (${u.name})?\n\n${acao.desc}`)) return _uvStatusAcao('', '');

        if (btn) btn.disabled = true;
        /* Publica ANTES de assinar: o hash do script tem que entrar no texto
           assinado. Se a publicação falhar, nenhuma ação é criada. */
        if (acao.publica) {
            _uvStatusAcao('<i class="ph ph-spinner"></i> Publicando o agente v' + AGENTE_VERSAO + '…', 'andamento');
            param = await _uvPublicarAgente();
        }
        _uvStatusAcao('<i class="ph ph-spinner"></i> Enviando…', 'andamento');
        const { id, obj } = await _uvMontarAcao(ag.chave, acao.id, param, chave, _uvUsuarioNome());
        try {
            await window._set(window._ref(window._db, `itAgenteCmd/${ag.chave}/${id}`), obj);
        } catch (err) {
            // Não chegou a existir ação no banco: o agente nunca vai saber
            // dela, então o registro do problema tem que partir daqui.
            if (typeof registrarLog === 'function')
                registrarLog(ag.chave, 'acao', 'Falha ao enviar ação remota',
                    `${comp.name} (${u.name}) · "${acao.rotulo}" — ${err.message || err}`, u.id);
            throw err;
        }
        if (senha) _uvAcoesChave = { unitId: u.id, k: chave, ate: Date.now() + 10 * 60000 };   // só na memória
        const campoSenha = document.getElementById('uv-acao-senha');
        if (campoSenha) campoSenha.value = '';
        if (typeof registrarLog === 'function') registrarLog('', 'guiche', `Ação remota enviada: ${acao.rotulo}`, `${comp.name} (${u.name})`, u.id);
        _uvStatusAcao('<i class="ph ph-hourglass"></i> Aguardando o PC executar (até ~15 s se estiver online)…', 'andamento');

        // Acompanha o resultado que o agente grava de volta
        if (_uvAcoesOuvinte) { try { _uvAcoesOuvinte(); } catch (e) {} }
        let finalizado = false;
        _uvAcoesOuvinte = window._onValue(window._ref(window._db, `itAgenteCmd/${ag.chave}/${id}`), s => {
            const r = s.val();
            if (!r || r.status === 'pendente' || finalizado) return;
            finalizado = true;
            const txt = _uvEsc(r.resultado || '');
            if (r.status === 'ok') _uvStatusAcao(`<i class="ph ph-check-circle"></i> Feito: ${txt}`, 'ok');
            else if (r.status === 'rejeitado') _uvStatusAcao(`<i class="ph ph-shield-warning"></i> Recusado pelo PC: ${txt}`, 'erro');
            else _uvStatusAcao(`<i class="ph ph-warning"></i> Erro no PC: ${txt}`, 'erro');
            /* O desfecho vai pros Logs de atividade: antes só ficava gravado
               "enviada", e dali ninguém sabia se a ação deu certo. A situação
               detalhada continua na aba Ações, que lê o itAgenteCmd. */
            if (typeof registrarLog === 'function') {
                const rot = { ok: 'Ação concluída', rejeitado: 'Ação recusada pelo PC', erro: 'Erro ao executar a ação' }[r.status] || 'Ação finalizada';
                registrarLog(ag.chave, 'guiche', `${rot}: ${acao.rotulo}`,
                    `${comp.name} (${u.name})${r.resultado ? ' · ' + r.resultado : ''}`, u.id);
            }
            if (btn) btn.disabled = false;
        });
    } catch (e) {
        _uvStatusAcao(_uvEsc(e.message || e), 'erro');
        if (btn) btn.disabled = false;
    }
}
// O Esc dos modais de ações (histórico por cima dos outros) vem da pilha de js/inv_janela.js

// A cada minuto: online/offline e "há X min" andam sozinhos (só com a tela
// da unidade aberta e sem menu aberto, pra não fechar nada na mão da pessoa)
setInterval(() => {
    if (currentUnitId === null) return;
    if (!document.getElementById('computers-view')?.classList.contains('active')) return;
    if (document.querySelector('#uv-root .uv-menu:not(.hidden), #uv-status-menu:not(.hidden)')) return;
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#uv-root input')) return;
    _uvAgendarRender();
}, 60000);

/* ── Ganchos: toda vez que as tabelas antigas redesenham, a tela nova
   acompanha. Reatribui as funções globais sem mudar o que elas fazem. ── */
(function () {
    const envolver = nome => {
        const orig = window[nome];
        if (typeof orig !== 'function') return;
        window[nome] = function () {
            const r = orig.apply(this, arguments);
            if (currentUnitId !== null) _uvAgendarRender();
            return r;
        };
    };
    ['renderComputers', 'renderLicenses', 'filterUnitItems', 'saveSettings', 'saveToStorage'].forEach(envolver);
    // Entrar na unidade abre no Dashboard; o guichê começa na aba Geral
    const origShow = window.showComputersView;
    if (typeof origShow === 'function') {
        window.showComputersView = function (unitId) { _uvModo = 'dash'; _uvAba = 'geral'; _uvLogBusca = ''; return origShow.apply(this, arguments); };
    }
})();
