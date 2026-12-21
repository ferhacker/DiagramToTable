const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
const { v4: uuidv4 } = require('uuid');
const { buildHierarchy } = require('./hierarchy');

const OPS = pdfjsLib.OPS;

function classifyText(text) {
  const t = text.trim();
  const upper = t.toUpperCase();

  if (
    /\b(TRAFO|TRANSFORMADOR|FONTE|SUBESTA|QGBT|ENTRADA|ALIMENTADOR|GERADOR)\b/.test(upper) ||
    /^(TL|TR|QT|QK)[\s.\-]?\d*/.test(upper)
  ) {
    return 'source';
  }
  if (/^(52[\s.\-]?[A-Z0-9]+|DJ|DISJ|DISJUNTOR|QF\d*|MCB|MCCB)\b/.test(upper)) {
    return 'breaker';
  }
  if (/\b(SEC|SECC|SECCIONADORA|QS\d*)\b/.test(upper)) {
    return 'disconnector';
  }
  if (/\b(INT|INTERRUPTOR|CHAVE|SW\d*)\b/.test(upper) || /^42E(\.[0-9]+)?\b/.test(upper)) {
    return 'switch';
  }
  if (/\b(BARR|BARRAMENTO|BUS)\b/.test(upper)) {
    return 'bus';
  }
  if (
    /\b(C\d+|CIRC|CIRCUITO|QD\d*|QDC|CARGA|MOTOR|ILUM|TOMADA|ESGOTAMENTO|CONTROLE|QUADRO|SIST\.|CSV|RESERVA)\b/.test(
      upper
    )
  ) {
    return 'load';
  }
  return 'text';
}

function isShortTagToken(str) {
  const s = (str || '').trim();
  return s.length > 0 && s.length <= 10 && /^[A-Z0-9.\-]+$/i.test(s);
}

function isBreakerTag(str) {
  const s = (str || '').trim();
  return s.length <= 14 && /^52[\s.\-]?[A-Z0-9]+$/i.test(s);
}

function multiplyMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

function applyPoint(m, x, y) {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5]
  };
}

function normalizeAngle(deg) {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return Math.round(a * 10) / 10;
}

function extractGeometry(opList, viewport) {
  const { fnArray, argsArray } = opList;
  const segments = [];
  const rects = [];

  let ctm = viewport.transform.slice();
  const stack = [];
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;

  const pushSeg = (x1, y1, x2, y2) => {
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 4) return;
    const dx = Math.abs(x2 - x1);
    const dy = Math.abs(y2 - y1);
    let orientation = 'diagonal';
    if (dy < 1.5) orientation = 'horizontal';
    else if (dx < 1.5) orientation = 'vertical';

    segments.push({
      x1: Math.round(x1 * 10) / 10,
      y1: Math.round(y1 * 10) / 10,
      x2: Math.round(x2 * 10) / 10,
      y2: Math.round(y2 * 10) / 10,
      length: Math.round(len * 10) / 10,
      orientation
    });
  };

  const pushRect = (x, y, w, h) => {
    if (w >= 4 && h >= 4) {
      rects.push({
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        w: Math.round(w * 10) / 10,
        h: Math.round(h * 10) / 10
      });
    }
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];

    if (fn === OPS.save) {
      stack.push(ctm.slice());
    } else if (fn === OPS.restore) {
      if (stack.length) ctm = stack.pop();
    } else if (fn === OPS.transform) {
      ctm = multiplyMatrix(ctm, args);
    } else if (fn === OPS.moveTo) {
      const p = applyPoint(ctm, args[0], args[1]);
      curX = startX = p.x;
      curY = startY = p.y;
    } else if (fn === OPS.lineTo) {
      const p = applyPoint(ctm, args[0], args[1]);
      pushSeg(curX, curY, p.x, p.y);
      curX = p.x;
      curY = p.y;
    } else if (fn === OPS.closePath) {
      pushSeg(curX, curY, startX, startY);
      curX = startX;
      curY = startY;
    } else if (fn === OPS.rectangle) {
      const p1 = applyPoint(ctm, args[0], args[1]);
      const p2 = applyPoint(ctm, args[0] + args[2], args[1] + args[3]);
      pushRect(
        Math.min(p1.x, p2.x),
        Math.min(p1.y, p2.y),
        Math.abs(p2.x - p1.x),
        Math.abs(p2.y - p1.y)
      );
    } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
      const subOps = args[0];
      const coords = args[1];
      let cIdx = 0;
      for (const sop of subOps) {
        if (sop === OPS.moveTo) {
          const p = applyPoint(ctm, coords[cIdx], coords[cIdx + 1]);
          curX = startX = p.x;
          curY = startY = p.y;
          cIdx += 2;
        } else if (sop === OPS.lineTo) {
          const p = applyPoint(ctm, coords[cIdx], coords[cIdx + 1]);
          pushSeg(curX, curY, p.x, p.y);
          curX = p.x;
          curY = p.y;
          cIdx += 2;
        } else if (sop === OPS.rectangle) {
          const p1 = applyPoint(ctm, coords[cIdx], coords[cIdx + 1]);
          const p2 = applyPoint(
            ctm,
            coords[cIdx] + coords[cIdx + 2],
            coords[cIdx + 1] + coords[cIdx + 3]
          );
          pushRect(
            Math.min(p1.x, p2.x),
            Math.min(p1.y, p2.y),
            Math.abs(p2.x - p1.x),
            Math.abs(p2.y - p1.y)
          );
          cIdx += 4;
        } else if (sop === OPS.closePath) {
          pushSeg(curX, curY, startX, startY);
          curX = startX;
          curY = startY;
        }
      }
    }
  }

  return { segments, rects };
}

