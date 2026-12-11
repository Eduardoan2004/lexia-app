// ════════════════════════════════════════════════════════
//  EANDRES SIL — Backup completo, restauración y borrado seguro
//
//  Antes: el backup omitía movimientos, actos, cowork, módulos y
//  configuración, no se podía restaurar, y borrar un expediente
//  dejaba sus subcolecciones y documentos sueltos en Firestore.
// ════════════════════════════════════════════════════════

import {
  db, doc, getDoc, getDocs, setDoc, deleteDoc, collection, query, where, Timestamp, writeBatch
} from './firebase.js';

export const COLECCIONES      = ['expedientes', 'clientes', 'eventos', 'honorarios', 'documentos', 'modulos', 'normativas', 'interacciones', 'biblioteca', 'causas'];
export const SUBCOLECCIONES   = ['movimientos', 'actos', 'cowork_log'];
const DOCS_CONFIG             = ['settings', 'perfil'];
// Nunca salen del sistema en un archivo de backup
const CAMPOS_SECRETOS         = ['geminiKey', 'lyzrKey', 'anthropicKey'];
const VERSION_BACKUP          = '2.0';

// ── Serialización de Timestamps ──────────────────────────
function aJSON(v) {
  if (v instanceof Timestamp) return { __ts: v.toMillis() };
  if (Array.isArray(v)) return v.map(aJSON);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, aJSON(x)]));
  return v;
}
function deJSON(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v.__ts === 'number') return Timestamp.fromMillis(v.__ts);
  if (Array.isArray(v)) return v.map(deJSON);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deJSON(x)]));
  return v;
}

async function leerColeccion(ruta) {
  const snap = await getDocs(collection(db, ruta));
  return snap.docs.map(d => ({ id: d.id, ...aJSON(d.data()) }));
}

