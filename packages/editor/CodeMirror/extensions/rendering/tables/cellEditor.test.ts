import * as tableDom from './tableDom';
import { parseTable, serializeTable } from '../../../utils/markdown/tableUtils';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import { getActiveCell } from './activeCellState';
import { toggleBolded } from '../../../editorCommands/markdownCommands';
import { tableAddRow } from '../../../editorCommands/tableCommands';
import { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { showLinkEditorEffect } from '../../../utils/handleLinkEditRequests';
import { EditorKeymap } from '../../../../types';
import { focus } from '@joplin/lib/utils/focusHandler';
import waitFor from '@joplin/lib/testing/waitFor';
import { cellEditor, cellElement, cellTextElement, cleanupEditors, clickElement, createEditor, flush, openCellByClick, pressKey, rootCommand, simpleTable, type } from '../../../testing/tableTestUtils';

describe('cellEditor', () => {
	afterEach(cleanupEditors);

	// The spies below simulate a table that isn't rendered yet, which jsdom can't produce for real.
	test('a delayed table mounts on the next view update', async () => {
		const editor = await createEditor(simpleTable);
		const lookup = jest.spyOn(tableDom, 'findTableContainer').mockReturnValue(null);
		try {
			await openCellByClick(editor, 1, 0);
			expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
			expect(cellEditor(editor)).toBeNull();
		} finally {
			lookup.mockRestore();
		}

		editor.dispatch({ selection: editor.state.selection });
		await flush();
		expect(cellEditor(editor)!.state.doc.toString()).toBe('x');
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('an unavailable table does not trap keyboard navigation', async () => {
		const editor = await createEditor(simpleTable);
		const lookup = jest.spyOn(tableDom, 'findTableContainer').mockReturnValue(null);
		try {
			await openCellByClick(editor, 1, 0);
			const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
			editor.contentDOM.dispatchEvent(event);
			expect(event.defaultPrevented).toBe(false);
			expect(getActiveCell(editor.state)).toBeNull();
		} finally {
			lookup.mockRestore();
		}
	});

	test.each(['Next paragraph', '# Heading | more'])(
		'opening and editing a table preserves the following block "%s"', async following => {
			const table = simpleTable;
			const editor = await createEditor(`Intro\n\n${table}\n${following}`);
			expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
			const nested = await openCellByClick(editor, 1, 0);
			expect(editor.state.doc.toString()).toBe(`Intro\n\n${table}\n${following}`);
			type(nested, 'longer');
			expect(getActiveCell(editor.state)?.tableTo).toBe(editor.state.doc.line(5).to);
			await rootCommand(editor, tableAddRow);
			expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
			type(cellEditor(editor)!, 'z');
			expect(editor.state.doc.line(6).text).toBe('| z       |     |');
			expect(editor.state.doc.sliceString(editor.state.doc.line(6).to)).toBe(`\n\n${following}`);
		},
	);

	test('editing a table with inconsistent outer pipes keeps all rows in the table', async () => {
		const doc = '| A | B |\n|---|---|\nx | y\n| p | q |';
		const editor = await createEditor(doc);
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
		const nested = await openCellByClick(editor, 0, 0);
		type(nested, '1');
		expect(editor.state.doc.toString()).toBe([
			'| A1  | B   |',
			'| --- | --- |',
			'| x   | y   |',
			'| p   | q   |',
		].join('\n'));
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
	});

	test('typing below the table leaves the input and selection outside the widget', async () => {
		const doc = '| a | b |\n|---|---|\n| x | y |\n';
		const editor = await createEditor(doc);
		editor.dispatch({ selection: { anchor: doc.length } });
		editor.dispatch({ ...editor.state.replaceSelection('あ'), userEvent: 'input.type.compose' });
		expect(editor.state.doc.toString()).toBe(`${doc}あ`);
		expect(editor.state.selection.main.head).toBe(doc.length + 1);
		type(editor, ' more');
		expect(editor.state.doc.toString()).toBe(`${doc}あ more`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
		expect(tableAddRow(editor)).toBe(false);
	});

	test('a leading pipe after indentation still extends the table', async () => {
		const doc = '  | a | b |\n|---|---|\n';
		const editor = await createEditor(doc);
		editor.dispatch({ selection: { anchor: doc.length } });
		type(editor, '  | x | y');
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
		expect(cellElement(editor, 1, 1).textContent).toBe('y');
	});

	test('opening a cell shows raw Markdown without changing the table', async () => {
		const source = '| **bold** | b |\n|----------|---|\n| x        | y |';
		const editor = await createEditor(source);
		const nested = await openCellByClick(editor, 0, 0);
		expect(nested.state.doc.toString()).toBe('**bold**');
		expect(cellElement(editor, 0, 0).classList.contains('cm-tw-active')).toBe(true);
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.to);
	});

	const wideRowSource = '| a | b |\n|---|---|\n| x | y | extra |\n| 1 | 2 |';
	test.each([
		{ row: 0, content: '' },
		{ row: 1, content: 'extra' },
		{ row: 2, content: '' },
	])('renders extra columns and normalizes on first edit in row $row', async ({ row, content }) => {
		const editor = await createEditor(wideRowSource);
		expect(editor.state.doc.toString()).toBe(wideRowSource);
		expect(cellTextElement(editor, 1, 2).textContent).toBe('extra');

		const nested = await openCellByClick(editor, row, 2);
		expect(nested.state.doc.toString()).toBe(content);
		expect(editor.state.doc.toString()).toBe(wideRowSource);
		const expected = parseTable(wideRowSource)!;
		[expected.header, ...expected.body][row].cells[2].content += '!';
		type(nested, '!');
		expect(editor.state.doc.toString()).toBe(serializeTable(expected));
		expect(cellEditor(editor)).toBe(nested);
	});

	test('navigating to a missing cell leaves the source intact until composition starts', async () => {
		const source = 'A|B|C\n---|---|---\nx|y';
		const editor = await createEditor(source);
		const previous = await openCellByClick(editor, 1, 1);
		await pressKey(previous, 'Tab');
		const nested = cellEditor(editor)!;
		expect(nested.state.doc.length).toBe(0);
		expect(editor.state.doc.toString()).toBe(source);
		const blur = jest.fn();
		nested.contentDOM.addEventListener('blur', blur);
		nested.dispatch({ ...nested.state.replaceSelection('1'), userEvent: 'input.type.compose' });
		await flush();
		expect(editor.state.doc.line(3).text).toBe('| x   | y   | 1   |');
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.hasFocus).toBe(true);
		expect(blur).not.toHaveBeenCalled();
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(source);
		expect(nested.state.doc.length).toBe(0);
		type(nested, '2');
		expect(editor.state.doc.line(3).text).toBe('| x   | y   | 2   |');
	});

	test('editing another column recalculates padding left by typed spaces in the previous cell', async () => {
		const editor = await createEditor(simpleTable);
		const first = await openCellByClick(editor, 1, 0);
		type(first, '    ');
		const padded = editor.state.doc.toString();
		expect(editor.state.doc.line(3).text).toBe('| x     | y   |');

		await pressKey(first, 'Tab');
		const second = cellEditor(editor)!;
		expect(editor.state.doc.toString()).toBe(padded);
		type(second, '!');
		expect(editor.state.doc.toString()).toBe('| a   | b   |\n| --- | --- |\n| x   | y!  |');
		expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf('!') + 1);
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(padded);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
	});

	test('the next edit restores padding removed outside the active cell', async () => {
		const editor = await createEditor(simpleTable);
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, 'yz');
		const { to } = getActiveCell(editor.state)!;
		editor.dispatch({ changes: { from: to, to: to + 1 } });
		await flush();
		expect(editor.state.doc.line(3).text).toBe('| xyz| y   |');
		type(cellEditor(editor)!, '!');
		expect(editor.state.doc.line(3).text).toBe('| xyz! | y   |');
	});

	test('adding a row before opening a cell preserves extra columns', async () => {
		const editor = await createEditor(wideRowSource);
		await clickElement(cellElement(editor, 1, 0).querySelector('.cm-tw-ar')!);
		expect(editor.state.doc.line(3).text).toBe('| x   | y   | extra |');
		expect(editor.state.doc.line(4).text).toBe('|     |     |       |');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
	});

	test.each(['---', ':--', '--:', ':-:'])('maintains %s alignment through growth, shrinkage and deletion', async marker => {
		const editor = await createEditor(`| width | b |\n| ${marker} | --- |\n| x | y |\n| abc | z |`);
		const nested = await openCellByClick(editor, 1, 0);
		for (const text of ['xy', 'longer than width', 'abcde', '', '123']) {
			nested.dispatch({ selection: EditorSelection.range(0, nested.state.doc.length) });
			type(nested, text);
			const table = parseTable(`| width | b |\n| ${marker} | --- |\n| ${text} | y |\n| abc | z |`)!;
			expect(editor.state.doc.toString()).toBe(serializeTable(table));
			expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + text.length);
			expect(cellEditor(editor)).toBe(nested);
		}
	});

	test.each(['---', '--:', ':-:'])('preserves typed edge spaces and grouped history with %s alignment', async marker => {
		const editor = await createEditor(`| wide header | b |\n| ${marker} | --- |\n| x | y |`);
		const nested = await openCellByClick(editor, 1, 0);
		const initial = editor.state.doc.toString();
		type(nested, ' ');
		type(nested, ' ');
		const edited = editor.state.doc.toString();
		if (marker === '---') expect(edited).toBe(serializeTable(parseTable(initial)!));
		expect(nested.state.doc.toString()).toBe('x  ');
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(initial);
		expect(nested.state.doc.toString()).toBe('x');
		await rootCommand(editor, redo);
		expect(editor.state.doc.toString()).toBe(edited);
		expect(nested.state.doc.toString()).toBe('x  ');
		expect(nested.state.selection.main.head).toBe(3);
		nested.dispatch({ selection: EditorSelection.cursor(0) });
		type(nested, '  ');
		expect(nested.state.doc.toString()).toBe('  x  ');
		const session = getActiveCell(editor.state)!;
		expect(editor.state.doc.sliceString(session.from, session.to)).toBe('  x  ');
		expect(editor.state.selection.main.head).toBe(session.from + 2);
		expect(cellEditor(editor)).toBe(nested);
	});

	test('typing a pipe should escape it and keep the caret after the escape in both editors', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n|   | y |');
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, 'a|b');
		const session = getActiveCell(editor.state)!;
		expect(editor.state.doc.sliceString(session.from, session.to)).toBe('a\\|b');
		expect(nested.state.doc.toString()).toBe('a\\|b');
		expect(nested.state.selection.main.head).toBe(4);
		expect(editor.state.selection.main.head).toBe(session.from + 4);
	});

	test('pressing Shift+Enter splits the last cell without adding a row, and Backspace rejoins it', async () => {
		const editor = await createEditor('| a | b |\n|---|---:|\n| x | ab |');
		const nested = await openCellByClick(editor, 1, 1);
		const initial = editor.state.doc.toString();
		nested.dispatch({ selection: EditorSelection.cursor(1) });
		await pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.toString()).toBe('a\nb');
		expect(editor.state.doc.toString()).toBe('| a   |      b |\n| --- | -----: |\n| x   | a<br>b |');
		expect(nested.state.selection.main.head).toBe(2);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + 5);
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(initial);
		expect(nested.state.doc.toString()).toBe('ab');
		await rootCommand(editor, redo);
		expect(nested.state.doc.toString()).toBe('a\nb');
		await pressKey(nested, 'Backspace');
		expect(nested.state.doc.toString()).toBe('ab');
		expect(editor.state.doc.toString()).toBe(serializeTable(parseTable(initial)!));
		expect(cellEditor(editor)).toBe(nested);
		await pressKey(nested, 'Enter');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
	});

	test('preserves empty lines at the end of a cell through navigation', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n|  | y |');
		const nested = await openCellByClick(editor, 1, 0);
		await pressKey(nested, 'Enter', { shiftKey: true });
		await pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.lines).toBe(3);
		expect(editor.state.doc.line(3).text).toBe('| <br><br> | y   |');
		await pressKey(nested, 'Tab');
		await pressKey(cellEditor(editor)!, 'Tab', { shiftKey: true });
		const reopened = cellEditor(editor)!;
		expect(reopened.state.selection.main.head).toBe(2);
		type(reopened, 'end');
		expect(editor.state.doc.line(3).text).toBe('| <br><br>end | y   |');
	});

	test('maps existing break variants and backward selections through formatting', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| x<BR/>y<br />z | b |');
		const nested = await openCellByClick(editor, 1, 0);
		expect(nested.state.doc.toString()).toBe('x\ny\nz');
		expect(nested.state.selection.main.head).toBe(5);
		nested.dispatch({ selection: EditorSelection.range(5, 2) });
		const from = getActiveCell(editor.state)!.from;
		expect(editor.state.selection.main).toMatchObject({ anchor: from + 14, head: from + 6 });
		await rootCommand(editor, toggleBolded);
		expect(nested.state.doc.toString()).toBe('x\n**y\nz**');
		expect(editor.state.doc.line(3).text).toContain('x<BR/>**y<br />z**');
		await rootCommand(editor, undo);
		nested.dispatch({ selection: EditorSelection.cursor(2) });
		type(nested, '!');
		expect(editor.state.doc.line(3).text).toContain('x<BR/>!y<br />z');
		await pressKey(nested, 'Escape');
		expect(cellElement(editor, 1, 0).querySelectorAll('br')).toHaveLength(2);
		expect((await openCellByClick(editor, 1, 0)).state.doc.toString()).toBe('x\n!y\nz');
	});

	test('root insertText encodes multiline Markdown in the active cell as one undoable edit', async () => {
		const editor = await createEditor(simpleTable);
		const nested = await openCellByClick(editor, 1, 0);
		const before = editor.state.doc.toString();
		editor.dispatch(editor.state.replaceSelection('\n\na|b\\|c\n'));
		await flush();

		const after = editor.state.doc.toString();
		expect(editor.state.doc.lines).toBe(3);
		expect(editor.state.doc.line(3).text).toBe('| x<br><br>a\\|b\\|c<br> | y   |');
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.to);
		expect(nested.state.doc.toString()).toBe('x\n\na\\|b\\|c\n');
		expect(nested.state.selection.main.head).toBe(nested.state.doc.length);

		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(before);
		await rootCommand(editor, redo);
		expect(editor.state.doc.toString()).toBe(after);
	});

	test('root replacement respects escapes at selection boundaries and preserves existing breaks', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| x\\abc<BR/>z | y |');
		const nested = await openCellByClick(editor, 1, 0);
		nested.dispatch({ selection: EditorSelection.range(2, 5) });
		editor.dispatch(editor.state.replaceSelection('|\nmore'));
		await flush();
		expect(editor.state.doc.line(3).text).toContain('x\\|<br>more<BR/>z');
		expect(nested.state.doc.toString()).toBe('x\\|\nmore\nz');
		expect(nested.state.selection.main.head).toBe(8);
	});

	test('root edits outside the active cell keep literal newlines and pipes', async () => {
		const editor = await createEditor(`before\n\n${simpleTable}`);
		await openCellByClick(editor, 1, 0);
		const original = editor.state.doc.toString();

		editor.dispatch({ changes: { from: 0, insert: 'a|b\n' } });
		expect(editor.state.doc.toString()).toBe(`a|b\n${original}`);
	});

	test('paste preserves consecutive breaks and escapes pipes', async () => {
		const editor = await createEditor(simpleTable);
		const nested = await openCellByClick(editor, 1, 0);
		nested.dispatch({ ...nested.state.replaceSelection('\n\na|b<br>c'), userEvent: 'input.paste' });
		expect(nested.state.doc.toString()).toBe('x\n\na\\|b\nc');
		expect(editor.state.doc.line(3).text).toContain('x<br><br>a\\|b<br>c');
		nested.dispatch({ selection: EditorSelection.range(3, 1) });
		await pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.toString()).toBe('x\na\\|b\nc');
		expect(editor.state.doc.line(3).text).toContain('x<br>a\\|b<br>c');
	});

	test('a root insert at a cell endpoint of an unpadded table is not treated as cell content', async () => {
		const source = 'A|B\n---|---\nx|y';
		const editor = await createEditor(source);
		await openCellByClick(editor, 1, 0);
		const { tableFrom, from, to } = getActiveCell(editor.state)!;
		editor.dispatch({ selection: EditorSelection.cursor(tableFrom) });
		editor.dispatch({ changes: { from: to, insert: 'Z' }, selection: EditorSelection.cursor(from) });
		expect(editor.state.doc.toString()).toBe('A|B\n---|---\nxZ|y');
	});

	test('deleting the first header through a root command preserves every body row', async () => {
		const source = 'A|B\n---|---\nx|y';
		const editor = await createEditor(source);
		const nested = await openCellByClick(editor, 0, 0);
		nested.dispatch({ selection: EditorSelection.range(0, 1) });
		editor.dispatch(editor.state.replaceSelection(''));
		await flush();
		expect(editor.state.doc.toString()).toBe('|     | B   |\n| --- | --- |\n| x   | y   |');
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.state.doc.length).toBe(0);
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(source);
		expect(nested.state.doc.toString()).toBe('A');
	});

	test('closing a cell should not write to the document and should render the current source', async () => {
		const editor = await createEditor(simpleTable);
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, ' **z** ');
		const afterTyping = editor.state.doc.toString();

		await pressKey(nested, 'Escape');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(false);
		expect(editor.dom.contains(document.activeElement)).toBe(false);
		expect(editor.state.doc.toString()).toBe(afterTyping);
		expect(editor.dom.querySelector('.cm-tw-editor')).toBeNull();
		expect(cellElement(editor, 1, 0).querySelector('strong')?.textContent).toBe('z');

		// Edge spaces are layout again on re-entry. Internal spaces persist.
		const reopened = await openCellByClick(editor, 1, 0);
		expect(reopened.state.doc.toString()).toBe('x **z**');
	});

	test('switching cells preserves horizontal scroll and refreshes the departing cell', async () => {
		const editor = await createEditor(simpleTable);
		const nested = await openCellByClick(editor, 1, 0);
		editor.dom.querySelector<HTMLElement>('.cm-tw')!.scrollLeft = 40;
		type(nested, ' *q*');
		await pressKey(nested, 'Tab');

		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
		expect(editor.dom.querySelector<HTMLElement>('.cm-tw')!.scrollLeft).toBe(40);
		expect(cellElement(editor, 1, 0).querySelector('em')?.textContent).toBe('q');

		await pressKey(cellEditor(editor)!, 'Tab', { shiftKey: true });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
	});

	test('left and right arrow keys switch cells at boundaries and exit at table edges', async () => {
		const editor = await createEditor('before\n\n| a | b |\n|---|---|\n| xy | z |\n\nafter');
		const first = await openCellByClick(editor, 0, 0);
		await pressKey(first, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		await pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		await pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		await pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		cellEditor(editor)!.dispatch({ selection: EditorSelection.range(1, 0) });
		await pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });

		const topLeft = await openCellByClick(editor, 0, 0);
		topLeft.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(topLeft, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);

		const bottomRight = await openCellByClick(editor, 1, 1);
		await pressKey(bottomRight, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).text).toBe('');
		expect(editor.state.doc.lines).toBe(7);
	});

	test('up and down arrow keys move vertically between rows and respect multiline cells', async () => {
		const editor = await createEditor('before\n\n| a | b |\n|---|---|\n| x<br>y | z |\n\nafter');
		const multi = await openCellByClick(editor, 1, 0);
		await pressKey(multi, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(multi.state.doc.lineAt(multi.state.selection.main.head).number).toBe(1);

		await pressKey(multi, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });

		await pressKey(cellEditor(editor)!, 'ArrowUp');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);

		const topRight = await openCellByClick(editor, 0, 1);
		const scrollIntoView = jest.fn();
		cellElement(editor, 1, 1).scrollIntoView = scrollIntoView;
		await pressKey(topRight, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(scrollIntoView).toHaveBeenCalled();

		await pressKey(cellEditor(editor)!, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.selection.main.head).toBeGreaterThan(editor.state.doc.line(5).to);
	});

	test('arrow keys insert a blank line when exiting a table at the start or end of the document', async () => {
		const editor = await createEditor(simpleTable);
		const topLeft = await openCellByClick(editor, 0, 0);
		topLeft.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(topLeft, 'ArrowUp');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(`\n${simpleTable}`);
		expect(editor.state.selection.main.head).toBe(0);

		const bottomRight = await openCellByClick(editor, 1, 1);
		await pressKey(bottomRight, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(`\n${simpleTable}\n`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
	});

	test('exiting an unpadded edge table inserts a newline without encoding it as cell content', async () => {
		const source = 'A|B\n---|---\nx|y';
		const editor = await createEditor(source);
		const topLeft = await openCellByClick(editor, 0, 0);
		topLeft.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(topLeft, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(`\n${source}`);
		expect(editor.state.selection.main.head).toBe(0);

		const bottomRight = await openCellByClick(editor, 1, 1);
		await pressKey(bottomRight, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(`\n${source}\n`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
	});

	const pressTablePadding = async (editor: EditorView, clientY: number) => {
		const container = editor.dom.querySelector<HTMLElement>('.cm-tw')!;
		container.getBoundingClientRect = () => ({ top: 10, bottom: 120 }) as DOMRect;
		Object.defineProperty(container, 'clientHeight', { value: 100, configurable: true });
		container.querySelector('table')!.getBoundingClientRect = () => ({ top: 28, bottom: 92 }) as DOMRect;
		await clickElement(container, { clientY });
	};

	test.each([false, true])('pressing the top and bottom padding exits an edge table (cell open: %s)', async cellOpen => {
		const source = 'A|B\n---|---\nx|y';
		const editor = await createEditor(source);
		if (cellOpen) await openCellByClick(editor, 0, 0);
		await pressTablePadding(editor, 20);
		expect(editor.state.doc.toString()).toBe(`\n${source}`);
		expect(editor.state.selection.main.head).toBe(0);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);

		if (cellOpen) await openCellByClick(editor, 1, 1);
		await pressTablePadding(editor, 100);
		expect(editor.state.doc.toString()).toBe(`\n${source}\n`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
	});

	test.each([
		['side padding', simpleTable, 50],
		['horizontal scrollbar', simpleTable, 115],
		['top padding after a line', `\n${simpleTable}`, 20],
		['bottom padding before a line', `${simpleTable}\n`, 100],
	])('pressing the %s leaves the active cell alone', async (_label, source, clientY) => {
		const editor = await createEditor(source);
		const nested = await openCellByClick(editor, 0, 0);
		await pressTablePadding(editor, clientY);
		expect(editor.state.doc.toString()).toBe(source);
		expect(nested.hasFocus).toBe(true);
	});

	test('pressing the padding of a read-only table leaves the document unchanged', async () => {
		const editor = await createEditor(simpleTable, { readOnly: true });
		await pressTablePadding(editor, 20);
		await pressTablePadding(editor, 100);
		expect(editor.state.doc.toString()).toBe(simpleTable);
	});

	const pressBelowTable = async (editor: EditorView, tableBottom: number, clientY: number) => {
		editor.dom.querySelector<HTMLElement>('.cm-tw')!.getBoundingClientRect = () => ({ bottom: tableBottom }) as DOMRect;
		await clickElement(editor.contentDOM, { clientY });
	};

	test.each([false, true])('pressing below a table that ends the note adds a line below it (cell open: %s)', async cellOpen => {
		const source = 'A|B\n---|---\nx|y';
		const editor = await createEditor(source);
		if (cellOpen) await openCellByClick(editor, 1, 1);
		await pressBelowTable(editor, 100, 150);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(`${source}\n`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
	});

	test.each([
		['on the table', simpleTable, 50],
		['below a table followed by a line', `${simpleTable}\n`, 150],
	])('pressing %s does not add a line', async (_label, source, clientY) => {
		const editor = await createEditor(source);
		await pressBelowTable(editor, 100, clientY);
		expect(editor.state.doc.toString()).toBe(source);
	});

	test('arrow keys from the root editor enter an adjacent table', async () => {
		const editor = await createEditor('before\n| a   | b   |\n| --- | --- |\n| x   | y   |\nafter');
		focus('cellEditor.test', editor);

		editor.dispatch({ selection: EditorSelection.cursor(2) });
		await pressKey(editor, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();

		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);
		expect(cellEditor(editor)!.hasFocus).toBe(true);

		await pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.selection.main.head).toBe(editor.state.doc.line(1).to);
		await pressKey(editor, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		const lastLine = editor.state.doc.line(editor.state.doc.lines);
		await pressKey(cellEditor(editor)!, 'Escape');
		focus('cellEditor.test', editor);

		editor.dispatch({ selection: EditorSelection.cursor(lastLine.from + 2) });
		await pressKey(editor, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();

		await pressKey(editor, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		await pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();
		await pressKey(editor, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);
	});

	test('moving the selection to a table at the start or end of the document activates the edge cell', async () => {
		const editor = await createEditor(simpleTable);
		focus('cellEditor.test', editor);

		editor.dispatch({ selection: EditorSelection.cursor(0) });
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		await pressKey(cellEditor(editor)!, 'Escape');
		focus('cellEditor.test', editor);
		editor.dispatch({ selection: EditorSelection.cursor(editor.state.doc.length) });
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);
	});

	const surrounded = `before\n${simpleTable}\nafter`;
	test.each([
		{ label: 'a table with a selection', doc: surrounded, selection: (lineEnd: number) => EditorSelection.range(0, lineEnd) },
		{ label: 'a table with Shift+Arrow', doc: surrounded, shiftKey: true },
		// On a wrapped line, moveToLineBoundary stops before line.to.
		{ label: 'a table from a wrapped line', doc: surrounded, selection: () => EditorSelection.cursor(0), wrapped: true },
		{ label: 'pipe text inside a fenced code block', doc: `\`\`\`\n${simpleTable}\n\`\`\``, expectedTags: ['FencedCode'] },
		{ label: 'a table when read-only', doc: surrounded, readOnly: true },
	])('arrow keys do not enter $label', async ({ doc, selection, shiftKey, wrapped, expectedTags, readOnly }) => {
		const editor = await createEditor(doc, { expectedTags, readOnly });
		focus('cellEditor.test', editor);
		const lineEnd = editor.state.doc.line(1).to;
		editor.dispatch({ selection: selection ? selection(lineEnd) : EditorSelection.cursor(lineEnd) });
		const spy = wrapped ? jest.spyOn(editor, 'moveToLineBoundary').mockReturnValue(EditorSelection.cursor(2)) : null;
		try {
			await pressKey(editor, 'ArrowDown', { shiftKey });
			expect(getActiveCell(editor.state)).toBeNull();
		} finally {
			spy?.mockRestore();
		}
	});

	test.each([
		{ label: 'the note changes', act: (e: EditorView) => e.dispatch({ effects: setNoteIdEffect.of('other') }) },
		{ label: 'the table is deleted', act: (e: EditorView) => e.dispatch({ changes: { from: 0, to: e.state.doc.length, insert: 'gone' } }) },
	])('the cell editor should unmount without writing when $label', async ({ act }) => {
		const editor = await createEditor(simpleTable);
		await openCellByClick(editor, 1, 0);
		act(editor);
		const after = editor.state.doc.toString();
		await flush();
		expect(cellEditor(editor)).toBeNull();
		expect(editor.state.doc.toString()).toBe(after);
	});

	test.each([
		// Enter starts in the header to cover moving into the body without adding a row.
		{ key: 'Enter', start: 0, row: 6, column: 1, line: '|     | new |' },
		{ key: 'Tab', start: 1, row: 4, column: 1, line: '|     | new |' },
	])('repeated $key moves through and appends rows, keeping focus for immediate typing', async ({ key, start, row, column, line }) => {
		const editor = await createEditor(simpleTable);
		await openCellByClick(editor, start, 1);
		for (let i = 0; i < 6; i++) {
			expect(cellEditor(editor)!.hasFocus).toBe(true);
			await pressKey(cellEditor(editor)!, key, { repeat: i > 0 });
		}
		expect(getActiveCell(editor.state)).toMatchObject({ row, column });
		const nested = cellEditor(editor)!;
		expect(nested.hasFocus).toBe(true);
		type(nested, 'new');
		expect(editor.state.doc.line(row + 2).text).toBe(line);
	});

	test('a pending open should be cancelled when focus moves elsewhere first', async () => {
		const editor = await createEditor(simpleTable);
		const input = document.createElement('input');
		document.body.appendChild(input);
		cellElement(editor, 1, 0).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
		focus('cellEditor.test', input);
		await flush();
		expect(getActiveCell(editor.state)).toBeNull();
		expect(document.activeElement).toBe(input);
	});

	test('a pending open should take focus from a field that was focused before the click', async () => {
		const editor = await createEditor(simpleTable);
		const input = document.createElement('input');
		document.body.appendChild(input);
		focus('cellEditor.test', input);
		cellElement(editor, 1, 0).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
		await flush();
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('a tap after the table should close the cell and move the cursor there', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| x | y |\n\nafter');
		await openCellByClick(editor, 1, 0);
		// A tap focuses the root from a mousedown that CodeMirror ignores, then the browser places the selection.
		const line = editor.domAtPos(editor.state.doc.length).node;
		(line.nodeType === Node.TEXT_NODE ? line.parentElement! : line).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
		focus('cellEditor.test', editor.contentDOM);
		document.getSelection()!.collapse(line, 0);
		document.dispatchEvent(new Event('selectionchange'));
		await waitFor(() => {
			expect(getActiveCell(editor.state)).toBeNull();
			expect(cellEditor(editor)).toBeNull();
			expect(editor.state.selection.main.head).toBe(editor.state.doc.line(5).from);
		});
	});

	test('a refocus inside the table should return focus to the cell', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| x | y |\n\nafter');
		await openCellByClick(editor, 1, 0);
		focus('cellEditor.test', editor);
		await waitFor(() => {
			expect(cellEditor(editor)!.hasFocus).toBe(true);
		});
	});

	test('a command that focuses the root and then edits it should leave the cursor where the command put it', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| xy | y |');
		const nested = await openCellByClick(editor, 1, 0);
		// Like the desktop link command: a prompt takes focus, then the root is focused and edited at once.
		const input = document.createElement('input');
		document.body.appendChild(input);
		focus('cellEditor.test', input);
		focus('cellEditor.test', editor);
		const head = editor.state.selection.main.head;
		editor.dispatch({ changes: { from: head, insert: '[](https://x)' }, selection: EditorSelection.cursor(head + 1) });
		await flush();
		expect(nested.hasFocus).toBe(true);
		expect(nested.state.doc.toString()).toBe('xy[](https://x)');
		expect(nested.state.selection.main.head).toBe(3);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + 3);
	});

	test('should trigger the root link editor on Mod-k when modifiers are handled by CodeMirror', async () => {
		let linkRequested = false;
		const trackLink = EditorView.updateListener.of(update => {
			if (update.transactions.some(tr => tr.effects.some(e => e.is(showLinkEditorEffect)))) {
				linkRequested = true;
			}
		});
		const editor = await createEditor(simpleTable, {
			settings: { ignoreModifiers: false },
			extensions: [trackLink],
		});
		const nested = await openCellByClick(editor, 1, 0);
		await pressKey(nested, 'k', { ctrlKey: true });
		expect(linkRequested).toBe(true);
	});

	test('cell editor should respect automatchBraces and Emacs keymap settings', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| xy | z |', {
			settings: {
				automatchBraces: true,
				keymap: EditorKeymap.Emacs,
			},
		});
		const nested = await openCellByClick(editor, 1, 0);
		nested.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(nested, 'e', { ctrlKey: true });
		expect(nested.state.selection.main.head).toBe(2);

		// JSDOM does not route synthetic text input through CM6's DOMObserver, so invoke closeBrackets' inputHandler directly.
		type(nested, ' ');
		const inputHandlers = nested.state.facet(EditorView.inputHandler);
		const handled = inputHandlers.some(handler => handler(nested, 3, 3, '`', () => nested.state.update({ changes: { from: 3, insert: '`' } })));
		expect(handled).toBe(true);
		expect(nested.state.doc.toString()).toBe('xy ``');
		expect(editor.state.doc.line(3).text).toBe('| xy `` | z   |');

		await pressKey(nested, 'Backspace');
		expect(nested.state.doc.toString()).toBe('xy ');
		expect(editor.state.doc.line(3).text).toBe('| xy  | z   |');
	});

	test('should apply tabMovesFocus changes while a cell is mounted', async () => {
		const editor = await createEditor(simpleTable, {
			settings: { tabMovesFocus: true },
		});
		const nested = await openCellByClick(editor, 1, 0);
		const settings = editor.state.facet(editorSettingsFacet)!;

		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, tabMovesFocus: false }) });
		await pressKey(nested, 'Tab');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });

		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, tabMovesFocus: true }) });
		const event = await pressKey(cellEditor(editor)!, 'Tab', { shiftKey: true });
		expect(event.defaultPrevented).toBe(false);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
	});

	test('should remove root contentDOM from tab order while a cell is active and restore its tabindex', async () => {
		const editor = await createEditor(simpleTable);
		expect(editor.contentDOM.getAttribute('tabindex')).toBeNull();

		const first = await openCellByClick(editor, 1, 0);
		expect(editor.contentDOM.getAttribute('tabindex')).toBe('-1');

		await pressKey(first, 'Tab');
		expect(editor.contentDOM.getAttribute('tabindex')).toBe('-1');

		await pressKey(cellEditor(editor)!, 'Escape');
		expect(editor.contentDOM.getAttribute('tabindex')).toBeNull();

		// A tabindex from another contentAttributes source is restored on close.
		const withTabIndex = await createEditor(simpleTable, {
			extensions: [EditorView.contentAttributes.of({ tabindex: '0' })],
		});
		expect(withTabIndex.contentDOM.getAttribute('tabindex')).toBe('0');
		const reopened = await openCellByClick(withTabIndex, 1, 0);
		expect(withTabIndex.contentDOM.getAttribute('tabindex')).toBe('-1');
		await pressKey(reopened, 'Tab');
		expect(withTabIndex.contentDOM.getAttribute('tabindex')).toBe('-1');

		await pressKey(cellEditor(withTabIndex)!, 'Escape');
		expect(withTabIndex.contentDOM.getAttribute('tabindex')).toBe('0');
	});

	test('moving the root selection inside a rendered table activates the matching cell', async () => {
		const source = 'before\n\n| A | B |\n|---|---|\n| apple | pear |\n\nafter';
		const editor = await createEditor(source);

		// Programmatic selection into a cell opens that cell with the selection preserved.
		const appleFrom = source.indexOf('apple');
		editor.dispatch({ selection: EditorSelection.range(appleFrom, appleFrom + 5) });
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		const nestedState = cellEditor(editor)!.state;
		expect(nestedState.sliceDoc(nestedState.selection.main.from, nestedState.selection.main.to)).toBe('apple');

		// Moving selection to another cell in the same table switches the active cell.
		editor.dispatch({ selection: EditorSelection.cursor(source.indexOf('pear') + 2) });
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)?.state.selection.main.head).toBe(2);

		// A collapsed caret on the delimiter row maps to the corresponding header cell.
		editor.dispatch({ selection: EditorSelection.cursor(source.indexOf('---|---') + 5) });
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });

		// Pressing Escape closes the cell, and an unrelated effect does not reopen it.
		await pressKey(cellEditor(editor)!, 'Escape');
		expect(getActiveCell(editor.state)).toBeNull();
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings }) });
		await flush();
		expect(getActiveCell(editor.state)).toBeNull();

		// Boundary carets activate the edge cell; whole-table selections do not open a cell.
		const tableFrom = source.indexOf('| A');
		editor.dispatch({ selection: EditorSelection.cursor(tableFrom) });
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		editor.dispatch({ selection: EditorSelection.range(0, source.length) });
		await flush();
		expect(getActiveCell(editor.state)).toBeNull();

		// Implicit activation does not steal focus from an external input.
		const input = document.body.appendChild(document.createElement('input'));
		focus('cellEditor.test', input);
		editor.dispatch({ selection: EditorSelection.cursor(appleFrom + 1) });
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(document.activeElement).toBe(input);
		input.remove();
	});
});
