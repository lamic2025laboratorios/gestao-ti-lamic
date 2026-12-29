// Uso: node ferramentas/gerar_regras.js  → regrava database.rules.json (não publica).
// Publicar é outro passo, com backup antes (regras do projeto: CLAUDE.md).
// Gera database.rules.json a partir de pedaços legíveis.
// Modelo de permissões lido do próprio js/login.js (GT.FUNCOES, GT.MODULOS, GT.AREAS),
// para as regras nunca ficarem diferentes do que a tela mostra.
//
// Ordem de decisão (igual ao GT.podeComo do login.js):
//   administrador (pode tudo) → exceção da pessoa (permissoes_pessoa/<uid>/<f>:
//   liberar/bloquear) → valor do nível (permissoes/<nível>/<f>).
// A tabela permissoes fica sempre COMPLETA no banco (o login do administrador
// completa o que faltar), então aqui só se lê o valor gravado: o que não está
// gravado é NÃO (fecha por padrão).
// Tudo, menos as duas áreas, exige a Área do Sistema; aba exige o módulo;
// "editar" exige o "ver" da aba. Caminho não listado: só administrador.
const fs = require('fs'), vm = require('vm'), path = require('path');
const PROJ = process.env.PROJ || path.join(__dirname, '..');
const login = fs.readFileSync(path.join(PROJ, 'js/login.js'), 'utf8');
const ini = login.indexOf('/* ---------- hierarquia'), fim = login.indexOf('GT.perms = JSON.parse');
if (ini < 0 || fim < 0) throw new Error('não achei o modelo de permissões no login.js');
const GT = {}; vm.runInNewContext(login.slice(ini, fim), { GT });

const PERF = "root.child('usuarios/' + auth.uid + '/perfil')";
const MEU = PERF + '.val()';
const ADMIN = `${MEU} === 'admin'`;
const NIV = `${PERF}.isString() && ${MEU}.matches(/^(supervisor|tecnico|unidade)$/)`;
// Logado e com perfil que abre o sistema (pendente e bloqueado não)
const LIB = `auth != null && ${PERF}.isString() && ${MEU}.matches(/^(admin|supervisor|tecnico|unidade)$/)`;
const ADM = `auth != null && ${ADMIN}`;
const MINHA_UNI = "root.child('usuarios/' + auth.uid + '/unidade').val()";

const conhecidas = new Set(GT.FUNCOES.map(([k]) => k).concat(GT.AREAS.map(([k]) => k), Object.keys(GT.ABA_DE)));
const pess = f => `root.child('permissoes_pessoa/' + auth.uid + '/${f}').val()`;
// Valor de uma função para a pessoa logada (sem as travas): pessoa → nível
const VD = f => {
  if (!conhecidas.has(f)) throw new Error('função desconhecida: ' + f);
  return `(${pess(f)} === 'liberar' || (${pess(f)} !== 'bloquear' && root.child('permissoes/' + ${MEU} + '/${f}').val() === true))`;
};
// O que precisa ser verdade para poder f (GT.podeComo)
function req(f) {
  if (GT.ehArea(f)) return [f];
  const r = ['area_sistema'], x = GT.ABA_DE[f];
  if (x) { r.push(x.m.perm); if (x.tipo === 'editar') r.push(x.a.k + '_ver'); }
  r.push(f);
  return [...new Set(r)];
}
// Pode qualquer uma das funções? Administrador sempre. O que é comum a todas
// (área, módulo) entra uma vez só, para a regra não crescer à toa.
function POD(...fs_) {
  const rs = fs_.map(req);
  const comum = rs[0].filter(k => rs.every(r => r.includes(k)));
  const resto = rs.map(r => r.filter(k => !comum.includes(k)));
  const partes = comum.map(VD);
  if (!resto.some(r => !r.length)) partes.push('(' + resto.map(r => '(' + r.map(VD).join(' && ') + ')').join(' || ') + ')');
  return `(auth != null && (${ADMIN} || (${NIV} && ${partes.join(' && ')})))`;
}
// Área de Solicitações, com unidade no cadastro
const SOL = `(auth != null && (${ADMIN} || (${NIV} && ${VD('area_solicitacoes')})) && root.child('usuarios/' + auth.uid + '/unidade').isString())`;
// Agente dos PCs: entra com a conta cujo e-mail está em itAgenteConta/email
const AG = "auth != null && auth.token.email === root.child('itAgenteConta/email').val()";

