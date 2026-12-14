import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { EditorState, Range, StateField, Transaction } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { resolveTableSource } from '../../../utils/markdown/tableUtils';
import { activeCellField, cellRangeEffect, structuralTableEdit } from './activeCellState';
import { findTableAt, getTableEnd } from './tableSource';

type CreateTableWidget = (text: string, state: EditorState, previous?: WidgetType, reuseActiveDOM?: boolean)=> WidgetType;

const buildDecorations = (state: EditorState, createWidget: CreateTableWidget, previous: DecorationSet = Decoration.none, active: Range<Decoration> | null = null) => {
	// The text-based active range also covers parser lag.
	const ranges: Range<Decoration>[] = active ? [active] : [];
	syntaxTree(state).iterate({
		enter: node => {
			if (node.name !== 'TableHeader') return true;
			const headerLine = state.doc.lineAt(node.from);
			const to = getTableEnd(state.doc, headerLine);
			if (active && headerLine.from <= active.to && to >= active.from) return false;
			const text = state.doc.sliceString(headerLine.from, to);
			if (resolveTableSource(text)) {
				// Normalizing a table replaces its entire source, but its mapped block
				// still starts here. Carry its measurement through the DOM rebuild.
				const old = findDecorationAt(previous, headerLine.from);
				const widget = createWidget(text, state, old?.value.spec.widget);
				ranges.push(Decoration.replace({ widget, block: true }).range(headerLine.from, to));
			}
			return false;
		},
	});
	return Decoration.set(ranges, true);
};

const findDecorationAt = (decorations: DecorationSet, from: number) => {
	let found: Range<Decoration> | null = null;
	decorations.between(from, from, (decorationFrom, decorationTo, value) => {
		if (decorationFrom === from) found = value.range(decorationFrom, decorationTo);
	});
	return found as Range<Decoration> | null;
};

// The active table keeps its DOM (and the focused cell editor inside it) when every change
// is inside the active cell or entirely outside the table.
const activeDecoration = (decorations: DecorationSet, tr: Transaction, createWidget: CreateTableWidget) => {
	const before = tr.startState.field(activeCellField, false);
	const after = tr.state.field(activeCellField, false);
	if (!before || !after || tr.annotation(structuralTableEdit)) return null;
	if (tr.startState.readOnly !== tr.state.readOnly) return null;
	if (tr.changes.mapPos(before.tableFrom, 1) !== after.tableFrom) return null;

	const old = findDecorationAt(decorations, before.tableFrom);
	if (!old) return null;
	let safe = true;
	tr.changes.iterChangedRanges((fromA, toA) => {
		const inCell = fromA >= before.from && toA <= before.to;
		const outsideTable = toA < old.from || fromA > old.to;
		if (!inCell && !outsideTable) safe = false;
	});
	// Padding and delimiter changes leave the rendered cells intact, including on undo.
	const aligned = before.layoutId === after.layoutId && tr.effects.some(effect => effect.is(cellRangeEffect));
	if (!safe && !aligned) return null;

	const table = findTableAt(tr.state.doc, after.tableFrom);
	if (!table) return null;
	// Keep the focused DOM, but give CodeMirror the current text for equality checks.
	// Reusing the original widget would make undo to its initial text look unchanged.
	const widget = createWidget(table.text, tr.state, old.value.spec.widget, true);
	return Decoration.replace({ widget, block: true }).range(table.from, table.to);
};

const tableDecorationField = (createWidget: CreateTableWidget) => {
	const field = StateField.define<DecorationSet>({
		create: state => buildDecorations(state, createWidget),
		update(decorations, tr) {
			const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
			const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly;
			const settingsChanged = tr.startState.facet(editorSettingsFacet) !== tr.state.facet(editorSettingsFacet);
			if (!tr.docChanged && !treeChanged && !readOnlyChanged && !settingsChanged) return decorations;

			return buildDecorations(tr.state, createWidget, decorations.map(tr.changes), activeDecoration(decorations, tr, createWidget));
		},
		provide: f => [
			EditorView.decorations.from(f),
			EditorView.atomicRanges.of(view => view.state.field(f)),
		],
	});
	return field;
};

export default tableDecorationField;
