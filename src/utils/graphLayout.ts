import { getDefaultConfigForNode, NODE_CATALOG_MAP } from '../shared/nodeCatalog';
import { NodeTypeId, WorkflowEdge, WorkflowNode } from '../shared/types';

export const NODE_WIDTH = 224;
export const NODE_HEIGHT = 104;
const H_SPACING = 320;
const V_SPACING = 148;

export function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export function generateUniqueNodeName(type: NodeTypeId, existingNodes: WorkflowNode[]): string {
  const base = NODE_CATALOG_MAP[type]?.label || type;
  const existingNames = new Set(existingNodes.map((n) => n.name.toLowerCase()));
  if (!existingNames.has(base.toLowerCase())) return base;
  let counter = 2;
  while (existingNames.has(`${base} ${counter}`.toLowerCase())) {
    counter++;
  }
  return `${base} ${counter}`;
}

export function createWorkflowNode(
  type: NodeTypeId,
  existingNodes: WorkflowNode[],
  position: { x: number; y: number }
): WorkflowNode {
  return {
    id: makeId('node'),
    type,
    name: generateUniqueNodeName(type, existingNodes),
    position,
    config: getDefaultConfigForNode(type),
  };
}

export function addNodeConnected(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  type: NodeTypeId,
  sourceNodeId?: string,
  sourceHandle = 'main'
): { nodes: WorkflowNode[]; edges: WorkflowEdge[]; newNode: WorkflowNode } {
  if (!sourceNodeId) {
    const position =
      nodes.length === 0
        ? { x: 64, y: 170 }
        : {
            x: Math.max(...nodes.map((n) => n.position.x)) + H_SPACING,
            y: nodes[nodes.length - 1].position.y,
          };
    const newNode = createWorkflowNode(type, nodes, position);
    return {
      nodes: [...nodes, newNode],
      edges,
      newNode,
    };
  }

  const sourceNode = nodes.find((n) => n.id === sourceNodeId);
  if (!sourceNode) {
    return addNodeConnected(nodes, edges, type);
  }

  const existingFromSource = edges.filter((e) => e.source === sourceNodeId);
  const handleDef = NODE_CATALOG_MAP[sourceNode.type]?.outputs.find((o) => o.id === sourceHandle);
  const handleIdx = Math.max(
    0,
    (NODE_CATALOG_MAP[sourceNode.type]?.outputs ?? []).findIndex((o) => o.id === sourceHandle)
  );

  // Offset Y gracefully for sibling branches or multi-port outputs
  const siblingCount = existingFromSource.length;
  const baseOffsetY =
    (NODE_CATALOG_MAP[sourceNode.type]?.outputs.length ?? 1) > 1
      ? (handleIdx - ((NODE_CATALOG_MAP[sourceNode.type]?.outputs.length ?? 1) - 1) / 2) * V_SPACING
      : siblingCount > 0
        ? siblingCount * V_SPACING
        : 0;

  let candidateX = sourceNode.position.x + H_SPACING;
  let candidateY = Math.max(40, Math.round(sourceNode.position.y + baseOffsetY));

  // Avoid overlapping any existing node
  while (
    nodes.some(
      (n) => Math.abs(n.position.x - candidateX) < 120 && Math.abs(n.position.y - candidateY) < 90
    )
  ) {
    candidateY += V_SPACING;
  }

  const newNode = createWorkflowNode(type, nodes, { x: candidateX, y: candidateY });
  const newEdge: WorkflowEdge = {
    id: makeId('edge'),
    source: sourceNodeId,
    sourceHandle,
    target: newNode.id,
    targetHandle: 'main',
    label: handleDef && handleDef.id !== 'main' ? handleDef.label : undefined,
  };

  return {
    nodes: [...nodes, newNode],
    edges: [...edges, newEdge],
    newNode,
  };
}

