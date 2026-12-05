import { buildIndexIncremental } from "./second-brain/indexer";
import type { IncrementalIndexState } from "./second-brain/indexer";
import type { KnowledgeDoc } from "./second-brain/types";

interface WorkerRequest {
  docs: KnowledgeDoc[];
}

let previous: IncrementalIndexState | null = null;

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const docs = Array.isArray(event.data?.docs) ? event.data.docs : [];
  try {
    const result = buildIndexIncremental(docs, previous, {
      onProgress: (done, total) => {
        self.postMessage({ type: "progress", done, total });
      },
    });
    if (!result) {
      self.postMessage({ type: "error", error: "The index build was cancelled." });
      return;
    }
    previous = result.state;
    (self as unknown as { __ntsKnowledgeBuild?: Record<string, number> }).__ntsKnowledgeBuild = {
      reused: result.reused,
      rebuilt: result.rebuilt,
      affected: result.affected,
      conceptsAffected: result.conceptsAffected,
    };
    self.postMessage({
      type: "done",
      index: result.index,
      reused: result.reused,
      rebuilt: result.rebuilt,
      affected: result.affected,
      conceptsAffected: result.conceptsAffected,
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      error: error instanceof Error ? error.message : "The knowledge index could not be built.",
    });
  }
};