function detectOuterMargins(segments, pageWidth, pageHeight) {
  const hSegs = segments.filter(
    (s) => s.orientation === 'horizontal' && s.length >= pageWidth * 0.5
  );
  const vSegs = segments.filter(
    (s) => s.orientation === 'vertical' && s.length >= pageHeight * 0.5
  );

  const top =
    hSegs.filter((s) => s.y1 < pageHeight * 0.2).sort((a, b) => a.y1 - b.y1)[0]?.y1 ??
    pageHeight * 0.04;

  const bottom =
    hSegs.filter((s) => s.y1 > pageHeight * 0.8).sort((a, b) => b.y1 - a.y1)[0]?.y1 ??
    pageHeight * 0.96;

  const left =
    vSegs.filter((s) => s.x1 < pageWidth * 0.2).sort((a, b) => a.x1 - b.x1)[0]?.x1 ??
    pageWidth * 0.04;

  const right =
    vSegs.filter((s) => s.x1 > pageWidth * 0.8).sort((a, b) => b.x1 - a.x1)[0]?.x1 ??
    pageWidth * 0.96;

  return {
    x: left,
    y: top,
    w: Math.max(right - left, 100),
    h: Math.max(bottom - top, 100),
    source: 'outer-scan'
  };
}

function isInsideBox(box, x, y, pad = 2) {
  return (
    x >= box.x - pad &&
    x <= box.x + box.w + pad &&
    y >= box.y - pad &&
    y <= box.y + box.h + pad
  );
}

function isNearMarginBorder(seg, marginBox, tol = 14) {
  const y = seg.y1;
  return (
    Math.abs(y - marginBox.y) <= tol ||
    Math.abs(y - (marginBox.y + marginBox.h)) <= tol
  );
}

