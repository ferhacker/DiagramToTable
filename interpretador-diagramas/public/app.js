pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const KIND_COLORS = {
  source: '#dc2626',
  bus: '#d97706',
  breaker: '#2563eb',
  disconnector: '#7c3aed',
  switch: '#0891b2',
  load: '#16a34a',
  unknown: '#64748b'
};

let currentProjectId = null;
let currentModel = null;
let selectedNodeId = null;
let renderScale = 1.4;
let currentDump = null;

const layerNodes = document.getElementById('layerNodes');
const layerLines = document.getElementById('layerLines');
const layerZones = document.getElementById('layerZones');
const layerTexts = document.getElementById('layerTexts');
const reprocessBtn = document.getElementById('reprocessBtn');

const projectSelect = document.getElementById('projectSelect');
const fileInput = document.getElementById('fileInput');
const batchInput = document.getElementById('batchInput');
const toggleOverlay = document.getElementById('toggleOverlay');
const saveBtn = document.getElementById('saveBtn');
const exportBtn = document.getElementById('exportBtn');
const addNodeBtn = document.getElementById('addNodeBtn');

const pdfCanvas = document.getElementById('pdfCanvas');
const overlaySvg = document.getElementById('overlaySvg');
const hierarchyTree = document.getElementById('hierarchyTree');

const metaTitle = document.getElementById('metaTitle');
const metaProjectNumber = document.getElementById('metaProjectNumber');
const metaDate = document.getElementById('metaDate');

const inspectorEmpty = document.getElementById('inspectorEmpty');
const inspectorForm = document.getElementById('inspectorForm');
const nodeTag = document.getElementById('nodeTag');
const nodeLabel = document.getElementById('nodeLabel');
const nodeKind = document.getElementById('nodeKind');
const nodeParent = document.getElementById('nodeParent');
const nodeExtra = document.getElementById('nodeExtra');
const deleteNodeBtn = document.getElementById('deleteNodeBtn');

