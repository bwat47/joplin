import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import createTestEditor, { cleanupEditors, trackEditor } from '../testing/createTestEditor';
import { cellAtPosition } from '../utils/markdown/tableUtils';
import { tableSourceAt } from '../tables/activeCellState';
import { tableAddRow, tableDeleteColumn, tableDeleteRow, tableNextCell, tablePreviousCell } from './tableCommands';

describe('tableCommands', () => {
	const createEditor = async (...args: Parameters<typeof createTestEditor>) => trackEditor(await createTestEditor(...args));

	afterEach(cleanupEditors);

	const tableAtCursor = (state: EditorState) => tableSourceAt(state, state.selection.main.head);
	const cellAtCursor = (state: EditorState) => {
		const table = tableAtCursor(state);
		return table && cellAtPosition(table, state.selection.main.head, 'ignore');
	};

	it('wraps between rows in both directions and only appends past the last cell', async () => {
		const doc = '| A | B |\n|---|---|\n| x | y |';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table']);
		expect(tablePreviousCell(editor)).toBe(false);
		expect(tableNextCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.indexOf('B'));
		expect(tableNextCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.indexOf('x'));
		expect(tablePreviousCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.indexOf('B'));
		expect(editor.state.doc.toString()).toBe(doc);

		editor.dispatch({ selection: { anchor: doc.indexOf('y') } });
		expect(tableNextCell(editor)).toBe(true);
		expect(tableAtCursor(editor.state)!.rows).toHaveLength(3);
		expect(cellAtCursor(editor.state)).toEqual({ row: 2, column: 0 });
	});

	it('waits for parsing beyond the last row before allowing edits', () => {
		// Extend the table past CodeMirror's initial parse viewport.
		const table = `| A | B |\n|---|---|\n| ${'x'.repeat(5000)} | 2 |`;
		const doc = `${table}\n# Next heading\n\nmore`;
		const state = EditorState.create({ doc, extensions: [markdown({ extensions: [GFM] })] });
		expect(syntaxTree(state).topNode.getChild('Table')?.to).toBe(table.length);
		expect(tableAtCursor(state)).toBeNull();

		ensureSyntaxTree(state, doc.length, 1000);
		const parsed = state.update({}).state;
		expect(tableAtCursor(parsed)?.to).toBe(table.length);
	});

	it.each(['> | A | B |\n> |---|---|\n> | 1 | 2 |', '- | A | B |\n  |---|---|\n  | 1 | 2 |'])(
		'leaves nested table prefixes intact in %s', async doc => {
			const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table']);
			expect(tableDeleteRow(editor)).toBe(false);
			expect(editor.state.doc.toString()).toBe(doc);
		},
	);

	it('deleting the header preserves an immediately following paragraph', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |\nNext paragraph';
		const editor = await createEditor(doc, EditorSelection.cursor(2), ['Table']);
		expect(tableDeleteRow(editor)).toBe(true);
		expect(editor.state.doc.toString()).toBe('\nNext paragraph');
	});

	it('deleting the last column deletes the entire table', async () => {
		const doc = '| A |\n|---|\n| 1 |';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('1')), ['Table']);
		expect(tableDeleteColumn(editor)).toBe(true);
		expect(editor.state.doc.toString()).toBe('');
	});

	it('editing a table separates it from an immediately following paragraph', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |\nNext paragraph';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('1')), ['Table']);
		expect(tableAddRow(editor)).toBe(true);
		expect(editor.state.doc.sliceString(editor.state.doc.line(4).to)).toBe('\n\nNext paragraph');
	});

	it('does not modify a read-only editor', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table'], [EditorState.readOnly.of(true)]);
		expect(tableAddRow(editor)).toBe(false);
		expect(tableDeleteRow(editor)).toBe(false);
		editor.dispatch({ selection: { anchor: doc.indexOf('2') } });
		expect(tableNextCell(editor)).toBe(false);
		expect(editor.state.doc.toString()).toBe(doc);
	});

	it.each([
		{ doc: '| A | B |\n|---|---|\n| 1 | 2 |', text: '2', column: 1 },
		{ doc: 'A | B\n---|---\n1 | 2', text: '2', column: 1 },
		{ doc: 'A | B\n---|---\n1 | 2', text: '1', column: 0 },
	])('should resolve column $column for the cursor before "$text" in $doc', async ({ doc, text, column }) => {
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf(text)), ['Table']);
		expect(cellAtCursor(editor.state)).toEqual({ row: 1, column });
	});
});
