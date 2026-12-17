import { EditorSelection, EditorState } from '@codemirror/state';
import { normalizeAfterEdit } from '../../../utils/markdown/tableUtils';
import { needsTableSeparator, readActiveTable } from '../../../tables/tableSource';
import { cellRangeEffect, changesInCell, getActiveCell, mapSession, openCellEffect, selectionInCell, structuralTableEdit } from '../../../tables/activeCellState';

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

	const doc = tr.startState.doc;
	const source = readActiveTable(doc, session);
	if (!source) return tr;
	const content = tr.newDoc.sliceString(active.from, active.to);
	// A root insert at an endpoint can fall outside the mapped range. Layout positions would then drift.
	if (content.length - (session.to - session.from) !== tr.newDoc.length - doc.length) return tr;

	const { changes, activeFrom, tableTo } = normalizeAfterEdit(source, session, content);
	if (!changes.length) return tr;
	if (needsTableSeparator(doc, source.to)) {
		changes.push({ from: active.tableTo, to: active.tableTo, insert: '\n' });
	}
	const shift = activeFrom - active.from;
	return [tr, {
		sequential: true,
		changes,
		selection: EditorSelection.single(selection.anchor + shift, selection.head + shift),
		effects: cellRangeEffect.of({ from: activeFrom, to: active.to + shift, normalizedTableTo: tableTo }),
	}];
});

export default tableAlignmentExtension;