function detectSealBox(rects, segments, marginBox) {
  const candidates = rects.filter((r) => {
    const rightEdge = r.x + r.w;
    const bottomEdge = r.y + r.h;
    const nearRight = Math.abs(rightEdge - (marginBox.x + marginBox.w)) <= 28;
    const nearBottom = Math.abs(bottomEdge - (marginBox.y + marginBox.h)) <= 28;
    return nearRight && nearBottom && r.w >= marginBox.w * 0.16 && r.h >= marginBox.h * 0.12;
  });

  if (candidates.length) {
    const seal = candidates.sort((a, b) => b.w * b.h - a.w * a.h)[0];
    return { id: 'zone-seal', kind: 'seal', x: seal.x, y: seal.y, w: seal.w, h: seal.h };
  }

  const rightEdge = marginBox.x + marginBox.w;
  const bottomEdge = marginBox.y + marginBox.h;
  const sealTopSeg = segments
    .filter(
      (s) =>
        s.orientation === 'horizontal' &&
        Math.max(s.x1, s.x2) >= rightEdge - 30 &&
        s.length >= marginBox.w * 0.2 &&
        s.y1 > marginBox.y + marginBox.h * 0.55 &&
        s.y1 < bottomEdge - 20
    )
    .sort((a, b) => a.y1 - b.y1)[0];

  const sealLeftSeg = segments
    .filter(
      (s) =>
        s.orientation === 'vertical' &&
        Math.max(s.y1, s.y2) >= bottomEdge - 30 &&
        s.length >= marginBox.h * 0.15 &&
        s.x1 > marginBox.x + marginBox.w * 0.45 &&
        s.x1 < rightEdge - 20
    )
    .sort((a, b) => a.x1 - b.x1)[0];

  if (sealTopSeg && sealLeftSeg) {
    return {
      id: 'zone-seal',
      kind: 'seal',
      x: sealLeftSeg.x1,
      y: sealTopSeg.y1,
      w: Math.max(rightEdge - sealLeftSeg.x1, 100),
      h: Math.max(bottomEdge - sealTopSeg.y1, 80)
    };
  }

  const w = marginBox.w * 0.34;
  const h = marginBox.h * 0.32;
  return {
    id: 'zone-seal',
    kind: 'seal',
    x: rightEdge - w,
    y: bottomEdge - h,
    w,
    h
  };
}

function extractTextItems(textContent, viewport, marginBox, sealBox) {
  const raw = [];
  for (const item of textContent.items) {
    const str = (item.str || '').trim();
    if (!str) continue;

    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const angleRad = Math.atan2(tx[1], tx[0]);
    const angleDeg = normalizeAngle((angleRad * 180) / Math.PI);
    const fontSize = Math.max(Math.hypot(tx[0], tx[1]), Math.abs(tx[3]), item.height || 8);
    const rawLen = Math.max(item.width || str.length * fontSize * 0.45, 6);
    const isVertical = Math.abs(Math.abs(angleDeg) - 90) < 15;

    const x = tx[4];
    const y = tx[5];
    const bbox = isVertical
      ? {
          x: Math.round((x - fontSize * 0.5) * 10) / 10,
          y: Math.round((angleDeg > 0 ? y - rawLen : y) * 10) / 10,
          w: Math.round(fontSize * 1.2 * 10) / 10,
          h: Math.round(rawLen * 10) / 10
        }
      : {
          x: Math.round(x * 10) / 10,
          y: Math.round((y - fontSize) * 10) / 10,
          w: Math.round(rawLen * 10) / 10,
          h: Math.round(fontSize * 1.2 * 10) / 10
        };

    const cx = bbox.x + bbox.w / 2;
    const cy = bbox.y + bbox.h / 2;

    if (!isInsideBox(marginBox, cx, cy, 4)) continue;

    const zone = isInsideBox(sealBox, cx, cy, 4) ? 'seal' : 'diagram';
    raw.push({ str, angleDeg, isVertical, fontSize, zone, bbox });
  }
  return raw;
}

