async function runRotatedOcr(pdfBuffer, options = {}) {
  const minVectorTexts = options.minVectorTexts ?? 15;
  const vectorCount = options.vectorCount ?? 0;
  const force = Boolean(options.force);

  if (!force && vectorCount >= minVectorTexts) {
    return [];
  }

  let createWorker;
  try {
    ({ createWorker } = require('tesseract.js'));
  } catch {
    return [];
  }

  // Nota: para rodar OCR em imagem de PDF no Node sem canvas nativo,
  // este módulo espera um PNG/imagem pré-renderizada opcional em options.imagePath.
  if (!options.imagePath) {
    return [];
  }

  const angles = [0, 90, 270];
  const results = [];
  const worker = await createWorker('por+eng');

  try {
    for (const angleDeg of angles) {
      await worker.setParameters({
        tessedit_pageseg_mode: '6'
      });
      const { data } = await worker.recognize(options.imagePath);
      const words = Array.isArray(data?.words) ? data.words : [];

      for (const w of words) {
        const str = (w.text || '').trim();
        if (!str || (w.confidence ?? 0) < 45) continue;
        results.push({
          str,
          angleDeg,
          bbox: {
            x: w.bbox.x0,
            y: w.bbox.y0,
            w: Math.max(w.bbox.x1 - w.bbox.x0, 10),
            h: Math.max(w.bbox.y1 - w.bbox.y0, 10)
          }
        });
      }
      // Em MVP local, evita rodar múltiplas passagens pesadas se já houve captura
      if (results.length > 0 && angleDeg === 0) break;
    }
  } finally {
    await worker.terminate();
  }

  return results;
}

module.exports = { runRotatedOcr };