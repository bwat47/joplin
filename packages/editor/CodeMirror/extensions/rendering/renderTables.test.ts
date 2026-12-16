import { cellElement, cellTextElement, clickElement, createEditor } from '../../testing/tableTestUtils';
import { cleanupEditors } from '../../testing/createTestEditor';
import { getActiveCell } from '../../tables/activeCellState';

describe('renderTables', () => {
	afterEach(cleanupEditors);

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
});
