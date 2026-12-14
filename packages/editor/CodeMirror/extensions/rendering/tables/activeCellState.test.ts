import { Compartment, EditorSelection, EditorState, Transaction, TransactionSpec } from '@codemirror/state';
import { history, redo, undo } from '@codemirror/commands';
import { activeCellField, ActiveCellSession, closeCellEffect, getActiveCell, openCellEffect, structuralTableEdit, tableSourceAt } from './activeCellState';
import { readTableSource } from './tableSource';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';

const readOnly = new Compartment();
const createState = (doc: string) => EditorState.create({ doc, extensions: [activeCellField, history(), readOnly.of([])] });

const openAt = (state: EditorState, row: number, column: number, tableFrom = 0) => {
	const tableTo = state.doc.line(state.doc.lineAt(tableFrom).number + 2).to;
	const cell = readTableSource(state.doc, { from: tableFrom, to: tableTo })?.rows[row]?.cells[column];
	if (!cell) throw new Error('No such cell');
	const session: ActiveCellSession = { tableFrom, tableTo, row, column, layoutId: 1, from: cell.contentFrom, to: cell.contentTo };
	return state.update({ effects: openCellEffect.of(session), selection: EditorSelection.cursor(cell.contentTo) }).state;
};

const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;

// Types at the cursor the way input inside the active cell reaches the root document.
const typeAt = (state: EditorState, pos: number, text: string) => {
	state = apply(state, { selection: EditorSelection.cursor(pos) });
	return apply(state, { changes: { from: pos, insert: text }, selection: EditorSelection.cursor(pos + text.length), userEvent: 'input.type' });
};

const cellText = (state: EditorState) => {
	const session = getActiveCell(state)!;
	return state.doc.sliceString(session.from, session.to);
};

const runCommand = (state: EditorState, command: typeof undo) => {
	let result = state;
	command({ state, dispatch: (tr: Transaction) => { result = tr.state; } });
	return result;
};

