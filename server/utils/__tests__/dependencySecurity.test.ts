import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);

// Isolate attack inputs so a future dependency regression cannot hang or crash
// the test runner itself.
function runIsolated(code: string) {
  execFileSync(process.execPath, ["-e", code], {
    cwd: process.cwd(),
    timeout: 5_000,
    stdio: "pipe",
  });
}

test("proxy trust rejects incorrectly shortened IPv4-mapped IPv6 subnets", () => {
  const proxyaddr = require("proxy-addr");
  assert.equal(proxyaddr.compile("::ffff:10.0.0.0/8")("203.0.113.1"), false);
  assert.equal(proxyaddr.compile("::/1")("203.0.113.1"), false);
  assert.equal(proxyaddr.compile("::ffff:10.0.0.0/104")("10.1.2.3"), true);
  assert.equal(proxyaddr.compile("10.0.0.0/8")("203.0.113.1"), false);
});

test("obsolete globbing dependencies are absent from the application graph", () => {
  // Shipped (non-dev) packages must not include globbing libraries. Dev-only
  // tooling (the linter needs minimatch) is allowed, but still has to meet the
  // patched-version floors in the next test.
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  for (const [name, pkg] of Object.entries(lock.packages) as [string, { dev?: boolean }][]) {
    if (pkg.dev) continue;
    assert.ok(
      !["glob", "minimatch", "brace-expansion"].includes(name.split("node_modules/").at(-1)!),
      `Unexpected globbing dependency: ${name}`,
    );
  }
});

test("source maps with huge section offsets cannot block code reconstruction", () => {
  runIsolated(`
    const assert = require('node:assert/strict');
    const { SourceMapConsumer, SourceNode } = require('source-map-js');
    const map = {
      version: 3,
      sections: [{
        offset: { line: 1e12, column: 0 },
        map: { version: 3, sources: ['input.js'], sourcesContent: ['x'], names: [], mappings: 'AAAA' }
      }]
    };
    assert.throws(() => new SourceMapConsumer(map), /Section offset line must not exceed/);
    map.sections[0].offset.line = 1000000;
    const consumer = new SourceMapConsumer(map);
    SourceNode.fromStringWithSourceMap('x', consumer);
  `);
});

test("selector parsing handles a large flat selector without quadratic work", () => {
  runIsolated(`
    const assert = require('node:assert/strict');
    const parser = require('postcss-selector-parser');
    const selector = '.a'.repeat(200000);
    assert.equal(parser().processSync(selector), selector);
  `);
});

test("application and preview dependency graphs exclude vulnerable release ranges", () => {
  const minimumVersions: Record<string, number[]> = {
    "pdfjs-dist": [6, 2, 108],
    "uuid": [11, 1, 1],
    "esbuild": [0, 25, 0],
    "postcss-selector-parser": [7, 1, 6],
    "qs": [6, 16, 1],
    "ws": [8, 23, 0],
    "fast-xml-parser": [5, 12, 1],
    "glob": [14, 0, 2],
    "minimatch": [11, 0, 1],
  };
  for (const file of ["package-lock.json", "artifacts/mockup-sandbox/package-lock.json"]) {
    const lock = JSON.parse(readFileSync(file, "utf8"));
    for (const [name, pkg] of Object.entries(lock.packages) as [string, { version: string }][]) {
      const packageName = name.split("node_modules/").at(-1)!;
      assert.notEqual(packageName, "braces", `${file}: braces has no patched release`);
      const minimum = minimumVersions[packageName];
      if (!minimum) continue;
      const version = pkg.version.split(".").map(Number);
      const comparison = version.findIndex((value, index) => value !== minimum[index]);
      assert.ok(
        /^\d+\.\d+\.\d+$/.test(pkg.version) &&
          (comparison === -1 || version[comparison] > minimum[comparison]),
        `${file}: ${name}@${pkg.version} must be >= ${minimum.join(".")}`,
      );
    }
  }
});

test("UUID name-based and reordered UUIDs reject undersized or out-of-range buffers", () => {
  const { v3, v5, v6 } = require("uuid");
  const namespace = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
  for (const [buffer, offset] of [[new Uint8Array(8), 4], [new Uint8Array(16), -1], [new Uint8Array(16), 1]] as const) {
    for (const fn of [v3, v5]) {
      assert.throws(() => fn("test", namespace, buffer, offset), RangeError);
    }
    assert.throws(() => v6({}, buffer, offset), RangeError);
  }
});