function descargarJSON(objeto, nombre) {
  const blob = new Blob([JSON.stringify(objeto, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: nombre });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function hoy() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// ── Exportación completa ─────────────────────────────────
export async function exportarTodo(uid, onProgreso) {
  const backup = { version: VERSION_BACKUP, fecha: new Date().toISOString(), usuario: window._fbUser?.email || '', datos: {}, subcolecciones: {}, config: {} };
  for (const c of COLECCIONES) {
    onProgreso?.(`Leyendo ${c}…`);
    backup.datos[c] = await leerColeccion(`lexia/${uid}/${c}`).catch(() => []);
  }
  const exps = backup.datos.expedientes || [];
  for (let i = 0; i < exps.length; i++) {
    onProgreso?.(`Expediente ${i + 1} de ${exps.length}…`);
    const sub = {};
    for (const s of SUBCOLECCIONES) sub[s] = await leerColeccion(`lexia/${uid}/expedientes/${exps[i].id}/${s}`).catch(() => []);
    backup.subcolecciones[exps[i].id] = sub;
  }
  for (const c of DOCS_CONFIG) {
    const snap = await getDoc(doc(db, `lexia/${uid}/config/${c}`)).catch(() => null);
    if (snap?.exists()) {
      const d = aJSON(snap.data());
      CAMPOS_SECRETOS.forEach(k => delete d[k]);
      backup.config[c] = d;
    }
  }
  return backup;
}

export async function descargarBackupCompleto() {
  const uid = window._fbUser?.uid; if (!uid) throw new Error('Iniciá sesión primero');
  const status = document.getElementById('backup-status');
  const backup = await exportarTodo(uid, t => { if (status) status.textContent = '⏳ ' + t; });
  descargarJSON(backup, `eandres-backup-${hoy()}.json`);
  const nSub = Object.values(backup.subcolecciones).reduce((a, s) => a + SUBCOLECCIONES.reduce((b, k) => b + (s[k]?.length || 0), 0), 0);
  return `${backup.datos.expedientes.length} expedientes, ${backup.datos.clientes.length} clientes, ${backup.datos.documentos.length} documentos, ${nSub} movimientos/actos/registros`;
}

// ── Restauración ─────────────────────────────────────────
// Escribe con merge: no borra nada de lo que ya existe; repone lo que falta
// y actualiza los registros con el mismo id.
export async function restaurarBackup(file) {
  const uid = window._fbUser?.uid; if (!uid) throw new Error('Iniciá sesión primero');
  const backup = JSON.parse(await file.text());
  // Compatibilidad con el backup viejo (versión 1.0: colecciones en la raíz)
  const datos = backup.datos || {
    expedientes: backup.expedientes || [], clientes: backup.clientes || [], eventos: backup.eventos || [],
    honorarios: backup.honorarios || [], documentos: backup.documentos || []
  };
  const total = Object.values(datos).reduce((a, l) => a + (l?.length || 0), 0);
  if (!confirm(`Restaurar el backup del ${backup.fecha?.slice(0, 10) || '¿?'} (${total} registros)?\n\nNo se borra nada: se reponen los registros faltantes y se sobrescriben los que tengan el mismo id.`)) return null;

  const status = document.getElementById('backup-status');
  let lote = writeBatch(db), enLote = 0, escritos = 0;
  const escribir = async (ruta, data) => {
    lote.set(doc(db, ruta), deJSON(data), { merge: true });
    enLote++; escritos++;
    if (enLote >= 400) { await lote.commit(); lote = writeBatch(db); enLote = 0; if (status) status.textContent = `⏳ ${escritos} registros restaurados…`; }
  };
  for (const [c, lista] of Object.entries(datos)) {
    if (!COLECCIONES.includes(c)) continue;
    for (const { id, ...resto } of (lista || [])) if (id) await escribir(`lexia/${uid}/${c}/${id}`, resto);
  }
  for (const [expId, subs] of Object.entries(backup.subcolecciones || {})) {
    for (const s of SUBCOLECCIONES) for (const { id, ...resto } of (subs[s] || [])) if (id) await escribir(`lexia/${uid}/expedientes/${expId}/${s}/${id}`, resto);
  }
  for (const [c, d] of Object.entries(backup.config || {})) if (DOCS_CONFIG.includes(c)) await escribir(`lexia/${uid}/config/${c}`, d);
  if (enLote) await lote.commit();
  return escritos;
}

// ── Borrado de un expediente con todo lo que depende de él ──
// Antes de borrar descarga una copia JSON del expediente.
export async function borrarExpedienteCompleto(uid, expId, { descargarCopia = true } = {}) {
  const base = `lexia/${uid}/expedientes/${expId}`;
  const copia = { version: VERSION_BACKUP, fecha: new Date().toISOString(), expedienteId: expId, datos: {}, subcolecciones: { [expId]: {} } };
  const expSnap = await getDoc(doc(db, base));
  copia.datos.expedientes = expSnap.exists() ? [{ id: expId, ...aJSON(expSnap.data()) }] : [];
  const docsSnap = await getDocs(query(collection(db, `lexia/${uid}/documentos`), where('expedienteId', '==', expId)));
  copia.datos.documentos = docsSnap.docs.map(d => ({ id: d.id, ...aJSON(d.data()) }));
  const subsSnap = {};
  for (const s of SUBCOLECCIONES) {
    subsSnap[s] = await getDocs(collection(db, `${base}/${s}`));
    copia.subcolecciones[expId][s] = subsSnap[s].docs.map(d => ({ id: d.id, ...aJSON(d.data()) }));
  }
  if (descargarCopia) {
    const nombre = (copia.datos.expedientes[0]?.caratula || expId).replace(/[^\p{L}\p{N} _.-]/gu, '').slice(0, 60).trim();
    descargarJSON(copia, `expediente-eliminado-${hoy()}-${nombre}.json`);
  }
  for (const s of SUBCOLECCIONES) for (const d of subsSnap[s].docs) await deleteDoc(d.ref);
  for (const d of docsSnap.docs) await deleteDoc(d.ref);
  await deleteDoc(doc(db, base));
}

window.descargarBackupCompleto  = descargarBackupCompleto;
window.restaurarBackup          = restaurarBackup;
window.borrarExpedienteCompleto = borrarExpedienteCompleto;
