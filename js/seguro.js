/* ══════════════════════════════════════════════════════════
   Filtros contra "código escondido" (XSS)
   Todo texto que vem do banco (nome, observação, log, código…) e entra
   numa tela montada com HTML passa por um destes filtros. Assim um
   <img onerror=…> digitado numa observação aparece como texto e nunca
   roda na tela de quem abre (por exemplo, o administrador).
   Carregado antes dos outros scripts em index.html, financeiro.html e
   inventario.html.
     escHTML(v)   → texto dentro de HTML ou de atributo  (<b>${…}</b>, title="${…}")
     escJS(v)     → texto dentro de aspas num comando JS ('${…}')
     escJSAttr(v) → texto entre aspas dentro de onclick="f('${…}')"
     escURL(v)    → endereço em href/src: só http(s), mailto, tel, blob,
                    imagem embutida ou caminho do próprio site
     urlSegura(v) → mesmo critério, para endereço posto direto no elemento
                    (a.href = …, iframe.src = …, window.open(…)); devolve '' se barrado
   String(v) de propósito (igual a ${v}): undefined continua "undefined".
   ══════════════════════════════════════════════════════════ */
function escHTML(v) {
  return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escJS(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"')
    .replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
    .replace(/</g, '\\x3c');
}
function escJSAttr(v) { return escHTML(escJS(v)); }
function _urlPermitida(s) {
  const esquema = (/^([a-z][a-z0-9+.-]*):/i.exec(s.replace(/[\s\u0000-\u001f]/g, '')) || [])[1];
  return !esquema || /^(https?|mailto|tel|blob)$/i.test(esquema) || /^data:image\//i.test(s);
}
function escURL(v) {
  const s = String(v).trim();
  return _urlPermitida(s) ? escHTML(s) : '#';
}
function urlSegura(v) {
  const s = String(v ?? '').trim();
  return _urlPermitida(s) ? s : '';
}
