import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import createTestEditor, { cleanupEditors, trackEditor } from '../testing/createTestEditor';
import { activeCellField, tableSourceAt } from '../extensions/rendering/tables/activeCellState';
import { openCell } from '../extensions/rendering/tables/tableEditing';
import { tableAddRow, tableDeleteRow, tableNextCell, tablePreviousCell } from './tableCommands';

describe('tableCommands', () => {
	const createEditor = async (...args: Parameters<typeof createTestEditor>) => trackEditor(await createTestEditor(...args));

	afterEach(cleanupEditors);

	const tableAtCursor = (state: EditorState) => tableSourceAt(state, state.selection.main.head);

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
		const table = tableAtCursor(editor.state)!;
		expect(table.rows).toHaveLength(3);
		expect(editor.state.selection.main.head).toBe(table.rows[2].cells[0].contentFrom);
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

	it('promoting the first body row preserves an immediately following paragraph', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |\nNext paragraph';
		const editor = await createEditor(doc, EditorSelection.cursor(2), ['Table']);
		expect(tableDeleteRow(editor)).toBe(true);
		expect(editor.state.doc.toString()).toBe('| 1   | 2   |\n| --- | --- |\n\nNext paragraph');
	});

	it('uses the active cell session when the root selection is elsewhere in the table', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |';
		const editor = await createEditor(doc, EditorSelection.cursor(0), ['Table'], [activeCellField]);
		const source = tableSourceAt(editor.state, 0)!;
		expect(openCell(editor, source, { row: 2, column: 1 }, undefined)).toBe(true);
		editor.dispatch({ selection: { anchor: 0 } });
		expect(tableDeleteRow(editor)).toBe(true);
		expect(editor.state.doc.toString()).toBe('| A   | B   |\n| --- | --- |\n| 1   | 2   |');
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
});
