import { EditorSelection, EditorState } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { blur, focus } from '@joplin/lib/utils/focusHandler';
import {
	adjacentCell, CellLocation, editTable, resolveTableSource,
	serializeTable, tableFromSource, TableAction, TableSource,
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
		const text = serializeTable(tableFromSource(table));
		if (text !== table.text) return replaceTable(view, table, { text, target, offset, openTarget: true });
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

interface Replacement {
	text: string;
	target: CellLocation | null;
	openTarget: boolean;
	offset?: number;
	origin?: CellLocation;
}

export const replaceTable = (view: EditorView, source: TableSource, { text, target, openTarget, offset, origin }: Replacement) => {
	if (view.state.readOnly) return false;
	// A blank line must separate the table from later text, or the parser absorbs it as rows.
	const doc = view.state.doc;
	const next = source.to < doc.length ? doc.lineAt(source.to + 1) : null;
	const insert = text && next && /\S/.test(next.text) ? `${text}\n` : text;
	const ranges = target && resolveTableSource(text, source.from);
	const session = ranges && target ? createCellSession(ranges, target) : null;
	if (target && !session) return false;

	if (openTarget) {
		if (session) handOffFocus(view);
		else focus('tableEditing', view);
	}
	view.dispatch({
		changes: { from: source.from, to: source.to, insert },
		selection: session ? cursorFor(session, offset) : undefined,
		effects: openTarget ? (session ? openCellEffect.of(session) : closeCellEffect.of(null)) : undefined,
		annotations: [structuralTableEdit.of(origin ?? target ?? true), isolateHistory.of('full')],
		userEvent: 'input.table',
		scrollIntoView: false,
	});
	return true;
};

// Commands move the root cursor and follow it with the cell editor if active.
export const applyTableCommand = (view: EditorView, source: TableSource, cell: CellLocation, action: TableAction) => {
	const edit = editTable(source, cell, action);
	return !!edit && replaceTable(view, source, { ...edit, openTarget: !!getActiveCell(view.state) });
};

export const openCellOrAppendRow = (view: EditorView, table: TableSource, target: CellLocation) => {
	if (target.row < table.rows.length) return openCell(view, table, target, undefined);
	return applyTableCommand(view, table, { row: target.row - 1, column: target.column }, 'insertRowBelow');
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
