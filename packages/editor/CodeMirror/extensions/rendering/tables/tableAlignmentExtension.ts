import { ChangeSet, ChangeSpec, EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { alignColumn, normalizeAfterEdit } from '../../../utils/markdown/tableUtils';
import { needsTableSeparator, readActiveTable } from '../../../tables/tableSource';
import { ActiveCellSession, cellRangeEffect, changesInCell, getActiveCell, mapSession, openCellEffect, readSessionCell, selectionInCell, structuralTableEdit } from '../../../tables/activeCellState';

interface CellLayout {
	changes: ChangeSpec;
	activeFrom: number;
	tableTo?: number;
}

const layoutForEdit = (tr: Transaction, session: ActiveCellSession, active: ActiveCellSession): CellLayout | null => {
	if (session.needsNormalization) {
		const doc = tr.startState.doc;
		const source = readActiveTable(doc, session);
		if (!source) return null;
		const content = tr.newDoc.sliceString(active.from, active.to);
		// A root insert at an endpoint can fall outside the mapped range. Layout positions would then drift.
		if (content.length - (session.to - session.from) !== tr.newDoc.length - doc.length) return null;
		const layout = normalizeAfterEdit(source, session, content);
		if (layout.changes.length && needsTableSeparator(doc, source.to)) {
			layout.changes.push({ from: active.tableTo, to: active.tableTo, insert: '\n' });
		}
		return layout;
	}

	const resolved = readSessionCell(tr.newDoc, active);
	if (!resolved) return null;
	const { table, cell } = resolved;
	// Never consume non-layout text when the root changed an endpoint from outside.
	if (cell.contentFrom !== cell.contentTo && (active.from > cell.contentFrom || active.to < cell.contentTo)) return null;
	const { changes, leftPadding } = alignColumn(table, active);
	if (!changes.length) return null;

	const padding = ChangeSet.of(changes, tr.newDoc.length);
	const from = padding.mapPos(cell.gapFrom, -1) + leftPadding;
	return { changes: padding, activeFrom: from };
};

// Root commands and edits forwarded from the nested editor share this path. Append
// padding to the same transaction so the root history owns the entire edit.
const tableAlignmentExtension = EditorState.transactionFilter.of(tr => {
	const session = getActiveCell(tr.startState);
	if (!session || !tr.docChanged || tr.annotation(structuralTableEdit) || tr.effects.some(e => e.is(openCellEffect))) return tr;
	if (!changesInCell(tr.changes, session)) return tr;

	const active = mapSession(session, tr);
	if (!active) return tr;
	const selection = tr.newSelection.main;
	if (!selectionInCell(selection, active) || tr.newSelection.ranges.length !== 1) return tr;

	const layout = layoutForEdit(tr, session, active);
	if (!layout) return tr;
	const { changes, activeFrom, tableTo } = layout;
	const shift = activeFrom - active.from;
	return [tr, {
		sequential: true,
		changes,
		selection: EditorSelection.single(selection.anchor + shift, selection.head + shift),
		effects: cellRangeEffect.of({ from: activeFrom, to: active.to + shift, normalizedTableTo: tableTo }),
	}];
});

export default tableAlignmentExtension;
