import React, { useMemo, useState } from "react";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import type { Concept, KnowledgeDoc, Relation } from "../../../second-brain/types";
import { fold, truncate } from "../../../second-brain/text";
import { Badge, EmptyState, Panel } from "../shared";

interface Props {
  brain: SecondBrainApi;
  onAsk: (question?: string) => void;
}

type Mode = "concepts" | "notes";

interface MapNode {
  id: string;
  label: string;
  kind: string;
  sub: string;
  size: number;
  x: number;
  y: number;
  docIds: string[];
  degree: number;
}

interface MapEdge {
  source: string;
  target: string;
  weight: number;
}

const KIND_LABEL: Record<string, string> = {
  technology: "Technology",
  concept: "Concept",
  project: "Project",
  entity: "Entity",
  tag: "Tag",
  note: "Note",
};

function place<T extends { id: string }>(
  items: T[],
  radiusOf: (index: number) => number,
  sizeOf: (item: T) => number,
  degreeOf: (item: T) => number,
  labelOf: (item: T) => string,
  kindOf: (item: T) => string,
  subOf: (item: T) => string,
  docIdsOf: (item: T) => string[],
): MapNode[] {
  return items.map((item, index) => {
    const ring = Math.floor(index / 10);
    const radius = Math.min(370, radiusOf(ring));
    const angle = index * 2.399963 + 0.45;
    return {
      id: item.id,
      label: labelOf(item),
      kind: kindOf(item),
      sub: subOf(item),
      size: sizeOf(item),
      x: 500 + Math.cos(angle) * radius,
      y: 500 + Math.sin(angle) * radius,
      docIds: docIdsOf(item),
      degree: degreeOf(item),
    };
  });
}