// ---- grupos de permissão (cada nó usa um) ----
const SIS = POD('area_sistema');
const FINR = POD('ver_financeiro');
const FINW = POD('fin_solicitacoes_editar', 'fin_estoque_editar', 'fin_calendario_editar');
const FINW_CFG = POD('fin_solicitacoes_editar', 'fin_estoque_editar', 'fin_calendario_editar', 'fin_config_editar');
const FINCFG = POD('fin_config_editar');
const CAD = POD('editar_cadastros', 'fin_config_editar');
const INVR = POD('ver_inventario');
const INVW = POD('inv_dashboard_editar', 'inv_equip_editar', 'inv_estoque_editar', 'inv_config_editar');

// ---- usuários (cadastro, aprovação, bloqueio) ----
const ALVO = "data.child('perfil').val()", NOVO = "newData.child('perfil').val()";
// Cadastro novo pela própria pessoa: só nasce pendente, sem unidade
const SELF = `auth != null && auth.uid === $uid && !data.exists() && ${NOVO} === 'pendente' && !newData.child('unidade').exists() && !newData.child('perfil_antes').exists()`;
const CRIAR = `!data.exists() && ${POD('usuarios_criar')}`;
const APAGAR = `data.exists() && !newData.exists() && ((${ALVO} === 'unidade' && ${POD('usuarios_apagar_unidade')}) || (${ALVO} === 'tecnico' && ${POD('usuarios_apagar_tecnico')}) || (${ALVO} === 'supervisor' && ${POD('usuarios_apagar_supervisor')}) || ((${ALVO} === 'pendente' || ${ALVO} === 'bloqueado') && ${POD('usuarios_aprovar')}))`;
// Mudar o perfil, a unidade e aprovar cadastro: só o administrador (pedido de 29/12/2026).
// Os outros, com a permissão, só bloqueiam/desbloqueiam (guardando e devolvendo o
// perfil de antes) e mudam o setor e o nome de quem já foi aprovado.
const ANTES = c => `${c}.child('perfil_antes').val()`;
const MESMA_UNI = "newData.child('unidade').val() === data.child('unidade').val()";
const MESMO_PERFIL = `${NOVO} === ${ALVO} && ${ANTES('newData')} === ${ANTES('data')}`;
const BLOQUEIA = `${ALVO} !== 'bloqueado' && ${ALVO} !== 'pendente' && ${NOVO} === 'bloqueado' && ${ANTES('newData')} === ${ALVO}`;
const DESBLOQUEIA = `${ALVO} === 'bloqueado' && ${NOVO} !== 'bloqueado' && ${NOVO} !== 'pendente' && (${NOVO} === ${ANTES('data')} || (!data.child('perfil_antes').exists() && ${NOVO} === 'unidade'))`;
const EDITAR = `data.exists() && newData.exists() && ${MESMA_UNI} && ((((${BLOQUEIA}) || (${DESBLOQUEIA})) && ${POD('usuarios_bloquear')}) || (${ALVO} !== 'pendente' && ${MESMO_PERFIL} && ${POD('usuarios_aprovar')}))`;
// A própria pessoa (já aprovada) muda o nome, o telefone e o "sobre" no Perfil
const EU_EDITO = "auth != null && auth.uid === $uid && data.parent().child('perfil').isString() && data.parent().child('perfil').val().matches(/^(admin|supervisor|tecnico|unidade)$/)";
// Conta de outra pessoa: administrador faz tudo; os outros níveis só com a
// permissão e nunca em administrador (nem dando o nível Administrador)
const OUTRO = `auth != null && auth.uid !== $uid && (${ADMIN} || (${ALVO} !== 'admin' && ${NOVO} !== 'admin' && (${CRIAR} || ${APAGAR} || ${EDITAR})))`;

