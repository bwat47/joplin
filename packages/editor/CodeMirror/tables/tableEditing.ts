import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { blur, focus } from '@joplin/lib/utils/focusHandler';
import {
	adjacentCell, appendRowToSource, CellLocation, resolveTableSource,
	serializeTable, Table, tableFromSource, TableSource,
	TextRange,
} from '../utils/markdown/tableUtils';
import { closeCellEffect, createCellSession, getActiveCell, openCellEffect, structuralTableEdit } from './activeCellState';
import { readActiveTable } from './tableSource';

// Moving focus to the root while the cell editor is torn down keeps a mobile keyboard open.
const handOffFocus = (view: EditorView) => {
	const active = view.dom.ownerDocument.activeElement;
	if (active && active !== view.contentDOM && view.contentDOM.contains(active)) {
		focus('tableEditing', view.contentDOM, { preventScroll: true });
	}
};

const cursorFor = ({ from, to }: TextRange, offset: number | undefined) => {
	return EditorSelection.cursor(offset === undefined ? to : Math.min(from + offset, to));
};

export const openCell = (view: EditorView, table: TableSource, target: CellLocation, offset: number | undefined) => {
	if (view.state.readOnly) return false;

	const active = getActiveCell(view.state);
	if (active?.tableFrom !== table.from || active.unnormalized) {
		// Only separate following text when normalizing, so entering a clean table never edits the note.
		const { text, insert } = serializeReplacement(view.state.doc, table, tableFromSource(table));
		if (text !== table.text) return replaceAndOpen(view, table, text, target, offset, insert, null, true);
	}
	const session = createCellSession(table, target);
	if (!session) return false;
	handOffFocus(view);
	view.dispatch({
		selection: cursorFor(session, offset),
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
		blur('tableEditing', active);
	}
	view.dispatch({ effects: closeCellEffect.of(null) });
};

export const exitTable = (view: EditorView, side: 'before' | 'after') => {
	const session = getActiveCell(view.state);
	if (!session) return false;
	if (side === 'before' && session.tableFrom === 0) return true;
	if (side === 'after' && session.tableTo >= view.state.doc.length) return true;

	const pos = side === 'before' ? session.tableFrom - 1 : session.tableTo + 1;
	handOffFocus(view);
	view.dispatch({
		selection: EditorSelection.cursor(pos),
		effects: closeCellEffect.of(null),
		scrollIntoView: true,
	});
	return true;
};

// `insert` may add a trailing newline after `text`, the serialized table. A null table deletes it.
const serializeReplacement = (doc: Text, source: TableSource, newTable: Table | null) => {
	const text = newTable ? serializeTable(newTable) : '';
	// A blank line must separate the table from later text, or the parser absorbs it as rows.
	const next = source.to < doc.length ? doc.lineAt(source.to + 1) : null;
	const insert = newTable && next && /\S/.test(next.text) ? `${text}\n` : text;
	return { text, insert };
};

export const replaceTable = (
	view: EditorView,
	source: TableSource,
	newTable: Table | null,
	target: CellLocation | null,
	origin: CellLocation | null,
	openTarget: boolean,
) => {
	if (view.state.readOnly) return false;
	const { text, insert } = serializeReplacement(view.state.doc, source, newTable);
	return replaceAndOpen(view, source, text, target, undefined, insert, origin, openTarget);
};

const replaceAndOpen = (
	view: EditorView,
	source: TableSource,
	text: string,
	target: CellLocation | null,
	offset: number | undefined,
	insert: string,
	origin: CellLocation | null,
	openTarget: boolean,
) => {
	const ranges = resolveTableSource(text, source.from);
	const cell = ranges && target ? ranges.rows[target.row]?.cells[target.column] : null;
	if (target && !cell) return false;

	const session = openTarget && ranges && target ? createCellSession(ranges, target) : null;
	if (openTarget) {
		if (session) handOffFocus(view);
		else focus('tableEditing', view);
	}
	view.dispatch({
		changes: { from: source.from, to: source.to, insert },
		selection: cell ? cursorFor({ from: cell.contentFrom, to: cell.contentTo }, offset) : undefined,
		effects: openTarget ? (session ? openCellEffect.of(session) : closeCellEffect.of(null)) : undefined,
		annotations: [structuralTableEdit.of(origin ?? target ?? true), isolateHistory.of('full')],
		userEvent: 'input.table',
		scrollIntoView: false,
	});
	return true;
};

export const openCellOrAppendRow = (view: EditorView, table: TableSource, target: CellLocation) => {
	if (target.row < table.rows.length) return openCell(view, table, target, undefined);
	return replaceTable(view, table, appendRowToSource(table), target, null, true);
};

export const getActiveTable = (state: EditorState) => {
	const session = getActiveCell(state);
	const table = session && readActiveTable(state.doc, session);
	return session && table ? { session, table } : null;
};

export const moveToAdjacentCell = (view: EditorView, direction: 1 | -1) => {
	const active = getActiveTable(view.state);
	if (!active) return false;
	const { session, table } = active;

	const target = adjacentCell(session, table.columnCount, direction);
	if (!target) return true;
	return openCellOrAppendRow(view, table, target);
};
