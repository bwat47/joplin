import { Annotation, EditorState, MapMode, StateEffect, StateField, Text, Transaction } from '@codemirror/state';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { findTableRange, readActiveTable, readTableSource } from './tableSource';

// All positions are absolute offsets into the root document. [from, to] is the editable range:
// the cell's text, including any edge spaces typed during this session.
export interface ActiveCellSession {
	tableFrom: number;
	tableTo: number;
	row: number;
	column: number;
	from: number;
	to: number;
	// Unique to this opening of a cell in a normalized table, even after focus settles.
	layoutId: number;
	pendingOpenId?: number;
}

// Carries post-change coordinates, so it is never mapped.
export const openCellEffect = StateEffect.define<ActiveCellSession>();
export const closeCellEffect = StateEffect.define<null>();
// Releases a pending open. Ignored unless it names the current request.
export const settleOpenEffect = StateEffect.define<number>();
// The cell editor knows its edits belong to the cell, so it states the exact new range.
export const cellRangeEffect = StateEffect.define<{ from: number; to: number }>();
// Marks root transactions forwarded from the cell editor, so they are not echoed back.
export const cellSyncAnnotation = Annotation.define<boolean>();
// Marks whole-table replacements. Old ranges are never mapped through them.
// A control can also identify the scroll target when no cell was being edited.
export type StructuralEdit = boolean | { row: number; column: number };
export const structuralTableEdit = Annotation.define<StructuralEdit>();

const isLayout = (text: string) => /^[ \t]*$/.test(text);

// The session's cell, if the table is still rectangular and the session lies strictly inside the cell's gap.
export const readSessionCell = (doc: Text, session: ActiveCellSession) => {
	const table = readActiveTable(doc, session);
	// External edits can remove rows' padding or change the table shape.
	if (!table || table.rows.some(row => row.cells.length !== table.columnCount)) return null;
	const cell = table.rows[session.row]?.cells[session.column];
	if (!cell || session.from > session.to || session.from <= cell.gapFrom || session.to >= cell.gapTo) return null;
	return { table, cell };
};

const isSessionValid = (state: EditorState, session: ActiveCellSession) => {
	const cell = readSessionCell(state.doc, session)?.cell;
	return !!cell && isLayout(state.doc.sliceString(cell.gapFrom, session.from)) && isLayout(state.doc.sliceString(session.to, cell.gapTo));
};

export const mapSession = (session: ActiveCellSession, tr: Transaction): ActiveCellSession | null => {
	const tableFrom = tr.changes.mapPos(session.tableFrom, 1, MapMode.TrackDel);
	const tableTo = tr.changes.mapPos(session.tableTo, -1, MapMode.TrackDel);
	if (tableFrom === null || tableTo === null) return null;

	let explicitRange: { from: number; to: number } | null = null;
	for (const effect of tr.effects) {
		if (effect.is(cellRangeEffect)) explicitRange = effect.value;
	}
	if (explicitRange) return { ...session, tableFrom, tableTo, ...explicitRange };

	let inside = true;
	let touchesEndpoint = false;
	let replacesRange = false;
	tr.changes.iterChangedRanges((fromA, toA) => {
		if (fromA < session.from || toA > session.to) inside = false;
		if (fromA === session.from || toA === session.to) touchesEndpoint = true;
		if (fromA <= session.from && toA >= session.to && (fromA < session.from || toA > session.to)) replacesRange = true;
	});

	// A coincident endpoint alone does not establish ownership. A root edit at an endpoint
	// belongs to the cell only when it acts on a selection inside it (formatting, undo, redo).
	const startSelection = tr.startState.selection.main;
	const selectionInCell = startSelection.from >= session.from && startSelection.to <= session.to;
	if (inside && (!touchesEndpoint || selectionInCell)) {
		return { ...session, tableFrom, tableTo, from: tr.changes.mapPos(session.from, -1), to: tr.changes.mapPos(session.to, 1) };
	}
	if (replacesRange) return null;

	const from = tr.changes.mapPos(session.from, 1);
	const to = tr.changes.mapPos(session.to, -1);
	return to < from ? null : { ...session, tableFrom, tableTo, from, to };
};

export const activeCellField = StateField.define<ActiveCellSession | null>({
	create: () => null,
	update(session, tr) {
		let explicit: ActiveCellSession | null | undefined;
		let settled: number | null = null;
		for (const effect of tr.effects) {
			if (effect.is(openCellEffect)) explicit = effect.value;
			else if (effect.is(closeCellEffect) || effect.is(setNoteIdEffect)) explicit = null;
			else if (effect.is(settleOpenEffect)) settled = effect.value;
		}

		if (explicit !== undefined) {
			session = explicit;
		} else if (session && tr.docChanged) {
			session = tr.annotation(structuralTableEdit) ? null : mapSession(session, tr);
		} else if (session && tr.selection && !tr.annotation(cellSyncAnnotation)) {
			// The session ends once the selection leaves the table. A selection elsewhere in the
			// table (for example at the widget boundary after a root focus) keeps it.
			const selection = tr.state.selection.main;
			if (selection.from < session.tableFrom || selection.to > session.tableTo) session = null;
		}

		if (session && (tr.state.readOnly || ((tr.docChanged || explicit) && !isSessionValid(tr.state, session)))) {
			session = null;
		}
		if (session?.pendingOpenId && session.pendingOpenId === settled) {
			session = { ...session, pendingOpenId: undefined };
		}
		return session;
	},
});

export const getActiveCell = (state: EditorState) => state.field(activeCellField, false) ?? null;

export const tableRangeAt = (state: EditorState, pos: number) => {
	const session = getActiveCell(state);
	if (session && pos >= session.tableFrom && pos <= session.tableTo) {
		return { from: session.tableFrom, to: session.tableTo };
	}
	return findTableRange(state, pos);
};

export const tableSourceAt = (state: EditorState, pos: number) => {
	const range = tableRangeAt(state, pos);
	return range && readTableSource(state.doc, range);
};
