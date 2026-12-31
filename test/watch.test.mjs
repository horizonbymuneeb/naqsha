import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

import { CLI, minimalArchitecture, runCli, writeJsonFile } from "./helpers.mjs";

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "naqsha-watch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = writeJsonFile(path.join(dir, "in.json"), minimalArchitecture());
  return { input, output: path.join(dir, "out.html"), reference: path.join(dir, "render.html") };
}

function watch(t, ...args) {
  const child = spawn(process.execPath, [CLI, "watch", ...args], { timeout: 15000 });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
  });
  function lines(input) {
    const it = createInterface({ input })[Symbol.asyncIterator]();
    return async () => {
      const line = await it.next();
      assert.equal(line.done, false, "watch stopped before producing the expected line");
      return line.value;
    };
  }
  return { stdout: lines(child.stdout), stderr: lines(child.stderr) };
}

test("watch renders identical HTML, notices a touch and recovers from invalid edits", async (t) => {
  const { input, output, reference } = workspace(t);
  const render = runCli(["render", input, reference, "--mode", "dark"]);
  assert.equal(render.status, 0, render.stderr);
  const expected = fs.readFileSync(reference);
  const { stdout, stderr } = watch(t, input, output, "--mode", "dark");
  const first = await stdout();
  assert.ok(first.endsWith(`${expected.length} bytes, nodes: 2, edges: 1, warnings: 0`), first);
  assert.deepEqual(fs.readFileSync(output), expected);

  fs.unlinkSync(output);
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(input, later, later);
  assert.equal(await stdout(), first);
  assert.deepEqual(fs.readFileSync(output), expected);

  const invalid = minimalArchitecture();
  delete invalid.title;
  writeJsonFile(input, invalid);
  assert.match(await stderr(), /^error ir\/required/);
  assert.deepEqual(fs.readFileSync(output), expected);
  const updated = { ...minimalArchitecture(), title: "Updated checkout" };
  updated.nodes[0].label = "Checkout service for domestic and international orders";
  writeJsonFile(input, updated);
  assert.match(await stdout(), /warnings: 1$/);
  assert.match(fs.readFileSync(output, "utf8"), /Updated checkout/);
});

test("watch --json reports a syntax error, a missing file and a replacement", async (t) => {
  const { input, output } = workspace(t);
  fs.writeFileSync(input, "{");
  const { stdout } = watch(t, input, output, "--json");
  assert.equal(JSON.parse(await stdout()).errors[0].code, "ir/json-syntax");
  assert.equal(fs.existsSync(output), false);
  fs.unlinkSync(input);
  assert.equal(JSON.parse(await stdout()).errors[0].code, "cli/file-missing");
  writeJsonFile(input, minimalArchitecture());
  const receipt = JSON.parse(await stdout());
  assert.equal(receipt.ok, true);
  assert.equal(receipt.bytes, fs.statSync(output).size);
  assert.equal(receipt.nodes, 2);
  assert.equal(receipt.edges, 1);
  assert.deepEqual(receipt.warnings, []);
});

test("watch refuses to overwrite its own input", (t) => {
  const { input } = workspace(t);
  const run = runCli(["watch", input, input]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /different input and output paths/);
  assert.deepEqual(JSON.parse(fs.readFileSync(input, "utf8")), minimalArchitecture());
});
