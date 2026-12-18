import { EditorSelection, EditorState } from '@codemirror/state';
import { cellEncodingChanges, cellText, cellTextFilter } from './cellText';

describe('cellText', () => {
	test('decodes variable-width break tags, maps positions, and preserves untouched tag spellings on edit', () => {
		const doc = '| a<BR />b<br/>c |';
		const state = EditorState.create({ doc });
		const range = { from: 2, to: doc.length - 2 };
		const view = cellText(state, range);

		expect(view.text).toBe('a\nb\nc');
		// Root offsets after `<BR />` (length 6) and `<br/>` (length 5) map to after `\n` locally.
		expect(view.toLocal(range.from + 7, 1)).toBe(2);
		expect(view.toLocal(range.from + 13, 1)).toBe(4);
		expect(view.rootSelection(EditorSelection.range(2, 4)).main).toMatchObject({
			anchor: range.from + 7,
			head: range.from + 13,
		});

		const nested = EditorState.create({ doc: view.text });
		const tr = nested.update({
			changes: { from: 2, to: 3, insert: 'X\nY' },
			selection: EditorSelection.cursor(5),
		});
		const { changes, length, rootSelection } = view.encodeEdit(tr);
		const updated = state.update({ changes }).state;

		expect(updated.doc.toString()).toBe('| a<BR />X<br>Y<br/>c |');
		expect(length).toBe('a<BR />X<br>Y<br/>c'.length);
		// Cursor at end of 'X\nY' (local 5) maps just before the preserved `<br/>`.
		expect(rootSelection(tr.newSelection.main).main).toMatchObject({
			anchor: range.from + 'a<BR />X<br>Y'.length,
			head: range.from + 'a<BR />X<br>Y'.length,
		});
	});

	test('cellTextFilter escapes unescaped pipes and decodes pasted break tags in the nested editor', () => {
		let state = EditorState.create({ doc: 'a\\|b', extensions: [cellTextFilter] });
		state = state.update({ changes: { from: state.doc.length, insert: '|c<br/>d<BR>e' } }).state;
		expect(state.doc.toString()).toBe('a\\|b\\|c\nd\ne');
	});

	test('cellEncodingChanges encodes pipes and newlines while respecting backslash parity', () => {
		const text = 'a|b\\|c\\\\|d\ne';
		const state = EditorState.create({ doc: text });
		const updated = state.update({ changes: cellEncodingChanges(text) }).state;
		expect(updated.doc.toString()).toBe('a\\|b\\|c\\\\\\|d<br>e');
	});
});
