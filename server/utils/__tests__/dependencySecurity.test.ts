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

test("brace expansion bounds nested, chained and quadratic rewrite payloads", () => {
  runIsolated(`
    const assert = require('node:assert/strict');
    const expand = require('brace-expansion');
    assert.deepEqual(expand('file.{js,ts}'), ['file.js', 'file.ts']);
    expand('{' + '{a},'.repeat(7000) + 'b}');
    expand('{{x},' + 'a,'.repeat(125000) + 'b}');
    expand('{'.repeat(4000) + 'a,b' + '}'.repeat(4000));
    expand('{a}' + '}'.repeat(64000) + ',z}');
  `);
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

test("the resolved dependency graph contains no unpatched braces package", () => {
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.equal(
    Object.keys(lock.packages).some((name) => /(^|\/)node_modules\/braces$/.test(name)),
    false,
  );
});
