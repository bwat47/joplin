import { EditorSelection } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { focus } from '@joplin/lib/utils/focusHandler';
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
	handOffFocus(view);
	view.dispatch({ effects: closeCellEffect.of(null) });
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

// Enter in the last cell adds a row. Elsewhere it ends editing, as Escape does.
export const handleCellEnter = (view: EditorView) => {
	const session = getActiveCell(view.state);
	const table = session && findTableAt(view.state.doc, session.tableFrom);
	if (!session || !table) return false;
	const isLastCell = session.row === table.ranges.rows.length - 1 && session.column === table.ranges.columnCount - 1;
	if (isLastCell) return moveToAdjacentCell(view, 1);
	closeCell(view);
	return true;
};
