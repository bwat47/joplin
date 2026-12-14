import createEditorSettings from '../../../../testing/createEditorSettings';
import editorSettingsExtension, { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { parseTable, serializeTable } from '../../../utils/markdown/tableUtils';
import { EditorSelection, EditorState, Extension } from '@codemirror/state';
import { Command, EditorView, keymap } from '@codemirror/view';
import { syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import { history, historyKeymap, redo, undo } from '@codemirror/commands';
import visibleEditorText from '../../../testing/visibleEditorText';
import createTestEditor from '../../../testing/createTestEditor';
import renderTables from '../renderTables';
import { getActiveCell } from './activeCellState';
import { toggleBolded } from '../../../editorCommands/markdownCommands';
import { tableAddColumn, tableAddRow, tableDeleteColumn, tableDeleteRow, tableNextCell } from '../../../editorCommands/tableCommands';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { showLinkEditorEffect } from '../../../utils/handleLinkEditRequests';
import { EditorKeymap, EditorSettings } from '../../../../types';
import { focus } from '@joplin/lib/utils/focusHandler';

const createEditor = async (
	markdown: string,
	isDesktop = true,
	inlineRenderingEnabled = true,
	extraSettings: Partial<EditorSettings> = {},
	extraExtensions: Extension[] = [],
) => {
	const settings = createEditorSettings(1);
	settings.themeData.isDesktop = isDesktop;
	settings.inlineRenderingEnabled = inlineRenderingEnabled;
	Object.assign(settings, extraSettings);
	const editor = await createTestEditor(markdown, EditorSelection.cursor(0), ['TableHeader'], [
		history(),
		editorSettingsExtension(settings),
		renderTables({ resolveImageSrc: async () => '', openLink: () => {} }),
		...extraExtensions,
	]);
	document.body.appendChild(editor.dom);
	return editor;
};

const flush = async () => {
	for (let i = 0; i < 3; i++) await Promise.resolve();
};

const cellElement = (editor: EditorView, row: number, column: number) => {
	return editor.dom.querySelector<HTMLElement>(`.cm-tw-c[data-row="${row}"][data-col="${column}"]`)!;
};

const openCellByClick = async (editor: EditorView, row: number, column: number) => {
	cellElement(editor, row, column).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
	await flush();
	return cellEditor(editor);
};

const cellEditor = (editor: EditorView) => {
	const dom = editor.dom.querySelector<HTMLElement>('.cm-tw-editor .cm-editor');
	return dom ? EditorView.findFromDOM(dom)! : null;
};

const type = (nested: EditorView, text: string) => {
	nested.dispatch({ ...nested.state.replaceSelection(text), userEvent: 'input.type' });
};

const pressKey = async (nested: EditorView, key: string, init: KeyboardEventInit = {}) => {
	nested.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
	await flush();
};

const rootCommand = async (editor: EditorView, command: Command) => {
	command(editor);
	await flush();
};

describe('cellEditor', () => {
	let editor: EditorView | null = null;
	afterEach(() => {
		editor?.destroy();
		editor = null;
		document.body.innerHTML = '';
	});

	test.each(['Next paragraph', 'Escaped \\| pipe', 'Text | more', 'Text |\n| later | row |', '# Heading | more', '- List | item', 'Paragraph\nmore | text'])(
		'opening and editing a table preserves the following block "%s"', async following => {
			const table = '| a | b |\n|---|---|\n| x | y |';
			editor = await createEditor(`Intro\n\n${table}\n${following}`);
			expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
			const nested = await openCellByClick(editor, 1, 0);
			expect(editor.state.doc.toString()).toBe(`Intro\n\n${serializeTable(parseTable(table)!)}\n\n${following}`);
			type(nested, 'longer');
			expect(getActiveCell(editor.state)?.tableTo).toBe(editor.state.doc.line(5).to);
			await rootCommand(editor, tableAddRow);
			expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
			expect(editor.state.doc.sliceString(editor.state.doc.line(6).to)).toBe(`\n\n${following}`);
		},
	);

	test('typing below the table leaves the input and selection outside the widget', async () => {
		const doc = '| a | b |\n|---|---|\n| x | y |\n';
		editor = await createEditor(doc);
		editor.dispatch({ selection: { anchor: doc.length } });
		editor.dispatch({ ...editor.state.replaceSelection('あ'), userEvent: 'input.type.compose' });
		expect(editor.state.doc.toString()).toBe(`${doc}あ`);
		expect(editor.state.selection.main.head).toBe(doc.length + 1);
		type(editor, ' |');
		expect(editor.state.doc.toString()).toBe(`${doc}あ |`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
		expect(tableAddRow(editor)).toBe(false);
	});

	test('a leading pipe after indentation still extends the table', async () => {
		const doc = '  | a | b |\n|---|---|\n';
		editor = await createEditor(doc);
		editor.dispatch({ selection: { anchor: doc.length } });
		type(editor, '  | x | y');
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
		expect(cellElement(editor, 1, 1).textContent).toBe('y');
	});

	test('opening a cell should normalize the table and show its raw Markdown', async () => {
		const source = '| **bold** | b |\n|----------|---|\n| x        | y |';
		editor = await createEditor(source);
		const nested = await openCellByClick(editor, 0, 0);
		expect(nested.state.doc.toString()).toBe('**bold**');
		expect(cellElement(editor, 0, 0).classList.contains('cm-tw-active')).toBe(true);
		expect(editor.state.doc.toString()).toBe('| **bold** | b   |\n| -------- | --- |\n| x        | y   |');
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.to);
	});

	test('identical tables keep separate resize observers', async () => {
		const source = '| a | b |\n|---|---|\n| x | y |';
		editor = await createEditor(`${source}\n\n${source}`);
		const first = editor.lineBlockAt(0).widget!;
		const second = editor.lineBlockAt(editor.state.doc.length).widget!;
		// CodeMirror can recycle an equal widget's DOM when scrolling between tables.
		expect(first.eq(second)).toBe(false);
	});

	test('entering the last cell by keyboard before the first measurement preserves the table height', async () => {
		const source = '| a | b |\n|---|---|\n| x | y |';
		editor = await createEditor(source);
		editor.dispatch({ selection: EditorSelection.cursor(source.length) });
		Object.defineProperty(editor.dom.querySelector('.cm-tw'), 'offsetHeight', { value: 9000 });

		await pressKey(editor, 'ArrowLeft');

		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(editor.state.doc.toString()).not.toBe(source);
		expect(editor.contentHeight).toBeGreaterThanOrEqual(9000);
	});

	test.each([tableAddRow, tableAddColumn, tableDeleteRow, tableDeleteColumn, tableNextCell])(
		'preserves height on first command %p without an active cell', async command => {
			const source = '| a | b |\n|---|---|\n| x | y |\n| z | w |';
			editor = await createEditor(source);
			editor.dispatch({ selection: EditorSelection.cursor(source.length) });
			Object.defineProperty(editor.dom.querySelector('.cm-tw'), 'offsetHeight', { value: 9000 });

			expect(command(editor)).toBe(true);
			expect(getActiveCell(editor.state)).toBeNull();
			expect(editor.state.doc.toString()).not.toBe(source);
			expect(editor.contentHeight).toBeGreaterThanOrEqual(9000);
		},
	);

	test('direct edits, undo and redo use the latest mounted height before resize callbacks', async () => {
		const source = '| a | b |\n|---|---|\n| x | y |';
		editor = await createEditor(source);
		const edit = () => editor.dispatch({ changes: { from: source.indexOf('x'), insert: 'more' }, userEvent: 'input.type' });
		let height = 9000;
		for (const command of [edit, undo, redo]) {
			height += 100;
			Object.defineProperty(editor.dom.querySelector('.cm-tw'), 'offsetHeight', { value: height });
			const before = editor.state.doc;
			command(editor);
			expect(editor.state.doc).not.toBe(before);
			expect(editor.contentHeight).toBeGreaterThanOrEqual(height);
		}
	});

	test('adding a row before the first resize callback preserves the table height', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const table = editor.dom.querySelector('.cm-tw')!;
		Object.defineProperty(table, 'offsetHeight', { value: 9000 });
		table.querySelector('[data-row="1"] .cm-tw-ar')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		await flush();

		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
		expect(editor.lineBlockAt(editor.state.doc.length).widget!.estimatedHeight).toBe(9000);
	});

	test.each(['before', 'after'])('keeps the table height through normalization and consecutive edits when clicked %s the first measurement', async timing => {
		const source = '| a | b |\n|---|---|\n| x | y |';
		editor = await createEditor(source);
		// JSDOM has no layout. Simulate a tall table before opening the cell.
		const table = editor.dom.querySelector('.cm-tw');
		Object.defineProperty(table, 'offsetHeight', { value: 9000, configurable: true });
		if (timing === 'after') {
			await new Promise(requestAnimationFrame);
			// A lazy read of estimatedHeight must not mask a missing asynchronous measurement.
			Object.defineProperty(table, 'offsetHeight', { value: 0 });
			expect(editor.lineBlockAt(0).widget!.estimatedHeight).toBe(9000);
		}

		const nested = await openCellByClick(editor, 1, 0);
		expect(editor.state.doc.toString()).not.toBe(source);
		expect(editor.contentHeight).toBeGreaterThanOrEqual(9000);
		for (const text of ['a', 'longer']) {
			type(nested, text);
			expect(editor.contentHeight).toBeGreaterThanOrEqual(9000);
		}
	});

	// JSDOM has no layout. Supply the DOM caret a browser would return before the
	// cell is replaced, then check both selections after normalization and focus.
	describe('placing the caret from a rendered cell', () => {
		afterEach(() => {
			Reflect.deleteProperty(document, 'caretPositionFromPoint');
			Reflect.deleteProperty(document, 'caretRangeFromPoint');
		});

		test.each([
			{ source: 'x<sup>ab^c</sup>', selector: 'sup', offset: 2 },
			{ source: '^plain', selector: '.cm-tw-text', offset: 0 },
			{ source: 'same [**sa^me**](url) same', selector: 'strong', offset: 2 },
			{ source: '**bold^** end', selector: 'strong', offset: 4 },
			{ source: 'a<BR />`b\\|cd^e`', selector: 'code', offset: 2 },
		])('maps the hit to $source', async ({ source, selector, offset }) => {
			const text = source.replace('^', '');
			editor = await createEditor(`| A | B |\n|---|---|\n| x | ${text} |`);
			const offsetNode = cellElement(editor, 1, 1).querySelector(selector)!.lastChild!;
			Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset }) });
			const nested = await openCellByClick(editor, 1, 1);
			expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + source.indexOf('^'));
			expect(nested.state.selection.main.head).toBe(source.replace('<BR />', '\n').indexOf('^'));
			type(nested, 'x');
			expect(editor.state.doc.toString()).toContain(source.replace('^', 'x'));
		});

		test('maps clicks in highlighted text and restores highlighting after editing', async () => {
			editor = await createEditor('| a | b |\n|---|---|\n| **bold** [cat] | y |', true, true, {}, [syntaxHighlighting(classHighlighter)]);
			const label = () => cellElement(editor, 1, 0).querySelector('.cm-tw-text .tok-link:not(.tok-meta)')!;
			const offsetNode = label().firstChild;
			Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset: 2 }) });
			const nested = await openCellByClick(editor, 1, 0);
			expect(nested.state.selection.main.head).toBe('**bold** [ca'.length);
			type(nested, 'r');
			await pressKey(nested, 'Escape');
			expect(label().textContent).toBe('cart');
		});

		test('accepts a range at an element boundary and ignores hits in another cell', async () => {
			editor = await createEditor('| A | B |\n|---|---|\n| **one**<br>two | other |', false);
			const range = document.createRange();
			range.setStart(cellElement(editor, 1, 0).querySelector('.cm-tw-text')!, 2);
			Object.assign(document, { caretRangeFromPoint: () => range });
			const nested = await openCellByClick(editor, 1, 0);
			expect(nested.state.selection.main.head).toBe('**one**\n'.length);
			range.setStart(cellElement(editor, 0, 0).querySelector('.cm-tw-text')!.firstChild!, 0);
			const other = await openCellByClick(editor, 1, 1);
			expect(other.state.selection.main.head).toBe('other'.length);
		});
	});

	test('previews inline Markdown and reveals the formatting at the cursor', async () => {
		const text = '**bold** and [link](url) end';
		editor = await createEditor(`| a | b |\n|---|---|\n| ${text} | y |`);
		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe('bold and link end');
		nested.dispatch({ selection: EditorSelection.cursor(3) });
		expect(visibleEditorText(nested)).toBe('**bold** and link end');
		nested.dispatch({ selection: EditorSelection.cursor(text.indexOf('link')) });
		expect(visibleEditorText(nested)).toBe('bold and [link](url) end');
		type(nested, 'b');
		expect(editor.state.doc.toString()).toContain('**bold** and [blink](url) end');
	});

	test.each([true, false])('uses Markdown decorations in static and active cells (inline preview = %s)', async preview => {
		const text = '~~strike~~ ==mark== ++insert++ `code` [link](url) end';
		editor = await createEditor(`| a | b |\n|---|---|\n| ${text} | y |`, true, preview);
		const cell = cellElement(editor, 1, 0);
		expect(cell.querySelector('del.cm-strike')?.textContent).toBe('strike');
		expect(cell.querySelector('mark.cm-highlighted')?.textContent).toBe('mark');
		expect(cell.querySelector('ins.cm-insert')?.textContent).toBe('insert');
		expect(cell.querySelector('code.cm-inlineCode')?.textContent).toBe('code');
		expect(getComputedStyle(cell.querySelector('a')!).textDecoration).toBe('underline');

		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe(preview ? 'strike mark insert code link end' : text);
		expect(nested.contentDOM.querySelector('.cm-strike')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-highlighted')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-insert')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-inlineCode')).not.toBeNull();
	});

	test('renders the same inline HTML in the static cell and nested editor', async () => {
		const source = 'x<sup>2</sup> <span style="color: red;"><sub>old</sub></span> end';
		editor = await createEditor(`| a | b |\n|---|---|\n| ${source} | y |`);
		const staticCell = () => cellElement(editor, 1, 0).querySelector<HTMLElement>('.cm-tw-text')!;
		const checkFormatting = (root: HTMLElement) => {
			expect(root.querySelector('sup')?.textContent).toBe('2');
			expect(root.querySelector('sub')?.textContent).toBe('old');
			expect(root.querySelector<HTMLElement>('span[style*="color"]')?.style.color).toBe('red');
		};

		checkFormatting(staticCell());
		const nested = await openCellByClick(editor, 1, 0);
		checkFormatting(nested.contentDOM);
		expect(visibleEditorText(nested)).toBe('x2 old end');
		type(nested, '!');
		await pressKey(nested, 'Escape');
		checkFormatting(staticCell());
		expect(staticCell().textContent).toBe('x2 old end!');
	});

	test('follows the inline rendering setting without reopening the cell', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| **bold** end | y |', true, false);
		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe('**bold** end');
		const selection = nested.state.selection;
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, inlineRenderingEnabled: true }) });
		await flush();
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.state.selection.eq(selection)).toBe(true);
		expect(visibleEditorText(nested)).toBe('bold end');
	});

	test('refreshes static formatting when Markdown settings change or a cell closes', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| ==mark== | y |');
		const cell = () => cellElement(editor, 1, 0).querySelector('.cm-tw-text')!;
		expect(cell().querySelector('mark')?.textContent).toBe('mark');
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, markdownMarkEnabled: false }) });
		expect(cell().textContent).toBe('==mark==');

		const nested = await openCellByClick(editor, 1, 0);
		type(nested, ' ++new++');
		await openCellByClick(editor, 1, 1);
		expect(cell().textContent).toBe('==mark== new');
		expect(cell().querySelector('ins')?.textContent).toBe('new');
	});

	test('keeps block markers literal while previewing inline formatting on mobile', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| # **title**<br>> quote<br>- [ ] item | y |', false);
		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe('# title> quote- [ ] item');
	});

	test('normalization is a separate undo step and leaves surrounding lines alone', async () => {
		const source = 'before\n\nA|B\n---|---\nx|y\n\nafter';
		editor = await createEditor(source);
		const nested = await openCellByClick(editor, 1, 1);
		const formatted = 'before\n\n| A   | B   |\n| --- | --- |\n| x   | y   |\n\nafter';
		expect(editor.state.doc.toString()).toBe(formatted);
		type(nested, '12345');
		expect(editor.state.doc.line(5).text).toBe('| x   | y12345 |');
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(formatted);
		expect(cellEditor(editor)).toBe(nested);
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(source);
		expect(cellEditor(editor)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		await rootCommand(editor, redo);
		expect(editor.state.doc.toString()).toBe(formatted);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	const wideRowSource = '| a | b |\n|---|---|\n| x | y | extra |\n| 1 | 2 |';
	test.each([
		{ row: 0, content: '' },
		{ row: 1, content: 'extra' },
		{ row: 2, content: '' },
	])('renders extra columns and normalizes on entry into row $row', async ({ row, content }) => {
		editor = await createEditor(wideRowSource);
		expect(editor.state.doc.toString()).toBe(wideRowSource);
		expect(cellElement(editor, 1, 2).querySelector('.cm-tw-text')!.textContent).toBe('extra');

		const nested = await openCellByClick(editor, row, 2);
		expect(nested.state.doc.toString()).toBe(content);
		expect(editor.state.doc.toString()).toBe([
			'| a   | b   |       |',
			'| --- | --- | ----- |',
			'| x   | y   | extra |',
			'| 1   | 2   |       |',
		].join('\n'));
		type(nested, '!');
		expect(editor.state.doc.toString()).toContain(`| ${content}!`);
		await rootCommand(editor, undo);
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(wideRowSource);
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('adding a row before opening a cell preserves extra columns', async () => {
		editor = await createEditor(wideRowSource);
		cellElement(editor, 1, 0).querySelector('.cm-tw-ar')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
		await flush();
		expect(editor.state.doc.line(3).text).toBe('| x   | y   | extra |');
		expect(editor.state.doc.line(4).text).toBe('|     |     |       |');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
	});

	test.each(['---', ':--', '--:', ':-:'])('maintains %s alignment through growth, shrinkage and deletion', async marker => {
		editor = await createEditor(`| width | b |\n| ${marker} | --- |\n| x | y |\n| abc | z |`);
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
		editor = await createEditor(`| wide header | b |\n| ${marker} | --- |\n| x | y |`);
		const nested = await openCellByClick(editor, 1, 0);
		const initial = editor.state.doc.toString();
		type(nested, ' ');
		type(nested, ' ');
		const edited = editor.state.doc.toString();
		if (marker === '---') expect(edited).toBe(initial);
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

	test('typing should write each edit to the note immediately and keep the table and cell editor mounted', async () => {
		editor = await createEditor('| a      | b |\n|--------|---|\n| x      | y |');
		const nested = await openCellByClick(editor, 1, 0);
		const container = editor.dom.querySelector('.cm-tw');
		const nestedDom = nested.dom;

		type(nested, ' 1');
		expect(editor.state.doc.line(3).text).toBe('| x 1 | y   |');
		type(nested, ' ');
		expect(editor.state.doc.line(3).text).toBe('| x 1  | y   |');
		nested.dispatch({ selection: EditorSelection.range(0, 1) });
		const from = getActiveCell(editor.state)!.from;
		expect(editor.state.selection.main).toMatchObject({ anchor: from, head: from + 1 });
		await flush();
		type(nested, '2');
		await flush();

		expect(editor.state.doc.line(3).text).toBe('| 2 1  | y   |');
		expect(editor.dom.querySelector('.cm-tw')).toBe(container);
		expect(cellEditor(editor)!.dom).toBe(nestedDom);
		expect(nestedDom.isConnected).toBe(true);
	});

	test.each([
		{ input: 'a|b', expected: 'a\\|b', caret: 4 },
		{ input: 'a\\|b', expected: 'a\\|b', caret: 4 },
	])('typing $input should store safe cell Markdown', async ({ input, expected, caret }) => {
		editor = await createEditor('| a | b |\n|---|---|\n|   | y |');
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, input);
		const session = getActiveCell(editor.state)!;
		expect(editor.state.doc.sliceString(session.from, session.to)).toBe(expected);
		expect(nested.state.doc.toString()).toBe(expected);
		expect(nested.state.selection.main.head).toBe(caret);
		expect(editor.state.selection.main.head).toBe(session.from + caret);
	});

	test('pressing Shift+Enter splits the last cell without adding a row, and Backspace rejoins it', async () => {
		editor = await createEditor('| a | b |\n|---|---:|\n| x | ab |');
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
		expect(editor.state.doc.toString()).toBe(initial);
		expect(cellEditor(editor)).toBe(nested);
		await pressKey(nested, 'Enter');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
	});

	test('preserves empty lines at the end of a cell through navigation', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n|  | y |');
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
		editor = await createEditor('| a | b |\n|---|---|\n| x<BR/>y<br />z | b |');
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
		const coords = jest.spyOn(nested, 'coordsAtPos').mockReturnValue(null);
		editor.coordsAtPos(editor.state.selection.main.head);
		expect(coords).toHaveBeenCalledWith(3, expect.anything());
		await pressKey(nested, 'Escape');
		expect(cellElement(editor, 1, 0).querySelectorAll('br')).toHaveLength(2);
		expect((await openCellByClick(editor, 1, 0)).state.doc.toString()).toBe('x\n!y\nz');
	});

	test('paste preserves consecutive breaks and escapes pipes', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, '\n\na|b<br>c');
		expect(nested.state.doc.toString()).toBe('x\n\na\\|b\nc');
		expect(editor.state.doc.line(3).text).toContain('x<br><br>a\\|b<br>c');
		nested.dispatch({ selection: EditorSelection.range(3, 1) });
		await pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.toString()).toBe('x\na\\|b\nc');
		expect(editor.state.doc.line(3).text).toContain('x<br>a\\|b<br>c');
	});

	test('mobile supports multiline paste and Shift+Enter while plain Enter advances to the next row', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x<br>y | b |', false);
		const nested = await openCellByClick(editor, 1, 0);
		expect(nested.state.doc.toString()).toBe('x\ny');
		await pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.toString()).toBe('x\ny\n');
		nested.dispatch({ ...nested.state.replaceSelection('z\nw'), userEvent: 'input.paste' });
		expect(nested.state.doc.toString()).toBe('x\ny\nz\nw');
		expect(editor.state.doc.line(3).text).toContain('x<br>y<br>z<br>w');
		await pressKey(nested, 'Enter');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
	});

	test('a trailing backslash should not escape an unpadded delimiter', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n|x| y |');
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, '\\');
		expect(editor.state.doc.line(3).text).toBe('| x\\  | y   |');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(nested.state.doc.toString()).toBe('x\\');
	});

	test('closing a cell should not write to the document and should render the current source', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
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

	test.each([
		'**[label](https://example.com)**',
		'*italic*',
		'`code`',
	])('open and close cycles should not degrade cell Markdown: %s', async (cellSource) => {
		const source = `| a | b |\n|---|---|\n| ${cellSource} | y |`;
		editor = await createEditor(source);
		for (let i = 0; i < 3; i++) {
			await pressKey(await openCellByClick(editor, 1, 0), 'Escape');
		}
		expect(editor.state.doc.toString()).toBe(serializeTable(parseTable(source)!));
	});

	test('switching cells should keep the table mounted and refresh the departing cell', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const nested = await openCellByClick(editor, 1, 0);
		const container = editor.dom.querySelector('.cm-tw');
		type(nested, ' *q*');
		await pressKey(nested, 'Tab');

		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
		expect(editor.dom.querySelector('.cm-tw')).toBe(container);
		expect(cellElement(editor, 1, 0).querySelector('em')?.textContent).toBe('q');

		await pressKey(cellEditor(editor)!, 'Tab', { shiftKey: true });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
	});

	test('tab from the last cell should add a row, and typing should land in its first cell', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const nested = await openCellByClick(editor, 1, 1);
		await pressKey(nested, 'Tab');

		const next = cellEditor(editor)!;
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
		expect(next).not.toBe(nested);
		type(next, 'new');
		expect(editor.state.doc.line(4).text).toBe('| new |     |');
	});

	test('enter moves down in the same column and adds a row on the last row', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const header = await openCellByClick(editor, 0, 1);
		await pressKey(header, 'Enter');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });

		await pressKey(cellEditor(editor)!, 'Enter');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
		type(cellEditor(editor)!, 'z');
		expect(editor.state.doc.line(4).text).toBe('|     | z   |');
	});

	test('left and right arrow keys switch cells at boundaries and exit at table edges', async () => {
		editor = await createEditor('before\n\n| a | b |\n|---|---|\n| xy | z |\n\nafter');
		const first = await openCellByClick(editor, 0, 0);
		// Caret starts at end of 'a' (offset 1); ArrowRight moves to start of (0, 1).
		await pressKey(first, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		// Not at end yet: ArrowRight moves inside cell rather than switching.
		await pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		// At end of (0, 1): wraps to start of (1, 0).
		await pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		// At start of (1, 0): ArrowLeft wraps back to end of (0, 1).
		await pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		// Non-empty selection collapses instead of switching cells.
		cellEditor(editor)!.dispatch({ selection: EditorSelection.range(1, 0) });
		await pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });

		// At start of (0, 0): ArrowLeft exits to the line before the table.
		const topLeft = await openCellByClick(editor, 0, 0);
		topLeft.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(topLeft, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);

		// At end of last cell: ArrowRight exits to the line after the table without adding a row.
		const bottomRight = await openCellByClick(editor, 1, 1);
		await pressKey(bottomRight, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).text).toBe('');
		expect(editor.state.doc.lines).toBe(7);
	});

	test('up and down arrow keys move vertically between rows and respect multiline cells', async () => {
		editor = await createEditor('before\n\n| a | b |\n|---|---|\n| x<br>y | z |\n\nafter');
		const multi = await openCellByClick(editor, 1, 0);
		// Caret starts at end of second line ('x\ny', offset 3).
		// First ArrowUp moves to line 1 inside the same cell.
		await pressKey(multi, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(multi.state.doc.lineAt(multi.state.selection.main.head).number).toBe(1);

		// Second ArrowUp from line 1 moves to (0, 0) in the same column.
		await pressKey(multi, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });

		// ArrowUp from row 0 exits to the root editor before the table.
		await pressKey(cellEditor(editor)!, 'ArrowUp');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);

		// ArrowDown from (0, 1) moves to (1, 1) in the same column, then exits after the table.
		const topRight = await openCellByClick(editor, 0, 1);
		await pressKey(topRight, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });

		await pressKey(cellEditor(editor)!, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.selection.main.head).toBeGreaterThan(editor.state.doc.line(5).to);
	});

	test('arrow keys stay inside the cell when the table is at the start or end of the document', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const topLeft = await openCellByClick(editor, 0, 0);
		topLeft.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(topLeft, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		await pressKey(topLeft, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });

		const bottomRight = await openCellByClick(editor, 1, 1);
		await pressKey(bottomRight, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		await pressKey(bottomRight, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
	});

	test('arrow keys from the root editor enter an adjacent table', async () => {
		// Already normalized, so entry does not insert a blank line before 'after'.
		editor = await createEditor('before\n| a   | b   |\n| --- | --- |\n| x   | y   |\nafter');
		focus('cellEditor.test', editor);

		// ArrowRight in the middle of the line above does not enter the table.
		editor.dispatch({ selection: EditorSelection.cursor(2) });
		await pressKey(editor, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();

		// ArrowDown from the line immediately above enters the first cell at offset 0.
		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);
		expect(cellEditor(editor)!.hasFocus).toBe(true);

		// ArrowLeft exits back to the end of 'before', then ArrowRight re-enters the first cell.
		await pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.selection.main.head).toBe(editor.state.doc.line(1).to);
		await pressKey(editor, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		// Exit after the table, then test ArrowLeft and ArrowUp from the line immediately below.
		const lastLine = editor.state.doc.line(editor.state.doc.lines);
		await pressKey(cellEditor(editor)!, 'Escape');
		focus('cellEditor.test', editor);

		// ArrowLeft in the middle of the line below does not enter the table.
		editor.dispatch({ selection: EditorSelection.cursor(lastLine.from + 2) });
		await pressKey(editor, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();

		// ArrowUp from the line immediately below enters the last cell at the end.
		await pressKey(editor, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		// ArrowRight exits to the start of the line below, then ArrowLeft re-enters the last cell.
		await pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();
		await pressKey(editor, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);
	});

	test('arrow keys enter a table at the start or end of the document', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		focus('cellEditor.test', editor);

		// At pos 0: ArrowUp/ArrowLeft do not enter, ArrowDown/ArrowRight enter first cell.
		editor.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(editor, 'ArrowUp');
		expect(getActiveCell(editor.state)).toBeNull();
		await pressKey(editor, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();
		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		// At doc.length: ArrowDown/ArrowRight do not enter, ArrowUp enters last cell.
		await pressKey(cellEditor(editor)!, 'Escape');
		focus('cellEditor.test', editor);
		editor.dispatch({ selection: EditorSelection.cursor(editor.state.doc.length) });
		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();
		await pressKey(editor, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();
		await pressKey(editor, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
	});

	test('arrow keys do not enter a table when on a wrapped line, with selection, read-only, or in a code block', async () => {
		editor = await createEditor('before\n| a | b |\n|---|---|\n| x | y |\nafter');
		focus('cellEditor.test', editor);

		// Non-empty selection: do not enter.
		editor.dispatch({ selection: EditorSelection.range(0, editor.state.doc.line(1).to) });
		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();

		// Shift+ArrowDown: do not enter.
		editor.dispatch({ selection: EditorSelection.cursor(editor.state.doc.line(1).to) });
		await pressKey(editor, 'ArrowDown', { shiftKey: true });
		expect(getActiveCell(editor.state)).toBeNull();

		// Wrapped line above table: moveToLineBoundary stops before line.to, so ArrowDown does not enter.
		const spy = jest.spyOn(editor, 'moveToLineBoundary').mockReturnValue(EditorSelection.cursor(2));
		editor.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();
		spy.mockRestore();

		// Fenced code block containing pipe text is not a rendered table.
		editor.destroy();
		editor = await createTestEditor('```\n| a | b |\n|---|---|\n| x | y |\n```', EditorSelection.cursor(3), ['FencedCode'], [
			renderTables({ resolveImageSrc: async () => '', openLink: () => {} }),
		]);
		document.body.appendChild(editor.dom);
		focus('cellEditor.test', editor);
		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();

		// Read-only editor: do not enter.
		editor.destroy();
		editor = await createTestEditor('before\n| a | b |\n|---|---|\n| x | y |', EditorSelection.cursor(6), ['TableHeader'], [
			EditorState.readOnly.of(true),
			renderTables({ resolveImageSrc: async () => '', openLink: () => {} }),
		]);
		document.body.appendChild(editor.dom);
		focus('cellEditor.test', editor);
		await pressKey(editor, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('navigating to a cell scrolls it into view', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const first = await openCellByClick(editor, 0, 0);
		const targetCell = cellElement(editor, 1, 0);
		const scrollIntoView = jest.fn();
		targetCell.scrollIntoView = scrollIntoView;

		await pressKey(first, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
	});

	test('a structural command should rebuild the table and reopen the target cell', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const container = editor.dom.querySelector('.cm-tw');
		await openCellByClick(editor, 1, 1);
		tableAddRow(editor);
		await flush();

		expect(editor.dom.querySelector('.cm-tw')).not.toBe(container);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
		type(cellEditor(editor)!, 'z');
		expect(editor.state.doc.line(4).text).toBe('| z   |     |');
	});

	test('context menu and hover mutations should open the affected cell, and undo should restore the original cell', async () => {
		const source = '| a   | b   |\n| --- | --- |\n| x   | y   |';
		editor = await createEditor(source);
		await openCellByClick(editor, 1, 1);
		cellElement(editor, 1, 1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const insertBelow = [...editor.dom.querySelectorAll('.cm-tw-ctx-item')].find(item => item.textContent.includes('Insert row below'))!;
		insertBelow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
		type(cellEditor(editor)!, 'q');
		expect(editor.state.doc.line(4).text).toBe('|     | q   |');

		editor.dom.querySelector<HTMLElement>('.cm-tw-ac')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(editor.state.doc.line(1).text).toBe('| a   |     | b   |');

		await rootCommand(editor, undo);
		await rootCommand(editor, undo);
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(source);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('formatting, cell switches and undo/redo should keep exact Markdown and padding', async () => {
		editor = await createEditor('| a          | b |\n|------------|---|\n|   one two  | y |');
		const nested = await openCellByClick(editor, 1, 0);
		// Backward selection of "two".
		nested.dispatch({ selection: EditorSelection.range(7, 4) });
		await rootCommand(editor, toggleBolded);

		expect(editor.state.doc.line(3).text).toBe('| one **two** | y   |');
		expect(nested.state.doc.toString()).toBe('one **two**');
		expect(cellEditor(editor)!.dom).toBe(nested.dom);

		await pressKey(nested, 'Tab');
		await rootCommand(editor, undo);
		expect(editor.state.doc.line(3).text).toBe('| one two | y   |');
		await rootCommand(editor, redo);
		expect(editor.state.doc.line(3).text).toBe('| one **two** | y   |');

		const reopened = await openCellByClick(editor, 1, 0);
		expect(reopened.state.doc.toString()).toBe('one **two**');
	});

	test.each(['Escape', 'Tab'])('undo and redo refresh the rendered cell after %s', async key => {
		editor = await createEditor('| a   | b   |\n| --- | --- |\n| abc | y   |');
		const rendered = () => cellElement(editor, 1, 0).querySelector('.cm-tw-text')!.textContent;
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, 'd');
		await pressKey(nested, key);
		expect(rendered()).toBe('abcd');

		await rootCommand(editor, undo);
		expect(editor.state.doc.line(3).text).toBe('| abc | y   |');
		expect(cellEditor(editor)!.state.doc.toString()).toBe('abc');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		await rootCommand(editor, redo);
		expect(editor.state.doc.line(3).text).toBe('| abcd | y   |');
		expect(cellEditor(editor)!.state.doc.toString()).toBe('abcd');
		await pressKey(cellEditor(editor)!, 'Escape');
		expect(rendered()).toBe('abcd');
	});

	test('undo from the cell editor should use the root history', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const nested = await openCellByClick(editor, 1, 0);
		type(nested, 'yz');
		await pressKey(nested, 'z', { ctrlKey: true });
		expect(editor.state.doc.line(3).text).toBe('| x   | y   |');
		expect(nested.state.doc.toString()).toBe('x');
		expect(getActiveCell(editor.state)).not.toBeNull();
	});

	test.each(['| x |', '| x |||'])('normalization should pad empty or missing cells before editing %s', async row => {
		editor = await createEditor(`| a | b | c |\n|---|---|---|\n${row}`);
		const nested = await openCellByClick(editor, 1, 2);
		expect(editor.state.doc.line(3).text).toBe('| x   |     |     |');
		type(nested, 'q');
		expect(editor.state.doc.line(3).text).toBe('| x   |     | q   |');
		type(nested, 'r');
		expect(editor.state.doc.line(3).text).toBe('| x   |     | qr  |');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 2 });
	});

	test.each([
		{ label: 'the note changes', act: (e: EditorView) => e.dispatch({ effects: setNoteIdEffect.of('other') }) },
		{ label: 'the table is deleted', act: (e: EditorView) => e.dispatch({ changes: { from: 0, to: e.state.doc.length, insert: 'gone' } }) },
	])('the cell editor should unmount without writing when $label', async ({ act }) => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		await openCellByClick(editor, 1, 0);
		act(editor);
		const after = editor.state.doc.toString();
		await flush();
		expect(cellEditor(editor)).toBeNull();
		expect(editor.state.doc.toString()).toBe(after);
	});

	test.each([
		{ label: 'be cancelled when focus moves elsewhere first', moveFocus: true },
		{ label: 'take focus from a field that was focused before the click', moveFocus: false },
	])('a pending open should $label', async ({ moveFocus }) => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |');
		const input = document.createElement('input');
		document.body.appendChild(input);
		if (!moveFocus) focus('cellEditor.test', input);
		cellElement(editor, 1, 0).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
		if (moveFocus) focus('cellEditor.test', input);
		await flush();
		if (moveFocus) {
			expect(getActiveCell(editor.state)).toBeNull();
			expect(document.activeElement).toBe(input);
		} else {
			expect(cellEditor(editor)!.hasFocus).toBe(true);
		}
	});

	test.each([
		{ label: 'a tap after the table should close the cell and move the cursor there', tapOutside: true },
		{ label: 'a refocus inside the table should return focus to the cell', tapOutside: false },
	])('$label', async ({ tapOutside }) => {
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |\n\nafter');
		await openCellByClick(editor, 1, 0);
		await new Promise(resolve => requestAnimationFrame(resolve));
		if (tapOutside) {
			// A tap focuses the root from a mousedown that CodeMirror ignores, then the browser places the selection.
			const line = editor.domAtPos(editor.state.doc.length).node;
			(line.nodeType === Node.TEXT_NODE ? line.parentElement! : line).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
			focus('cellEditor.test', editor.contentDOM);
			document.getSelection()!.collapse(line, 0);
			document.dispatchEvent(new Event('selectionchange'));
		} else {
			focus('cellEditor.test', editor);
		}
		await new Promise(resolve => setTimeout(resolve, 20));
		await flush();
		if (tapOutside) {
			expect(getActiveCell(editor.state)).toBeNull();
			expect(cellEditor(editor)).toBeNull();
			expect(editor.state.selection.main.head).toBe(editor.state.doc.line(5).from);
		} else {
			expect(cellEditor(editor)!.hasFocus).toBe(true);
		}
	});

	test('a command that focuses the root and then edits it should leave the cursor where the command put it', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| xy | y |');
		const nested = await openCellByClick(editor, 1, 0);
		await new Promise(resolve => requestAnimationFrame(resolve));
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

	test.each([
		{ command: tableAddRow, row: 2, column: 0 },
		{ command: tableAddColumn, row: 1, column: 2 },
		{ command: tableDeleteRow, row: 1, column: 1 },
		{ command: tableDeleteColumn, row: 1, column: 0 },
	])('repeated keyboard undo and redo restore the selection and focus after $command', async ({ command, row, column }) => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | cat |\n| z   | w   |\n\nafter';
		editor = await createEditor(source);
		const nested = await openCellByClick(editor, 1, 1);
		nested.dispatch({ selection: EditorSelection.range(2, 1) });
		const original = editor.state.selection;
		await rootCommand(editor, command);
		const edited = editor.state.doc.toString();
		const inserted = editor.state.selection;
		expect(edited).not.toBe(source);
		for (let i = 0; i < 3; i++) {
			expect(cellEditor(editor)!.hasFocus).toBe(true);
			await pressKey(cellEditor(editor)!, 'z', { ctrlKey: true });
			expect(editor.state.doc.toString()).toBe(source);
			expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
			expect(editor.state.selection.eq(original)).toBe(true);
			expect(cellEditor(editor)!.state.selection.main).toMatchObject({ anchor: 2, head: 1 });
			expect(cellEditor(editor)!.hasFocus).toBe(true);
			await pressKey(cellEditor(editor)!, 'y', { ctrlKey: true });
			expect(editor.state.doc.toString()).toBe(edited);
			expect(getActiveCell(editor.state)).toMatchObject({ row, column });
			expect(editor.state.selection.eq(inserted)).toBe(true);
			expect(cellEditor(editor)!.hasFocus).toBe(true);
		}
	});

	test('undo deletion of a whole table returns to its header and redo focuses the root', async () => {
		editor = await createEditor('| a   | b   |\n| --- | --- |\n| x   | y   |');
		await openCellByClick(editor, 0, 1);
		await rootCommand(editor, tableDeleteRow);
		expect(editor.state.doc.length).toBe(0);
		expect(editor.hasFocus).toBe(true);
		await rootCommand(editor, undo);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		await pressKey(cellEditor(editor)!, 'y', { ctrlKey: true });
		expect(editor.state.doc.length).toBe(0);
		expect(editor.hasFocus).toBe(true);
	});

	test('a hover edit without an active cell keeps keyboard history working through the root', async () => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | y   |';
		editor = await createEditor(source, true, true, {}, [keymap.of(historyKeymap)]);
		cellElement(editor, 1, 0).querySelector('.cm-tw-ar')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		await flush();
		await pressKey(cellEditor(editor)!, 'z', { ctrlKey: true });
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.hasFocus).toBe(true);
		await pressKey(editor, 'y', { ctrlKey: true });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('undoing a note edit from a cell returns focus to the root', async () => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | y   |';
		editor = await createEditor(source);
		type(editor, 'test');
		await pressKey(await openCellByClick(editor, 1, 1), 'z', { ctrlKey: true });
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.hasFocus).toBe(true);
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('moving a row and undoing restores the cell even after switching cells', async () => {
		editor = await createEditor('| a   | b   |\n| --- | --- |\n| x   | y   |\n| z   | w   |');
		await openCellByClick(editor, 1, 1);
		cellElement(editor, 1, 1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		const move = [...editor.dom.querySelectorAll('.cm-tw-ctx-item')].find(item => item.textContent.includes('Move row down'))!;
		move.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		await flush();
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
		await openCellByClick(editor, 0, 0);
		await rootCommand(editor, undo);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
		await rootCommand(editor, redo);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
	});

	test('history restores the edited cell without stealing focus from another field', async () => {
		editor = await createEditor('| a   | b   |\n| --- | --- |\n| x   | y   |');
		await openCellByClick(editor, 1, 1);
		await rootCommand(editor, tableAddRow);
		const input = document.body.appendChild(document.createElement('input'));
		focus('cellEditor.test', input);
		await rootCommand(editor, undo);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(document.activeElement).toBe(input);
	});

	test('rendered cell coordinates should respect escaped pipes, padding and the delimiter row', async () => {
		const source = '| a | b |\n| --- | --- |\n| x\\|y |   |';
		editor = await createEditor(source);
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
		editor = await createEditor('| a | b |\n|---|---|\n| xyz | y |');
		const nested = await openCellByClick(editor, 1, 0);
		const caret = { left: 10, right: 10, top: 200, bottom: 220 };
		const coordsAtPos = jest.spyOn(nested, 'coordsAtPos').mockReturnValue(caret);
		expect(editor.coordsAtPos(editor.state.selection.main.head)).toEqual(caret);
		expect(coordsAtPos).toHaveBeenCalledWith(3, expect.anything());
	});

	test('cells should not open in a read-only editor', async () => {
		editor = await createTestEditor('| a | b |\n|---|---|\n| x | y |', EditorSelection.cursor(0), ['TableHeader'], [
			EditorState.readOnly.of(true),
			renderTables({ resolveImageSrc: async () => '', openLink: () => {} }),
		]);
		await openCellByClick(editor, 1, 0);
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('should trigger the root link editor on Mod-k when modifiers are handled by CodeMirror', async () => {
		let linkRequested = false;
		const trackLink = EditorView.updateListener.of(update => {
			if (update.transactions.some(tr => tr.effects.some(e => e.is(showLinkEditorEffect)))) {
				linkRequested = true;
			}
		});
		editor = await createEditor('| a | b |\n|---|---|\n| x | y |', true, true, { ignoreModifiers: false }, [trackLink]);
		const nested = await openCellByClick(editor, 1, 0);
		await pressKey(nested, 'k', { ctrlKey: true });
		expect(linkRequested).toBe(true);
	});

	test('cell editor should respect automatchBraces and Emacs keymap settings', async () => {
		editor = await createEditor('| a | b |\n|---|---|\n| xy | z |', true, true, {
			automatchBraces: true,
			keymap: EditorKeymap.Emacs,
		});
		const nested = await openCellByClick(editor, 1, 0);
		nested.dispatch({ selection: EditorSelection.cursor(0) });
		await pressKey(nested, 'e', { ctrlKey: true });
		expect(nested.state.selection.main.head).toBe(2);

		// Simulate closeBrackets input handling via EditorView.inputHandler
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
});
