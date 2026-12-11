// ════════════════════════════════════════════════════════
//  EANDRES SIL — Vista: Asistente IA
//  Gemini · Lyzr · Análisis de documentos
// ════════════════════════════════════════════════════════

import { escapeHtml, showToast } from '../utils/helpers.js';
import { getApiKey, getLyzrApiKey } from './Configuracion.js';
import { db, collection, getDocs, query, orderBy, where, doc, getDoc } from '../services/firebase.js';
import { bloquePerfilPractica } from '../services/modules.js';
import { GEMINI_MODEL_DEFAULT, MAX_TOKENS_MIN, REGLAS_BASE_IA } from '../services/iaConfig.js';
import { extraerTextoDocumento, textoParaIA } from '../services/lectorDocumentos.js';
const CLOUDINARY_CLOUD  = 'dhxafk0ex';
const CLOUDINARY_PRESET = 'eandres_docs';
const LYZR_AGENT_ID  = '6a15edb3bf5922c43b8c9466';
const LYZR_API_URL   = 'https://agent.api.lyzr.ai/v3/inference/chat/';

// ────────────────────────────────────────────────────────
// GEMINI API
// ────────────────────────────────────────────────────────
let _modeloCache = null;
export async function getGeminiModel() {
  if (_modeloCache) return _modeloCache;
  try {
    const uid = window._fbUser?.uid;
    if (uid) {
      const snap = await getDoc(doc(db, `lexia/${uid}/config/settings`));
      const m = snap.exists() ? (snap.data().geminiModel || '').trim() : '';
      if (m) { _modeloCache = m; return m; }
    }
  } catch {}
  _modeloCache = GEMINI_MODEL_DEFAULT;
  return _modeloCache;
}

/**
 * Llamada única a Gemini. Agrega siempre:
 *  - las reglas base del estudio (sin citas inventadas, [VERIFICAR], borrador),
 *  - el perfil de práctica (módulo del fuero del expediente activo + alertas),
 * salvo que se pase { sinPerfil: true }.
 * Avisa si la respuesta se cortó por longitud o fue bloqueada.
 */
export async function callGemini(systemPrompt, messages, maxTokens = 2000, opts = {}) {
  const key = await getApiKey();
  if (!key) return null;

  let sys = REGLAS_BASE_IA + (systemPrompt ? '\n\n' + systemPrompt : '');
  if (!opts.sinPerfil) {
    try {
      const perfil = await bloquePerfilPractica(opts.expediente ?? window._currentExpData ?? null);
      sys += perfil.texto;
      window._ultimoModuloIA = perfil.cargado ? perfil.moduloId : null;
    } catch (e) { console.warn('No se pudo cargar el perfil de práctica:', e); }
  }

  const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const body = {
    contents,
    system_instruction: { parts: [{ text: sys }] },
    generationConfig: { maxOutputTokens: Math.max(maxTokens, MAX_TOKENS_MIN) }
  };
  const modelo = await getGeminiModel();
  const url  = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body)
  });
  if (!resp.ok) {
    const e = await resp.json().catch(() => ({}));
    throw new Error(e.error?.message || 'Error ' + resp.status);
  }
  const data = await resp.json();
  const cand = data.candidates?.[0];
  if (!cand) {
    const motivo = data.promptFeedback?.blockReason;
    return motivo ? `⚠️ Gemini no respondió (bloqueo: ${motivo}).` : 'Sin respuesta.';
  }
  const texto = (cand.content?.parts || [])
    .filter(p => typeof p.text === 'string' && !p.thought)
    .map(p => p.text).join('');
  let salida = texto || 'Sin respuesta.';
  if (cand.finishReason === 'MAX_TOKENS') {
    salida += '\n\n⚠️ [La respuesta se cortó por longitud. Escribí "continuá" en el chat para obtener el resto.]';
  } else if (cand.finishReason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(cand.finishReason)) {
    salida += `\n\n⚠️ [Respuesta interrumpida: ${cand.finishReason}]`;
  }
  return salida;
}

// ────────────────────────────────────────────────────────
// CHAT PRINCIPAL (panel global)
// ────────────────────────────────────────────────────────
export function setAIPrompt(text) {
  const el = document.getElementById('ai-input');
  if (el) { el.value = text; el.focus(); }
}

