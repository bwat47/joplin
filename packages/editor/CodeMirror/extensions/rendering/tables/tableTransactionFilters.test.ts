import { EditorSelection } from '@codemirror/state';
import { undo } from '@codemirror/commands';
import { cellSyncAnnotation, getActiveCell, structuralTableEdit } from './activeCellState';
import tableTransactionFilters from './tableTransactionFilters';
import { activeCellText, applySpec, createTableState, openCellInState, runStateCommand, simpleTable } from '../../../testing/tableTestUtils';

const createState = (doc: string) => createTableState(doc, [tableTransactionFilters]);

describe('tableTransactionFilters', () => {
	test('encodes root edits before normalizing layout and keeps both in one undo step', () => {
		let state = openCellInState(createState(simpleTable), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = applySpec(state, {
			changes: { from, to, insert: 'a|b\nc' },
			selection: EditorSelection.cursor(from + 5),
		});

		expect(state.doc.toString()).toBe([
			'| a         | b   |',
			'| --------- | --- |',
			'| a\\|b<br>c | y   |',
		].join('\n'));
		expect(activeCellText(state)).toBe('a\\|b<br>c');
		expect(state.selection.main.head).toBe(getActiveCell(state)!.to);

		const undone = runStateCommand(state, undo);
		expect(undone.doc.toString()).toBe(simpleTable);
		expect(activeCellText(undone)).toBe('x');
	});

	test('re-checks pipe escaping across the whole cell when a backslash is inserted beside an escaped pipe', () => {
		let state = openCellInState(createState('| a   | b |\n|-----|---|\n| \\|x | y |'), 1, 0);
		const { from } = getActiveCell(state)!;
		// Inserting '\' before '\|' leaves the pipe unescaped unless the whole cell is re-checked.
		state = applySpec(state, {
			changes: { from, insert: '\\' },
			selection: EditorSelection.cursor(from + 1),
		});

		expect(activeCellText(state)).toBe('\\\\\\|x');
		expect(state.doc.toString()).toBe([
			'| a     | b   |',
			'| ----- | --- |',
			'| \\\\\\|x | y   |',
		].join('\n'));
	});

	test('skips encoding for cellSyncAnnotation edits while still normalizing layout', () => {
		let state = openCellInState(createState(simpleTable), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = applySpec(state, {
			changes: { from, to, insert: 'long|raw' },
			selection: EditorSelection.cursor(from + 8),
			annotations: cellSyncAnnotation.of(true),
		});

		expect(state.doc.toString()).toBe([
			'| a        | b   |',
			'| -------- | --- |',
			'| long|raw | y   |',
		].join('\n'));
	});

	test('inserts a trailing blank line when normalizing a table immediately followed by text', () => {
		let state = openCellInState(createState(`${simpleTable}\nAfter`), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = applySpec(state, {
			changes: { from, to, insert: 'wider' },
			selection: EditorSelection.cursor(from + 5),
		});

		expect(state.doc.toString()).toBe([
			'| a     | b   |',
			'| ----- | --- |',
			'| wider | y   |',
			'',
			'After',
		].join('\n'));
		expect(getActiveCell(state)!.tableTo).toBe(state.doc.line(3).to);
	});

	test('encodes root edits made while the root selection is outside the cell', () => {
		let state = openCellInState(createState('| a | b |\n|---|---|\n| xy | y |'), 1, 0);
		state = applySpec(state, { selection: EditorSelection.cursor(0) });
		const { from } = getActiveCell(state)!;
		state = applySpec(state, {
			changes: { from: from + 1, insert: '|' },
			selection: EditorSelection.cursor(from + 2),
		});

		expect(state.doc.toString()).toBe([
			'| a    | b   |',
			'| ---- | --- |',
			'| x\\|y | y   |',
		].join('\n'));
	});

	test.each([
		{
			// Mapping excludes an endpoint insert made from outside the cell, so the cell length no longer accounts for the change.
			name: 'an endpoint insert falls outside the mapped cell',
			doc: simpleTable,
			selectOutside: true,
			edit: (from: number) => ({ changes: { from, insert: '|' }, selection: EditorSelection.cursor(from + 1) }),
			expected: '| a | b |\n|---|---|\n| |x | y |',
		},
		{
			name: 'the edit is structural',
			doc: simpleTable,
			selectOutside: false,
			edit: (from: number) => ({ changes: { from, to: from + 1, insert: 'a|b' }, annotations: structuralTableEdit.of(true) }),
			expected: '| a | b |\n|---|---|\n| a|b | y |',
		},
	])('leaves the edit untouched when $name', ({ doc, selectOutside, edit, expected }) => {
		let state = openCellInState(createState(doc), 1, 0);
		if (selectOutside) state = applySpec(state, { selection: EditorSelection.cursor(0) });
		state = applySpec(state, edit(getActiveCell(state)!.from));
		expect(state.doc.toString()).toBe(expected);
	});
});
