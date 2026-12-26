const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Super Select custom range tracking", () => {
  let main, editor;
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("super-select")).mainModule;
    editor = await lumine.workspace.open();
  });
  afterEach(() => editor.destroy());

  it("normalizes a large source selection with live trackers and exact undo", async (t) => {
    const prefix = "x".repeat(65537);
    const original = prefix + "\\a\\b";
    editor.setText(original);
    editor.selectAll();
    const buffer = editor.getBuffer();
    let calls = 0;
    const layer = buffer.addMarkerLayer({
      trackRanges(entries) {
        calls++;
        return entries.map(({ id }) => ({ id, range: buffer.getRange() }));
      },
    });
    layer.markRange(buffer.getRange(), { invalidate: "never" });
    const errors = t.mock.method(lumine.notifications, "addError", () => {});
    buffer.clearUndoStack();
    await main.slashWorker(3, { target: editor.getElement() });
    assert.equal(editor.getText(), prefix + "/a/b");
    assert.equal(editor.getSelectedText(), prefix + "/a/b");
    assert.equal(calls, 2);
    assert.equal(errors.mock.callCount(), 0);
    editor.undo();
    assert.equal(editor.getText(), original);
    assert.equal(buffer.undo(), false);
  });
});
