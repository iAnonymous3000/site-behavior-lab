/**
 * Monotonic query-generation and AbortController coordinator for paginated
 * corpus lists. Ensures neither stale `loadMore` pagination responses nor
 * out-of-order post-scan refreshes can mutate results after filters change.
 */

export type CorpusQueryHandleV3 = {
  generation: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
  cleanup: () => void;
};

export type CorpusQueryGuardV3 = {
  /** Start a fresh page-1 query (or post-scan refresh), aborting any prior list or pagination fetch. */
  beginList: (externalSignal?: AbortSignal) => CorpusQueryHandleV3;
  /** Start a pagination fetch bound to the active list generation, aborting any prior pagination fetch. */
  beginLoadMore: () => CorpusQueryHandleV3;
  /** Abort every in-flight list and pagination request (e.g. on unmount). */
  abortAll: () => void;
  /** Current monotonic list generation counter. */
  currentGeneration: () => number;
};

export function createCorpusQueryGuardV3(): CorpusQueryGuardV3 {
  let generation = 0;
  let activeListController: AbortController | null = null;
  let activeLoadMoreController: AbortController | null = null;

  const abortController = (ctrl: AbortController | null) => {
    if (ctrl && !ctrl.signal.aborted) {
      ctrl.abort();
    }
  };

  return {
    beginList(externalSignal?: AbortSignal): CorpusQueryHandleV3 {
      generation += 1;
      const gen = generation;
      abortController(activeListController);
      abortController(activeLoadMoreController);
      activeLoadMoreController = null;

      const controller = new AbortController();
      activeListController = controller;

      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          externalSignal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }

      return {
        generation: gen,
        signal: controller.signal,
        isCurrent: () => gen === generation && !controller.signal.aborted,
        cleanup: () => {
          externalSignal?.removeEventListener("abort", onExternalAbort);
          if (activeListController === controller) activeListController = null;
        }
      };
    },

    beginLoadMore(): CorpusQueryHandleV3 {
      const gen = generation;
      abortController(activeLoadMoreController);

      const controller = new AbortController();
      activeLoadMoreController = controller;

      return {
        generation: gen,
        signal: controller.signal,
        isCurrent: () => gen === generation && !controller.signal.aborted,
        cleanup: () => {
          if (activeLoadMoreController === controller) activeLoadMoreController = null;
        }
      };
    },

    abortAll(): void {
      generation += 1;
      abortController(activeListController);
      abortController(activeLoadMoreController);
      activeListController = null;
      activeLoadMoreController = null;
    },

    currentGeneration(): number {
      return generation;
    }
  };
}
