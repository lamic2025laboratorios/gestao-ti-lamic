/* ══════════════════════════════════════════════════════════
   Inventário TI — senhas dos guichês num caminho próprio do banco
   As senhas de AnyDesk, PC e RDP dos computadores, as dos Wi-Fi das
   unidades e as dos Templates de computador (Estoque) ficavam dentro de
   itInventory e itSettings, que todo mundo do Inventário lê. Agora ficam em
   itSenhas, que as regras do banco só entregam para quem tem a permissão
   "Inventário › Senhas dos guichês" (por padrão, quem já tem o Inventário).
   Como funciona, sem mudar o resto do inv_script.js:
   - Ao LER itInventory/itSettings, as senhas de itSenhas são colocadas de
     volta nos mesmos campos (comp.access_any_pass, wifi.pass...). As telas
     continuam iguais.
   - Ao GRAVAR, as senhas saem da cópia que vai para itInventory/itSettings e
     vão para itSenhas (só para quem pode editar as senhas).
   - Wi-Fi e Template ganham um id (wifi.id, preset.sid) para a senha achar o
     dono certo mesmo se a lista mudar de ordem.
   Carregado depois do inv_script.js e do inv_grupos.js, antes do
   inv_permissoes.js (que chama invSenhasAplicar quando a permissão muda).
   ══════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  var CAMPOS_PC = ['access_any_pass', 'access_pc_pass', 'access_rdp_pass'];
  var NOS = { itInventory: 'inv', itSettings: 'presets' };
  var segredos = { inv: null, presets: null };   // null = ainda não chegou do banco
  var ultimo = {};                               // nome → {cb, val} do último itInventory/itSettings
  var entregueComSenhas = {};                    // nome → a última entrega à tela já tinha as senhas do banco?
  var parar = [];                                // funções para parar de escutar itSenhas
  var esperando = [];                            // gravações esperando as senhas chegarem
  var avisouEm = 0;

  function gt() {
    try { var g = window.parent !== window && window.parent.GT; return g && g.sessao && typeof g.pode === 'function' ? g : null; }
    catch (e) { return null; }
  }
  function podeVer() { var g = gt(); return !!(g && g.pode('inv_senhas_ver')); }
  function podeEditar() { var g = gt(); return !!(g && g.pode('inv_senhas_editar')); }
  function chaves(v) { return !v || typeof v !== 'object' ? [] : Array.isArray(v) ? v.map(function (_, i) { return i; }) : Object.keys(v); }
  function chaveBanco(k) { return String(k).replace(/[.#$\[\]\/]/g, '_'); }
  function novoId(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function clonar(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }
  function avisar(t) {
    if (Date.now() - avisouEm < 4000) return; avisouEm = Date.now();
    setTimeout(function () { alert(t); }, 0);
  }

  // Dá id a Wi-Fi e Template que ainda não têm (no próprio objeto: o id é salvo junto)
  function darIds(nome, d) {
    if (!d || typeof d !== 'object') return;
    if (nome === 'inv') chaves(d).forEach(function (i) {
      var u = d[i]; if (!u || !u.wifis) return;
      chaves(u.wifis).forEach(function (j) { var w = u.wifis[j]; if (w && typeof w === 'object' && !w.id) w.id = novoId('w'); });
    });
    else if (d.compPresets) chaves(d.compPresets).forEach(function (j) { var p = d.compPresets[j]; if (p && typeof p === 'object' && !p.sid) p.sid = novoId('t'); });
  }
  // Tira as senhas de uma cópia: devolve {limpo, seg, tem}
  function separar(nome, d) {
    darIds(nome, d);
    var limpo = clonar(d), seg = {}, tem = false;
    if (!limpo || typeof limpo !== 'object') return { limpo: limpo, seg: seg, tem: tem };
    var tirar = function (obj, campos) {
      var s = null;
      campos.forEach(function (f) { if (f in obj) { if (obj[f] !== '' && obj[f] != null) { s = s || {}; s[f] = String(obj[f]); tem = true; } delete obj[f]; } });
      return s;
    };
    if (nome === 'inv') chaves(limpo).forEach(function (i) {
      var u = limpo[i]; if (!u || typeof u !== 'object' || !u.id) return;
      var su = {};
      chaves(u.computers).forEach(function (j) { var c = u.computers[j]; if (!c || typeof c !== 'object' || !c.id) return; var s = tirar(c, CAMPOS_PC); if (s) (su.c = su.c || {})[chaveBanco(c.id)] = s; });
      chaves(u.wifis).forEach(function (j) { var w = u.wifis[j]; if (!w || typeof w !== 'object' || !w.id) return; var s = tirar(w, ['pass']); if (s) (su.w = su.w || {})[chaveBanco(w.id)] = s; });
      if (su.c || su.w) seg[chaveBanco(u.id)] = su;
    });
    else chaves(limpo.compPresets).forEach(function (j) {
      var p = limpo.compPresets[j]; if (!p || typeof p !== 'object' || !p.sid) return;
      var s = tirar(p, CAMPOS_PC); if (s) seg[chaveBanco(p.sid)] = s;
    });
    return { limpo: limpo, seg: seg, tem: tem };
  }
  // Põe as senhas de itSenhas de volta nos campos de sempre. Sempre numa cópia:
  // a tela mexe no que recebe (migrações, Templates), e o valor guardado aqui
  // tem que continuar sendo o do banco.
  function juntar(nome, val) {
    var seg = segredos[nome];
    if (!val || typeof val !== 'object') return val;
    var d = clonar(val);
    if (!seg) return d;
    var por = function (obj, s) { if (s) Object.keys(s).forEach(function (f) { obj[f] = s[f]; }); };
    if (nome === 'inv') chaves(d).forEach(function (i) {
      var u = d[i]; if (!u || !u.id) return; var su = seg[chaveBanco(u.id)]; if (!su) return;
      chaves(u.computers).forEach(function (j) { var c = u.computers[j]; if (c && c.id && su.c) por(c, su.c[chaveBanco(c.id)]); });
      chaves(u.wifis).forEach(function (j) { var w = u.wifis[j]; if (w && w.id && su.w) por(w, su.w[chaveBanco(w.id)]); });
    });
    else chaves(d.compPresets).forEach(function (j) { var p = d.compPresets[j]; if (p && p.sid) por(p, seg[chaveBanco(p.sid)]); });
    return d;
  }
  window.invSenhasJuntar = function (no, val) { return NOS[no] ? juntar(NOS[no], val) : val; };

  var listenOriginal = DB.listen, setOriginal = DB.set;

  // Leitura: entrega com as senhas; guarda o último para juntar de novo quando elas chegarem
  DB.listen = function (p, cb) {
    var nome = NOS[p];
    if (!nome) return listenOriginal(p, cb);
    return listenOriginal(p, function (val) {
      ultimo[nome] = { cb: cb, val: clonar(val) };
      entregueComSenhas[nome] = segredos[nome] !== null;
      cb(juntar(nome, val));
    });
  };
  // Entrega de novo à tela o último valor, com ou sem as senhas. Se a tela do
  // Inventário não está montada (ex.: nenhuma aba liberada), a pintura falha
  // e tudo bem: os dados ficam certos e a próxima abertura pinta.
  function reentregar(nome) { var u = ultimo[nome]; if (u) { entregueComSenhas[nome] = segredos[nome] !== null; try { u.cb(juntar(nome, u.val)); } catch (e) { console.warn('[senhas] tela não atualizada agora:', e && e.message); } } }
  // Junta b em cima de a (cópia), campo a campo: só acrescenta e troca, nunca apaga
  function somar(a, b) {
    var r = clonar(a) || {};
    Object.keys(b || {}).forEach(function (k) {
      r[k] = b[k] && typeof b[k] === 'object' && r[k] && typeof r[k] === 'object' ? somar(r[k], b[k]) : b[k];
    });
    return r;
  }

  // Gravação: a cópia vai sem senhas; as senhas vão para itSenhas
  DB.set = function (p, d) {
    var nome = NOS[p];
    if (!nome) return setOriginal(p, d);
    var r = separar(nome, d);
    // A tela tinha as senhas do banco quando a pessoa editou? Se não (salvou
    // antes de elas chegarem), as que faltam não foram apagadas por ela: só
    // acrescenta e troca as que ela digitou, sem apagar nenhuma.
    var completo = segredos[nome] !== null && !!entregueComSenhas[nome];
    var principal = setOriginal(p, r.limpo);
    if (!podeVer()) {
      // Sem a permissão a tela nem mostra senhas: se alguém digitou uma, ela não é salva
      if (r.tem) avisar('As senhas digitadas não foram salvas: o seu usuário não tem a permissão "Senhas dos guichês" do Inventário. O resto foi salvo.');
      return principal;
    }
    var gravarSenhas = function () {
      var novo = completo ? r.seg : somar(segredos[nome], r.seg);
      if (_dbIgual(segredos[nome] || {}, novo)) return null;   // nenhuma senha mudou
      if (!podeEditar()) {
        avisar('As senhas não foram alteradas: o seu usuário pode ver, mas não editar, as senhas dos guichês. O resto foi salvo.');
        return null;
      }
      return setOriginal('itSenhas/' + nome, novo);
    };
    // Só grava as senhas depois que as do banco chegaram: antes disso esta tela
    // não as tem, e gravar apagaria as que estão lá.
    var senhas = segredos[nome] !== null ? Promise.resolve().then(gravarSenhas)
      : new Promise(function (ok, erro) {
          var t = setTimeout(function () { erro(new Error('As senhas do banco não chegaram a tempo; tente salvar de novo.')); }, 10000);
          esperando.push(function () { clearTimeout(t); ok(); });
        }).then(gravarSenhas);
    senhas.catch(function (e) { console.error('[senhas] gravar', e); avisar('Não foi possível salvar as senhas: ' + (e && e.message || e)); });
    return Promise.all([principal, senhas.catch(function () {})]).then(function (x) { return x[0]; });
  };

  // Escuta itSenhas só com a permissão (o banco recusa para os outros)
  function ligar() {
    if (parar.length) return;
    ['inv', 'presets'].forEach(function (nome) {
      var off = listenOriginal('itSenhas/' + nome, function (val) {
        segredos[nome] = val || {};
        var fila = esperando; esperando = []; fila.forEach(function (f) { f(); });
        reentregar(nome === 'inv' ? 'inv' : 'presets');
      });
      parar.push(off);
    });
  }
  function desligar() {
    parar.forEach(function (f) { try { if (typeof f === 'function') f(); } catch (e) {} });
    parar = []; segredos = { inv: null, presets: null };
    reentregar('inv'); reentregar('presets');   // tira as senhas da tela
  }
  window.invSenhasAplicar = function () { if (podeVer()) ligar(); else if (parar.length) desligar(); };
  document.addEventListener('firebaseReady', function () { setTimeout(window.invSenhasAplicar, 0); });
})();
