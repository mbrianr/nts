import { buildIndex } from "./second-brain/indexer";
import type { KnowledgeDoc } from "./second-brain/types";

interface WorkerRequest {
  docs: KnowledgeDoc[];
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const docs = Array.isArray(event.data?.docs) ? event.data.docs : [];
  try {
    const index = buildIndex(docs, {
      onProgress: (done, total) => {
        self.postMessage({ type: "progress", done, total });
      },
    });
    if (!index) {
      self.postMessage({ type: "error", error: "The index build was cancelled." });
      return;
    }
    self.postMessage({ type: "done", index });
  } catch (error) {
    self.postMessage({
      type: "error",
      error: error instanceof Error ? error.message : "The knowledge index could not be built.",
    });
  }
};
