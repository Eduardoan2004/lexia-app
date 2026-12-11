// ════════════════════════════════════════════════════════
//  EANDRES SIL — Lectura de documentos para la IA
//  PDF con pdf.js y Word (.docx) con mammoth. Se cargan
//  solo cuando se usan, para no agrandar la carga inicial.
// ════════════════════════════════════════════════════════

// Texto mínimo para considerar que un PDF tiene texto (si no, es escaneado)
const MIN_CARACTERES = 200;

async function leerPDF(file) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const paginas = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    let linea = '';
    const lineas = [];
    for (const item of content.items) {
      linea += item.str;
      if (item.hasEOL) { lineas.push(linea); linea = ''; }
    }
    if (linea) lineas.push(linea);
    paginas.push(lineas.join('\n'));
  }
  return { texto: paginas.join('\n\n').replace(/[ \t]+\n/g, '\n').trim(), paginas: pdf.numPages };
}

async function leerDOCX(file) {
  const mod = await import('mammoth');
  const mammoth = mod.default || mod;
  const res = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return { texto: (res.value || '').trim(), paginas: null };
}

/**
 * Extrae el texto de un archivo .txt, .pdf o .docx.
 * Devuelve { texto, aviso } — aviso explica por qué no hay texto utilizable.
 */
export async function extraerTextoDocumento(file) {
  const nombre = (file?.name || '').toLowerCase();
  try {
    if (nombre.endsWith('.txt') || nombre.endsWith('.md')) {
      return { texto: await file.text(), aviso: '' };
    }
    if (nombre.endsWith('.pdf')) {
      const { texto, paginas } = await leerPDF(file);
      if (texto.length < MIN_CARACTERES) {
        return { texto: '', aviso: `El PDF (${paginas} pág.) parece escaneado: no tiene texto seleccionable. Pasalo por OCR o pegá el texto en el chat.` };
      }
      return { texto, aviso: '' };
    }
    if (nombre.endsWith('.docx')) {
      const { texto } = await leerDOCX(file);
      return texto ? { texto, aviso: '' } : { texto: '', aviso: 'El Word no tiene texto legible.' };
    }
    if (nombre.endsWith('.doc')) {
      return { texto: '', aviso: 'Los .doc antiguos no se pueden leer: guardalo como .docx o PDF.' };
    }
    return { texto: '', aviso: 'Formato no soportado para análisis (usá PDF, DOCX o TXT).' };
  } catch (e) {
    return { texto: '', aviso: 'No se pudo leer el archivo: ' + e.message };
  }
}

/**
 * Recorta un texto largo para enviarlo a la IA y avisa si se recortó.
 * El límite es alto (los modelos actuales aceptan contextos largos).
 */
export const LIMITE_DOCUMENTO = 120000;
export function textoParaIA(texto, limite = LIMITE_DOCUMENTO) {
  if (!texto) return { texto: '', recortado: false };
  if (texto.length <= limite) return { texto, recortado: false };
  return {
    texto: texto.substring(0, limite) + `\n\n[DOCUMENTO RECORTADO: se enviaron ${limite.toLocaleString('es-AR')} de ${texto.length.toLocaleString('es-AR')} caracteres. No afirmes nada sobre la parte no enviada.]`,
    recortado: true
  };
}

window.extraerTextoDocumento = extraerTextoDocumento;
