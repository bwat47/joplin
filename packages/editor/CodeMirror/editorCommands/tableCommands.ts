// Table editing commands for the CodeMirror Markdown editor.
// These commands use the syntax tree to detect tables and manipulate them
// using the pure utility functions from tableUtils.ts.

import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { adjacentCell, cellAtPosition, tableFromSource, TableSource, addRow, addColumn, deleteRow, deleteColumn, resolveTableSource, Table } from '../utils/markdown/tableUtils';
import { getActiveCell, structuralTableEdit, tableSourceAt } from '../extensions/rendering/tables/activeCellState';
import { moveToAdjacentCell, replaceTable, serializeReplacement } from '../extensions/rendering/tables/cellCommands';

// ---------------------------------------------------------------------------
// Table context detection
// ---------------------------------------------------------------------------

export const getTableAtCursor = (state: EditorState) => tableSourceAt(state, state.selection.main.head);

export const getCellAtCursor = (state: EditorState, source: TableSource) => cellAtPosition(source, state.selection.main.head);

const getTableContext = (state: EditorState) => {
	const source = getTableAtCursor(state);
	const cell = source && getCellAtCursor(state, source);
	return source && cell ? { source, cell } : null;
};

// ---------------------------------------------------------------------------
// Table editing commands
// ---------------------------------------------------------------------------

// Replace the table in the document with a new table,
// and move the cursor to the specified cell in the same transaction.
// An active table cell editor follows the cursor to the target.
const replaceTableAndMoveCursor = (
	view: EditorView,
	source: TableSource,
	newTable: Table,
	targetRow: number,
	targetCol: number,
): boolean => {
	if (getActiveCell(view.state)) {
		return replaceTable(view, source, newTable, { row: targetRow, column: targetCol });
	}

	const { text, insert } = serializeReplacement(view.state.doc, source, newTable);
	const cellPos = resolveTableSource(text, source.from)?.rows[targetRow]?.cells[targetCol]?.contentFrom;
	view.dispatch({
		changes: { from: source.from, to: source.to, insert },
		selection: cellPos === undefined ? undefined : { anchor: cellPos },
		annotations: structuralTableEdit.of(true),
	});
	return true;
};

// Add a row below the current cursor position.
export const tableAddRow = (view: EditorView): boolean => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	// addRow uses body indices, so the header maps to -1.
	const newTable = addRow(tableFromSource(source), cell.row - 1);
	return replaceTableAndMoveCursor(view, source, newTable, cell.row + 1, 0);
};

// Add a column to the right of the current cursor position.
export const tableAddColumn = (view: EditorView): boolean => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	const newTable = addColumn(tableFromSource(source), cell.column);

	return replaceTableAndMoveCursor(view, source, newTable, cell.row, cell.column + 1);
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
		if (getActiveCell(view.state)) return replaceTable(view, source, null, null);
		view.dispatch({
			changes: { from: source.from, to: source.to, insert: '' },
		});
		return true;
	}

	const newTable = deleteRow(tableFromSource(source), cell.row - 1);
	if (!newTable) return false;

	// Move cursor to previous row or header
	const newRow = Math.min(cell.row, newTable.body.length);
	return replaceTableAndMoveCursor(view, source, newTable, newRow, cell.column);
};

// Delete the current column.
// Returns false (no-op) if it would delete the last column.
export const tableDeleteColumn = (view: EditorView): boolean => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	const newTable = deleteColumn(tableFromSource(source), cell.column);
	if (!newTable) return false;

	// Move cursor to previous column or stay at same position
	const newCol = Math.min(cell.column, newTable.header.cells.length - 1);
	return replaceTableAndMoveCursor(view, source, newTable, cell.row, newCol);
};

const moveTableCursor = (view: EditorView, direction: 1 | -1): boolean => {
	if (getActiveCell(view.state)) return moveToAdjacentCell(view, direction);
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	const target = adjacentCell(cell, source.columnCount, direction);
	if (!target) return false;
	if (target.row >= source.rows.length) {
		const table = tableFromSource(source);
		const newTable = addRow(table, table.body.length - 1);
		return replaceTableAndMoveCursor(view, source, newTable, target.row, target.column);
	}

	const cellPos = source.rows[target.row].cells[target.column]?.contentFrom;
	if (cellPos === undefined) return false;
	view.dispatch({ selection: { anchor: cellPos } });
	return true;
};

export const tableNextCell = (view: EditorView) => moveTableCursor(view, 1);
export const tablePreviousCell = (view: EditorView) => moveTableCursor(view, -1);
