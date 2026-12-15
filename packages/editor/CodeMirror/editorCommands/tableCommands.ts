// Table editing commands for the CodeMirror Markdown editor.
// These commands detect tables via the syntax tree and manipulate them with
// tableUtils.ts, coordinating with the rendered table cell editor when active.

import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { adjacentCell, cellAtPosition, CellLocation, tableFromSource, TableSource, addRow, addColumn, deleteRow, deleteColumn, Table } from '../utils/markdown/tableUtils';
import { getActiveCell, tableSourceAt } from '../extensions/rendering/tables/activeCellState';
import { appendRowToSource, clampCellTarget, moveToAdjacentCell, replaceTable } from '../extensions/rendering/tables/cellCommands';

// ---------------------------------------------------------------------------
// Table context detection
// ---------------------------------------------------------------------------

export const getTableAtCursor = (state: EditorState) => tableSourceAt(state, state.selection.main.head);

export const getCellAtCursor = (state: EditorState, source: TableSource) => cellAtPosition(source, state.selection.main.head, 'ignore');

const getTableContext = (state: EditorState) => {
	const source = getTableAtCursor(state);
	const cell = source && getCellAtCursor(state, source);
	return source && cell ? { source, cell } : null;
};

// ---------------------------------------------------------------------------
// Table editing commands
// ---------------------------------------------------------------------------

// An active table cell editor follows the cursor to the target.
const replaceTableAndMoveCursor = (
	view: EditorView,
	source: TableSource,
	newTable: Table | null,
	target: CellLocation | null,
) => {
	return replaceTable(view, source, newTable, target, null, !!getActiveCell(view.state));
};

// Add a row below the current cursor position.
export const tableAddRow = (view: EditorView): boolean => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	// addRow uses body indices, so the header maps to -1.
	const newTable = addRow(tableFromSource(source), cell.row - 1);
	return replaceTableAndMoveCursor(view, source, newTable, { row: cell.row + 1, column: 0 });
};

// Add a column to the right of the current cursor position.
export const tableAddColumn = (view: EditorView): boolean => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	const newTable = addColumn(tableFromSource(source), cell.column);

	return replaceTableAndMoveCursor(view, source, newTable, { row: cell.row, column: cell.column + 1 });
};

// Delete the current row.
// If the cursor is on the header row, the entire table is deleted.
// If deleting the row would leave no body rows, the table is still valid (header only).
export const tableDeleteRow = (view: EditorView): boolean => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	if (cell.row === 0) {
		// Delete entire table when on header row
		return replaceTableAndMoveCursor(view, source, null, null);
	}

	const newTable = deleteRow(tableFromSource(source), cell.row - 1);
	if (!newTable) return false;

	// Move cursor to previous row or header
	const target = clampCellTarget(newTable, cell.row, cell.column);
	return replaceTableAndMoveCursor(view, source, newTable, target);
};

// Delete the current column.
// If deleting the last column, the entire table is deleted.
export const tableDeleteColumn = (view: EditorView): boolean => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	if (source.columnCount <= 1) {
		return replaceTableAndMoveCursor(view, source, null, null);
	}

	const newTable = deleteColumn(tableFromSource(source), cell.column);
	if (!newTable) return false;

	// Move cursor to previous column or stay at same position
	const target = clampCellTarget(newTable, cell.row, cell.column);
	return replaceTableAndMoveCursor(view, source, newTable, target);
};

const moveTableCursor = (view: EditorView, direction: 1 | -1) => {
	if (getActiveCell(view.state)) return moveToAdjacentCell(view, direction);
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	const target = adjacentCell(cell, source.columnCount, direction);
	if (!target) return false;
	if (target.row >= source.rows.length) {
		return replaceTableAndMoveCursor(view, source, appendRowToSource(source), target);
	}

	const cellPos = source.rows[target.row].cells[target.column]?.contentFrom;
	if (cellPos === undefined) return false;
	view.dispatch({ selection: { anchor: cellPos } });
	return true;
};

export const tableNextCell = (view: EditorView) => moveTableCursor(view, 1);
export const tablePreviousCell = (view: EditorView) => moveTableCursor(view, -1);