describe('activeCellState', () => {
	test.each([
		{ label: 'left aligned', doc: '| a   | b |\n|:----|---|\n| x   | y |', text: 'x' },
		{ label: 'right aligned', doc: '| a   | b |\n|----:|---|\n|   x | y |', text: 'x' },
		{ label: 'centered', doc: '| a     | b |\n|:-----:|---|\n|   x   | y |', text: 'x' },
		{ label: 'empty cell', doc: '| a   | b |\n|-----|---|\n|     | y |', text: '' },
	])('opening a $label cell should leave the document unchanged and treat edge whitespace as layout', ({ doc, text }) => {
		const state = openAt(createState(doc), 1, 0);
		expect(state.doc.toString()).toBe(doc);
		expect(cellText(state)).toBe(text);
	});

	test.each([
		{ label: 'start', atStart: true, insert: 'Q ', expected: '| Q x    | y |', text: 'Q x' },
		{ label: 'end', atStart: false, insert: ' Q', expected: '| x Q    | y |', text: 'x Q' },
	])('typing at the $label endpoint should extend the range and keep the padding', ({ atStart, insert, expected, text }) => {
		let state = openAt(createState('| a    | b |\n|------|---|\n| x    | y |'), 1, 0);
		const session = getActiveCell(state)!;
		state = typeAt(state, atStart ? session.from : session.to, insert);
		expect(state.doc.line(3).text).toBe(expected);
		expect(cellText(state)).toBe(text);
		expect(state.selection.main.head).toBe(atStart ? session.from + 2 : getActiveCell(state)!.to);
	});

	test('typing spaces into an empty cell should keep every space in the range', () => {
		let state = openAt(createState('| a | b |\n|---|---|\n|   | y |'), 1, 0);
		const session = getActiveCell(state)!;
		expect(session.from).toBe(session.to);
		state = typeAt(state, session.from, ' ');
		state = typeAt(state, getActiveCell(state)!.to, ' ');
		expect(state.doc.toString()).toBe('| a | b |\n|---|---|\n|     | y |');
		expect(cellText(state)).toBe('  ');
		expect(state.selection.main.head).toBe(getActiveCell(state)!.to);
	});

	test('replacing all cell text and deleting it should keep the session and the surrounding padding', () => {
		let state = openAt(createState('| a     | b |\n|-------|---|\n|  abc  | y |'), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = apply(state, { selection: EditorSelection.range(from, to) });
		state = apply(state, { changes: { from, to, insert: 'Z' }, selection: EditorSelection.cursor(from + 1), userEvent: 'input.type' });
		expect(state.doc.toString()).toBe('| a     | b |\n|-------|---|\n|  Z  | y |');
		expect(cellText(state)).toBe('Z');

		state = apply(state, { changes: { from, to: from + 1 }, selection: EditorSelection.cursor(from), userEvent: 'delete.backward' });
		expect(state.doc.toString()).toBe('| a     | b |\n|-------|---|\n|    | y |');
		expect(getActiveCell(state)).toMatchObject({ from, to: from });
		expect(state.selection.main).toMatchObject({ anchor: from, head: from });
	});

	test('undo and redo should restore the cell text and keep the session', () => {
		let state = openAt(createState('| a | b |\n|---|---|\n| x | y |'), 1, 0);
		state = typeAt(state, getActiveCell(state)!.to, ' 1');
		expect(cellText(state)).toBe('x 1');

		state = runCommand(state, undo);
		expect(state.doc.toString()).toBe('| a | b |\n|---|---|\n| x | y |');
		expect(cellText(state)).toBe('x');

		state = runCommand(state, redo);
		expect(state.doc.toString()).toBe('| a | b |\n|---|---|\n| x 1 | y |');
		expect(cellText(state)).toBe('x 1');
		expect(state.selection.main.head).toBe(getActiveCell(state)!.to);
	});

	test('the mapped active table remains available without a syntax tree', () => {
		let state = openAt(createState('| a | b |\n|---|---|\n| x | y |\n# heading | more'), 1, 0);
		state = typeAt(state, getActiveCell(state)!.to, 'longer');
		const source = tableSourceAt(state, state.selection.main.head);
		expect(source?.to).toBe(state.doc.line(3).to);
		expect(source?.rows).toHaveLength(2);
		expect(tableSourceAt(state, state.doc.line(4).from)).toBeNull();
	});

	test('edits before the table should map the session', () => {
		let state = openAt(createState('Intro\n\n| a | b |\n|---|---|\n| x | y |'), 1, 1, 7);
		state = apply(state, { changes: { from: 0, insert: 'More ' } });
		expect(getActiveCell(state)).toMatchObject({ tableFrom: 12, tableTo: state.doc.length, row: 1, column: 1 });
		expect(cellText(state)).toBe('y');
	});

	test.each([
		{ insert: ' ', survives: true },
		{ insert: '!', survives: false },
	])('inserting "$insert" at an endpoint from outside the cell should not join the range', ({ insert, survives }) => {
		let state = openAt(createState('| a | b |\n|---|---|\n| x | y |'), 1, 0);
		const { from } = getActiveCell(state)!;
		state = apply(state, { selection: EditorSelection.cursor(0) });
		state = apply(state, { changes: { from, insert } });
		if (survives) {
			expect(cellText(state)).toBe('x');
			expect(getActiveCell(state)).toMatchObject({ from: from + 1 });
		} else {
			expect(getActiveCell(state)).toBeNull();
		}
	});

	test.each([
		{ label: 'the trailing padding is removed', spec: (s: EditorState) => {
			const { to } = getActiveCell(s)!;
			return { changes: { from: to, to: to + 1 } };
		} },
		{ label: 'the table is deleted', spec: (s: EditorState) => ({ changes: { from: 0, to: s.doc.length } }) },
		{ label: 'the cell is replaced from outside', spec: () => ({ changes: { from: 20, to: 27, insert: '| z |' } }) },
		{ label: 'a structural edit has no target', spec: (s: EditorState) => ({ changes: { from: 0, to: s.doc.length, insert: s.doc.toString() }, annotations: structuralTableEdit.of(true) }) },
		{ label: 'the note changes', spec: () => ({ effects: setNoteIdEffect.of('other') }) },
		{ label: 'the cell is closed', spec: () => ({ effects: closeCellEffect.of(null) }) },
		{ label: 'the editor becomes read-only', spec: () => ({ effects: readOnly.reconfigure(EditorState.readOnly.of(true)) }) },
		{ label: 'the selection leaves the table', spec: () => ({ selection: EditorSelection.cursor(31) }) },
	])('the session should end when $label', ({ spec }) => {
		const state = openAt(createState('| a | b |\n|---|---|\n| x | y |\n\nAfter'), 1, 0);
		expect(getActiveCell(apply(state, spec(state)))).toBeNull();
	});
});
