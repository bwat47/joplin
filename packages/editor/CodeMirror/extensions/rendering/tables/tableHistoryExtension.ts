import { invertedEffects } from '@codemirror/commands';
import { EditorSelection, EditorState, StateEffect, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ActiveCellSession, cellRangeEffect, closeCellEffect, getActiveCell, openCellEffect, StructuralEdit, structuralTableEdit } from './activeCellState';
import { resolveTableSource } from '../../../utils/markdown/tableUtils';
import { nextOpenId } from './cellCommands';

interface CellSnapshot {
	session: ActiveCellSession;
	selection: EditorSelection;
}

interface CellHistory {
	target: CellSnapshot | null;
	inverse: CellSnapshot | null;
	structural: StructuralEdit;
}

const snapshot = (state: EditorState): CellSnapshot | null => {
	const session = getActiveCell(state);
	const selection = state.selection;
	if (!session || selection.main.from < session.from || selection.main.to > session.to) return null;
	return { session, selection };
};

// Store both endpoints. When reversing a whole-table replacement CodeMirror can
// otherwise map the redo cursor to the end of the inserted Markdown.
const restoreCell = StateEffect.define<CellHistory>({
	map(value, changes) {
		const shift = (cell: CellSnapshot | null) => {
			if (!cell) return null;
			const { session, selection } = cell;
			const tableFrom = changes.mapPos(session.tableFrom, 1);
			const delta = tableFrom - session.tableFrom;
			if (!delta) return cell;
			return {
				session: { ...session, tableFrom, tableTo: session.tableTo + delta, from: session.from + delta, to: session.to + delta },
				selection: EditorSelection.single(selection.main.anchor + delta, selection.main.head + delta),
			};
		};
		return { ...value, target: shift(value.target), inverse: shift(value.inverse) };
	},
});

const cellHistory = invertedEffects.of(tr => {
	if (!tr.docChanged) return [];
	const previous = tr.effects.filter(effect => effect.is(restoreCell));
	if (previous.length) {
		return previous.reverse().map(({ value: { target, inverse, structural } }) =>
			restoreCell.of({ target: inverse, inverse: target, structural }));
	}
	const structural = tr.annotation(structuralTableEdit) ?? false;
	const target = snapshot(tr.startState);
	if (!structural && !target) return [];
	const inverse = snapshot(tr.state);
	if (!structural) {
		if (!inverse) return [];
		let inside = true;
		tr.changes.iterChangedRanges((from, to) => {
			if (from < target.session.from || to > target.session.to) inside = false;
		});
		if (!inside && !tr.effects.some(effect => effect.is(cellRangeEffect))) return [];
	}
	return [restoreCell.of({ target, inverse, structural })];
});

export const historySelection = StateEffect.define<EditorSelection>();

// History skips transaction filters. An extender can still supply the scroll
// target before layout. The view synchronizes the selection after the update.
const restoreHistory = EditorState.transactionExtender.of((tr: Transaction) => {
	if (!tr.isUserEvent('undo') && !tr.isUserEvent('redo')) return null;
	// Grouped edits replay in reverse order. Only the last endpoint survives.
	const effect = [...tr.effects].reverse().find(effect => effect.is(restoreCell));
	if (!effect) {
		// Undoing an ordinary note edit from a cell returns to the root editor.
		if (getActiveCell(tr.startState) && tr.docChanged) return { effects: closeCellEffect.of(null) };
		return null;
	}
	const { target, structural } = effect.value;
	const annotations = structuralTableEdit.of(structural);
	if (!target) {
		// A hover button or menu can edit the table while the root cursor is
		// far away. Keep the control's row visible without reopening a cell.
		const effects: StateEffect<unknown>[] = [closeCellEffect.of(null)];
		if (typeof structural === 'object') {
			tr.changes.iterChangedRanges((_from, _to, start, end) => {
				const table = resolveTableSource(tr.newDoc.sliceString(start, end), start);
				const rows = table?.rows;
				const row = rows?.[Math.min(structural.row, rows.length - 1)];
				const cell = row?.cells[Math.min(structural.column, row.cells.length - 1)];
				effects.push(EditorView.scrollIntoView(cell?.contentFrom ?? start));
			});
		}
		return { annotations, effects };
	}

	const { session, selection } = target;
	if (session.tableTo > tr.newDoc.length) return null;
	const current = getActiveCell(tr.startState);
	const same = !structural && current?.layoutId === session.layoutId;
	const pendingOpenId = same ? current.pendingOpenId : nextOpenId();
	return {
		annotations,
		effects: [
			openCellEffect.of({ ...session, pendingOpenId }),
			cellRangeEffect.of({ from: session.from, to: session.to }),
			historySelection.of(selection),
			EditorView.scrollIntoView(selection.main.head),
		],
	};
});

export default [cellHistory, restoreHistory];
