const { describe, beforeEach, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { TextBuffer } = require("lumine");
const operations = require("../../lib/source-operations");

function huge(text) {
  let source = TextBuffer.createTextSnapshot(text.repeat(65536));
  for (let i = 0; i < 14; i++) source = source.replace(source.length, source.length, source);
  return source;
}

describe("Source-native selection algorithms", () => {
  beforeEach(() => {});

  it("selects a complete word beyond the native string limit and can cancel it", async () => {
    const source = huge("x");
    const result = await operations.run(operations.chars(source, source.length - 10, "[a-z]"));
    assert.deepEqual(result, [[0, source.length]]);
    let checks = 0;
    await assert.rejects(
      Promise.resolve().then(() =>
        operations.run(operations.chars(source, 10, "[a-z]"), () => ++checks < 3),
      ),
      { name: "AbortError" },
    );
  });

  it("keeps triple-quote global phases at every clipped cursor offset", async () => {
    const patterns = [/('''|'|"""|"|`)/, "('''|')", "'''", '("""|")', '"""', "`"];
    for (let count = 1; count < 10; count++)
      for (const quotes of ["'", '"', "`"]) {
        const text = `${quotes.repeat(count)}word${quotes.repeat(count)} tail`;
        for (const pattern of patterns)
          for (let cursor = 0; cursor <= text.length; cursor++) {
            const matches = Array.from(
              text
                .slice(0, cursor)
                .matchAll(new RegExp(typeof pattern === "string" ? pattern : pattern.source, "g")),
            );
            const last = matches.at(-1),
              start = last ? last.index + last[0].length : -1;
            const end = last ? text.indexOf(last[0], start) : -1;
            const expected = end < 0 ? null : [[start, end]];
            const actual = await operations.run(
              operations.quotes(TextBuffer.createTextSnapshot(text), cursor, pattern),
            );
            assert.deepEqual(actual, expected, JSON.stringify([text, cursor, String(pattern)]));
          }
      }
  });

  it("finds quotes and nested brackets across a giant source without native whole-range scans", async () => {
    const body = huge("x");
    const quoted = body.replace(0, 0, '"').replace(body.length + 1, body.length + 1, '"');
    assert.deepEqual(await operations.run(operations.quotes(quoted, 12, /("|')/)), [
      [1, body.length + 1],
    ]);
    const bracketed = body.replace(0, 0, "((").replace(body.length + 2, body.length + 2, "))");
    assert.deepEqual(await operations.run(operations.brackets(bracketed, 12, ["()"])), [
      [2, body.length + 2],
    ]);
  });

  it("streams slash runs across chunk boundaries with exact native replacement semantics", () => {
    const samples = [
      "a\\\\/b///\\c",
      "x".repeat(65535) + "\\\\\\/tail",
      "😀\\a\r\n/b",
      "no separator",
      "\\".repeat(100000),
    ];
    for (const text of samples)
      for (const requested of [undefined, 1, 2, 3]) {
        const first = /(\\\\|\\|\/)/.exec(text)?.[0];
        const mode =
          requested ?? (first === "\\\\" ? 1 : first === "\\" ? 2 : first === "/" ? 3 : 0);
        const expected =
          mode === 1
            ? text.replace(/\/+|\\+/g, "\\\\")
            : mode === 2
              ? text.replace(/\\+|\/+/g, "\\")
              : mode === 3
                ? text.replace(/\\+/g, "/")
                : text;
        const buffer = new TextBuffer(text),
          source = buffer.getTextSnapshot();
        try {
          buffer.setTextInIndependentRanges(
            Array.from(operations.slashEdits(source, [[0, source.length]], requested)).flat(),
          );
          assert.equal(buffer.getText(), expected);
        } finally {
          buffer.destroy();
        }
      }
  });

  it("selects nested HTML tags across quoted attributes and comments", async () => {
    const text = '<div><!-- <fake> --><span title="a > b">value</span></div>';
    const offset = text.indexOf("value") + 2;
    const source = TextBuffer.createTextSnapshot(text);
    const result = await operations.run(operations.html(source, offset, true));
    assert.deepEqual(
      result.map(([start, end]) => text.slice(start, end)),
      ['<span title="a > b">', "</span>"],
    );
  });
});

describe("Cooperative selection command publication", () => {
  let main, editor;
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("super-select")).mainModule;
    editor = await lumine.workspace.open();
  });
  afterEach(() => editor.destroy());

  it("normalizes out-of-order selections using one set of captured ranges", async (t) => {
    const prefix = "a".repeat(65536);
    editor.setText(`${prefix}\\head\nskip\\middle\nx\\tail`);
    editor.setSelectedBufferRanges([
      [
        [2, 0],
        [2, 6],
      ],
      [
        [0, 0],
        [0, prefix.length + 5],
      ],
    ]);
    const selected = editor.getSelectedBufferRanges();
    const readSelections = t.mock.method(editor, "getSelectedBufferRanges");

    await main.slashWorker(3, { target: editor.element });

    assert.equal(editor.getText(), `${prefix}/head\nskip\\middle\nx/tail`);
    assert.equal(readSelections.mock.callCount(), 1);
    assert.deepEqual(editor.getSelectedBufferRanges(), selected);
  });

  it("normalizes a giant selected slash run in one undo step without reading selected text", async (t) => {
    const source = huge("\\");
    editor.getBuffer().setTextInRange(editor.getBuffer().getRange(), source);
    editor.selectAll();
    const selection = editor.getLastSelection();
    const read = t.mock.method(selection, "getText", () => {
      throw new Error("Selection must stay a snapshot");
    });
    const result = main.slashWorker(3, { target: editor.element });
    read.mock.restore();
    await result;
    assert.equal(editor.getText(), "/");
    assert.equal(editor.getSelectedText(), "/");
    editor.undo();
    assert.equal(editor.getBuffer().getLength(), source.length);
  });

  it("does not publish a long-running selection or edit after cursor/source changes", async (t) => {
    const source = huge("x");
    editor.getBuffer().setTextInRange(editor.getBuffer().getRange(), source);
    const readSelections = t.mock.method(editor, "getSelectedBufferRanges");
    const selecting = main.byChar(editor, editor.getLastCursor(), "[a-z]");
    editor.setCursorBufferPosition([0, 12]);
    assert.equal(await selecting, false);
    assert.equal(editor.getLastSelection().isEmpty(), true);
    assert.ok(readSelections.mock.callCount() <= 1);
    editor.selectAll();
    const activeOperations = require("../../lib/source-operations");
    const slashEdits = activeOperations.slashEdits;
    let visited = 0;
    t.mock.method(activeOperations, "slashEdits", function* (...args) {
      for (const batch of slashEdits(...args)) {
        visited++;
        yield batch;
      }
    });
    const replacing = main.slashWorker(3, { target: editor.element });
    editor.getBuffer().insert([0, 0], "new");
    assert.equal(await replacing, false);
    assert.equal(editor.getBuffer().getLength(), source.length + 3);
    assert.ok(visited < 1000);
  });
});
