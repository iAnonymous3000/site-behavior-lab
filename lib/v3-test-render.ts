import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "@typescript/typescript6";

const rootDir = __dirname.endsWith(path.join(".unit-test-dist", "lib"))
  ? path.resolve(__dirname, "..", "..")
  : path.resolve(__dirname, "..");
const unitDistDir = path.join(rootDir, ".unit-test-dist");
const nodeRequire = createRequire(__filename);
const moduleCache = new Map<string, Record<string, unknown>>();

const CSS_PROXY: Record<string, string> = new Proxy(
  {},
  {
    get(_target, prop) {
      return typeof prop === "string" ? prop : "";
    }
  }
);

function resolveSourceFile(basePath: string): string | null {
  const candidates = [
    basePath,
    `${basePath}.tsx`,
    `${basePath}.ts`,
    `${basePath}.js`,
    path.join(basePath, "index.tsx"),
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.js")
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveCompiledLibFile(absSource: string): string | null {
  const rel = path.relative(rootDir, absSource);
  if (!rel.startsWith(`lib${path.sep}`)) return null;
  const compiled = path.join(unitDistDir, rel.replace(/\.tsx?$/, ".js"));
  return existsSync(compiled) ? compiled : null;
}

/**
 * Load a TypeScript/TSX component module from the repository and execute it
 * in-process so behavioral tests can assert against real `renderToStaticMarkup`
 * HTML output without inspecting source text.
 */
export function loadTsxModule<T = Record<string, unknown>>(
  relPath: string,
  mocks?: Record<string, unknown>
): T {
  const absTarget = resolveSourceFile(path.resolve(rootDir, relPath));
  if (!absTarget) {
    throw new Error(`Could not resolve module: ${relPath}`);
  }
  return loadAbsoluteModule(absTarget, mocks) as T;
}

function loadAbsoluteModule(
  absFile: string,
  mocks?: Record<string, unknown>
): Record<string, unknown> {
  if (!mocks) {
    const cached = moduleCache.get(absFile);
    if (cached) return cached;
  }

  const compiledLib = resolveCompiledLibFile(absFile);
  if (compiledLib && !mocks) {
    const loaded = nodeRequire(compiledLib) as Record<string, unknown>;
    moduleCache.set(absFile, loaded);
    return loaded;
  }

  const source = readFileSync(absFile, "utf8");
  const transpiled = ts.transpileModule(source, {
    fileName: absFile,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true
    }
  });

  const mod: { exports: Record<string, unknown> } = { exports: {} };
  if (!mocks) {
    moduleCache.set(absFile, mod.exports);
  }

  const localRequire = (specifier: string): unknown => {
    if (mocks && Object.prototype.hasOwnProperty.call(mocks, specifier)) {
      return mocks[specifier];
    }
    if (specifier.endsWith(".css")) {
      return { __esModule: true, default: CSS_PROXY };
    }
    if (specifier === "next/link") {
      return {
        __esModule: true,
        // Next consumes prefetch before rendering the underlying anchor.
        default: ({ prefetch: _prefetch, ...props }: { href: string; children?: React.ReactNode; [key: string]: unknown }) =>
          React.createElement("a", props, props.children)
      };
    }
    if (specifier === "next/navigation") {
      return {
        notFound: () => {
          throw new Error("NEXT_NOT_FOUND");
        }
      };
    }
    if (specifier === "next/server") {
      class MockNextResponse extends Response {
        static override json(body: unknown, init?: ResponseInit): Response {
          const headers = new Headers(init?.headers);
          if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
          return new Response(JSON.stringify(body), { ...init, headers });
        }
      }
      return { NextResponse: MockNextResponse };
    }
    if (specifier.startsWith("@/")) {
      const target = resolveSourceFile(path.join(rootDir, specifier.slice(2)));
      if (!target) throw new Error(`Unresolved alias import ${specifier} from ${absFile}`);
      return loadAbsoluteModule(target);
    }
    if (specifier.startsWith(".")) {
      const target = resolveSourceFile(path.resolve(path.dirname(absFile), specifier));
      if (!target) throw new Error(`Unresolved relative import ${specifier} from ${absFile}`);
      return loadAbsoluteModule(target);
    }
    return nodeRequire(specifier);
  };

  const fn = new Function(
    "exports",
    "require",
    "module",
    "__filename",
    "__dirname",
    transpiled.outputText
  );
  fn(mod.exports, localRequire, mod, absFile, path.dirname(absFile));
  if (!mocks) {
    moduleCache.set(absFile, mod.exports);
  }
  return mod.exports;
}

export function renderTsxElement(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

export function renderTsxComponent<P extends Record<string, unknown>>(
  relPath: string,
  exportName: string,
  props: P
): string {
  const mod = loadTsxModule<Record<string, React.ComponentType<P>>>(relPath);
  const Component = mod[exportName];
  if (typeof Component !== "function") {
    throw new Error(`Export "${exportName}" in ${relPath} is not a React component function`);
  }
  return renderToStaticMarkup(React.createElement(Component, props));
}

/**
 * assert.match and assert.doesNotMatch over a whole rendered page, PDF or
 * Markdown document, reporting a failure as a boolean so the message stays
 * short: a failing assert.match whose actual is a whole page could hang the
 * spec reporter instead of failing.
 */
export function assertPageMatchV3(page: string, pattern: RegExp, message?: string): void {
  assert.equal(typeof page, "string", "the document must be a string");
  pattern.lastIndex = 0;
  assert.equal(pattern.test(page), true, message ?? `expected the document to match ${pattern}`);
}

export function assertPageNoMatchV3(page: string, pattern: RegExp, message?: string): void {
  assert.equal(typeof page, "string", "the document must be a string");
  pattern.lastIndex = 0;
  assert.equal(pattern.test(page), false, message ?? `expected the document not to match ${pattern}`);
}
