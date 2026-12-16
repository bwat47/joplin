import { ChangeSet, EditorSelection, EditorState } from '@codemirror/state';
import { alignColumn } from '../../../utils/markdown/tableUtils';
import { cellRangeEffect, changesInCell, getActiveCell, mapSession, openCellEffect, readSessionCell, selectionInCell, structuralTableEdit } from '../../../tables/activeCellState';

// Root commands and edits forwarded from the nested editor share this path. Append
// padding to the same transaction so the root history owns the entire edit.
const tableAlignmentExtension = EditorState.transactionFilter.of(tr => {
	const session = getActiveCell(tr.startState);
	// Search opens cells without normalizing; padding one column would leave the table half-aligned.
	if (!session || session.unnormalized || !tr.docChanged || tr.annotation(structuralTableEdit) || tr.effects.some(e => e.is(openCellEffect))) return tr;
	if (!changesInCell(tr.changes, session)) return tr;

	const active = mapSession(session, tr);
	if (!active) return tr;
	const selection = tr.newSelection.main;
	if (!selectionInCell(selection, active) || tr.newSelection.ranges.length !== 1) return tr;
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

export default tableAlignmentExtension;
