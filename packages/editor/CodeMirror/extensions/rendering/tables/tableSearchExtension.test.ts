import { focus } from '@joplin/lib/utils/focusHandler';
import { markdown as markdownLanguage } from '@codemirror/lang-markdown';
import { GFM as GithubFlavoredMarkdownExt } from '@lezer/markdown';
import { forceParsing, syntaxTreeAvailable } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { redo, undo, undoDepth } from '@codemirror/commands';
import { closeSearchPanel, findNext, findPrevious, openSearchPanel, replaceNext, searchPanelOpen, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import inlineRenderingExtensions from '../inlineRenderingExtensions';
import renderTables from '../renderTables';
import editorSettingsExtension from '../../editorSettingsExtension';
import searchExtension from '../../searchExtension';
import createEditorSettings from '../../../../testing/createEditorSettings';
import { cellEditor, cellElement, clickElement, createEditor, flush, nextFrame, pressKey, rootCommand, type } from '../../../testing/tableTestUtils';
import { cleanupEditors, trackEditor } from '../../../testing/createTestEditor';
import { parseTable, serializeTable, TextRange } from '../../../utils/markdown/tableUtils';

const searchFor = (editor: EditorView, search: string, replace?: string) => {
	openSearchPanel(editor);
	editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, replace })) });
};

const selected = (editor: EditorView) => {
	const { from, to } = editor.state.selection.main;
	return editor.state.sliceDoc(from, to);
};

const outlinedCells = (editor: EditorView) => [...editor.dom.querySelectorAll('.cm-tw-match-current')];