export function insertNodeBetweenEdge(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  edgeId: string,
  type: NodeTypeId
): { nodes: WorkflowNode[]; edges: WorkflowEdge[]; newNode: WorkflowNode | null } {
  const edge = edges.find((e) => e.id === edgeId);
  if (!edge) return { nodes, edges, newNode: null };

  const source = nodes.find((n) => n.id === edge.source);
  const target = nodes.find((n) => n.id === edge.target);
  if (!source || !target) return { nodes, edges, newNode: null };

  const midX = Math.round((source.position.x + target.position.x) / 2);
  const midY = Math.round((source.position.y + target.position.y) / 2);

  // Push downstream nodes slightly to the right if too tight
  const needsShift = target.position.x - source.position.x < H_SPACING * 1.4;
  const shiftedNodes = needsShift
    ? nodes.map((n) =>
        n.position.x >= target.position.x
          ? { ...n, position: { ...n.position, x: n.position.x + H_SPACING } }
          : n
      )
    : nodes;

  const newNode = createWorkflowNode(type, shiftedNodes, {
    x: needsShift ? source.position.x + H_SPACING : midX,
    y: midY,
  });

  const firstOutputHandle = NODE_CATALOG_MAP[type]?.outputs[0]?.id || 'main';
  const remainingEdges = edges.filter((e) => e.id !== edgeId);
  const edgeToNew: WorkflowEdge = {
    id: makeId('edge'),
    source: edge.source,
    sourceHandle: edge.sourceHandle,
    target: newNode.id,
    targetHandle: 'main',
    label: edge.label,
  };
  const edgeFromNew: WorkflowEdge = {
    id: makeId('edge'),
    source: newNode.id,
    sourceHandle: firstOutputHandle,
    target: edge.target,
    targetHandle: edge.targetHandle,
  };

  return {
    nodes: [...shiftedNodes, newNode],
    edges: [...remainingEdges, edgeToNew, edgeFromNew],
    newNode,
  };
}

export function deleteNodeAndReconnect(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  nodeId: string
): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const incoming = edges.filter((e) => e.target === nodeId);
  const outgoing = edges.filter((e) => e.source === nodeId);
  const remainingNodes = nodes.filter((n) => n.id !== nodeId);
  let remainingEdges = edges.filter((e) => e.source !== nodeId && e.target !== nodeId);

  // Reconnect upstream sources to downstream targets automatically
  const existingPairs = new Set(remainingEdges.map((e) => `${e.source}:${e.sourceHandle}->${e.target}`));
  for (const inEdge of incoming) {
    for (const outEdge of outgoing) {
      if (inEdge.source === outEdge.target) continue;
      const pairKey = `${inEdge.source}:${inEdge.sourceHandle}->${outEdge.target}`;
      if (!existingPairs.has(pairKey)) {
        existingPairs.add(pairKey);
        remainingEdges.push({
          id: makeId('edge'),
          source: inEdge.source,
          sourceHandle: inEdge.sourceHandle,
          target: outEdge.target,
          targetHandle: outEdge.targetHandle,
          label: inEdge.label,
        });
      }
    }
  }

  return { nodes: remainingNodes, edges: remainingEdges };
}

export function autoLayoutGraph(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowNode[] {
  if (nodes.length === 0) return nodes;
  const incomingCount = new Map<string, number>();
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const n of nodes) {
    incomingCount.set(n.id, 0);
    outgoing.set(n.id, []);
  }
  for (const e of edges) {
    incomingCount.set(e.target, (incomingCount.get(e.target) ?? 0) + 1);
    outgoing.get(e.source)?.push(e);
  }

  const levels = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((incomingCount.get(n.id) ?? 0) === 0) {
      levels.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0) {
    levels.set(nodes[0].id, 0);
    queue.push(nodes[0].id);
  }

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const lvl = levels.get(curr) ?? 0;
    for (const edge of outgoing.get(curr) ?? []) {
      const nextLvl = lvl + 1;
      if ((levels.get(edge.target) ?? -1) < nextLvl) {
        levels.set(edge.target, nextLvl);
        queue.push(edge.target);
      }
    }
  }

  for (const n of nodes) {
    if (!levels.has(n.id)) levels.set(n.id, 0);
  }

  const byLevel = new Map<number, WorkflowNode[]>();
  for (const n of nodes) {
    const lvl = levels.get(n.id) ?? 0;
    if (!byLevel.has(lvl)) byLevel.set(lvl, []);
    byLevel.get(lvl)!.push(n);
  }

  const positioned = new Map<string, { x: number; y: number }>();
  for (const [lvl, list] of byLevel.entries()) {
    list.forEach((node, idx) => {
      positioned.set(node.id, {
        x: 64 + lvl * H_SPACING,
        y: 80 + idx * V_SPACING,
      });
    });
  }

  return nodes.map((n) => ({
    ...n,
    position: positioned.get(n.id) ?? n.position,
  }));
}
