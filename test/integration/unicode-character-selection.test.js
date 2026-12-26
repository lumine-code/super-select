const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Unicode character selection", () => {
  let editor, editorElement;

  beforeEach(async (t) => {
    for (const name of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(lumine.shell, name, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("super-select");
    editor = await lumine.workspace.open();
    editorElement = lumine.views.getView(editor);
    editorElement.focus();
  });

  afterEach(async () => {
    editor?.destroy();
    if (lumine.packages.isPackageActive("super-select"))
      await lumine.packages.deactivatePackage("super-select");
  });

  it("selects astral letters on both sides of an ASCII word", async () => {
    editor.setText("𐐀alpha𐐁 beta");
    editor.setCursorBufferPosition([0, 4]);
    await lumine.commands.dispatch(editorElement, "super-select:chars-1");
    assert.equal(editor.getSelectedText(), "𐐀alpha𐐁");
    assert.deepEqual(editor.getSelectedBufferRange().serialize(), [
      [0, 0],
      [0, 9],
    ]);
  });

  it("selects astral letters and the wider command's allowed punctuation", async () => {
    editor.setText("𐐀𐐁.alpha-2 outside");
    editor.setCursorBufferPosition([0, 7]);
    await lumine.commands.dispatch(editorElement, "super-select:chars-2");
    assert.equal(editor.getSelectedText(), "𐐀𐐁.alpha-2");
    assert.deepEqual(editor.getSelectedBufferRange().serialize(), [
      [0, 0],
      [0, 12],
    ]);
  });

  it("preserves ASCII and BMP letter selection at the start of a line", async () => {
    for (const [text, command, expected] of [
      ["bar.baz outside", "super-select:chars-1", "bar.baz"],
      ["Żółć outside", "super-select:chars-1", "Żółć"],
      ["[Żółć]-2 outside", "super-select:chars-2", "[Żółć]-2"],
    ]) {
      editor.setText(text);
      editor.setCursorBufferPosition([0, 0]);
      await lumine.commands.dispatch(editorElement, command);
      assert.equal(editor.getSelectedText(), expected);
    }
  });
});