// Reconstrução de tokens com tolerância adaptativa, costura de pontuação e TAGs empilhadas
function mergeNearbyTexts(items) {
  const used = new Set();
  const merged = [];
  const sorted = items.slice().sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);

  const unionBox = (a, b) => {
    const x1 = Math.min(a.x, b.x);
    const y1 = Math.min(a.y, b.y);
    const x2 = Math.max(a.x + a.w, b.x + b.w);
    const y2 = Math.max(a.y + a.h, b.y + b.h);
    return {
      x: Math.round(x1 * 10) / 10,
      y: Math.round(y1 * 10) / 10,
      w: Math.round((x2 - x1) * 10) / 10,
      h: Math.round((y2 - y1) * 10) / 10
    };
  };

  for (let i = 0; i < sorted.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const base = { ...sorted[i], bbox: { ...sorted[i].bbox } };

    let changed = true;
    while (changed) {
      changed = false;
      const fs = Math.max(base.fontSize || 8, 6);

      for (let j = 0; j < sorted.length; j++) {
        if (used.has(j)) continue;
        const cand = sorted[j];
        if (cand.zone !== base.zone || cand.isVertical !== base.isVertical) continue;

        const basePunct = /[.\-\/]$/.test(base.str);
        const candPunct = /^[.\-\/]/.test(cand.str);
        const maxGapX = basePunct || candPunct ? fs * 2.2 : fs * 1.4;
        const maxGapY = basePunct || candPunct ? fs * 2.2 : fs * 1.4;

        const sameRow =
          !base.isVertical &&
          Math.abs(cand.bbox.y - base.bbox.y) <= Math.max(fs * 0.75, 5) &&
          cand.bbox.x >= base.bbox.x + base.bbox.w - fs * 0.6 &&
          cand.bbox.x <= base.bbox.x + base.bbox.w + maxGapX;

        const sameCol =
          base.isVertical &&
          Math.abs(cand.bbox.x - base.bbox.x) <= Math.max(fs * 0.75, 5) &&
          cand.bbox.y >= base.bbox.y + base.bbox.h - fs * 0.6 &&
          cand.bbox.y <= base.bbox.y + base.bbox.h + maxGapY;

        // TAG curta empilhada em 2 linhas (ex.: "52." em cima de "A")
        const stackedShortTag =
          !base.isVertical &&
          base.zone === 'diagram' &&
          (basePunct || /^(52|QT|TR|TL|QK)$/i.test(base.str)) &&
          isShortTagToken(base.str) &&
          isShortTagToken(cand.str) &&
          Math.abs(cand.bbox.x - base.bbox.x) <= Math.max(fs * 1.8, 12) &&
          cand.bbox.y >= base.bbox.y &&
          cand.bbox.y - (base.bbox.y + base.bbox.h) <= Math.max(fs * 1.1, 8);

        if (sameRow || sameCol || stackedShortTag) {
          used.add(j);
          const noSpace = basePunct || candPunct || /^[0-9A-Z]{1,2}$/i.test(cand.str) && base.str.endsWith('.');
          const sep = noSpace ? '' : ' ';
          base.str = `${base.str}${sep}${cand.str}`.replace(/\s+/g, ' ').trim();
          base.bbox = unionBox(base.bbox, cand.bbox);
          changed = true;
        }
      }
    }

    // Limpeza final de espaços indevidos ao redor de ponto/hífen em TAGs (ex.: "52 . 1" -> "52.1")
    base.str = base.str.replace(/(\b[A-Z0-9]+)\s*\.\s*([A-Z0-9]+\b)/gi, '$1.$2');
    merged.push(base);
  }

  return merged;
}

function detectBuses(segments, rects, diagramTexts, marginBox, sealBox) {
  const horizontals = segments.filter((s) => {
    if (s.orientation !== 'horizontal' || s.length < 45) return false;
    const minX = Math.min(s.x1, s.x2);
    const maxX = Math.max(s.x1, s.x2);
    const cx = (minX + maxX) / 2;
    const cy = s.y1;

    if (!isInsideBox(marginBox, cx, cy, 2)) return false;
    if (isInsideBox(sealBox, cx, cy, 6)) return false;
    if (isNearMarginBorder(s, marginBox, 14)) return false;
    return true;
  });

  const mergedH = [];
  for (const s of horizontals.sort((a, b) => a.y1 - b.y1 || Math.min(a.x1, a.x2) - Math.min(b.x1, b.x2))) {
    const minX = Math.min(s.x1, s.x2);
    const maxX = Math.max(s.x1, s.x2);
    const prev = mergedH.find(
      (m) => Math.abs(m.y - s.y1) <= 2.5 && minX <= m.maxX + 8 && maxX >= m.minX - 8
    );
    if (prev) {
      prev.minX = Math.min(prev.minX, minX);
      prev.maxX = Math.max(prev.maxX, maxX);
    } else {
      mergedH.push({ y: s.y1, minX, maxX });
    }
  }

  const verticals = segments.filter((s) => s.orientation === 'vertical' && s.length >= 10);
  const candidateBoxes = rects.filter((r) => {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    return isInsideBox(marginBox, cx, cy, 2) && !isInsideBox(sealBox, cx, cy, 4);
  });

  return mergedH
    .map((h) => {
      const attachedVerticals = verticals.filter((v) => {
        const vx = v.x1;
        const vyMin = Math.min(v.y1, v.y2);
        const vyMax = Math.max(v.y1, v.y2);
        const touchesY = vyMin <= h.y + 24 && vyMax >= h.y - 24;
        return vx >= h.minX - 8 && vx <= h.maxX + 8 && touchesY;
      });

      const outgoingBoxes = candidateBoxes.filter((r) => {
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        return cx >= h.minX - 8 && cx <= h.maxX + 8 && Math.abs(cy - h.y) <= 70;
      });

      const nearbyTags = diagramTexts.filter((t) => {
        const cx = t.bbox.x + t.bbox.w / 2;
        const cy = t.bbox.y + t.bbox.h / 2;
        return cx >= h.minX - 16 && cx <= h.maxX + 16 && Math.abs(cy - h.y) <= 70;
      });

      return {
        seg: { x1: h.minX, y1: h.y, x2: h.maxX, y2: h.y },
        branchCount: attachedVerticals.length,
        outgoingCount: Math.max(outgoingBoxes.length, nearbyTags.length)
      };
    })
    .filter((b) => b.branchCount >= 2 && b.outgoingCount >= 2);
}