describe('tableSearchExtension', () => {
	afterEach(cleanupEditors);

	test('typing in the search panel automatically reveals the matching table', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pear |', {
			extensions: [searchExtension(() => {}, createEditorSettings(1))],
		});
		searchFor(editor, 'pear');
		await flush();
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		expect(editor.dom.querySelector('.cm-searchMatch-selected')?.textContent).toBe('pear');
		expect(selected(editor)).toBe('pear');
	});

	test('reveals all Markdown matches without stealing search focus or normalizing the table', async () => {
		const markdown = '|A|B|\n|---|---|\n|[link](apple)<br>apple|apple|\n|short|';
		const editor = await createEditor(markdown, { extensions: [inlineRenderingExtensions, EditorView.lineWrapping] });
		searchFor(editor, 'apple');
		const input = editor.dom.querySelector<HTMLInputElement>('.cm-search input')!;
		focus('tableSearchExtension.test', input);
		await rootCommand(editor, findNext);
		expect(cellEditor(editor)).toBeNull();
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		const lines = [...editor.dom.querySelectorAll('.cm-tw-source')];
		expect(lines.map(line => line.textContent).join('\n')).toBe(markdown);
		expect(editor.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(3);
		expect(document.activeElement).toBe(input);
		await rootCommand(editor, findNext);
		expect(editor.state.selection.main.from).toBe(markdown.indexOf('<br>') + 4);
		await rootCommand(editor, findNext);
		expect(editor.state.selection.main.from).toBe(markdown.lastIndexOf('apple'));
		expect(document.activeElement).toBe(input);
		expect(editor.state.doc.toString()).toBe(markdown);
		expect(undoDepth(editor.state)).toBe(0);

		await rootCommand(editor, closeSearchPanel);
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		const nested = cellEditor(editor)!;
		expect(cellElement(editor, 1, 1).contains(nested.dom)).toBe(true);
		expect(nested.hasFocus).toBe(true);
		expect(selected(nested)).toBe('apple');
		expect(selected(editor)).toBe('apple');
		type(nested, 'pear');
		await flush();
		expect(cellEditor(editor)!.state.doc.toString()).toBe('pear');
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(markdown);
	});

	test('finding another match in the same cell keeps its editor open', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple apple | pear |');
		searchFor(editor, 'apple');
		await rootCommand(editor, closeSearchPanel);
		await rootCommand(editor, findNext);
		const nested = cellEditor(editor)!;
		await rootCommand(editor, findNext);
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.state.selection.main.from).toBe(6);
		expect(selected(nested)).toBe('apple');
	});

	test('closed-panel shortcuts search the whole document from inside the nested editor', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | apple |\n\napple');
		searchFor(editor, 'apple');
		await rootCommand(editor, closeSearchPanel);
		focus('tableSearchExtension.test', editor);
		await rootCommand(editor, findNext);
		const first = cellEditor(editor)!;
		expect(first.hasFocus).toBe(true);
		expect(selected(first)).toBe('apple');
		await pressKey(first, 'F3');
		expect(cellElement(editor, 1, 1).contains(cellEditor(editor)!.dom)).toBe(true);
		await pressKey(cellEditor(editor)!, 'G', { ctrlKey: true, shiftKey: true, keyCode: 71 });
		expect(editor.state.selection.main.from).toBe(editor.state.doc.toString().indexOf('apple'));
		expect(cellElement(editor, 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
		await pressKey(cellEditor(editor)!, 'g', { ctrlKey: true });
		await pressKey(cellEditor(editor)!, 'F3');
		expect(cellEditor(editor)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(selected(editor)).toBe('apple');
		expect(searchPanelOpen(editor.state)).toBe(false);
		await rootCommand(editor, findPrevious);
		await pressKey(cellEditor(editor)!, 'f', { ctrlKey: true });
		expect(searchPanelOpen(editor.state)).toBe(true);
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		expect(editor.dom.querySelector('.cm-searchMatch-selected')?.textContent).toBe('apple');
		expect(cellEditor(editor)).toBeNull();
	});

	test.each(['apple|B\n---|---\nx|y', 'A|B\n---|---\nx|apple', '|A|B|\n|---|---|\n|x|y|apple|'])('editing a search result at an unpadded table edge in %s', async markdown => {
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple');
		await rootCommand(editor, closeSearchPanel);
		await rootCommand(editor, findNext);
		expect(editor.state.doc.toString()).toBe(markdown);
		type(cellEditor(editor)!, 'pear');
		await flush();
		expect(cellEditor(editor)?.state.doc.toString()).toBe('pear');
		expect(editor.state.doc.toString()).toBe(serializeTable(parseTable(markdown.replace('apple', 'pear'))!));
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(markdown);
	});

	test.each([
		{ row: 'apple|y', replacement: '', expected: '|     | y   |' },
		{ row: 'x|apple', replacement: '', expected: '| x   |     |' },
		{ row: 'apple|y', replacement: 'x\\', expected: '| x\\  | y   |' },
	])('first edit of a search match in $row preserves boundaries and focus with "$replacement"', async ({ row, replacement, expected }) => {
		const source = `A|B\n---|---\n${row}`;
		const editor = await createEditor(source);
		searchFor(editor, 'apple');
		await rootCommand(editor, closeSearchPanel);
		focus('tableSearchExtension.test', editor);
		await rootCommand(editor, findNext);
		const nested = cellEditor(editor)!;
		const blur = jest.fn();
		nested.contentDOM.addEventListener('blur', blur);
		expect(selected(nested)).toBe('apple');
		expect(undoDepth(editor.state)).toBe(0);
		type(nested, replacement);
		await flush();
		expect(editor.state.doc.line(3).text).toBe(expected);
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.hasFocus).toBe(true);
		expect(blur).not.toHaveBeenCalled();
		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(source);
		expect(selected(nested)).toBe('apple');
		await rootCommand(editor, redo);
		expect(editor.state.doc.line(3).text).toBe(expected);
		expect(cellEditor(editor)).toBe(nested);
	});

	test('only reveals the current table and leaves surrounding paragraphs wrapped', async () => {
		const markdown = 'Intro\n\n| A | B |\n|---|---|\n| apple | pear |\n\nBetween\n\n| C | D |\n|---|---|\n| apple | plum |\n\napple';
		const editor = await createEditor(markdown, { extensions: [EditorView.lineWrapping] });
		searchFor(editor, 'apple');
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(2);
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(1);
		expect(editor.dom.querySelector('.cm-tw-source')?.textContent).toBe('| A | B |');
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		expect(editor.dom.querySelector('.cm-line')?.classList.contains('cm-tw-source')).toBe(false);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'app' })) });
		expect(editor.dom.querySelector('.cm-tw-source')?.textContent).toBe('| A | B |');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelector('.cm-tw-source')?.textContent).toBe('| C | D |');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(2);
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
	});

	test('replacing a match follows the next result without reformatting the table', async () => {
		const markdown = '|A|B|\n|---|---|\n|apple|apple|';
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple', 'plum');
		await rootCommand(editor, findNext);
		await rootCommand(editor, replaceNext);
		expect(editor.state.doc.toString()).toBe(markdown.replace('apple', 'plum'));
		expect(selected(editor)).toBe('apple');
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		await rootCommand(editor, closeSearchPanel);
		expect(selected(cellEditor(editor)!)).toBe('apple');
	});

	test('cross-cell results stay in the root selection', async () => {
		const markdown = '| A | B |\n|---|---|\n| apple | pear |';
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		searchFor(editor, 'apple | pear');
		await rootCommand(editor, findNext);
		expect(cellEditor(editor)).toBeNull();
		expect(selected(editor)).toBe('apple | pear');
		expect(editor.dom.querySelector('.cm-searchMatch-selected')?.textContent).toBe('apple | pear');
		await rootCommand(editor, closeSearchPanel);
		expect(editor.dom.querySelector('.cm-tw')).not.toBeNull();
		expect(cellEditor(editor)).toBeNull();
		expect(outlinedCells(editor)).toEqual([cellElement(editor, 1, 0)]);
	});

	test('boundary-spanning multiline matches reveal the table and keep it revealed', async () => {
		const markdown = 'Intro\n\n| A | B |\n|---|---|\n| apple | pear |\n\nOutro';
		const editor = await createEditor(markdown);

		// Match starts inside the table and ends outside it.
		searchFor(editor, 'pear |\n\nOutro');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'pear |\n\nOut' })) });
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		await rootCommand(editor, closeSearchPanel);
		expect(outlinedCells(editor)).toEqual([cellElement(editor, 1, 1)]);

		// Match starts before the table and ends inside it.
		searchFor(editor, 'Intro\n\n| A');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'Intro\n\n|' })) });
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		await rootCommand(editor, closeSearchPanel);
		expect(outlinedCells(editor)).toEqual([cellElement(editor, 0, 0)]);

		// Adjacent matches that only touch a table boundary do not reveal or outline it.
		searchFor(editor, 'Intro\n\n');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelector('.cm-tw')).not.toBeNull();
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		searchFor(editor, '\n\nOutro');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelector('.cm-tw')).not.toBeNull();
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		await rootCommand(editor, closeSearchPanel);
		expect(outlinedCells(editor)).toEqual([]);
	});

	test.each([false, true])('closing the search panel scrolls the revealed table match into view (readOnly=%s)', async readOnly => {
		const scrolled: TextRange[] = [];
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pear |', {
			readOnly,
			extensions: [EditorView.scrollHandler.of((_view, range) => {
				scrolled.push({ from: range.from, to: range.to });
				return true;
			})],
		});
		Object.defineProperty(editor.scrollDOM, 'clientHeight', { value: 200, configurable: true });
		searchFor(editor, 'pear');
		await rootCommand(editor, findNext);
		await nextFrame();
		scrolled.length = 0;
		const { from, to } = editor.state.selection.main;
		await rootCommand(editor, closeSearchPanel);
		await nextFrame();
		expect(scrolled).toEqual([{ from, to }]);
	});

	test('read-only search reveals source and falls back to an outline with the panel closed', async () => {
		const readOnly = await createEditor('| A | B |\n|---|---|\n| apple | apple |', { readOnly: true });
		searchFor(readOnly, 'apple');
		await rootCommand(readOnly, findNext);
		expect(cellEditor(readOnly)).toBeNull();
		expect(selected(readOnly)).toBe('apple');
		expect(readOnly.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(2);
		closeSearchPanel(readOnly);
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 0)]);
		await rootCommand(readOnly, findNext);
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 1)]);
		readOnly.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'A' })) });
		expect(outlinedCells(readOnly)).toEqual([]);
		await rootCommand(readOnly, findNext);
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 0, 0)]);
		readOnly.dispatch({ selection: { anchor: 0 } });
		expect(readOnly.dom.querySelector('.cm-tw-match-current')).toBeNull();
	});

	test('entering an unnormalized table restores the revealed table while the search panel is open', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pear |\n\n|C|D|\n|---|---|\n|x|y|');
		searchFor(editor, 'apple');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		await clickElement(cellElement(editor, 1, 0));
		expect(cellEditor(editor)).not.toBeNull();
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(2);
	});

	test('reveals or activates an unparsed table once the syntax tree catches up', async () => {
		const prefix = 'paragraph\n\n'.repeat(500);
		const markdown = `${prefix}| A | B |\n|---|---|\n| apple | pear |`;
		const createUnparsedEditor = (readOnly = false) => {
			const settings = createEditorSettings(1);
			const editor = trackEditor(new EditorView({
				doc: markdown,
				extensions: [
					markdownLanguage({ extensions: [GithubFlavoredMarkdownExt] }),
					editorSettingsExtension(settings),
					...(readOnly ? [EditorState.readOnly.of(true)] : []),
					renderTables({ resolveImageSrc: async () => '', openLink: () => {} }),
				],
			}));
			document.body.appendChild(editor.dom);
			expect(syntaxTreeAvailable(editor.state, markdown.length)).toBe(false);
			return editor;
		};

		// Moving away before parsing finishes cancels the pending match.
		const cancelled = createUnparsedEditor();
		searchFor(cancelled, 'apple');
		await rootCommand(cancelled, findNext);
		cancelled.dispatch({ selection: { anchor: markdown.indexOf('pear') } });
		forceParsing(cancelled, cancelled.state.doc.length);
		await flush();
		expect(cancelled.dom.querySelector('.cm-tw-source')).toBeNull();
		expect(cancelled.dom.querySelector('.cm-tw')).not.toBeNull();

		// Panel open: table is revealed as raw source when parsing catches up.
		const editor = createUnparsedEditor();
		searchFor(editor, 'apple');
		await rootCommand(editor, findNext);
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		forceParsing(editor, editor.state.doc.length);
		await flush();
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);

		// Panel closed (editable): cell editor activates once parsing catches up.
		const closed = createUnparsedEditor();
		searchFor(closed, 'apple');
		await rootCommand(closed, closeSearchPanel);
		await rootCommand(closed, findNext);
		expect(cellEditor(closed)).toBeNull();
		forceParsing(closed, closed.state.doc.length);
		await flush();
		expect(selected(cellEditor(closed)!)).toBe('apple');

		// Panel closed (read-only): fallback cell outline appears once parsing catches up.
		const readOnly = createUnparsedEditor(true);
		searchFor(readOnly, 'apple');
		await rootCommand(readOnly, closeSearchPanel);
		await rootCommand(readOnly, findNext);
		expect(readOnly.dom.querySelector('.cm-tw-match-current')).toBeNull();
		forceParsing(readOnly, readOnly.state.doc.length);
		await flush();
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 0)]);
	});

	test('undoing and redoing a search-panel replace activates the affected cell', async () => {
		const markdown = 'Intro\n\n| A | B |\n|---|---|\n| apple | pear |';
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple', 'plum');
		await rootCommand(editor, findNext);
		await rootCommand(editor, replaceNext);
		await rootCommand(editor, closeSearchPanel);
		editor.dispatch({ selection: { anchor: 0 } });
		await flush();
		expect(cellEditor(editor)).toBeNull();

		await rootCommand(editor, undo);
		expect(editor.state.doc.toString()).toBe(markdown);
		expect(cellEditor(editor)?.state.doc.toString()).toBe('apple');
		expect(cellElement(editor, 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
		expect(cellEditor(editor)!.hasFocus).toBe(true);

		// Redoing while another cell is active switches to the affected cell.
		await clickElement(cellElement(editor, 1, 1));
		await rootCommand(editor, redo);
		expect(editor.state.doc.toString()).toBe(markdown.replace('apple', 'plum'));
		expect(cellEditor(editor)?.state.doc.toString()).toBe('plum');
		expect(cellElement(editor, 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
	});
});
