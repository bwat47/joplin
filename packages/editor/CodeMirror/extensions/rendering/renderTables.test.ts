import { cellElement, cellTextElement, clickElement, createEditor, openCellByClick } from '../../testing/tableTestUtils';
import { cleanupEditors } from '../../testing/createTestEditor';
import { getActiveCell } from './tables/activeCellState';

describe('renderTables', () => {
	afterEach(() => {
		jest.restoreAllMocks();
		cleanupEditors();
	});

	test('table editing controls should be hidden and cells should not open when read-only', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| C | D |', { readOnly: true });
		expect(editor.dom.querySelector('.cm-tw-ac-wrap, .cm-tw-ar-wrap')).toBeNull();

		cellElement(editor, 0, 0).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();

		await clickElement(cellElement(editor, 1, 0));
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('ctrl/cmd-clicking a rendered cell link should open it', async () => {
		const opened: string[] = [];
		const editor = await createEditor(
			'| [label](https://example.com) | b |\n|---|---|\n| x | y |',
			{ context: { openLink: (link) => opened.push(link) } },
		);
		const anchor = cellTextElement(editor, 0, 0).querySelector<HTMLAnchorElement>('a[href]');
		expect(anchor).not.toBeNull();

		await clickElement(anchor!);
		expect(opened).toEqual([]);

		await clickElement(anchor!, { ctrlKey: true });
		expect(opened).toEqual(['https://example.com']);
	});

	test('holding the modifier over a link should show the pointer cursor', async () => {
		const editor = await createEditor('| [label](https://example.com) | b |\n|---|---|\n| x | y |');
		const container = editor.dom.querySelector<HTMLElement>('.cm-tw')!;
		const anchor = cellTextElement(editor, 0, 0).querySelector<HTMLAnchorElement>('a[href]')!;

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		expect(container.classList.contains('cm-tw-mod-link')).toBe(false);

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ctrlKey: true }));
		expect(container.classList.contains('cm-tw-mod-link')).toBe(true);

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		expect(container.classList.contains('cm-tw-mod-link')).toBe(false);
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
		expect(editor.coordsAtPos(source.indexOf('b'))).toMatchObject({ left: header.left, top: header.top });
		expect(editor.coordsAtPos(source.lastIndexOf('---'))).toMatchObject({ left: header.left, top: header.top });
		expect(editor.coordsAtPos(source.indexOf('y'))).toMatchObject({ left: first.left, top: first.top });
		expect(editor.coordsAtPos(source.lastIndexOf('   '))).toMatchObject({ left: second.left, top: second.top });
	});

	test('root coordinates inside the open cell should come from the cell editor', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| xyz | y |');
		const nested = await openCellByClick(editor, 1, 0);
		const caret = { left: 10, right: 10, top: 200, bottom: 220 };
		jest.spyOn(nested, 'coordsAtPos').mockImplementation(pos => pos === 3 ? caret : null);
		expect(editor.coordsAtPos(editor.state.selection.main.head)).toEqual(caret);
	});

	test('selection highlight updates when an edit shifts a table and selects it', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| 1 | 2 |');
		const container = () => editor.dom.querySelector<HTMLElement>('.cm-tw')!;
		expect(container().classList.contains('cm-tw-selected')).toBe(false);

		const prefix = 'Added paragraph before the table\n\n';
		editor.dispatch({
			changes: { from: 0, insert: prefix },
			selection: { anchor: 0, head: prefix.length + editor.state.doc.length },
		});
		expect(container().classList.contains('cm-tw-selected')).toBe(true);

		editor.dispatch({ selection: { anchor: 0 } });
		expect(container().classList.contains('cm-tw-selected')).toBe(false);
	});
});
