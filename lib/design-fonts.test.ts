import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

const fontsDir = path.join(process.cwd(), "public", "fonts");

function woff2Files(): string[] {
  return readdirSync(fontsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      readdirSync(path.join(fontsDir, entry.name))
        .filter((name) => name.endsWith(".woff2"))
        .map((name) => path.join(entry.name, name))
    )
    .sort();
}

/**
 * A browser refuses a WOFF2 file whose header disagrees with the file, and
 * then sets the page in a fallback font with nothing on the page to say so.
 * Check the container fields, including the padding, on the shipped files.
 */
test("every self-hosted font file has a WOFF2 header that agrees with the file", () => {
  const files = woff2Files();
  assert.equal(files.length, 5, `expected the five design font files, found ${files.join(", ")}`);
  for (const file of files) {
    const bytes = readFileSync(path.join(fontsDir, file));
    assert.equal(bytes.toString("latin1", 0, 4), "wOF2", file);
    assert.equal(bytes.readUInt32BE(8), bytes.length, `${file}: the header's length field is not the file's size`);
    assert.equal(bytes.length % 4, 0, `${file}: not padded to four bytes`);
    assert.ok(bytes.readUInt16BE(12) > 0, `${file}: no tables`);
    const compressed = bytes.readUInt32BE(20);
    assert.ok(compressed > 0 && compressed < bytes.length - 48, `${file}: compressed size ${compressed}`);
    // No metadata and no private block is carried.
    for (const offset of [28, 32, 36, 40, 44]) assert.equal(bytes.readUInt32BE(offset), 0, `${file}: header field at ${offset}`);
  }
});

const builder = path.join(process.cwd(), "scripts", "build-design-fonts.mjs");

test("the font builder writes sorted, untransformed tables and includes padding in the file length", async () => {
  const nativeImport = new Function("specifier", "return import(specifier)") as
    (specifier: string) => Promise<{ sfntToWoff2(font: Buffer): Buffer }>;
  const { sfntToWoff2 } = await nativeImport(pathToFileURL(builder).href);
  // Out of order, one custom tag, a two-byte Base128 length and uneven table sizes.
  const tables = [["name", 76, 4], ["loca", 80, 2], ["glyf", 84, 129], ["ZZZZ", 216, 3]] as const;
  const sfnt = Buffer.alloc(220);
  sfnt.writeUInt32BE(0x10000);
  sfnt.writeUInt16BE(tables.length, 4);
  for (const [index, [tag, offset, size]] of tables.entries()) {
    const record = 12 + index * 16;
    sfnt.write(tag, record);
    sfnt.writeUInt32BE(offset, record + 8);
    sfnt.writeUInt32BE(size, record + 12);
    sfnt.fill(index + 1, offset, offset + size);
  }
  const file = sfntToWoff2(sfnt);
  assert.equal(file.toString("latin1", 0, 4), "wOF2");
  assert.equal(file.readUInt32BE(4), 0x10000);
  assert.equal(file.readUInt32BE(8), file.length);
  assert.equal(file.readUInt16BE(12), tables.length);
  assert.equal(file.readUInt16BE(14), 0);
  assert.equal(file.readUInt32BE(16), sfnt.length);
  assert.deepEqual([...file.subarray(48, 61)], [63, 90, 90, 90, 90, 3, 0xca, 0x81, 1, 0xcb, 2, 5, 4]);
  const { buffer, engine } = brotliDecompressSync(file.subarray(61), { info: true }) as unknown as {
    buffer: Buffer;
    engine: { bytesWritten: number };
  };
  assert.deepEqual(buffer, Buffer.concat([Buffer.alloc(3, 4), Buffer.alloc(129, 3), Buffer.alloc(2, 2), Buffer.alloc(4, 1)]));
  assert.equal(file.readUInt32BE(20), engine.bytesWritten);
  const end = 61 + engine.bytesWritten;
  assert.ok(end < file.length, "fixture must exercise nonempty padding");
  assert.equal(file.length, (end + 3) & ~3);
  assert.deepEqual(file.subarray(end), Buffer.alloc(file.length - end));
});

test("the font CLI runs through a symlink and in a directory with URL-escaped characters", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "sbl font é%-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const copy = path.join(directory, "builder.mjs");
  const link = path.join(directory, "link.mjs");
  copyFileSync(builder, copy);
  symlinkSync(copy, link);
  for (const script of [copy, link]) {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /usage: node scripts\/build-design-fonts\.mjs/);
  }
});
