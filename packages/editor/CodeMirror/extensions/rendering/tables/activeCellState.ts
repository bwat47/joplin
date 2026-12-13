import { Annotation, EditorState, MapMode, StateEffect, StateField, Transaction } from '@codemirror/state';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { findTableAt, getCellRange } from './tableSource';

// All positions are absolute offsets into the root document. [from, to] is the editable range:
// the cell's text, including any edge spaces typed during this session.
export interface ActiveCellSession {
	tableFrom: number;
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
export const structuralTableEdit = Annotation.define<boolean>();

// Distances from the opening pipe survive edits to earlier rows and distinguish
// typed spaces from padding even when the Markdown itself is unchanged.
interface CellLayout {
	left: number;
	length: number;
}
export const layoutEffect = StateEffect.define<{ id: number; before: CellLayout; after: CellLayout }>();

export const hasCellLayout = (tr: Transaction, session: ActiveCellSession) => {
	return tr.effects.some(effect => effect.is(layoutEffect) && effect.value.id === session.layoutId);
};

const isLayout = (text: string) => /^[ \t]*$/.test(text);

const isSessionValid = (state: EditorState, session: ActiveCellSession) => {
	const table = findTableAt(state.doc, session.tableFrom);
	if (!table) return false;
	const cell = getCellRange(table, session.row, session.column);
	if (!cell || session.from > session.to) return false;
	// External edits can remove rows' padding or change the table shape.
	if (table.ranges.rows.some(row => row.cells.length !== table.ranges.columnCount)) return false;
	if (session.from <= cell.gapFrom || session.to >= cell.gapTo) return false;
	return isLayout(state.doc.sliceString(cell.gapFrom, session.from)) && isLayout(state.doc.sliceString(session.to, cell.gapTo));
};

export const mapSession = (session: ActiveCellSession, tr: Transaction): ActiveCellSession | null => {
	const tableFrom = tr.changes.mapPos(session.tableFrom, 1, MapMode.TrackDel);
	if (tableFrom === null) return null;

	let layout: CellLayout | null = null;
	let explicitRange: { from: number; to: number } | null = null;
	for (const effect of tr.effects) {
		if (effect.is(cellRangeEffect)) explicitRange = effect.value;
		if (effect.is(layoutEffect) && effect.value.id === session.layoutId) layout = effect.value.after;
	}
	if (layout) {
		const cell = findTableAt(tr.newDoc, tableFrom)?.ranges.rows[session.row]?.cells[session.column];
		if (!cell) return null;
		const from = cell.gapFrom + layout.left;
		return { ...session, tableFrom, from, to: from + layout.length };
	}
	if (explicitRange) return { ...session, tableFrom, ...explicitRange };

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
		return { ...session, tableFrom, from: tr.changes.mapPos(session.from, -1), to: tr.changes.mapPos(session.to, 1) };
	}
	if (replacesRange) return null;

	const from = tr.changes.mapPos(session.from, 1);
	const to = tr.changes.mapPos(session.to, -1);
	return to < from ? null : { ...session, tableFrom, from, to };
};

const getTableTo = (state: EditorState, tableFrom: number) => findTableAt(state.doc, tableFrom)?.to ?? tableFrom;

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
			if (selection.from < session.tableFrom || selection.to > getTableTo(tr.state, session.tableFrom)) session = null;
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
