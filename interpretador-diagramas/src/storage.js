const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const MANIFEST_PATH = path.join(PROJECTS_DIR, 'manifest.json');

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(PROJECTS_DIR)) fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  if (!fs.existsSync(MANIFEST_PATH)) fs.writeFileSync(MANIFEST_PATH, '[]', 'utf8');
}

function getProjectDir(id) {
  return path.join(PROJECTS_DIR, id);
}

function readManifest() {
  ensureDirs();
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
}

function writeManifest(list) {
  ensureDirs();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(list, null, 2), 'utf8');
}

function saveProjectFiles(id, { originalName, pdfBuffer, vectorDump, model }) {
  ensureDirs();
  const dir = getProjectDir(id);
  fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(path.join(dir, 'source.pdf'), pdfBuffer);
  fs.writeFileSync(path.join(dir, 'vector-dump.json'), JSON.stringify(vectorDump, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'model.v1.json'), JSON.stringify(model, null, 2), 'utf8');

  const manifest = readManifest().filter((p) => p.id !== id);
  manifest.unshift({
    id,
    originalName,
    title: model.meta.title || originalName,
    projectNumber: model.meta.projectNumber || '',
    date: model.meta.date || '',
    updatedAt: new Date().toISOString()
  });
  writeManifest(manifest);
}

function loadModel(id) {
  const filePath = path.join(getProjectDir(id), 'model.v1.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function saveModel(id, model) {
  const dir = getProjectDir(id);
  if (!fs.existsSync(dir)) return false;

  model.meta.updatedAt = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'model.v1.json'), JSON.stringify(model, null, 2), 'utf8');

  const manifest = readManifest();
  const idx = manifest.findIndex((p) => p.id === id);
  if (idx !== -1) {
    manifest[idx].title = model.meta.title || manifest[idx].title;
    manifest[idx].projectNumber = model.meta.projectNumber || '';
    manifest[idx].date = model.meta.date || '';
    manifest[idx].updatedAt = model.meta.updatedAt;
    writeManifest(manifest);
  }
  return true;
}

function getPdfPath(id) {
  const p = path.join(getProjectDir(id), 'source.pdf');
  return fs.existsSync(p) ? p : null;
}
function loadVectorDump(id) {
  const filePath = path.join(getProjectDir(id), 'vector-dump.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function updateProjectExtraction(id, { vectorDump, model }) {
  const dir = getProjectDir(id);
  if (!fs.existsSync(dir)) return false;
  fs.writeFileSync(path.join(dir, 'vector-dump.json'), JSON.stringify(vectorDump, null, 2), 'utf8');
  return saveModel(id, model);
}

module.exports = {
  ensureDirs,
  readManifest,
  saveProjectFiles,
  loadModel,
  saveModel,
  getPdfPath,
  loadVectorDump,
  updateProjectExtraction
};