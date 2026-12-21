const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const storage = require('./src/storage');
const { extractFromPdfBuffer } = require('./src/pdfExtractor');
const { buildHierarchy } = require('./src/hierarchy');

const app = express();
const PORT = process.env.PORT || 3000;

storage.ensureDirs();

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }
});
const { runRotatedOcr } = require('./src/ocrFallback');

// Dados brutos de diagnóstico (textos rotacionados, segmentos, zonas)
app.get('/api/projects/:id/dump', (req, res) => {
  const dump = storage.loadVectorDump(req.params.id);
  if (!dump) return res.status(404).json({ error: 'Dump não encontrado.' });
  res.json(dump);
});

// Reprocessa o PDF salvo (com opção de forçar OCR)
app.post('/api/projects/:id/reprocess', async (req, res) => {
  try {
    const pdfPath = storage.getPdfPath(req.params.id);
    if (!pdfPath) return res.status(404).json({ error: 'PDF não encontrado.' });

    const fs = require('fs');
    const pdfBuffer = fs.readFileSync(pdfPath);
    const currentModel = storage.loadModel(req.params.id);
    const originalName = currentModel?.meta?.originalName || `${req.params.id}.pdf`;

    const ocrTexts = await runRotatedOcr(pdfBuffer, {
      force: Boolean(req.body?.forceOcr),
      vectorCount: currentModel?.nodes?.length || 0
    });

    const { vectorDump, model } = await extractFromPdfBuffer(pdfBuffer, originalName, ocrTexts);
    storage.updateProjectExtraction(req.params.id, { vectorDump, model });

    res.json({ ok: true, model, counts: vectorDump.counts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Falha ao reprocessar: ' + err.message });
  }
});

// Lista projetos salvos
app.get('/api/projects', (req, res) => {
  res.json(storage.readManifest());
});

// Upload individual
app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Envie um arquivo PDF.' });

    const id = uuidv4().slice(0, 12);
    const { vectorDump, model } = await extractFromPdfBuffer(req.file.buffer, req.file.originalname);

    storage.saveProjectFiles(id, {
      originalName: req.file.originalname,
      pdfBuffer: req.file.buffer,
      vectorDump,
      model
    });

    res.json({ id, model });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Falha ao processar o PDF: ' + err.message });
  }
});

// Upload em lote (múltiplos PDFs)
app.post('/api/upload-batch', upload.array('files', 20), async (req, res) => {
  try {
    if (!req.files || !req.files.length) {
      return res.status(400).json({ error: 'Envie ao menos um arquivo PDF.' });
    }

    const results = [];
    for (const file of req.files) {
      const id = uuidv4().slice(0, 12);
      const { vectorDump, model } = await extractFromPdfBuffer(file.buffer, file.originalname);
      storage.saveProjectFiles(id, {
        originalName: file.originalname,
        pdfBuffer: file.buffer,
        vectorDump,
        model
      });
      results.push({ id, originalName: file.originalname, nodesCount: model.nodes.length });
    }

    res.json({ count: results.length, results });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Falha no lote: ' + err.message });
  }
});

// Obtém o modelo canônico
app.get('/api/projects/:id/model', (req, res) => {
  const model = storage.loadModel(req.params.id);
  if (!model) return res.status(404).json({ error: 'Projeto não encontrado.' });
  res.json(model);
});

// Salva edições feitas no overlay/árvore
app.put('/api/projects/:id/model', (req, res) => {
  const model = req.body;
  if (!model || !Array.isArray(model.nodes)) {
    return res.status(400).json({ error: 'Modelo inválido.' });
  }

  model.edges = model.nodes
    .filter((n) => n.parentId)
    .map((n) => ({
      id: `e-${n.parentId}-${n.id}`,
      fromNodeId: n.parentId,
      toNodeId: n.id,
      lineType: 'power'
    }));
  model.hierarchy = buildHierarchy(model.nodes);

  const ok = storage.saveModel(req.params.id, model);
  if (!ok) return res.status(404).json({ error: 'Projeto não encontrado.' });
  res.json({ ok: true, model });
});

// Serve o PDF original para o PDF.js no navegador
app.get('/api/projects/:id/pdf', (req, res) => {
  const pdfPath = storage.getPdfPath(req.params.id);
  if (!pdfPath) return res.status(404).send('PDF não encontrado');
  res.sendFile(pdfPath);
});

app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});