function buildHierarchy(nodes) {
  const map = new Map();
  nodes.forEach((n) => {
    map.set(n.id, {
      id: n.id,
      tag: n.tag,
      label: n.label,
      kind: n.kind,
      children: []
    });
  });

  const roots = [];
  nodes.forEach((n) => {
    const current = map.get(n.id);
    if (n.parentId && map.has(n.parentId) && n.parentId !== n.id) {
      map.get(n.parentId).children.push(current);
    } else {
      roots.push(current);
    }
  });

  return roots;
}

module.exports = { buildHierarchy };