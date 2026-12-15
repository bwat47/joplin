import { closeSearchPanel, openSearchPanel, SearchQuery, setSearchQuery } from '@codemirror/search';
import { cellElement, cellTextElement, cleanupEditors, clickElement, createEditor } from './tables/tableTestUtils';

describe('renderTables', () => {
	afterEach(cleanupEditors);

	test('search should skip inactive tables and clear matches when the panel closes or the query becomes inactive', async () => {
		const editor = await createEditor('Intro\n\n| A | B |\n|---|---|\n| apple | pear |');
		const table = editor.dom.querySelector<HTMLElement>('.cm-tw');
		const scan = jest.spyOn(table, 'querySelectorAll');
		const matches = () => editor.dom.querySelectorAll('.cm-tw-match');
		const query = (search: string, regexp: boolean) => {
			editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, regexp })) });
		};
		try {
			editor.dispatch({ selection: { anchor: 1 } });
			expect(scan).not.toHaveBeenCalled();

			openSearchPanel(editor);
			query('apple', false);
			expect(scan).toHaveBeenCalled();
			expect(matches()).toHaveLength(1);
			closeSearchPanel(editor);
			expect(matches()).toHaveLength(0);
			scan.mockClear();
			editor.dispatch({ changes: { from: 1, insert: 'x' } });
			expect(scan).not.toHaveBeenCalled();

			openSearchPanel(editor);
			expect(matches()).toHaveLength(1);
			query('', false);
			expect(matches()).toHaveLength(0);
			query('pear', false);
			expect(matches()[0].textContent).toBe('pear');
			query('[', true);
			expect(matches()).toHaveLength(0);
		} finally {
			scan.mockRestore();
		}
	});

	test('table editing controls should be hidden when read-only', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| C | D |', { readOnly: true });
		expect(editor.dom.querySelector('.cm-tw-ac-wrap, .cm-tw-ar-wrap')).toBeNull();

		cellElement(editor, 0, 0).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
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