async function loadProjects() {
  const res = await fetch('/api/projects');
  const list = await res.json();
  projectSelect.innerHTML = '';

  if (!list.length) {
    const opt = document.createElement('option');
    opt.textContent = 'Nenhum projeto carregado';
    opt.value = '';
    projectSelect.appendChild(opt);
    return;
  }

  for (const p of list) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.title} (${p.originalName})`;
    projectSelect.appendChild(opt);
  }

  if (!currentProjectId || !list.some((p) => p.id === currentProjectId)) {
    currentProjectId = list[0].id;
  }
  projectSelect.value = currentProjectId;
  await openProject(currentProjectId);
}

async function openProject(id) {
  if (!id) return;
  currentProjectId = id;
  selectedNodeId = null;

  const [modelRes, dumpRes] = await Promise.all([
    fetch(`/api/projects/${id}/model`),
    fetch(`/api/projects/${id}/dump`)
  ]);
  currentModel = await modelRes.json();
  currentDump = dumpRes.ok ? await dumpRes.json() : null;

  metaTitle.value = currentModel.meta.title || '';
  metaProjectNumber.value = currentModel.meta.projectNumber || '';
  metaDate.value = currentModel.meta.date || '';

  await renderPdf(`/api/projects/${id}/pdf`);
  renderAll();
}

async function renderPdf(url) {
  const pdf = await pdfjsLib.getDocument(url).promise;
  const page = await pdf.getPage(1);
  const viewport = page.getViewport({ scale: renderScale });

  pdfCanvas.width = viewport.width;
  pdfCanvas.height = viewport.height;
  overlaySvg.setAttribute('viewBox', `0 0 ${viewport.width / renderScale} ${viewport.height / renderScale}`);
  overlaySvg.style.width = `${viewport.width}px`;
  overlaySvg.style.height = `${viewport.height}px`;

  const ctx = pdfCanvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport }).promise;
}

function renderOverlay() {
  overlaySvg.innerHTML = '';
  if (!currentModel) return;
  if (toggleOverlay && !toggleOverlay.checked) return;

  const ns = 'http://www.w3.org/2000/svg';

  // 1. Zonas
  if (layerZones?.checked && currentDump?.zones) {
    for (const z of currentDump.zones) {
      if (z.kind === 'diagram') continue;
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', z.x);
      rect.setAttribute('y', z.y);
      rect.setAttribute('width', z.w);
      rect.setAttribute('height', z.h);
      rect.setAttribute('class', `zone-rect zone-${z.kind}`);
      overlaySvg.appendChild(rect);
    }
  }

  // 2. Linhas / Barramentos
  if (layerLines?.checked && currentDump?.segments) {
    for (const s of currentDump.segments) {
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', s.x1);
      line.setAttribute('y1', s.y1);
      line.setAttribute('x2', s.x2);
      line.setAttribute('y2', s.y2);
      line.setAttribute('class', `seg-line seg-${s.orientation}`);
      overlaySvg.appendChild(line);
    }
  }

  // 3. Textos brutos (com rotação)
  if (layerTexts?.checked && currentDump?.texts) {
    for (const t of currentDump.texts) {
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', t.bbox.x);
      rect.setAttribute('y', t.bbox.y);
      rect.setAttribute('width', t.bbox.w);
      rect.setAttribute('height', t.bbox.h);
      rect.setAttribute('class', 'raw-text-rect');
      overlaySvg.appendChild(rect);
    }
  }

  // 4. Nós e ligações editáveis
  if (!layerNodes || layerNodes.checked) {
    const map = new Map(currentModel.nodes.map((n) => [n.id, n]));

    // Linhas hierárquicas
    for (const n of currentModel.nodes) {
      if (!n.parentId || !map.has(n.parentId)) continue;
      const p = map.get(n.parentId);
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', p.bbox.x + p.bbox.w / 2);
      line.setAttribute('y1', p.bbox.y + p.bbox.h / 2);
      line.setAttribute('x2', n.bbox.x + n.bbox.w / 2);
      line.setAttribute('y2', n.bbox.y + n.bbox.h / 2);
      line.setAttribute('stroke', '#3b82f6');
      line.setAttribute('stroke-width', '1.5');
      line.setAttribute('stroke-dasharray', '4 3');
      overlaySvg.appendChild(line);
    }

    // Caixas dos componentes
    for (const n of currentModel.nodes) {
      const color = KIND_COLORS[n.kind] || KIND_COLORS.unknown;
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', n.bbox.x - 3);
      rect.setAttribute('y', n.bbox.y - 3);
      rect.setAttribute('width', n.bbox.w + 6);
      rect.setAttribute('height', n.bbox.h + 6);
      rect.setAttribute('rx', '3');
      rect.setAttribute('fill', color);
      rect.setAttribute('stroke', color);
      rect.setAttribute('class', `node-rect ${n.id === selectedNodeId ? 'selected' : ''}`);
      rect.addEventListener('click', (e) => {
        e.stopPropagation();
        selectNode(n.id);
      });
      overlaySvg.appendChild(rect);
    }
  }
}

function buildLocalTree(nodes) {
  const map = new Map();
  nodes.forEach((n) => map.set(n.id, { ...n, children: [] }));
  const roots = [];
  nodes.forEach((n) => {
    const curr = map.get(n.id);
    if (n.parentId && map.has(n.parentId) && n.parentId !== n.id) {
      map.get(n.parentId).children.push(curr);
    } else {
      roots.push(curr);
    }
  });
  return roots;
}

function renderTree() {
  hierarchyTree.innerHTML = '';
  if (!currentModel) return;

  const roots = buildLocalTree(currentModel.nodes);
  const makeList = (items) => {
    const ul = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      const div = document.createElement('div');
      div.className = `tree-item ${item.id === selectedNodeId ? 'active' : ''}`;
      div.innerHTML = `<span class="badge">${item.kind}</span><span>${item.tag || item.label}</span>`;
      div.addEventListener('click', () => selectNode(item.id));
      li.appendChild(div);
      if (item.children.length) li.appendChild(makeList(item.children));
      ul.appendChild(li);
    }
    return ul;
  };

  hierarchyTree.appendChild(makeList(roots));
}

function selectNode(id) {
  selectedNodeId = id;
  renderOverlay();
  renderTree();
  renderInspector();
}

function renderInspector() {
  const node = currentModel?.nodes.find((n) => n.id === selectedNodeId);
  if (!node) {
    inspectorEmpty.classList.remove('hidden');
    inspectorForm.classList.add('hidden');
    return;
  }

  inspectorEmpty.classList.add('hidden');
  inspectorForm.classList.remove('hidden');

  nodeTag.value = node.tag || '';
  nodeLabel.value = node.label || '';
  nodeKind.value = node.kind || 'unknown';
  nodeExtra.value = node.extraInfo || '';

  nodeParent.innerHTML = '<option value="">(Raiz / Sem pai)</option>';
  for (const cand of currentModel.nodes) {
    if (cand.id === node.id) continue;
    const opt = document.createElement('option');
    opt.value = cand.id;
    opt.textContent = `${cand.tag} [${cand.kind}]`;
    nodeParent.appendChild(opt);
  }
  nodeParent.value = node.parentId || '';
}

function renderAll() {
  renderOverlay();
  renderTree();
  renderInspector();
}

// Eventos de edição
[nodeTag, nodeLabel, nodeKind, nodeParent, nodeExtra].forEach((el) => {
  el.addEventListener('change', () => {
    const node = currentModel?.nodes.find((n) => n.id === selectedNodeId);
    if (!node) return;
    node.tag = nodeTag.value;
    node.label = nodeLabel.value;
    node.kind = nodeKind.value;
    node.parentId = nodeParent.value || null;
    node.extraInfo = nodeExtra.value;
    renderAll();
  });
});

deleteNodeBtn.addEventListener('click', () => {
  if (!currentModel || !selectedNodeId) return;
  currentModel.nodes = currentModel.nodes
    .filter((n) => n.id !== selectedNodeId)
    .map((n) => (n.parentId === selectedNodeId ? { ...n, parentId: null } : n));
  selectedNodeId = null;
  renderAll();
});

addNodeBtn.addEventListener('click', () => {
  if (!currentModel) return;
  const id = `m-${Date.now().toString(36)}`;
  currentModel.nodes.push({
    id,
    kind: 'breaker',
    tag: 'NOVO',
    label: 'Novo componente',
    extraInfo: '',
    parentId: selectedNodeId || null,
    bbox: { x: 40, y: 40, w: 70, h: 20 },
    source: 'manual'
  });
  selectNode(id);
});

toggleOverlay?.addEventListener('change', renderOverlay);
[layerNodes, layerLines, layerZones, layerTexts].forEach((el) => {
  el?.addEventListener('change', renderOverlay);
});

reprocessBtn?.addEventListener('click', async () => {
  if (!currentProjectId) return;
  reprocessBtn.disabled = true;
  reprocessBtn.textContent = 'Processando...';
  try {
    const res = await fetch(`/api/projects/${currentProjectId}/reprocess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceOcr: true })
    });
    const data = await res.json();
    if (data.ok) await openProject(currentProjectId);
  } finally {
    reprocessBtn.disabled = false;
    reprocessBtn.textContent = 'Reprocessar (OCR)';
  }
});

projectSelect.addEventListener('change', () => openProject(projectSelect.value));

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/upload', { method: 'POST', body: fd });
  const data = await res.json();
  if (data.id) {
    currentProjectId = data.id;
    await loadProjects();
  }
  fileInput.value = '';
});

batchInput.addEventListener('change', async () => {
  if (!batchInput.files.length) return;
  const fd = new FormData();
  for (const f of batchInput.files) fd.append('files', f);
  await fetch('/api/upload-batch', { method: 'POST', body: fd });
  await loadProjects();
  batchInput.value = '';
});

saveBtn.addEventListener('click', async () => {
  if (!currentProjectId || !currentModel) return;
  currentModel.meta.title = metaTitle.value;
  currentModel.meta.projectNumber = metaProjectNumber.value;
  currentModel.meta.date = metaDate.value;

  const res = await fetch(`/api/projects/${currentProjectId}/model`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(currentModel)
  });
  if (res.ok) {
    alert('Alterações salvas localmente.');
    await loadProjects();
  }
});

exportBtn.addEventListener('click', () => {
  if (!currentModel) return;
  const blob = new Blob([JSON.stringify(currentModel, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${currentModel.meta.title || 'diagrama'}.json`;
  a.click();
});

loadProjects();