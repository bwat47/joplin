import { EditorSelection, StateField } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { DecorationSet, EditorView } from '@codemirror/view';
import { blur, focus } from '@joplin/lib/utils/focusHandler';
import { addRow, parseTable, resolveTableSource, serializeTable, Table } from '../../../utils/markdown/tableUtils';
import { ActiveCellSession, closeCellEffect, getActiveCell, openCellEffect, structuralTableEdit } from './activeCellState';
import { findTableAt, getCellRange, TableSource } from './tableSource';

export interface CellTarget {
	row: number;
	column: number;
	// Markdown offset within the cell, independent of table padding. Defaults to the end.
	offset?: number;
}

let nextRequestId = 1;
export const nextOpenId = () => nextRequestId++;

// Moving focus to the root while the cell editor is torn down keeps a mobile keyboard open.
const handOffFocus = (view: EditorView) => {
	const active = view.dom.ownerDocument.activeElement;
	if (active && active !== view.contentDOM && view.contentDOM.contains(active)) {
		focus('cellCommands', view.contentDOM, { preventScroll: true });
	}
};

const sessionFor = (table: TableSource, target: CellTarget): ActiveCellSession | null => {
	const cell = getCellRange(table, target.row, target.column);
	if (!cell) return null;
	const id = nextOpenId();
	return {
		tableFrom: table.from,
		row: target.row,
		column: target.column,
		from: cell.contentFrom,
		to: cell.contentTo,
		layoutId: id,
		pendingOpenId: id,
	};
};

const cursorFor = ({ from, to }: ActiveCellSession, offset?: number) => {
	return EditorSelection.cursor(offset === undefined ? to : Math.min(from + offset, to));
};

export const openCell = (view: EditorView, tableFrom: number, target: CellTarget) => {
	if (view.state.readOnly) return false;
	const table = findTableAt(view.state.doc, tableFrom);
	if (!table) return false;

	if (getActiveCell(view.state)?.tableFrom !== tableFrom) {
		const parsed = parseTable(table.text);
		if (!parsed) return false;
		const text = serializeTable(parsed);
		if (text !== table.text) return replaceAndOpen(view, table, text, target);
	}
	const session = sessionFor(table, target);
	if (!session) return false;
	handOffFocus(view);
	view.dispatch({
		selection: cursorFor(session, target.offset),
		effects: openCellEffect.of(session),
		// Consecutive cells can touch the same padding. Keep their history separate.
		annotations: isolateHistory.of('after'),
		scrollIntoView: false,
	});
	return true;
};

export const closeCell = (view: EditorView) => {
	if (!getActiveCell(view.state)) return;
	const active = view.dom.ownerDocument.activeElement;
	if (active && view.dom.contains(active)) {
		blur('cellCommands', active);
	}
	view.dispatch({ effects: closeCellEffect.of(null) });
};

export const exitTable = (view: EditorView, side: 'before' | 'after') => {
	const session = getActiveCell(view.state);
	const table = session && findTableAt(view.state.doc, session.tableFrom);
	if (!session || !table) return false;

	if (side === 'before' && table.from === 0) return true;
	if (side === 'after' && table.to >= view.state.doc.length) return true;

	const pos = side === 'before' ? table.from - 1 : table.to + 1;
	handOffFocus(view);
	view.dispatch({
		selection: EditorSelection.cursor(pos),
		effects: closeCellEffect.of(null),
		scrollIntoView: true,
	});
	return true;
};

// Serializes once and activates `target`, resolved against the new text, in the same
// transaction. A null table deletes it.
export const replaceTable = (view: EditorView, source: TableSource, newTable: Table | null, target: CellTarget | null, origin?: CellTarget) => {
	if (view.state.readOnly) return false;
	const text = newTable ? serializeTable(newTable) : '';
	// A blank line must separate the table from later text, or the parser absorbs it as rows.
	const after = view.state.doc.sliceString(source.to, source.to + 2);
	const insert = newTable && !after.startsWith('\n\n') ? `${text}\n` : text;

	return replaceAndOpen(view, source, text, target, insert, origin);
};

const replaceAndOpen = (view: EditorView, source: TableSource, text: string, target: CellTarget | null, insert = text, origin?: CellTarget) => {
	const ranges = resolveTableSource(text, source.from);
	const session = ranges && target ? sessionFor({ from: source.from, to: source.from + text.length, text, ranges }, target) : null;
	if (target && !session) return false;

	handOffFocus(view);
	if (!session) focus('cellCommands', view);
	view.dispatch({
		changes: { from: source.from, to: source.to, insert },
		selection: session ? cursorFor(session, target?.offset) : undefined,
		effects: session ? openCellEffect.of(session) : closeCellEffect.of(null),
		annotations: [structuralTableEdit.of(origin ?? target ?? true), isolateHistory.of('full')],
		userEvent: 'input.table',
		scrollIntoView: false,
	});
	return true;
};

