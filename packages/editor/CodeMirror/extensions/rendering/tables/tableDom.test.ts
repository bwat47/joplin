import { redo, undo } from '@codemirror/commands';
import { createEditor, nextFrame, openCellByClick, simpleTable, type } from '../../../testing/tableTestUtils';
import { cleanupEditors } from '../../../testing/createTestEditor';

describe('tableDom', () => {
	afterEach(cleanupEditors);

	test('identical tables have distinct widgets so CodeMirror does not recycle their DOM', async () => {
		const editor = await createEditor(`${simpleTable}\n\n${simpleTable}`);
		const first = editor.lineBlockAt(0).widget!;
		const second = editor.lineBlockAt(editor.state.doc.length).widget!;
		// CodeMirror can recycle an equal widget's DOM when scrolling between tables.
		expect(first.eq(second)).toBe(false);
	});

	test('direct edits, undo and redo use the latest mounted height before resize callbacks', async () => {
		const editor = await createEditor(simpleTable);
		const edit = () => editor.dispatch({ changes: { from: simpleTable.indexOf('x'), insert: 'more' }, userEvent: 'input.type' });
		let height = 9000;
		for (const command of [edit, undo, redo]) {
			height += 100;
			Object.defineProperty(editor.dom.querySelector('.cm-tw'), 'offsetHeight', { value: height, configurable: true });
			const before = editor.state.doc;
			command(editor);
			expect(editor.state.doc).not.toBe(before);
			expect(editor.contentHeight).toBeGreaterThanOrEqual(height);
		}
	});

	test.each(['before', 'after'])('keeps the table height through normalization and consecutive edits when clicked %s the first measurement', async timing => {
		const editor = await createEditor(simpleTable);
		// JSDOM has no layout. Simulate a tall table before opening the cell.
		const table = editor.dom.querySelector('.cm-tw');
		Object.defineProperty(table, 'offsetHeight', { value: 9000, configurable: true });
		if (timing === 'after') {
			await nextFrame();
			// A lazy read of estimatedHeight must not mask a missing asynchronous measurement.
			Object.defineProperty(table, 'offsetHeight', { value: 0, configurable: true });
			expect(editor.lineBlockAt(0).widget!.estimatedHeight).toBe(9000);
		}

		const nested = await openCellByClick(editor, 1, 0);
		expect(editor.state.doc.toString()).not.toBe(simpleTable);
		expect(editor.contentHeight).toBeGreaterThanOrEqual(9000);
		for (const text of ['a', 'longer']) {
			type(nested, text);
			expect(editor.contentHeight).toBeGreaterThanOrEqual(9000);
		}
	});
});