export async function sendAI(contextDoc) {
  const input   = document.getElementById('ai-input');
  const msg     = input?.value?.trim() || '';
  if (!msg) return;
  if (input) input.value = '';

  const history = document.getElementById('ai-chat-history');
  const userDiv = document.createElement('div');
  userDiv.style.cssText = 'background:#fff;border:1px solid var(--border-light);border-radius:10px;padding:12px 16px;margin-bottom:10px';
  userDiv.innerHTML = `<div style="font-size:11px;color:var(--muted);margin-bottom:4px;font-weight:600">TÚ</div><div style="font-size:13.5px;color:var(--ink)">${escapeHtml(msg)}</div>`;
  history.appendChild(userDiv);
  history.scrollTop = history.scrollHeight;

  const loadDiv = document.createElement('div');
  loadDiv.style.cssText = 'background:linear-gradient(135deg,rgba(26,26,46,.08),rgba(22,33,62,.08));border-radius:10px;padding:14px 16px;border:1px solid rgba(168,180,212,.15);margin-bottom:10px';
  loadDiv.innerHTML = `<div style="font-size:11px;color:var(--muted);margin-bottom:5px;font-weight:600">✦ ASISTENTE IA</div><div class="ai-typing" style="font-size:13.5px;color:var(--slate)">Analizando...</div>`;
  history.appendChild(loadDiv);
  history.scrollTop = history.scrollHeight;

  let sysPrompt = `Sos el asistente jurídico del estudio EANDRES SIL (Dr. Eduardo N. Andrés), especializado en derecho argentino: laboral (defensa del empleador), civil, comercial, administrativo y habilitaciones.
Hablás en español argentino. Sos preciso y vas a lo central: lo importante en pocas líneas.
Fecha actual: ${new Date().toLocaleDateString('es-AR')}.
Expedientes activos del estudio: ${(window._allExpedientes || []).length}.`;

  if (window._currentExpData) {
    const e = window._currentExpData;
    sysPrompt += `\n\nEXPEDIENTE EN CONTEXTO:\n- Carátula: ${e.caratula||'—'}\n- N°: ${e.numero||'—'}\n- Fuero: ${e.fuero||'—'}\n- Juzgado: ${e.juzgado||'—'}\n- Cliente: ${e.cliente||'—'}\n- Contraparte: ${e.contraparte||'—'}\n- Estado: ${e.estado||'—'}\n- Próx. Vencimiento: ${e.proxVencimiento||'—'}`;
  }
  if (contextDoc) sysPrompt += `\n\nDOCUMENTO ANALIZADO:\n${textoParaIA(contextDoc).texto}`;

  const msgs = [];
  [...history.querySelectorAll('div[data-role]')].slice(-12).forEach(b => msgs.push({ role: b.dataset.role === 'user' ? 'user' : 'assistant', content: b.dataset.content || '' }));
  msgs.push({ role: 'user', content: msg });
  userDiv.dataset.role = 'user'; userDiv.dataset.content = msg;

  callGemini(sysPrompt, msgs.filter(m => m.content?.trim()), 2000)
    .then(reply => {
      if (!reply) { loadDiv.querySelector('.ai-typing').innerHTML = '<span style="color:#c0392b">⚠️ Configurá tu API key de Gemini en Configuración → Asistente IA.</span>'; return; }
      loadDiv.querySelector('.ai-typing').innerHTML = mdBasico(reply);
      loadDiv.dataset.role = 'assistant'; loadDiv.dataset.content = reply;
      history.scrollTop = history.scrollHeight;
    })
    .catch(err => { loadDiv.querySelector('.ai-typing').innerHTML = `<span style="color:#c0392b">Error: ${escapeHtml(err.message)}</span>`; });
}

// ────────────────────────────────────────────────────────
// CHAT EN CONTEXTO DE EXPEDIENTE
// ────────────────────────────────────────────────────────
export function sendAIExp() {
  const input = document.getElementById('ai-exp-input');
  const msg   = input?.value?.trim();
  if (!msg) return;
  input.value = '';
  const chat = document.getElementById('ai-exp-chat');
  const userDiv = document.createElement('div');
  userDiv.style.cssText = 'background:#fff;border:1px solid var(--border-light);border-radius:8px;padding:10px 12px;font-size:12.5px';
  userDiv.innerHTML = `<strong style="font-size:11px;color:var(--muted)">VOS</strong><br>${escapeHtml(msg)}`;
  chat.appendChild(userDiv);
  chat.scrollTop = chat.scrollHeight;
  const respDiv = document.createElement('div');
  respDiv.style.cssText = 'background:linear-gradient(135deg,rgba(26,26,46,.06),rgba(22,33,62,.06));border-radius:8px;padding:10px 12px;font-size:12.5px;border:1px solid rgba(168,180,212,.15)';
  respDiv.innerHTML = '<strong style="font-size:11px;color:var(--muted)">✦ IA</strong><br><em>Analizando...</em>';
  chat.appendChild(respDiv);
  chat.scrollTop = chat.scrollHeight;
  sendAIConRespDiv(msg, respDiv);
}

export async function sendAIConRespDiv(msg, respDiv) {
  const e   = window._currentExpData || {};
  const sys = `Asistente jurídico argentino. Expediente en contexto: "${e.caratula||'—'}" | Fuero: ${e.fuero||'—'} | Cliente: ${e.cliente||'—'} | Contraparte: ${e.contraparte||'—'} | Estado: ${e.estado||'—'}. Respondé de forma concisa y práctica, yendo a lo central.`;
  try {
    const txt = await callGemini(sys, [{ role: 'user', content: msg }], 1000);
    if (!txt) { respDiv.innerHTML += '<br><span style="color:#c0392b">⚠️ Configurá tu API key de Gemini en Configuración → Asistente IA.</span>'; return; }
    respDiv.innerHTML = `<strong style="font-size:11px;color:var(--muted)">✦ IA</strong><br>${mdBasico(txt)}`;
    respDiv.parentElement.scrollTop = respDiv.parentElement.scrollHeight;
  } catch (err) {
    respDiv.innerHTML += `<br><span style="color:#c0392b">Error: ${escapeHtml(err.message)}</span>`;
  }
}

export function initIATab() { if (window.currentExpId) window.cargarActos?.(window.currentExpId); }

// ────────────────────────────────────────────────────────
// PROCESAMIENTO DE DOCUMENTOS
// ────────────────────────────────────────────────────────
export async function procesarDocIA(file) {
  if (!file) return;
  const status = document.getElementById('ia-file-status');
  status.textContent = '⏳ Procesando ' + file.name + '...';
  status.style.color = 'var(--muted)';
  window._docFile = file;
  try {
    const { texto, aviso } = await extraerTextoDocumento(file);
    window._docTextoIA = texto || `[${aviso}]`;
    if (aviso) { status.textContent = '⚠️ ' + aviso; status.style.color = '#c0392b'; }
    status.textContent = '⏳ Subiendo a la nube...';
    try {
      const result = await subirArchivo(file, pct => { status.textContent = `⏳ Subiendo ${pct}%...`; });
      window._currentDocUrl = result.url;
      if (!window._docTextoIA.startsWith('[')) {
        status.textContent = `✅ ${file.name} — ${window._docTextoIA.length.toLocaleString('es-AR')} caracteres leídos, listo para analizar`;
        status.style.color = '#0B7A4E';
      }
    } catch {
      window._currentDocUrl = '';
      status.textContent = '✅ ' + file.name + ' cargado (sin guardar en nube)';
      status.style.color = '#0B7A4E';
    }
  } catch (e) { status.textContent = '❌ Error: ' + e.message; status.style.color = '#c0392b'; }
}

