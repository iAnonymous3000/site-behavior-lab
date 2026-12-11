import React from "react";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsxModule } from "./v3-test-render";

/**
 * A small hook runner for client components whose behaviour lives in effects.
 * `renderToStaticMarkup` runs no effects, so a state change that happens after
 * a fetch can never be seen through it. This harness loads the real component
 * with a stand-in for the hooks it needs (useState, useEffect, useRef,
 * useMemo, useCallback), runs each effect whose dependencies changed after every render,
 * and renders the returned host tree to markup. Child elements must be host
 * elements: a nested component would run the real hooks.
 */

type Deps = readonly unknown[] | undefined;
type EffectSlot = { deps: Deps; cleanup?: (() => void) | void };

function depsChanged(prev: Deps, next: Deps): boolean {
  if (prev === undefined || next === undefined) return true;
  if (prev.length !== next.length) return true;
  return prev.some((value, index) => !Object.is(value, next[index]));
}

export type HookHarnessV3<P> = {
  /** Render with the current state, run changed effects, and return the markup. */
  render(): string;
  /** The host element tree from the last render. */
  tree(): React.ReactNode;
  /**
   * Re-render until `predicate` holds for the markup, letting pending promises
   * settle between renders. Fails after `maxRounds` rounds.
   */
  waitFor(predicate: (markup: string) => boolean, label: string, maxRounds?: number): Promise<string>;
  /** Find the first host element whose props satisfy `match`. */
  findElement(match: (type: string, props: Record<string, unknown>) => boolean): Record<string, unknown>;
  unmount(): void;
  props: P;
};

export function mountWithHooksV3<P extends Record<string, unknown>>(
  relPath: string,
  exportName: string,
  props: P,
  mocks: Record<string, unknown> = {},
  // Relative imports that call hooks in the parent's render. Child components
  // still use React's renderer and must not inherit the parent's hook cursor.
  hookModules: string[] = []
): HookHarnessV3<P> {
  const states: unknown[] = [];
  const effects: EffectSlot[] = [];
  const refs: { current: unknown }[] = [];
  const memos: { deps: Deps; value: unknown }[] = [];
  let stateCursor = 0;
  let effectCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;
  let queued: { index: number; run: () => (() => void) | void }[] = [];
  let dirty = false;

  const hooks = {
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const index = stateCursor++;
      if (!(index in states)) {
        states[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const set = (next: T | ((prev: T) => T)) => {
        const value = typeof next === "function" ? (next as (prev: T) => T)(states[index] as T) : next;
        if (!Object.is(value, states[index])) dirty = true;
        states[index] = value;
      };
      return [states[index] as T, set];
    },
    useEffect(run: () => (() => void) | void, deps?: readonly unknown[]): void {
      const index = effectCursor++;
      const slot = effects[index];
      if (!slot || depsChanged(slot.deps, deps)) {
        queued.push({ index, run });
        effects[index] = { deps, cleanup: slot?.cleanup };
      }
    },
    useRef<T>(initial: T): { current: T } {
      const index = refCursor++;
      if (!refs[index]) refs[index] = { current: initial };
      return refs[index] as { current: T };
    },
    useMemo<T>(compute: () => T, deps: readonly unknown[]): T {
      const index = memoCursor++;
      const slot = memos[index];
      if (!slot || depsChanged(slot.deps, deps)) {
        memos[index] = { deps, value: compute() };
      }
      return memos[index].value as T;
    },
    useCallback<T>(callback: T, deps: readonly unknown[]): T {
      return hooks.useMemo(() => callback, deps);
    }
  };

  const reactMock = { ...React, ...hooks, default: { ...React, ...hooks }, __esModule: true };
  const imports: Record<string, unknown> = { react: reactMock, ...mocks };
  for (const id of hookModules) {
    imports[id] = loadTsxModule(path.join(path.dirname(relPath), id), imports);
  }
  const mod = loadTsxModule<Record<string, (props: P) => React.ReactNode>>(relPath, imports);
  const Component = mod[exportName];
  if (typeof Component !== "function") {
    throw new Error(`Export "${exportName}" in ${relPath} is not a component function`);
  }

  let lastTree: React.ReactNode = null;

  function flushEffects(): void {
    const pending = queued;
    queued = [];
    for (const { index, run } of pending) {
      const slot = effects[index];
      if (typeof slot.cleanup === "function") slot.cleanup();
      slot.cleanup = run();
    }
  }

  // Like React, render again while an effect or a handler changed state, so
  // the markup is what a reader sees once the synchronous work has settled.
  function render(): string {
    let passes = 0;
    do {
      if (passes++ > 50) throw new Error("render: state kept changing after 50 passes");
      dirty = false;
      stateCursor = 0;
      effectCursor = 0;
      refCursor = 0;
      memoCursor = 0;
      lastTree = Component(harness.props);
      flushEffects();
    } while (dirty);
    return renderToStaticMarkup(React.createElement(React.Fragment, null, lastTree));
  }

  function findIn(node: React.ReactNode, match: (type: string, props: Record<string, unknown>) => boolean): Record<string, unknown> | null {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = findIn(child, match);
        if (found) return found;
      }
      return null;
    }
    if (!React.isValidElement(node)) return null;
    const element = node as React.ReactElement<Record<string, unknown>>;
    if (typeof element.type === "string" && match(element.type, element.props)) return element.props;
    return findIn(element.props.children as React.ReactNode, match);
  }

  const harness: HookHarnessV3<P> = {
    props,
    render,
    tree: () => lastTree,
    async waitFor(predicate, label, maxRounds = 200) {
      for (let round = 0; round < maxRounds; round += 1) {
        const markup = render();
        if (predicate(markup)) return markup;
        await new Promise((resolve) => setImmediate(resolve));
      }
      throw new Error(`waitFor: ${label} did not hold after ${maxRounds} rounds`);
    },
    findElement(match) {
      const found = findIn(lastTree, match);
      if (!found) throw new Error("findElement: no matching host element");
      return found;
    },
    unmount() {
      for (const slot of effects) {
        if (slot && typeof slot.cleanup === "function") slot.cleanup();
      }
    }
  };
  return harness;
}