// Senha guardada dentro do inventário/Template: proibida (vai para itSenhas)
const SEM_SENHA = { '.validate': 'false' };
const SENHAS_PC = { access_any_pass: SEM_SENHA, access_pc_pass: SEM_SENHA, access_rdp_pass: SEM_SENHA };
// Log: só acrescenta. Regravar a mesma chave só com o mesmo registro (duas
// abas gravando o mesmo alerta). Apagar: só administrador (no nó de cima).
const MESMO = campos => campos.map(c => `newData.child('${c}').val() === data.child('${c}').val()`).join(' && ');
const leituraEscrita = (r, w) => ({ '.read': r, '.write': w });

// ---- Limites de tamanho (contra encher o banco: 1 GB guardado, 10 GB/mês) ----
// Valem para quem não é administrador (o administrador importa backup antigo).
// Folga de ~10x sobre o maior registro real (dez/2026).
// TXT(n): texto de até n letras, número ou sim/não; nada de objeto dentro.
const TXT = n => `((newData.isString() && newData.val().length <= ${n}) || newData.isNumber() || newData.isBoolean())`;
// Só os campos que o sistema grava ($v = nome da variável do nó)
const SO = ($v, campos) => `${$v}.matches(/^(${campos.join('|')})$/)`;
const REGISTRO = { '.validate': `(${ADM}) || newData.hasChildren()` };
// atorUid / uid: quem fez (o Perfil › Atividade acha os logs da pessoa por ele; os antigos, pelo nome)
const CAMPOS_LOG = ['ts', 'ator', 'atorTipo', 'atorUid', 'unitName', 'modulo', 'acao', 'detalhe', 'alvo'];
const CAMPOS_PEDIDO = ['unitId', 'unitName', 'setor', 'groupId', 'groupName', 'urgent', 'obs', 'status', 'createdAt',
  'shippedStatus', 'shippedAt', 'solicitanteUid', 'solicitanteNome', 'solicitanteEmail',
  'num', 'cor', 'nums', 'cores', 'qty', 'modelo', 'batModel', 'reason', 'product', 'seq'];
// O pedido é desta pessoa: ela fez, ou não tem dono e é da unidade do cadastro dela
const PED = c => `root.child('requests/' + $id + '/${c}')`;
const DONO_PEDIDO = `(${PED('solicitanteUid')}.val() === auth.uid || (!${PED('solicitanteUid')}.exists() && ${PED('paraUnidade')}.val() === ${MINHA_UNI}))`;
const CAMPOS_ITLOG = ['ts', 'user', 'uid', 'admin', 'equipCode', 'tipo', 'acao', 'detalhe', 'unitId'];
const CAMPOS_ALERTA = ['ts', 'id', 'tipo', 'nivel', 'txt', 'estado'];

