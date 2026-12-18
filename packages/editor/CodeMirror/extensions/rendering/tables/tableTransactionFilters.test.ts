import { EditorSelection, EditorState, TransactionSpec } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { activeCellField, cellSyncAnnotation, getActiveCell, openCellEffect, structuralTableEdit } from './activeCellState';
import { readTableSource } from './tableSource';
import tableTransactionFilters from './tableTransactionFilters';
import { simpleTable } from '../../../testing/tableTestUtils';

const createState = (doc: string) => EditorState.create({
	doc,
	extensions: [activeCellField, tableTransactionFilters, history()],
});

// The test state has no Markdown parser, so the table ends at the last line that starts with a pipe.
const tableEnd = (state: EditorState) => {
	let line = state.doc.line(1);
	while (line.number < state.doc.lines && state.doc.line(line.number + 1).text.startsWith('|')) {
		line = state.doc.line(line.number + 1);
	}
	return line.to;
};

const openAt = (state: EditorState, row: number, column: number) => {
	const tableTo = tableEnd(state);
	const cell = readTableSource(state.doc, { from: 0, to: tableTo })?.rows[row]?.cells[column];
	if (!cell) throw new Error('No such cell');
	return state.update({
		effects: openCellEffect.of({ tableFrom: 0, tableTo, row, column, opening: {}, from: cell.contentFrom, to: cell.contentTo }),
		selection: EditorSelection.cursor(cell.contentTo),
	}).state;
};

const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;

const activeText = (state: EditorState) => {
	const session = getActiveCell(state)!;
	return state.doc.sliceString(session.from, session.to);
};

describe('tableTransactionFilters', () => {
	test('encodes root edits before normalizing layout and keeps both in one undo step', () => {
		let state = openAt(createState(simpleTable), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = apply(state, {
			changes: { from, to, insert: 'a|b\nc' },
			selection: EditorSelection.cursor(from + 5),
		});

		expect(state.doc.toString()).toBe([
			'| a         | b   |',
			'| --------- | --- |',
			'| a\\|b<br>c | y   |',
		].join('\n'));
		expect(activeText(state)).toBe('a\\|b<br>c');
		expect(state.selection.main.head).toBe(getActiveCell(state)!.to);

		let undone = state;
		undo({ state, dispatch: tr => { undone = tr.state; } });
		expect(undone.doc.toString()).toBe(simpleTable);
		expect(activeText(undone)).toBe('x');
	});

	test('re-checks pipe escaping across the whole cell when a backslash is inserted beside an escaped pipe', () => {
		let state = openAt(createState('| a   | b |\n|-----|---|\n| \\|x | y |'), 1, 0);
		const { from } = getActiveCell(state)!;
		// Inserting '\' before '\|' leaves the pipe unescaped unless the whole cell is re-checked.
		state = apply(state, {
			changes: { from, insert: '\\' },
			selection: EditorSelection.cursor(from + 1),
		});

		expect(activeText(state)).toBe('\\\\\\|x');
		expect(state.doc.toString()).toBe([
			'| a     | b   |',
			'| ----- | --- |',
			'| \\\\\\|x | y   |',
		].join('\n'));
	});

	test('skips encoding for cellSyncAnnotation edits while still normalizing layout', () => {
		let state = openAt(createState(simpleTable), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = apply(state, {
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
		let state = openAt(createState(`${simpleTable}\nAfter`), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = apply(state, {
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
		let state = openAt(createState('| a | b |\n|---|---|\n| xy | y |'), 1, 0);
		state = apply(state, { selection: EditorSelection.cursor(0) });
		const { from } = getActiveCell(state)!;
		state = apply(state, {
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
		let state = openAt(createState(doc), 1, 0);
		if (selectOutside) state = apply(state, { selection: EditorSelection.cursor(0) });
		state = apply(state, edit(getActiveCell(state)!.from));
		expect(state.doc.toString()).toBe(expected);
	});
});