export default function MapView({ brain, onAsk }: Props) {
  const [mode, setMode] = useState<Mode>("concepts");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState(1);
  const index = brain.index;

  const conceptGraph = useMemo(() => {
    if (!index) return { nodes: [] as MapNode[], edges: [] as MapEdge[] };
    const concepts = [...index.concepts.values()]
      .filter((concept) => concept.kind !== "tag" && concept.docIds.length >= 2)
      .sort((a, b) => b.docIds.length - a.docIds.length || a.label.localeCompare(b.label))
      .slice(0, 36);
    const allowed = new Set(concepts.map((concept) => concept.id));
    const weights = new Map<string, number>();
    for (const doc of index.docs) {
      const ids = (index.conceptsByDoc.get(doc.id) ?? []).filter((id) => allowed.has(id));
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const key = [ids[i], ids[j]].sort().join("|");
          weights.set(key, (weights.get(key) ?? 0) + 1);
        }
      }
    }
    const edges = [...weights.entries()]
      .map(([key, weight]) => {
        const [source, target] = key.split("|");
        return { source, target, weight };
      })
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 80);

    const degree = new Map<string, number>();
    for (const edge of edges) {
      degree.set(edge.source, (degree.get(edge.source) ?? 0) + edge.weight);
      degree.set(edge.target, (degree.get(edge.target) ?? 0) + edge.weight);
    }

    const nodes = place(
      concepts,
      (ring) => 120 + ring * 112,
      (concept) => 7 + Math.min(11, Math.log2(concept.docIds.length + 1) * 4),
      (concept) => degree.get(concept.id) ?? 0,
      (concept) => concept.label,
      (concept) => concept.kind,
      (concept) => `${concept.docIds.length} notes`,
      (concept) => concept.docIds,
    );
    return { nodes, edges };
  }, [index]);

  const noteGraph = useMemo(() => {
    if (!index) return { nodes: [] as MapNode[], edges: [] as MapEdge[] };
    const degree = new Map<string, number>();
    for (const [id, relations] of index.relations) {
      degree.set(id, (degree.get(id) ?? 0) + relations.length);
      for (const relation of relations) {
        degree.set(relation.targetId, (degree.get(relation.targetId) ?? 0) + 1);
      }
    }
    const docs = index.docs
      .filter((doc) => doc.kind === "note" && (degree.get(doc.id) ?? 0) > 0)
      .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
      .slice(0, 60);
    const allowed = new Set(docs.map((doc) => doc.id));
    const edgeMap = new Map<string, number>();
    for (const doc of docs) {
      for (const relation of index.relations.get(doc.id) ?? []) {
        if (!allowed.has(relation.targetId)) continue;
        const key = [doc.id, relation.targetId].sort().join("|");
        edgeMap.set(key, Math.max(edgeMap.get(key) ?? 0, relation.score));
      }
    }
    const edges = [...edgeMap.entries()]
      .map(([key, weight]) => {
        const [source, target] = key.split("|");
        return { source, target, weight };
      })
      .sort((a, b) => b.weight - a.weight);
    const nodes = place(
      docs,
      (ring) => 120 + ring * 112,
      () => 8,
      (doc) => degree.get(doc.id) ?? 0,
      (doc) => doc.title,
      () => "note",
      (doc) => doc.folder || "Inbox",
      (doc) => [doc.id],
    );
    return { nodes, edges };
  }, [index]);

  const graph = mode === "concepts" ? conceptGraph : noteGraph;
  const matches = useMemo(() => {
    const term = fold(query.trim());
    if (!term) return new Set<string>();
    return new Set(graph.nodes.filter((node) => fold(node.label).includes(term)).map((node) => node.id));
  }, [graph.nodes, query]);

  const selectedConcept: Concept | null =
    mode === "concepts" && selectedId ? index?.concepts.get(selectedId) ?? null : null;
  const selectedNote: KnowledgeDoc | null =
    mode === "notes" && selectedId ? index?.byId.get(selectedId) ?? null : null;
  const related = useMemo(() => {
    if (!selectedNote || !index) return [];
    return (index.relations.get(selectedNote.id) ?? [])
      .slice(0, 5)
      .map((relation) => ({ relation, doc: index.byId.get(relation.targetId) }))
      .filter((item): item is { relation: Relation; doc: KnowledgeDoc } => !!item.doc);
  }, [selectedNote, index]);

  const conceptDocs = useMemo(() => {
    if (!selectedConcept || !index) return [];
    return selectedConcept.docIds
      .map((id) => index.byId.get(id))
      .filter((doc): doc is KnowledgeDoc => !!doc)
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [selectedConcept, index]);

  const toggleMode = (next: Mode) => {
    setMode(next);
    setSelectedId(null);
  };

  if (!index) {
    return (
      <div className="sb-page">
        <EmptyState title="Index not ready" body="Wait for the local index to finish, then open the map." />
      </div>
    );
  }

  if (graph.nodes.length < 2) {
    return (
      <div className="sb-page">
        <EmptyState
          title="Not enough connections yet"
          body="Write more notes, link them with [[Note]] or @note-name, and import a source. The map grows from shared concepts."
        />
      </div>
    );
  }

  return (
    <div className="sb-page sb-page-wide">
      <div className="sb-subhead">
        <div>
          <span className="sb-eyebrow">Connections</span>
          <h2 className="sb-page-title">Concept map</h2>
          <p className="sb-page-sub">
            A calm 2D view of what your notes are about. Concepts are placed by weight, not by an embedding model.
          </p>
        </div>
        <div className="sb-row-actions">
          <div className="sb-segmented" role="tablist" aria-label="Map mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "concepts"}
              className={mode === "concepts" ? "is-active" : ""}
              onClick={() => toggleMode("concepts")}
            >
              Concepts
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "notes"}
              className={mode === "notes" ? "is-active" : ""}
              onClick={() => toggleMode("notes")}
            >
              Notes
            </button>
          </div>
        </div>
      </div>

      <div className="sb-map-layout">
        <Panel
          title={mode === "concepts" ? "Concepts and co-occurrence" : "Notes and relations"}
          subtitle={`${graph.nodes.length} nodes · ${graph.edges.length} links`}
          actions={
            <div className="sb-map-tools">
              <input
                type="search"
                className="sb-inline-search"
                placeholder="Find a node…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <button type="button" className="sb-icon-btn" onClick={() => setZoom((value) => Math.max(0.7, value - 0.15))} aria-label="Zoom out">
                −
              </button>
              <span className="sb-zoom-value">{Math.round(zoom * 100)}%</span>
              <button type="button" className="sb-icon-btn" onClick={() => setZoom((value) => Math.min(1.8, value + 0.15))} aria-label="Zoom in">
                +
              </button>
              <button
                type="button"
                className="sb-link-btn"
                onClick={() => {
                  setZoom(1);
                  setQuery("");
                  setSelectedId(null);
                }}
              >
                Reset
              </button>
            </div>
          }
        >
          <div className="sb-map-canvas">
            <svg viewBox="0 0 1000 1000" className="sb-map-svg" role="img" aria-label="Knowledge map">
              <g transform={`translate(500 500) scale(${zoom}) translate(-500 -500)`}>
                {graph.edges.map((edge) => {
                  const source = graph.nodes.find((node) => node.id === edge.source);
                  const target = graph.nodes.find((node) => node.id === edge.target);
                  if (!source || !target) return null;
                  const hot = selectedId === edge.source || selectedId === edge.target;
                  return (
                    <line
                      key={`${edge.source}-${edge.target}`}
                      x1={source.x}
                      y1={source.y}
                      x2={target.x}
                      y2={target.y}
                      className={`sb-map-edge${hot ? " is-hot" : ""}`}
                      strokeWidth={Math.min(2.4, 0.6 + edge.weight * 0.25)}
                    />
                  );
                })}
                {graph.nodes.map((node, indexValue) => {
                  const isSelected = node.id === selectedId;
                  const isMatch = matches.has(node.id);
                  const dimmed = (matches.size > 0 && !isMatch) || (selectedId !== null && !isSelected && !isMatch);
                  const showLabel =
                    mode === "concepts" ||
                    indexValue < 16 ||
                    isSelected ||
                    isMatch ||
                    (selectedId !== null &&
                      graph.edges.some(
                        (edge) =>
                          (edge.source === selectedId && edge.target === node.id) ||
                          (edge.target === selectedId && edge.source === node.id),
                      ));
                  return (
                    <g
                      key={node.id}
                      className={`sb-map-node sb-node-${node.kind}${isSelected ? " is-selected" : ""}${dimmed ? " is-dimmed" : ""}`}
                      onClick={() => setSelectedId(isSelected ? null : node.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedId(isSelected ? null : node.id);
                        }
                      }}
                      tabIndex={0}
                      role="button"
                      aria-label={`${node.label}, ${node.sub}`}
                    >
                      <title>{`${node.label} · ${KIND_LABEL[node.kind] ?? node.kind} · ${node.sub}`}</title>
                      <circle cx={node.x} cy={node.y} r={node.size} />
                      {showLabel && (
                        <text x={node.x} y={node.y + node.size + 13} textAnchor="middle" className="sb-map-label">
                          {truncate(node.label, 28)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
            <div className="sb-map-legend">
              {["technology", "concept", "project"].map((kind) => (
                <span key={kind}>
                  <i className={`sb-legend-dot sb-node-${kind}`} /> {KIND_LABEL[kind]}
                </span>
              ))}
              {mode === "notes" && (
                <span>
                  <i className="sb-legend-dot sb-node-note" /> Notes
                </span>
              )}
            </div>
          </div>
        </Panel>

        <aside className="sb-col sb-map-side">
          {selectedConcept ? (
            <Panel
              title={selectedConcept.label}
              subtitle={`${KIND_LABEL[selectedConcept.kind] ?? selectedConcept.kind} · ${selectedConcept.docIds.length} notes · ${selectedConcept.mentions} mentions`}
              actions={<Badge tone="accent">{selectedConcept.kind}</Badge>}
            >
              <div className="sb-row-actions">
                <button
                  type="button"
                  className="sb-btn sb-btn-small sb-btn-primary"
                  onClick={() => onAsk(`What do my notes say about ${selectedConcept.label}?`)}
                >
                  Ask about this
                </button>
              </div>
              <ul className="sb-link-list">
                {conceptDocs.map((doc) => (
                  <li key={doc.id}>
                    <button type="button" onClick={() => brain.openNote(doc.id)}>
                      <span>{doc.title}</span>
                      <small>{doc.folder || "Inbox"}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : selectedNote ? (
            <Panel
              title={selectedNote.title}
              subtitle={`${selectedNote.folder || "Inbox"}${selectedNote.tags.length ? ` · ${selectedNote.tags.map((tag) => `#${tag}`).join(" ")}` : ""}`}
              actions={
                <button type="button" className="sb-link-btn" onClick={() => brain.openNote(selectedNote.id)}>
                  Open note
                </button>
              }
            >
              <p className="sb-rail-text">
                {selectedNote.wordCount} words · updated {new Date(selectedNote.updatedAt).toLocaleDateString()}
              </p>
              <div className="sb-row-actions sb-expand-row">
                <button
                  type="button"
                  className="sb-btn sb-btn-small"
                  onClick={() => void brain.expandNote(selectedNote.id)}
                  disabled={brain.expandingNote}
                >
                  {brain.expandingNote ? "Expanding…" : "Expand with AI"}
                </button>
                <span className="sb-fineprint">Uses the related notes below; you review a diff first.</span>
              </div>
              <h4 className="sb-side-title">Related notes</h4>
              {related.length === 0 ? (
                <p className="sb-fineprint">No relations above the local threshold.</p>
              ) : (
                <ul className="sb-link-list">
                  {related.map(({ relation, doc }) => (
                    <li key={doc.id}>
                      <button type="button" onClick={() => brain.openNote(doc.id)}>
                        <span>{doc.title}</span>
                        <small>{Math.round(relation.score * 100)}% overlap</small>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          ) : (
            <Panel title="Selection" subtitle="Click a node to inspect the evidence.">
              <p className="sb-rail-text">
                {mode === "concepts"
                  ? "A concept links notes that mention the same idea. Select one to see which notes carry it."
                  : "Note nodes are connected when their vocabulary overlaps meaningfully. Select one to see its nearest neighbours."}
              </p>
              <p className="sb-fineprint">
                Positions come from a deterministic ring layout. The map is a reading aid, not a semantic embedding.
              </p>
            </Panel>
          )}
        </aside>
      </div>
    </div>
  );
}
