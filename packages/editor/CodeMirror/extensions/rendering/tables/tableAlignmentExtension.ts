import { ChangeSet, EditorSelection, EditorState } from '@codemirror/state';
import alignColumn from '../../../utils/markdown/tableAlignment';
import { cellRangeEffect, getActiveCell, mapSession, openCellEffect, readSessionCell, structuralTableEdit } from './activeCellState';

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
	const resolved = readSessionCell(tr.newDoc, active);
	if (!resolved) return tr;
	const { table, cell } = resolved;
	// Never consume non-layout text when the root changed an endpoint from outside.
	if (cell.contentFrom !== cell.contentTo && (active.from > cell.contentFrom || active.to < cell.contentTo)) return tr;
	const marker = table.delimiter.cells[active.column];
	const { changes, leftPadding } = alignColumn(table, active, tr.newDoc.sliceString(marker.contentFrom, marker.contentTo));
	if (!changes.length) return tr;

	const padding = ChangeSet.of(changes, tr.newDoc.length);
	const from = padding.mapPos(cell.gapFrom, -1) + leftPadding;
	const shift = from - active.from;
	return [tr, {
		sequential: true,
		changes: padding,
		selection: EditorSelection.single(selection.anchor + shift, selection.head + shift),
		effects: cellRangeEffect.of({ from, to: from + active.to - active.from }),
	}];
});

export default alignEdit;
