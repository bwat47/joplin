import { redo, undo } from '@codemirror/commands';
import { getActiveCell } from './activeCellState';
import { cellElement, cleanupEditors, createEditor, nextFrame, openCellByClick, pressKey, simpleTable, type } from '../../../testing/tableTestUtils';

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

	test('navigating to a cell scrolls it into view', async () => {
		const editor = await createEditor(simpleTable);
		const first = await openCellByClick(editor, 0, 0);
		const targetCell = cellElement(editor, 1, 0);
		const scrollIntoView = jest.fn();
		targetCell.scrollIntoView = scrollIntoView;

		await pressKey(first, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
	});

	test('rendered cell coordinates should respect escaped pipes, padding and the delimiter row', async () => {
		const source = '| a | b |\n| --- | --- |\n| x\\|y |   |';
		const editor = await createEditor(source);
		const header = new DOMRect(100, 20, 80, 30);
		const first = new DOMRect(20, 50, 80, 30);
		const second = new DOMRect(100, 50, 80, 30);
		jest.spyOn(cellElement(editor, 0, 1), 'getBoundingClientRect').mockReturnValue(header);
		jest.spyOn(cellElement(editor, 1, 0), 'getBoundingClientRect').mockReturnValue(first);
		jest.spyOn(cellElement(editor, 1, 1), 'getBoundingClientRect').mockReturnValue(second);
		expect(editor.coordsAtPos(source.indexOf('b'))).toBe(header);
		expect(editor.coordsAtPos(source.lastIndexOf('---'))).toBe(header);
		expect(editor.coordsAtPos(source.indexOf('y'))).toBe(first);
		expect(editor.coordsAtPos(source.lastIndexOf('   '))).toBe(second);
	});

	test('root coordinates inside the open cell should come from the cell editor', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| xyz | y |');
		const nested = await openCellByClick(editor, 1, 0);
		const caret = { left: 10, right: 10, top: 200, bottom: 220 };
		const coordsAtPos = jest.spyOn(nested, 'coordsAtPos').mockReturnValue(caret);
		expect(editor.coordsAtPos(editor.state.selection.main.head)).toEqual(caret);
		expect(coordsAtPos).toHaveBeenCalledWith(3, expect.anything());
	});
});