// Sube el archivo a Firebase Storage (privado, con reglas por usuario: storage.rules).
// Si Storage no está habilitado o falla, usa Cloudinary como antes.
export async function subirArchivo(file, onProgress) {
  const uid = window._fbUser?.uid;
  if (uid) {
    try {
      const { getStorage, ref, uploadBytesResumable, getDownloadURL } = await import('firebase/storage');
      const { app } = await import('../services/firebase.js');
      const ruta = `lexia/${uid}/documentos/${Date.now()}-${file.name.replace(/[^\w.\-]+/g, '_')}`;
      const r = ref(getStorage(app), ruta);
      const tarea = uploadBytesResumable(r, file, { contentType: file.type || undefined });
      await new Promise((res, rej) => tarea.on('state_changed',
        s => onProgress?.(Math.round(s.bytesTransferred / s.totalBytes * 100)), rej, res));
      return { url: await getDownloadURL(r), publicId: ruta, proveedor: 'firebase', formato: file.name.split('.').pop(), tamanio: file.size, paginas: 1 };
    } catch (e) {
      console.warn('Firebase Storage no disponible, se usa Cloudinary:', e.code || e.message);
    }
  }
  return subirArchivoCloudinary(file, onProgress);
}

export async function subirArchivoCloudinary(file, onProgress) {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('upload_preset', CLOUDINARY_PRESET);
    formData.append('folder', 'eandres/documentos');
    formData.append('tags', window._fbUser?.uid || 'anon');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD}/auto/upload`);
    xhr.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(Math.round(e.loaded / e.total * 100)); };
    xhr.onload = () => {
      if (xhr.status === 200) {
        const d = JSON.parse(xhr.responseText);
        resolve({ url: d.secure_url, publicId: d.public_id, formato: d.format, tamanio: d.bytes, paginas: d.pages || 1 });
      } else reject(new Error('Error Cloudinary: ' + xhr.status));
    };
    xhr.onerror = () => reject(new Error('Error de red al subir archivo'));
    xhr.send(formData);
  });
}

// ────────────────────────────────────────────────────────
// ANÁLISIS DE DOCUMENTO (tab IA en expediente)
// ────────────────────────────────────────────────────────
export async function analizarDocumentoIA(tipo) {
  const resultado = document.getElementById('ia-resultado');
  resultado.innerHTML = '<div style="color:var(--muted);font-size:13px">⏳ Analizando con Gemini...</div>';
  const exp     = window._currentExpData || {};
  const rol = rolTexto();
  const prompts = {
    actos:    `Analizá este documento judicial del expediente "${exp.caratula||'sin carátula'}" e identificá TODOS los actos procesales que surjan del texto. No agregues actos que no estén en el documento.