// Tab and Shift+Tab move between cells. Tab past the last cell adds a row.
export const moveToAdjacentCell = (view: EditorView, direction: 1 | -1) => {
	const session = getActiveCell(view.state);
	const table = session && findTableAt(view.state.doc, session.tableFrom);
	if (!session || !table) return false;

	const columns = table.ranges.columnCount;
	const index = session.row * columns + session.column + direction;
	if (index < 0) return true;
	const target = { row: Math.floor(index / columns), column: index % columns };
	if (target.row < table.ranges.rows.length) return openCell(view, table.from, target);

	const parsed = parseTable(table.text);
	return !!parsed && replaceTable(view, table, addRow(parsed, parsed.body.length - 1), target);
};

// Enter moves down to the cell in the same column, adding a new row on the last row.
export const handleCellEnter = (view: EditorView) => {
	const session = getActiveCell(view.state);
	const table = session && findTableAt(view.state.doc, session.tableFrom);
	if (!session || !table) return false;

	const target = { row: session.row + 1, column: session.column };
	if (target.row < table.ranges.rows.length) return openCell(view, table.from, target);

	const parsed = parseTable(table.text);
	return !!parsed && replaceTable(view, table, addRow(parsed, parsed.body.length - 1), target);
};

// ArrowLeft/ArrowRight at cell boundaries move to the previous/next cell in reading order,
// or exit the table to the root editor when crossing the first/last cell.
export const moveCellHorizontally = (root: EditorView, nested: EditorView, direction: -1 | 1) => {
	const sel = nested.state.selection.main;
	if (!sel.empty) return false;
	if (direction === -1 && sel.head > 0) return false;
	if (direction === 1 && sel.head < nested.state.doc.length) return false;

	const session = getActiveCell(root.state);
	const table = session && findTableAt(root.state.doc, session.tableFrom);
	if (!session || !table) return false;

	const columns = table.ranges.columnCount;
	const totalCells = table.ranges.rows.length * columns;
	const index = session.row * columns + session.column + direction;
	if (index < 0) return exitTable(root, 'before');
	if (index >= totalCells) return exitTable(root, 'after');

	return openCell(root, table.from, {
		row: Math.floor(index / columns),
		column: index % columns,
		offset: direction === 1 ? 0 : undefined,
	});
};

// ArrowUp/ArrowDown on the first/last visual line move to the cell above/below in the same
// column, or exit the table to the root editor when crossing the top/bottom row.
export const moveCellVertically = (root: EditorView, nested: EditorView, direction: -1 | 1) => {
	const sel = nested.state.selection.main;
	if (!sel.empty) return false;
	const atBoundary = direction === -1
		? nested.moveToLineBoundary(sel, false, true).head === 0
		: nested.moveToLineBoundary(sel, true, true).head === nested.state.doc.length;
	if (!atBoundary) return false;

	const session = getActiveCell(root.state);
	const table = session && findTableAt(root.state.doc, session.tableFrom);
	if (!session || !table) return false;

	const targetRow = session.row + direction;
	if (targetRow < 0) return exitTable(root, 'before');
	if (targetRow >= table.ranges.rows.length) return exitTable(root, 'after');

	return openCell(root, table.from, { row: targetRow, column: session.column });
};

type TableEntryDirection = 'left' | 'right' | 'up' | 'down';

const findTableDecoration = (decorations: DecorationSet, pos: number, side: 'from' | 'to') => {
	let match: { from: number; to: number } | null = null;
	decorations.between(pos, pos, (from, to) => {
		if (side === 'from' ? from === pos : to === pos) match = { from, to };
	});
	return match as { from: number; to: number } | null;
};

// Arrow keys from the root editor enter an adjacent rendered table instead of
// skipping over its atomic block decoration.
export const enterTable = (view: EditorView, tableDecorations: StateField<DecorationSet>, direction: TableEntryDirection) => {
	if (view.state.readOnly || getActiveCell(view.state)) return false;
	if (view.state.selection.ranges.length !== 1) return false;
	const sel = view.state.selection.main;
	if (!sel.empty) return false;

	const decorations = view.state.field(tableDecorations, false);
	if (!decorations) return false;

	const line = view.state.doc.lineAt(sel.head);
	const enteringForward = direction === 'right' || direction === 'down';
	let match: { from: number; to: number } | null = null;

	if (enteringForward) {
		match = findTableDecoration(decorations, sel.head, 'from');
		if (!match && line.to < view.state.doc.length) {
			const atBoundary = direction === 'right'
				? sel.head === line.to
				: view.moveToLineBoundary(sel, true, true).head === line.to;
			if (atBoundary) match = findTableDecoration(decorations, line.to + 1, 'from');
		}
	} else {
		match = findTableDecoration(decorations, sel.head, 'to');
		if (!match && line.from > 0) {
			const atBoundary = direction === 'left'
				? sel.head === line.from
				: view.moveToLineBoundary(sel, false, true).head === line.from;
			if (atBoundary) match = findTableDecoration(decorations, line.from - 1, 'to');
		}
	}

	if (!match) return false;
	const table = findTableAt(view.state.doc, match.from);
	if (!table) return false;

	const target: CellTarget = enteringForward
		? { row: 0, column: 0, offset: 0 }
		: { row: table.ranges.rows.length - 1, column: table.ranges.columnCount - 1 };
	return openCell(view, table.from, target);
};
