import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { EditorState, Range, StateField, Transaction } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { TableSource } from '../../../utils/markdown/tableUtils';
import { getActiveCell, cellRangeEffect, structuralTableEdit } from '../../../tables/activeCellState';
import { revealedTable } from './tableSearchExtension';
import { getTableRange, readActiveTable, readTableSource } from '../../../tables/tableSource';

type CreateTableWidget = (source: TableSource, state: EditorState, previous: WidgetType | undefined, reuseActiveDOM: boolean)=> WidgetType;

const buildDecorations = (state: EditorState, createWidget: CreateTableWidget, previous: DecorationSet, activeWidget: WidgetType | undefined) => {
	const ranges: Range<Decoration>[] = [];
	const revealed = state.field(revealedTable, false);
	const addTable = (source: TableSource, reuseDOM: boolean) => {
		// Even a whole-table replacement can reuse the previous measurement.
		const prev = reuseDOM ? activeWidget : findTableDecoration(previous, source.from, 'from')?.value.spec.widget;
		const widget = createWidget(source, state, prev, reuseDOM);
		ranges.push(Decoration.replace({ widget, block: true }).range(source.from, source.to));
	};

	// The mapped range remains available while the parser catches up.
	const session = getActiveCell(state);
	const active = session && readActiveTable(state.doc, session);
	if (active) addTable(active, !!activeWidget);
	syntaxTree(state).iterate({
		enter: node => {
			if (node.name !== 'Table') return true;
			if (active && node.from <= active.to && node.to >= active.from) return false;
			const range = getTableRange(state, node.node);
			if (range && range.from === revealed?.from) return false;
			const source = range && readTableSource(state.doc, range);
			if (source) addTable(source, false);
			return false;
		},
	});
	return Decoration.set(ranges, true);
};

export const findTableDecoration = (decorations: DecorationSet, pos: number, side: 'from' | 'to') => {
	let found: Range<Decoration> | null = null;
	decorations.between(pos, pos, (from, to, value) => {
		if (side === 'from' ? from === pos : to === pos) found = value.range(from, to);
	});
	return found as Range<Decoration> | null;
};

// The active table keeps its DOM (and the focused cell editor inside it) when every change
// is inside the active cell or entirely outside the table.
const canReuseActiveDOM = (tr: Transaction) => {
	const before = getActiveCell(tr.startState);
	const after = getActiveCell(tr.state);
	if (!before || !after || tr.annotation(structuralTableEdit)) return false;
	if (before.layoutId !== after.layoutId && tr.changes.mapPos(before.tableFrom, 1) !== after.tableFrom) return false;
	let safe = true;
	tr.changes.iterChangedRanges((fromA, toA) => {
		const inCell = fromA >= before.from && toA <= before.to;
		const outsideTable = toA < before.tableFrom || fromA > before.tableTo;
		if (!inCell && !outsideTable) safe = false;
	});
	// Padding and delimiter changes leave the rendered cells intact, including on undo.
	const aligned = before.layoutId === after.layoutId && tr.effects.some(effect => effect.is(cellRangeEffect));
	return safe || aligned;
};

const tableDecorationField = (createWidget: CreateTableWidget) => {
	const field = StateField.define<DecorationSet>({
		create: state => buildDecorations(state, createWidget, Decoration.none, undefined),
		update(decorations, tr) {
			const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
			const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly;
			const settingsChanged = tr.startState.facet(editorSettingsFacet) !== tr.state.facet(editorSettingsFacet);
			const revealChanged = tr.state.field(revealedTable, false) !== tr.startState.field(revealedTable, false);
			if (!revealChanged && !tr.docChanged && !treeChanged && !readOnlyChanged && !settingsChanged) return decorations;

			// An unpadded first cell can start at the widget boundary. Inserting
			// padding there moves the mapped decoration past the table start.
			const before = getActiveCell(tr.startState);
			const activeWidget = before && canReuseActiveDOM(tr)
				? findTableDecoration(decorations, before.tableFrom, 'from')?.value.spec.widget
				: undefined;
			return buildDecorations(tr.state, createWidget, decorations.map(tr.changes), activeWidget);
		},
		provide: f => [
			EditorView.decorations.from(f),
			EditorView.atomicRanges.of(view => view.state.field(f)),
		],
	});
	return field;
};

export default tableDecorationField;