Devolvé cada acto exactamente en este formato, separados por una línea con tres guiones (---):
PARTE: actora | demandada | tribunal | perito | tercero
FECHA: AAAA-MM-DD (o "sin fecha")
TITULO: nombre breve del acto
DESCRIPCION: una o dos oraciones`,
    resumen:  `Hacé un resumen ejecutivo del documento judicial para el expediente "${exp.caratula||''}": tipo de documento, quién lo presentó, puntos principales, pretensión o resolución e impacto para ${exp.cliente||'mi cliente'} (${rol}). Lo importante en pocas líneas.`,
    alegato:  `Represento a ${exp.cliente||'mi cliente'} (${rol}) en "${exp.caratula||''}". Redactá un borrador de alegato con esta estructura: 1) síntesis breve de los hechos en pocas líneas, desde la posición de la contraria; 2) desarrollo extenso del cumplimiento y la posición de mi parte con la prueba producida; 3) recién después, los fundamentos jurídicos orientados a una sentencia favorable. Citas solo verificables; el resto [VERIFICAR].`,
    posicion: `Analizá la posición jurídica de ${exp.cliente||'mi parte'} (${rol}) en "${exp.caratula||''}": puntos favorables (todos, aunque sean discutidos), puntos débiles, riesgos procesales y próximos pasos.`
  };
  const docText = window._docTextoIA || window._currentDocText || '';
  const docUrl  = window._currentDocUrl || '';
  const docIA     = textoParaIA(docText);
  let docInfo   = docText.length > 100
    ? `\n\nDOCUMENTO:\n${docIA.texto}`
    : docUrl
      ? `\n\n[Documento disponible en: ${docUrl} — texto no extraíble. Analizá basándote en el contexto del expediente.]`
      : '\n\n[No se cargó ningún documento. Analizá basándote en el historial del expediente.]';
  const msg = (prompts[tipo] || 'Analizá este documento.') + docInfo;
  try {
    const txt = await callGemini('Sos un asistente jurídico argentino experto.', [{ role: 'user', content: msg }], 8192);
    if (!txt) { resultado.innerHTML = '<span style="color:#c0392b">⚠️ Configurá tu API key de Gemini en Configuración.</span>'; return; }
    _renderIA(resultado, (docIA.recortado ? '⚠️ El documento era muy largo y se analizó solo su primera parte.\n\n' : '') + txt);
    window._iaResultadoTexto = txt;
  } catch (err) { resultado.innerHTML = `<span style="color:#c0392b">Error: ${escapeHtml(err.message)}</span>`; }
}

export function copiarResultadoIA() { navigator.clipboard.writeText(window._iaResultadoTexto || '').then(() => alert('✅ Copiado al portapapeles')); }

export async function guardarActosDeIA() {
  let txt      = window._iaResultadoTexto || '';
  const marca  = txt.indexOf('ACTOS PARA GUARDAR');
  if (marca >= 0) txt = txt.slice(marca + 'ACTOS PARA GUARDAR'.length);
  const bloques = txt.split(/\n\s*---+\s*\n|^---+$/m).filter(b => b.trim());
  let guardados = 0;
  for (const bloque of bloques) {
    const parte  = (bloque.match(/PARTE:\s*(\w+)/i)||[])[1]?.toLowerCase() || 'tribunal';
    const fecha  = (bloque.match(/FECHA:\s*([^\n]+)/i)||[])[1]?.trim() || '';
    const titulo = (bloque.match(/TITULO:\s*([^\n]+)/i)||[])[1]?.trim() || 'Acto procesal';
    const desc   = (bloque.match(/DESCRIPCION:\s*([^\n]+)/i)||[])[1]?.trim() || '';
    if (titulo !== 'Acto procesal' || desc) { await window.guardarActo?.({ parte, fecha, titulo, descripcion: desc }); guardados++; }
  }
  if (guardados > 0) {
    alert(`✅ ${guardados} acto(s) guardados en la pestaña Actos Procesales.`);
    const btn = document.querySelector('[onclick*="tab-actos"]');
    if (btn) window.switchDetailTab?.(btn, 'tab-actos');
  } else { alert('No se detectaron actos en el formato esperado. Guardá manualmente.'); }
}

// ────────────────────────────────────────────────────────
// ROL IA
// ────────────────────────────────────────────────────────
let _rolIA = null;      // rol elegido a mano para el expediente _rolIAExp
let _rolIAExp = null;   // el rol manual no se arrastra a otro expediente

// Rol de mi parte: lo elegido a mano, o lo que surge de las partes del expediente.
export function rolDelExpediente() {
  if (_rolIA && _rolIAExp === window._currentExpData?.id) return _rolIA;
  const partes = window._currentExpData?.partes || [];
  const mia = partes.find(p => p.rolPropio && p.rolPropio !== 'contraparte');
  if (mia) {
    if (/actor/.test(mia.rol || '')) return 'actora';
    if (/demandad/.test(mia.rol || '')) return 'demandada';
    if (/tercero/.test(mia.rol || '')) return 'tercero';
  }
  return 'demandada';
}
function rolTexto() {
  const r = rolDelExpediente();
  return r === 'actora' ? 'parte actora' : r === 'tercero' ? 'tercero' : 'parte demandada';
}
export function setRolIA(rol, btn) {
  _rolIA = rol;
  _rolIAExp = window._currentExpData?.id;
  marcarRolIA(rol, btn);
}

// Resalta el botón del rol que efectivamente usa la IA (manual o tomado de las partes)
export function marcarRolIA(rol = rolDelExpediente(), btn = null) {
  const botones = document.querySelectorAll('[onclick^="setRolIA"]');
  botones.forEach(b => { b.style.fontWeight = 'normal'; b.style.outline = 'none'; });
  btn = btn || [...botones].find(b => b.getAttribute('onclick').includes(`'${rol}'`));
  if (btn) { btn.style.fontWeight = '700'; btn.style.outline = '2px solid currentColor'; }
  const labels = { actora: 'Parte Actora', demandada: 'Parte Demandada', tercero: 'Tercero' };
  const lbl = document.getElementById('rol-ia-label');
  const txt = document.getElementById('rol-ia-txt');
  if (lbl) lbl.style.display = '';
  if (txt) txt.textContent = labels[rol] || rol;
}

// ────────────────────────────────────────────────────────
// CONTEXTO DEL EXPEDIENTE
// ────────────────────────────────────────────────────────
export async function obtenerContextoExpediente() {
  const e   = window._currentExpData || {};
  const uid = window._fbUser?.uid; if (!uid) return null;
  const expId = window.currentExpId;
  let movimientos = [], documentos = [], actos = [];
  try {
    const [movSnap, docSnap, actosSnap] = await Promise.all([
      getDocs(query(collection(db, `lexia/${uid}/expedientes/${expId}/movimientos`), orderBy('fecha', 'asc'))),
      getDocs(query(collection(db, `lexia/${uid}/documentos`))),
      getDocs(query(collection(db, `lexia/${uid}/expedientes/${expId}/actos`), orderBy('fecha', 'asc'))),
    ]);
    movimientos = movSnap.docs.map(d => d.data());
    documentos  = docSnap.docs.map(d => d.data()).filter(d => d.expedienteId === expId);
    actos       = actosSnap.docs.map(d => d.data());
  } catch {}

  // Mismos rótulos que el formulario de partes (Partes.js)
  const roles = { actor:'Actor / Actora', coactor:'Coactor / Coactora', demandado:'Demandado / Demandada', codemandado:'Codemandado solidario', tercero:'Tercero citado', reconviniente:'Reconviniente' };
  const caracter = { patrocinante: 'REPRESENTO como patrocinante (firma también la persona física)', apoderado: 'REPRESENTO como apoderado (firmo solo yo)' };
  const partesTexto = (e.partes?.length)
    ? e.partes.map(p => `${roles[p.rol]||p.rol}: ${p.nombre}${p.cuit?' ('+p.cuit+')':''}${caracter[p.rolPropio]?' — '+caracter[p.rolPropio]:''}${p.letrados?.length?' — Letrado/s: '+p.letrados.map(l=>l.nombre+(l.matricula?' '+l.matricula:'')).join(', '):''}` ).join('\n')
    : `Cliente: ${e.cliente||'—'}\nContraparte: ${e.contraparte||'—'}\n(Partes sin cargar en la ficha: no asumas quién es actor ni demandado.)`;

  return `EXPEDIENTE: ${e.caratula||'—'}