const regras = {
  rules: {
    usuarios: {
      '.read': `${ADM} || ${POD('usuarios_ver')}`,
      '$uid': {
        '.read': 'auth != null && auth.uid === $uid',
        '.write': `(${SELF}) || (${OUTRO})`,
        '.validate': "newData.hasChild('perfil')",
        perfil: { '.validate': "newData.isString() && newData.val().matches(/^(pendente|unidade|tecnico|supervisor|admin|bloqueado)$/)" },
        // Perfil da pessoa (Sobre): ela mesma muda o nome, o telefone e o "sobre"
        nome: { '.write': EU_EDITO, '.validate': `(${ADM}) || (newData.isString() && newData.val().length > 0 && newData.val().length <= 300)` },
        tel: { '.write': EU_EDITO, '.validate': `(${ADM}) || (newData.isString() && newData.val().length <= 40)` },
        sobre: { '.write': EU_EDITO, '.validate': `(${ADM}) || (newData.isString() && newData.val().length <= 600)` },
        // Cada campo: texto curto. Quem se cadastra sozinho só grava nome, e-mail e data
        '$campo': { '.validate': `${TXT(300)} && (auth.uid !== $uid || ${SO('$campo', ['nome', 'email', 'criado_em'])})` }
      }
    },
    // Tabela por nível: todo mundo lê (cada um calcula o que pode); só o administrador muda
    permissoes: { '.read': LIB, '.write': ADM,
      '$nivel': { '.validate': "$nivel.matches(/^(unidade|tecnico|supervisor)$/)",
        '$func': { '.validate': "$func.matches(/^[a-z_]{3,40}$/) && newData.isBoolean()" } } },
    // Exceções por pessoa: a pessoa lê só as dela; só o administrador muda
    permissoes_pessoa: {
      '.read': ADM, '.write': ADM,
      '$uid': {
        '.read': 'auth != null && auth.uid === $uid',
        '$func': { '.validate': "$func.matches(/^[a-z_]{3,40}$/) && newData.isString() && newData.val().matches(/^(liberar|bloquear)$/)" }
      }
    },

    // ---- Cadastros comuns: as duas áreas leem ----
    units: leituraEscrita(LIB, CAD),
    unitSetores: { '.read': LIB, '.write': CAD,
      // Unidade sem setor ganha "Própria Unidade" na 1ª abertura (qualquer área)
      '$u': { padrao: { '.write': `${LIB} && !data.exists() && newData.val() === 'Própria Unidade' && root.child('units/' + $u).exists()` } } },
    groups: leituraEscrita(LIB, FINCFG),
    groupMeta: leituraEscrita(LIB, FINCFG),
    subOpts: leituraEscrita(LIB, FINCFG),
    subgroups: leituraEscrita(LIB, FINCFG),

    // ---- Financeiro ----
    requests: {
      // Painel: quem vê o Financeiro. Área de Solicitações: cada pessoa vê só
      // os pedidos dela (consulta por solicitanteUid) e os sem dono da unidade
      // do cadastro dela (consulta por paraUnidade: os antigos, do tempo do
      // login por unidade, e os que o TI lança pela unidade). A lista inteira,
      // a consulta por unitId e os pedidos dos outros são recusados.
      '.read': `${FINR} || (${SOL} && query.orderByChild === 'solicitanteUid' && query.equalTo === auth.uid) || (${SOL} && query.orderByChild === 'paraUnidade' && query.equalTo === ${MINHA_UNI})`,
      '.write': FINW,
      '.indexOn': ['unitId', 'solicitanteUid', 'paraUnidade'],
      '$id': {
        // Solicitações: só cria pedido novo, da própria unidade, em nome próprio
        '.write': `${SOL} && !data.exists() && newData.child('unitId').val() === ${MINHA_UNI} && newData.child('status').val() === 'Solicitado' && newData.child('solicitanteUid').val() === auth.uid`,
        // ...e confirma o recebimento do próprio pedido (ou de um sem dono da unidade dela)
        // Quem não edita o Financeiro só grava os campos do formulário, com tamanho
        '$campo': { '.validate': `(${FINW}) || (${SO('$campo', CAMPOS_PEDIDO)} && ${TXT(2000)})` },
        recebidoAt: { '.write': `${SOL} && ${DONO_PEDIDO} && newData.isString()`, '.validate': TXT(100) },
        recebidoPor: { '.write': `${SOL} && ${DONO_PEDIDO} && newData.isString()`, '.validate': TXT(300) },
        recebidoPorUid: { '.write': `${SOL} && ${DONO_PEDIDO} && newData.val() === auth.uid`, '.validate': TXT(128) }
      }
    },
    meta: { '.read': FINR, '.write': FINW,
      // Número sequencial dos pedidos (SL-n): a Área de Solicitações só avança o contador
      lastSeq: { '.read': SOL, '.write': `${SOL} && newData.isNumber() && ((!data.exists() && newData.val() >= 1 && newData.val() <= 50) || (data.exists() && newData.val() > data.val() && newData.val() <= data.val() + 50))` } },
    compras: leituraEscrita(FINR, FINW),
    estoque: leituraEscrita(FINR, FINW),
    estoqueMov: leituraEscrita(FINR, FINW),
    suppliers: leituraEscrita(FINR, FINW_CFG),
    config: leituraEscrita(FINR, FINW_CFG),
    metas: leituraEscrita(FINR, FINW_CFG),
    // Log de atividade: todos acrescentam; lê quem tem a Área do Sistema; só o administrador apaga
    activityLog: { '.read': SIS, '.write': ADM,
      '$id': { '.write': `${LIB} && !data.exists() && newData.exists()`, ...REGISTRO,
        '$campo': { '.validate': `(${ADM}) || (${SO('$campo', CAMPOS_LOG)} && ${TXT(3000)})` },
        // Lista do que mudou: até 100 linhas de {campo, de, para}
        mudancas: { ...REGISTRO,
          '$i': { '.validate': `(${ADM}) || ($i.matches(/^[0-9]{1,2}$/) && newData.hasChildren())`,
            '$f': { '.validate': `(${ADM}) || (${SO('$f', ['campo', 'de', 'para'])} && ${TXT(500)})` } } } } },

    // ---- Inventário ----
    itInventory: { '.read': INVR, '.write': INVW,
      '$u': { wifi_pass: SEM_SENHA, computers: { '$c': SENHAS_PC }, wifis: { '$w': { pass: SEM_SENHA } } } },
    itSettings: { '.read': INVR, '.write': INVW, compPresets: { '$p': SENHAS_PC } },
    // Senhas dos guichês (Wi-Fi, AnyDesk, PC, RDP e as dos Templates)
    itSenhas: leituraEscrita(POD('inv_senhas_ver'), POD('inv_senhas_editar')),
    itEquipamentos: leituraEscrita(INVR, INVW),
    itCategoriasEquip: leituraEscrita(INVR, INVW),
    itFabricantes: leituraEscrita(INVR, INVW),
    itFornecedores: leituraEscrita(INVR, INVW),
    itTiposEquip: leituraEscrita(INVR, INVW),
    itConvenios: leituraEscrita(INVR, INVW),
    // Aba Acessos (senhas de sistemas): começa só para administrador
    itAccesses: leituraEscrita(POD('inv_acessos_ver'), POD('inv_acessos_editar')),
    itCategoriasAcesso: leituraEscrita(INVR, POD('inv_acessos_editar', 'inv_config_editar')),
    // Chave de assinatura das ações (cifrada com a senha da unidade)
    itAcoesChaves: leituraEscrita(INVR, POD('inv_dashboard_editar')),
    // Conta do agente: quem instala o agente (editar o Dashboard) baixa; só o administrador troca
    itAgenteConta: leituraEscrita(POD('inv_dashboard_editar'), ADM),
    itAgente: { '.read': INVR, '.write': INVW, '$pc': { '.read': AG, '.write': AG } },
    itAgenteHist: { '.read': INVR, '.write': INVW, '$pc': { '.write': AG } },
    itAgenteCmd: {
      '.read': INVR, '.write': INVW,
      // O agente só responde ou limpa ações que já existem; criar ação é do sistema (e vai assinada)
      '$pc': { '.read': AG, '.indexOn': ['status'], '$id': { '.write': `${AG} && data.exists()` } }
    },
    itAgenteScript: { '.read': `(${INVR}) || (${AG})`, '.write': INVW },
    itLogs: { '.read': INVR, '.write': ADM,
      '$k': { '.write': `((${INVR}) && newData.exists() && (!data.exists() || (${MESMO(['acao', 'equipCode', 'user'])}))) || (${AG} && !data.exists() && newData.child('user').val() === 'agente')`, ...REGISTRO,
        '$campo': { '.validate': `(${ADM}) || (${SO('$campo', CAMPOS_ITLOG)} && ${TXT(2000)})` } } },
    itAlertasLog: { '.read': INVR, '.write': ADM,
      '$pc': { '$k': { '.write': `(${INVR}) && newData.exists() && (!data.exists() || (${MESMO(['id', 'estado'])}))`, ...REGISTRO,
        '$campo': { '.validate': `(${ADM}) || (${SO('$campo', CAMPOS_ALERTA)} && ${TXT(1000)})` } } } },

    // Qualquer outro caminho (inclusive os antigos sem uso): só administrador
    '$outro': { '.read': ADM, '.write': ADM }
  }
};
const saida = process.argv[2] || path.join(PROJ, 'database.rules.json');
const txt = JSON.stringify(regras, null, 2) + '\n';
fs.writeFileSync(saida, txt);
console.log('gravado', saida, (txt.length / 1024).toFixed(1), 'KB (limite 256 KB)');
