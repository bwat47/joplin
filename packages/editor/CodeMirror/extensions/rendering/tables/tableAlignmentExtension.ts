import { invertedEffects } from '@codemirror/commands';
import { ChangeSet, EditorSelection, EditorState } from '@codemirror/state';
import alignColumn from '../../../utils/markdown/tableAlignment';
import { getActiveCell, layoutEffect, mapSession, openCellEffect, structuralTableEdit } from './activeCellState';
import { findTableAt } from './tableSource';

// Root commands and edits forwarded from the nested editor share this path. Append
// padding to the same transaction so the root history owns the entire edit.
const alignEdit = EditorState.transactionFilter.of(tr => {
	const session = getActiveCell(tr.startState);
	if (!session || !tr.docChanged || tr.annotation(structuralTableEdit) || tr.effects.some(e => e.is(openCellEffect))) return tr;
	let inside = true;
	tr.changes.iterChangedRanges((from, to) => {
		if (from < session.from || to > session.to) inside = false;
	});
	if (!inside) return tr;

	const active = mapSession(session, tr);
	if (!active) return tr;
	const selection = tr.newSelection.main;
	if (selection.from < active.from || selection.to > active.to || tr.newSelection.ranges.length !== 1) return tr;
	const table = findTableAt(tr.newDoc, active.tableFrom);
	if (!table || table.ranges.rows.some(row => row.cells.length !== table.ranges.columnCount)) return tr;
	const { rows, delimiter } = table.ranges;
	const cell = rows[active.row]?.cells[active.column];
	if (!cell || active.from <= cell.gapFrom || active.to >= cell.gapTo) return tr;
	// Never consume non-layout text when the root changed an endpoint from outside.
	if (cell.contentFrom !== cell.contentTo && (active.from > cell.contentFrom || active.to < cell.contentTo)) return tr;
	const marker = delimiter.cells[active.column];
	const { changes, leftPadding } = alignColumn(table.ranges, active, tr.newDoc.sliceString(marker.contentFrom, marker.contentTo));
	if (!changes.length) return tr;

	const padding = ChangeSet.of(changes, tr.newDoc.length);
	const from = padding.mapPos(cell.gapFrom, -1) + leftPadding;
	const shift = from - active.from;
	return [tr, {
		sequential: true,
		changes: padding,
		selection: EditorSelection.single(selection.anchor + shift, selection.head + shift),
		effects: layoutEffect.of({
			id: session.layoutId,
			before: { left: session.from - cell.gapFrom, length: session.to - session.from },
			after: { left: leftPadding, length: active.to - active.from },
		}),
	}];
});

// History bypasses transaction filters. Reverse grouped edits in the opposite order.
const layoutHistory = invertedEffects.of(tr => {
	const effects = [];
	for (const effect of tr.effects) {
		if (effect.is(layoutEffect)) {
			const { id, before, after } = effect.value;
			effects.push(layoutEffect.of({ id, before: after, after: before }));
		}
	}
	return effects.reverse();
});

export default [alignEdit, layoutHistory];