N°: ${e.numero||'—'} | Fuero: ${e.fuero||'—'} | Juzgado: ${e.juzgado||'—'}
Estado: ${e.estado||'—'} | Inicio: ${e.fechaInicio||'—'}
${e.descripcion?'Descripción: '+e.descripcion:''}

PARTES DEL PROCESO:
${partesTexto}

HISTORIAL DE MOVIMIENTOS (${movimientos.length}):
${movimientos.map(m=>`- [${m.fecha||'sin fecha'}] ${m.titulo||m.descripcion||''} ${m.descripcion&&m.descripcion!==m.titulo?'— '+m.descripcion:''}`).join('\n')||'Sin movimientos registrados.'}

ACTOS PROCESALES (${actos.length}):
${actos.map(a=>`- [${a.fecha||'sin fecha'}] ${a.parte?.toUpperCase()||''}: ${a.titulo||''} — ${a.descripcion||''}`).join('\n')||'Sin actos registrados.'}

DOCUMENTOS (${documentos.length}):
${documentos.map(d=>`- [${d.fecha||'sin fecha'}] ${d.categoria||''}: ${d.nombre||d.archivoNombre||''} ${d.notas?'('+d.notas+')':''}`).join('\n')||'Sin documentos registrados.'}`;
}

// ── Helpers de render IA ──────────────────────────────────
// Markdown básico → HTML (antes los títulos ### y las viñetas * se veían crudos:
// el salto de línea se reemplazaba antes de detectar los títulos).
export function mdBasico(txt) {
  const inline = t => t
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)([^*]+?)\*(?!\*)/g, '$1<em>$2</em>');
  return escapeHtml(txt || '').split('\n').map(l => {
    let m;
    if ((m = l.match(/^#{1,2}\s+(.+)/)))  return `<h4 style="margin:14px 0 6px;color:var(--ink);font-size:14px">${inline(m[1])}</h4>`;
    if ((m = l.match(/^#{3,6}\s+(.+)/)))  return `<h5 style="margin:10px 0 4px;color:var(--slate);font-size:13px">${inline(m[1])}</h5>`;
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) return '<hr style="border:none;border-top:1px solid var(--border);margin:10px 0">';
    if ((m = l.match(/^(\s*)[*\-•]\s+(.+)/))) return `<div style="padding-left:${10 + m[1].length * 8}px">• ${inline(m[2])}</div>`;
    if (!l.trim()) return '<div style="height:8px"></div>';
    return `<div>${inline(l)}</div>`;
  }).join('');
}

function _renderIA(resultado, txt) {
  resultado.innerHTML = mdBasico(txt);
  window._iaResultadoTexto = txt;
}

function _getResultadoEl() {
  const el = document.getElementById('ia-resultado-historial');
  if (el) el.style.display = 'block';
  return el || document.getElementById('ia-resultado');
}

// ────────────────────────────────────────────────────────
// CRONOLOGÍA / ANÁLISIS ESTRATÉGICO / BORRADOR
// ────────────────────────────────────────────────────────
export async function cronologiaCompleta() {
  const resultado = _getResultadoEl();
  resultado.innerHTML = '<div style="color:var(--muted);font-size:13px">⏳ Construyendo cronología completa...</div>';
  document.getElementById('ia-copy-btn').style.display = '';
  const contexto = await obtenerContextoExpediente();
  if (!contexto) { resultado.innerHTML = '<span style="color:#c0392b">Error al cargar datos del expediente.</span>'; return; }
  const prompt = `Sos un asistente jurídico especializado en derecho procesal argentino. Con los siguientes datos del expediente, construí una reconstrucción cronológica completa.\n\n${contexto}\n\nOrganizá la información en etapas procesales. Para cada hito: Fecha, Actuación, Quién, Consecuencia procesal. Al final incluí una línea de tiempo simplificada con los 5-10 hitos más importantes. Usá solo los datos provistos.\n\nDespués, bajo el título ACTOS PARA GUARDAR, repetí cada hito en este formato, separados por una línea con tres guiones (---):\nPARTE: actora | demandada | tribunal | perito | tercero\nFECHA: AAAA-MM-DD\nTITULO: …\nDESCRIPCION: …`;
  try {
    const txt = await callGemini('Sos un asistente jurídico experto en derecho procesal argentino. Respondés en español formal jurídico.', [{ role: 'user', content: prompt }], 3000);
    _renderIA(resultado, txt);
    document.getElementById('ia-guardar-actos-btn').style.display = '';
  } catch (e) { resultado.innerHTML = `<span style="color:#c0392b">Error: ${escapeHtml(e.message)}</span>`; }
}

export async function analisisEstrategico() {
  const resultado = _getResultadoEl();
  resultado.innerHTML = '<div style="color:var(--muted);font-size:13px">⏳ Analizando posición estratégica...</div>';
  document.getElementById('ia-copy-btn').style.display = '';
  const contexto = await obtenerContextoExpediente();
  if (!contexto) { resultado.innerHTML = '<span style="color:#c0392b">Error al cargar datos.</span>'; return; }
  const prompt = `Con los siguientes datos del expediente, realizá un análisis estratégico completo para el abogado de ${window._currentExpData?.cliente||'mi parte'} (${rolTexto()}). Planteá todo argumento favorable, aunque sea discutido.\n\n${contexto}\n\nAnalizá: 1. Posición jurídica actual 2. Etapa procesal y próximos pasos 3. Riesgos procesales 4. Estrategia recomendada 5. Argumentos jurídicos disponibles 6. Preguntas clave a resolver`;
  try {
    const txt = await callGemini('Sos un abogado experto en derecho procesal argentino con 20 años de experiencia.', [{ role: 'user', content: prompt }], 3000);
    _renderIA(resultado, txt);
  } catch (e) { resultado.innerHTML = `<span style="color:#c0392b">Error: ${escapeHtml(e.message)}</span>`; }
}

export async function borradorEscrito() {
  const resultado = _getResultadoEl();
  const tipos = ['Contestación de demanda','Recurso de apelación','Alegato','Expresión de agravios','Solicitud de prórroga','Escrito de mediación','Memorial'];
  const tipo  = window.prompt('¿Qué escrito necesitás?\n\n' + tipos.map((t,i)=>`${i+1}. ${t}`).join('\n') + '\n\nIngresá el número o el nombre:');
  if (!tipo) return;
  const tipoSel = tipos[parseInt(tipo)-1] || tipo;
  resultado.innerHTML = `<div style="color:var(--muted);font-size:13px">⏳ Redactando ${escapeHtml(tipoSel)}...</div>`;
  document.getElementById('ia-copy-btn').style.display = '';
  const contexto = await obtenerContextoExpediente();
  if (!contexto) { resultado.innerHTML = '<span style="color:#c0392b">Error al cargar datos.</span>'; return; }
  const prompt = `Redactá un borrador de ${tipoSel} en formato jurídico argentino formal, basándote en los siguientes datos del expediente.\n\n${contexto}\n\nRepresento a ${window._currentExpData?.cliente||'mi cliente'} (${rolTexto()}). Seguí la estructura y las reglas de redacción del perfil de práctica del estudio (introducción con el cliente y su representación, importes en números y letras, cierre de cada agravio con pedido al Superior cuando corresponda). Citas solo verificables; lo que falte, en [COMPLETAR] o [VERIFICAR].`;
  try {
    const txt = await callGemini('Sos un abogado redactor experto en escritos judiciales argentinos.', [{ role: 'user', content: prompt }], 4000);
    _renderIA(resultado, txt);
  } catch (e) { resultado.innerHTML = `<span style="color:#c0392b">Error: ${escapeHtml(e.message)}</span>`; }
}

// ────────────────────────────────────────────────────────
// ANÁLISIS CENTRAL (iaAnalisis con todos los prompts)
// ────────────────────────────────────────────────────────
export async function iaAnalisis(tipo) {
  const res = document.getElementById('ia-resultado-historial');
  if (!res) return;
  res.innerHTML = '<div style="color:var(--muted);font-size:13px">⏳ Analizando...</div>';
  document.getElementById('ia-copy-btn').style.display = '';

  const contexto = await obtenerContextoExpediente();
  if (!contexto) { res.innerHTML = '<span style="color:#c0392b">Error al cargar datos del expediente.</span>'; return; }

  const e     = window._currentExpData || {};
  const rol   = rolTexto().toUpperCase();
  const fuero = e.fuero || 'Civil';

  const prompts = {
    demanda:             `Sos un asistente jurídico especializado en redacción de escritos judiciales en Argentina.\nRedactá un proyecto de demanda con estructura completa: Encabezado, Hechos, Derecho, Prueba, Petitorio.\nUsá lenguaje jurídico formal argentino. Indicá con [COMPLETAR: descripción] donde falte información.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    contesta_demanda:    `Sos un asistente jurídico especializado en redacción de escritos judiciales en Argentina.\nRedactá un proyecto de contestación de demanda: introducción con el cliente y su representación, excepciones (todas las favorables, aunque sean discutidas), negativa específica de cada hecho, versión de los hechos de mi parte, derecho (las normas que invoca la contraria a favor de mi parte son plenamente válidas y constitucionales), prueba y petitorio. Nada que lleve a cifras o escenarios más altos para mi cliente.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    ofrecimiento_prueba: `Sos un asistente jurídico especializado en derecho procesal argentino.\nRedactá un escrito de ofrecimiento de prueba completo: Documental, Informativa, Testimonial (con pliego), Pericial (con puntos), Confesional si aplica.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    impugnacion:         `Sos un asistente jurídico especializado en derecho procesal argentino.\nRedactá un escrito de impugnación (siempre \"impugnar\", nunca \"observar\", en título, cuerpo y petitorio): Objeto, Fundamentos de hecho, Fundamentos de derecho, Petitorio. Todo importe en números y letras.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    alegato_escrito:     `Redactá un proyecto de alegato con esta estructura: 1) síntesis breve de los hechos (pocas líneas, desde la posición de la contraria); 2) desarrollo extenso del cumplimiento y la posición de mi parte, con la prueba producida; 3) recién después, fundamentos jurídicos orientados a una sentencia favorable; 4) petitorio.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    expresion_agravios:  `Redactá la apelación con expresión de agravios siguiendo el modelo del estudio del perfil de práctica: escrito único (APELA SENTENCIA DEFINITIVA - EXPRESA AGRAVIOS - RESERVA CASO FEDERAL - RESERVA RECURSO DE INCONSTITUCIONALIDAD), objeto y admisibilidad formal, OTROSÍ con la expresión de agravios a la Excma. Cámara, reservas del caso federal y Levinas, petitorio numerado por agravio. Un agravio por cada punto de la sentencia, en su orden; cada uno abre transcribiendo la frase de la sentencia ("Agravia a mi parte lo expresado por el distinguido magistrado de grado cuando dice: …") y cierra con un pedido al Superior. Si la sentencia no está en los datos, transcribí solo lo que surge y marcá [COMPLETAR: texto de la sentencia].\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    recurso_nulidad:     `Redactá un incidente/recurso de nulidad: acto impugnado, vicio, perjuicio, no convalidación, derecho, petitorio.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    revocatoria:         `Redactá un recurso de revocatoria/reposición: resolución recurrida, procedencia, fundamentación, petición, apelación en subsidio si corresponde.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    ref:                 `Redactá un proyecto de Recurso Extraordinario Federal (art. 14, Ley 48): objeto, admisibilidad, cuestión federal, agravios, doctrina CSJN, petitorio.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    escrito_tramite:     `Redactá un escrito de trámite conciso con las fórmulas procesales correspondientes.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    incidente:           `Redactá un escrito de promoción de incidente: encabezado, objeto, hechos, derecho, prueba, petitorio.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    beneficio_litigar:   `Redactá un escrito de solicitud de Beneficio de Litigar Sin Gastos (arts. 78-86 CPCCN): objeto, situación patrimonial, imposibilidad, prueba, derecho, petitorio.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    juris_general:       `No tenés acceso a bases de jurisprudencia ni a internet: no menciones ningún fallo que no figure en los datos del expediente o en el perfil de práctica. Si no hay fallos verificables, decilo en la primera línea. Después indicá qué buscar (voces, tribunal, período) y dónde (SAIJ, CSJN, CNAT/Juba, TSJ CABA) para que el abogado lo verifique. Nunca inventes URL ni citas textuales.\n\nTema: panorama jurisprudencial sobre la materia de este expediente (tendencias que surjan de los datos y criterios de búsqueda).\n\n${contexto}\nFuero: ${fuero}`,
    juris_momento:       `No tenés acceso a bases de jurisprudencia ni a internet: no menciones ningún fallo que no figure en los datos del expediente o en el perfil de práctica. Si no hay fallos verificables, decilo en la primera línea. Después indicá qué buscar (voces, tribunal, período) y dónde (SAIJ, CSJN, CNAT/Juba, TSJ CABA) para que el abogado lo verifique. Nunca inventes URL ni citas textuales.\n\nTema: jurisprudencia vinculada a la etapa procesal actual.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    juris_resultado:     `No tenés acceso a bases de jurisprudencia ni a internet: no menciones ningún fallo que no figure en los datos del expediente o en el perfil de práctica. Si no hay fallos verificables, decilo en la primera línea. Después indicá qué buscar (voces, tribunal, período) y dónde (SAIJ, CSJN, CNAT/Juba, TSJ CABA) para que el abogado lo verifique. Nunca inventes URL ni citas textuales.\n\nTema: precedentes con resultado favorable a mi parte; señalá también los riesgos de criterios adversos conocidos por los datos.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    juris_argumento:     `No tenés acceso a bases de jurisprudencia ni a internet: no menciones ningún fallo que no figure en los datos del expediente o en el perfil de práctica. Si no hay fallos verificables, decilo en la primera línea. Después indicá qué buscar (voces, tribunal, período) y dónde (SAIJ, CSJN, CNAT/Juba, TSJ CABA) para que el abogado lo verifique. Nunca inventes URL ni citas textuales.\n\nTema: precedentes que respalden mis argumentos y cómo vincularlos.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    resumen_partes:      `Con los datos del expediente, dame un resumen de la información general y las partes intervinientes.\n\n${contexto}\nMi rol: ${rol}`,
    resumen_integral:    `Con los datos del expediente, elaborá un resumen integral: objeto del litigio, hechos, postura de cada parte, etapa procesal, cuestiones clave, resoluciones importantes.\n\n${contexto}\nMi rol: ${rol}`,
    argumentos_prueba:   `Analizá los argumentos y la prueba de la causa: argumentos centrales de cada parte, qué prueba se produjo, vacíos probatorios. Diagnóstico honesto.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    abogado_contrario:   `Actuá como abogado de la parte contraria y analizá los puntos débiles de mi caso. Para cada punto débil: describilo, riesgo, cómo mitigarlo.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    mapa_vulnerabilidades:`Elaborá un mapa de vulnerabilidades: fácticas, probatorias, jurídicas, procesales. Para cada una: gravedad, probabilidad de explotación, recomendación.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    contradicciones:     `Rastreá contradicciones en la posición de la contraparte y en la mía. Para cada una: dónde, en qué consiste, relevancia procesal, cómo aprovecharlo o mitigarlo.\n\n${contexto}\nMi rol: ${rol}`,
    auditoria_errores:   `Hacé una auditoría de errores: de mi parte, de la contraparte, del juzgado. Para cada error: dónde está, consecuencia, acción recomendada.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    plan_accion:         `Elaborá un plan de acción concreto: 1. Qué hacer AHORA 2. Qué priorizar a corto plazo 3. Qué falta producir 4. Qué tener en cuenta más adelante. Formato accionable.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
    medida_cautelar:     `Redactá un escrito de solicitud de medida cautelar demostrando: Verosimilitud del derecho, Peligro en la demora, Contracautela. Estructura: Objeto → Hechos → Requisitos → Derecho → Petitorio.\n\n${contexto}\nMi rol: ${rol} | Fuero: ${fuero}`,
  };

  const prompt = prompts[tipo];
  if (!prompt) { res.innerHTML = '<span style="color:#c0392b">Análisis no reconocido.</span>'; return; }

  try {
    const txt = await callGemini('Sos un abogado experto en derecho procesal argentino. Respondés en español formal jurídico. Usás markdown para estructurar la respuesta.', [{ role: 'user', content: prompt }], 4000);
    if (!txt) { res.innerHTML = '<span style="color:#c0392b">⚠️ Sin respuesta. Verificá la API key de Gemini.</span>'; return; }
    _renderIA(res, txt);
    document.getElementById('ia-copy-btn').style.display = '';
    res.scrollTop = 0;
  } catch (err) { res.innerHTML = `<span style="color:#c0392b">Error: ${escapeHtml(err.message)}</span>`; }
}

// ────────────────────────────────────────────────────────
// LYZR AGENT
// ────────────────────────────────────────────────────────
export async function callLyzrAgent(userMessage, sessionId) {
  const apiKey = await getLyzrApiKey();
  if (!apiKey) throw new Error('Configurá tu API key de Lyzr en Configuración.');
  const sid = sessionId || ('eandres-' + (window._fbUser?.uid || 'anon') + '-' + Date.now());
  try {
    const resp = await fetch(LYZR_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ agent_id: LYZR_AGENT_ID, session_id: sid, message: userMessage })
    });
    if (!resp.ok) { const err = await resp.json().catch(()=>{}); throw new Error(err?.detail || 'Error ' + resp.status); }
    const data = await resp.json();
    return { text: data.response || data.message || 'Sin respuesta.', session_id: sid };
  } catch (e) { throw new Error('Lyzr: ' + e.message); }
}

export async function sendLyzrMessage() {
  const input = document.getElementById('lyzr-input');
  const msg   = input?.value?.trim();
  if (!msg) return;
  input.value = '';
  const chat = document.getElementById('lyzr-chat-container');
  if (!chat) return;

  const userDiv = document.createElement('div');
  userDiv.style.cssText = 'background:#fff;border:1px solid var(--border-light);border-radius:8px;padding:10px 12px;margin-bottom:8px;font-size:12.5px';
  userDiv.innerHTML = `<div style="font-size:10px;color:var(--muted);margin-bottom:3px;font-weight:600;text-transform:uppercase">Vos</div>${escapeHtml(msg)}`;
  chat.appendChild(userDiv);

  const respDiv = document.createElement('div');
  respDiv.style.cssText = 'background:linear-gradient(135deg,rgba(15,34,68,.06),rgba(0,180,216,.06));border:1px solid rgba(0,180,216,.2);border-radius:8px;padding:10px 12px;margin-bottom:8px;font-size:12.5px';
  respDiv.innerHTML = `<div style="font-size:10px;color:#0096B4;margin-bottom:3px;font-weight:600;text-transform:uppercase">⚡ EANDRES-Laboral</div><em style="color:var(--muted)">Analizando...</em>`;
  chat.appendChild(respDiv);
  chat.scrollTop = chat.scrollHeight;

  const e       = window._currentExpData || {};
  const contexto = e.caratula ? `Expediente: ${e.caratula} | Fuero: ${e.fuero||'—'} | Cliente: ${e.cliente||'—'} | Contraparte: ${e.contraparte||'—'} | Estado: ${e.estado||'—'}\n\n` : '';

  try {
    if (!window._lyzrSessions) window._lyzrSessions = {};
    const sid    = window._lyzrSessions[window.currentExpId];
    const result = await callLyzrAgent(contexto + msg, sid);
    window._lyzrSessions[window.currentExpId] = result.session_id;
    respDiv.innerHTML = `<div style="font-size:10px;color:#0096B4;margin-bottom:3px;font-weight:600;text-transform:uppercase">⚡ EANDRES-Laboral</div>`
      + escapeHtml(result.text).replace(/\n/g, '<br>').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    if (window.currentExpId) {
      window.addCoworkEntry?.(window.currentExpId, {
        tipo: 'análisis', skill: 'lyzr-eandres-laboral', estado: 'final', tiempo: 0.1,
        notas: `Lyzr: "${msg.substring(0,100)}${msg.length>100?'...':''}"`, por: 'claude'
      });
    }
  } catch (err) {
    respDiv.innerHTML = `<div style="font-size:10px;color:#0096B4;margin-bottom:3px;font-weight:600">⚡ EANDRES-Laboral</div><span style="color:var(--danger)">Error: ${escapeHtml(err.message)}</span>`;
  }
  chat.scrollTop = chat.scrollHeight;
}

export function initLyzrChat() {
  const container = document.getElementById('lyzr-chat-container');
  if (!container) return;
  container.innerHTML = '';
  if (!window._lyzrSessions) window._lyzrSessions = {};
  window._lyzrSessions[window.currentExpId] = window._lyzrSessions[window.currentExpId] || null;
}

// ────────────────────────────────────────────────────────
// BRIDGE GLOBAL
// ────────────────────────────────────────────────────────
window.callGemini            = callGemini;
window.getGeminiModel        = getGeminiModel;
window.rolDelExpediente      = rolDelExpediente;
window.setAIPrompt           = setAIPrompt;
window.sendAI                = sendAI;
window.sendAIExp             = sendAIExp;
window.sendAIConRespDiv      = sendAIConRespDiv;
window.initIATab             = initIATab;
window.procesarDocIA         = procesarDocIA;
window.subirArchivoCloudinary = subirArchivoCloudinary;
window.subirArchivo           = subirArchivo;
window.analizarDocumentoIA   = analizarDocumentoIA;
window.copiarResultadoIA     = copiarResultadoIA;
window.guardarActosDeIA      = guardarActosDeIA;
window.setRolIA              = setRolIA;
window.marcarRolIA           = marcarRolIA;
window.mdBasico              = mdBasico;
window.iaAnalisis            = iaAnalisis;
window.obtenerContextoExpediente = obtenerContextoExpediente;
window.cronologiaCompleta    = cronologiaCompleta;
window.analisisEstrategico   = analisisEstrategico;
window.borradorEscrito       = borradorEscrito;
window.callLyzrAgent         = callLyzrAgent;
window.sendLyzrMessage       = sendLyzrMessage;
window.initLyzrChat          = initLyzrChat;