function buildSealNotes(sealTexts) {
  const ordered = sealTexts
    .slice()
    .sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x)
    .map((t) => t.str);

  let date = '';
  let projectNumber = '';
  for (const s of ordered) {
    if (!date) {
      const mDate = s.match(/\b(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})\b/);
      if (mDate) date = mDate[1];
    }
    if (!projectNumber) {
      const mProj = s.match(/\b(\d{4}-[A-Z]{2}-\d{4,6}(?:-[A-Z0-9]+)?)\b/i);
      if (mProj) projectNumber = mProj[1];
    }
  }

  return {
    date,
    projectNumber,
    sealNotes: ordered.join(' | ')
  };
}

async function extractFromPdfBuffer(pdfBuffer, originalName, extraTexts = []) {
  const data = new Uint8Array(pdfBuffer);
  const loadingTask = pdfjsLib.getDocument({ data, useSystemFonts: true });
  const pdf = await loadingTask.promise;
  const page = await pdf.getPage(1);

  const viewport = page.getViewport({ scale: 1.0 });
  const textContent = await page.getTextContent();
  const opList = await page.getOperatorList();

  const { segments, rects } = extractGeometry(opList, viewport);
  const marginBox = detectOuterMargins(segments, viewport.width, viewport.height);
  const sealBox = detectSealBox(rects, segments, marginBox);

  const zones = [
    { id: 'zone-margin', kind: 'diagram', ...marginBox },
    sealBox
  ];

  const rawVectorTexts = extractTextItems(textContent, viewport, marginBox, sealBox);
  const mergedTexts = mergeNearbyTexts(rawVectorTexts);

  const allTexts = [
    ...mergedTexts.map((t, i) => ({ id: `vt-${i}`, source: 'vector', ...t })),
    ...extraTexts
      .map((t, i) => {
        const cx = t.bbox.x + t.bbox.w / 2;
        const cy = t.bbox.y + t.bbox.h / 2;
        if (!isInsideBox(marginBox, cx, cy, 4)) return null;
        return {
          id: `ocr-${i}`,
          source: 'ocr',
          zone: isInsideBox(sealBox, cx, cy, 4) ? 'seal' : 'diagram',
          ...t
        };
      })
      .filter(Boolean)
  ];

  const sealTexts = allTexts.filter((t) => t.zone === 'seal');
  const diagramTexts = allTexts.filter((t) => t.zone === 'diagram');
  const sealInfo = buildSealNotes(sealTexts);

  const meta = {
    title: originalName.replace(/\.pdf$/i, ''),
    originalName,
    projectNumber: sealInfo.projectNumber,
    date: sealInfo.date,
    sealNotes: sealInfo.sealNotes,
    diagramType: 'single-line',
    updatedAt: new Date().toISOString(),
    pageSize: {
      width: Math.round(viewport.width * 100) / 100,
      height: Math.round(viewport.height * 100) / 100
    }
  };

  const buses = detectBuses(segments, rects, diagramTexts, marginBox, sealBox);
  const nodes = [];

  // 1. Barramentos reais
  buses.forEach((b, idx) => {
    nodes.push({
      id: `bus-${idx + 1}`,
      kind: 'bus',
      tag: `BARRA-${idx + 1}`,
      label: `Barramento (${b.branchCount} ramais)`,
      extraInfo: '',
      zone: 'diagram',
      angleDeg: 0,
      parentId: null,
      bbox: {
        x: Math.min(b.seg.x1, b.seg.x2),
        y: b.seg.y1 - 6,
        w: Math.abs(b.seg.x2 - b.seg.x1),
        h: 12
      },
      source: 'geometry'
    });
  });

  // 2. Caixas de disjuntores/chaves com absorção da TAG mais próxima (sem duplicar nó)
  const breakerRects = rects.filter((r) => {
    if (r.w < 8 || r.w > 35 || r.h < 8 || r.h > 35) return false;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    return isInsideBox(marginBox, cx, cy, 2) && !isInsideBox(sealBox, cx, cy, 4);
  });

  const usedTextIds = new Set();
  for (const r of breakerRects) {
    const rCx = r.x + r.w / 2;
    const rCy = r.y + r.h / 2;

    const candidates = diagramTexts
      .filter((t) => !usedTextIds.has(t.id) && isBreakerTag(t.str))
      .map((t) => {
        const dx = Math.abs(t.bbox.x + t.bbox.w / 2 - rCx);
        const dy = Math.abs(t.bbox.y + t.bbox.h / 2 - rCy);
        return { t, dist: Math.hypot(dx, dy), dx, dy };
      })
      .filter((c) => c.dx <= 40 && c.dy <= 28)
      .sort((a, b) => a.dist - b.dist);

    const best = candidates[0]?.t || null;
    if (best) usedTextIds.add(best.id);

    nodes.push({
      id: `brk-${uuidv4().slice(0, 8)}`,
      kind: 'breaker',
      tag: best ? best.str : '52.?',
      label: best ? `Disjuntor ${best.str}` : 'Disjuntor',
      extraInfo: '',
      zone: 'diagram',
      angleDeg: best?.angleDeg || 0,
      parentId: null,
      bbox: { x: r.x, y: r.y, w: r.w, h: r.h },
      source: 'geometry'
    });
  }

  // 3. Demais textos dentro da margem (sem duplicar TAGs já absorvidas)
  for (const t of diagramTexts) {
    if (usedTextIds.has(t.id)) continue;
    const kind = classifyText(t.str);
    nodes.push({
      id: `n-${uuidv4().slice(0, 8)}`,
      kind,
      tag: t.str.slice(0, 32),
      label: t.str,
      extraInfo: '',
      zone: 'diagram',
      angleDeg: t.angleDeg,
      parentId: null,
      bbox: t.bbox,
      source: t.source
    });
  }

  // 4. Encadeamento estrutural: Barramento -> Disjuntor -> Carga (com guarda de selo)
  const verticalSegs = segments.filter((s) => s.orientation === 'vertical' && s.length >= 10);
  const busNodes = nodes.filter((n) => n.kind === 'bus');
  const breakerNodes = nodes.filter((n) => n.kind === 'breaker' && n.source === 'geometry');

  function findConnectedBus(node) {
    const nCx = node.bbox.x + node.bbox.w / 2;
    const nCy = node.bbox.y + node.bbox.h / 2;
    if (isInsideBox(sealBox, nCx, nCy, 4)) return null;

    let bestBus = null;
    let bestDist = Infinity;

    for (const b of busNodes) {
      const busY = b.bbox.y + b.bbox.h / 2;
      const withinBusX = nCx >= b.bbox.x - 16 && nCx <= b.bbox.x + b.bbox.w + 16;
      if (!withinBusX) continue;

      const hasVerticalLine = verticalSegs.some((v) => {
        const vx = v.x1;
        const vyMin = Math.min(v.y1, v.y2);
        const vyMax = Math.max(v.y1, v.y2);

        const alignedX = Math.abs(vx - nCx) <= 22;
        const touchesBusY = vyMin <= busY + 18 && vyMax >= busY - 18;
        const reachesNodeY =
          nCy >= busY
            ? vyMax >= node.bbox.y - 24
            : vyMin <= node.bbox.y + node.bbox.h + 24;

        return alignedX && touchesBusY && reachesNodeY;
      });

      if (!hasVerticalLine) continue;

      const dist = Math.abs(nCy - busY);
      if (dist < bestDist) {
        bestDist = dist;
        bestBus = b;
      }
    }

    return bestBus;
  }

  // 4a. Liga disjuntores geométricos aos barramentos
  for (const brk of breakerNodes) {
    const bus = findConnectedBus(brk);
    brk.parentId = bus ? bus.id : null;
  }

  // 4b. Liga textos/cargas verticais ao disjuntor no mesmo corredor X (ou ao barramento se não houver disjuntor)
  for (const n of nodes) {
    if (n.kind === 'bus' || (n.kind === 'breaker' && n.source === 'geometry')) continue;

    const nCx = n.bbox.x + n.bbox.w / 2;
    const nCy = n.bbox.y + n.bbox.h / 2;

    if (isInsideBox(sealBox, nCx, nCy, 4)) {
      n.parentId = null;
      n.kind = 'text';
      continue;
    }

    const parentBreaker = breakerNodes
      .filter((brk) => {
        const bCx = brk.bbox.x + brk.bbox.w / 2;
        const bBottom = brk.bbox.y + brk.bbox.h;
        return Math.abs(nCx - bCx) <= 20 && n.bbox.y >= bBottom - 10 && n.bbox.y - bBottom <= 260;
      })
      .sort((a, b) => Math.abs(nCx - (a.bbox.x + a.bbox.w / 2)) - Math.abs(nCx - (b.bbox.x + b.bbox.w / 2)))[0];

    if (parentBreaker) {
      n.parentId = parentBreaker.id;
      if (n.kind === 'text' && n.angleDeg !== 0) n.kind = 'load';
      continue;
    }

    const bus = findConnectedBus(n);
    if (bus) {
      n.parentId = bus.id;
    } else {
      n.parentId = null;
      if (n.source !== 'geometry' && (n.kind === 'load' || n.kind === 'breaker')) {
        n.kind = 'text';
      }
    }
  }

  // Remove barramentos sem nenhum nó filho saindo deles
  const busesWithChildren = new Set(nodes.filter((n) => n.parentId).map((n) => n.parentId));
  const cleanNodes = nodes.filter((n) => n.kind !== 'bus' || busesWithChildren.has(n.id));

  // Guarda final nas arestas (bloqueia qualquer origem/destino dentro do selo)
  const validNodeMap = new Map(cleanNodes.map((n) => [n.id, n]));
  const edges = cleanNodes
    .filter((n) => {
      if (!n.parentId || !validNodeMap.has(n.parentId)) return false;
      const p = validNodeMap.get(n.parentId);
      const nInSeal = isInsideBox(sealBox, n.bbox.x + n.bbox.w / 2, n.bbox.y + n.bbox.h / 2, 4);
      const pInSeal = isInsideBox(sealBox, p.bbox.x + p.bbox.w / 2, p.bbox.y + p.bbox.h / 2, 4);
      return !nInSeal && !pInSeal;
    })
    .map((n) => ({
      id: `e-${n.parentId}-${n.id}`,
      fromNodeId: n.parentId,
      toNodeId: n.id,
      lineType: 'power'
    }));

  const filteredSegments = segments.filter((s) => {
    const cx = (s.x1 + s.x2) / 2;
    const cy = (s.y1 + s.y2) / 2;
    return isInsideBox(marginBox, cx, cy, 2);
  });

  const vectorDump = {
    meta,
    marginBox,
    sealBox,
    counts: {
      diagramTexts: diagramTexts.length,
      sealTexts: sealTexts.length,
      ocrTexts: extraTexts.length,
      segments: filteredSegments.length,
      rects: rects.length,
      breakerRects: breakerRects.length,
      buses: busesWithChildren.size
    },
    zones,
    segments: filteredSegments.slice(0, 2500),
    texts: allTexts
  };

  const model = {
    meta,
    zones,
    nodes: cleanNodes,
    edges,
    hierarchy: buildHierarchy(cleanNodes)
  };

  return { vectorDump, model };
}

module.exports = { extractFromPdfBuffer };