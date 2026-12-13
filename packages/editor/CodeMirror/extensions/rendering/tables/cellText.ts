import { ChangeSet, EditorSelection, EditorState, SelectionRange, Text, Transaction } from '@codemirror/state';
import { findPipeEscapes } from '../../../utils/markdown/tableUtils';

export const cellBreakPattern = /<br[ \t]*\/?>/gi;

const breakChanges = (text: string) => {
	const changes = [];
	for (const match of text.matchAll(cellBreakPattern)) {
		changes.push({ from: match.index, to: match.index + match[0].length, insert: '\n' });
	}
	return changes;
};

// The nested editor keeps real line breaks locally. A tag can be spelled several ways, so
// map through the actual source instead of assuming a fixed width for every break.
export const cellText = (state: EditorState, range: { from: number; to: number }) => {
	const source = state.doc.slice(range.from, range.to);
	const decode = (text: Text) => ChangeSet.of(breakChanges(text.toString()), text.length);
	const rootSelection = (decoding: ChangeSet) => (selection: SelectionRange) => {
		const encoding = decoding.invertedDesc;
		return EditorSelection.single(range.from + encoding.mapPos(selection.anchor), range.from + encoding.mapPos(selection.head));
	};
	const current = decode(source);
	return {
		get text() {
			return current.apply(source).toString();
		},
		toLocal: (pos: number, side = -1) => current.mapPos(pos - range.from, side),
		rootSelection: rootSelection(current),
		// Map only the edited spans. Untouched <br/> and <BR> tags retain their spelling.
		encodeEdit: (tr: Transaction) => {
			const encoding = current.invertedDesc;
			const edits: { from: number; to: number; insert: string }[] = [];
			tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
				edits.push({ from: encoding.mapPos(from), to: encoding.mapPos(to), insert: inserted.toString().replace(/\n/g, '<br>') });
			});
			const next = ChangeSet.of(edits, source.length).apply(source);
			const changes = edits.map(({ from, to, insert }) => ({ from: range.from + from, to: range.from + to, insert }));
			return { changes, length: next.length, rootSelection: rootSelection(decode(next)) };
		},
	};
};

export const cellTextFilter = EditorState.transactionFilter.of(tr => {
	if (!tr.docChanged) return tr;
	const text = tr.newDoc.toString();
	const fixes = [...findPipeEscapes(text), ...breakChanges(text)];
	return fixes.length ? [tr, { changes: fixes, sequential: true }] : tr;
});
