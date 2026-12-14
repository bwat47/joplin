// Table editing commands for the CodeMirror Markdown editor.
// These commands use the syntax tree to detect tables and manipulate them
// using the pure utility functions from tableUtils.ts.

import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { parseTable, serializeTable, addRow, addColumn, deleteRow, deleteColumn, resolveTableSource } from '../utils/markdown/tableUtils';
import { getActiveCell, structuralTableEdit } from '../extensions/rendering/tables/activeCellState';
import { moveToAdjacentCell, replaceTable } from '../extensions/rendering/tables/cellCommands';
import { findTableAt } from '../extensions/rendering/tables/tableSource';

// ---------------------------------------------------------------------------
// Table context detection
// ---------------------------------------------------------------------------

interface TableRange {
	// Start position of the table in the document
	from: number;
	// End position of the table in the document
	to: number;
	// Raw table text
	text: string;
}

interface CellLocation {
	// Row index (0 = header, 1+ = body rows)
	row: number;
	// Column index (0-based)
	col: number;
}

// Find the full table range if the cursor is inside a table.
// Walks up the syntax tree to find TableHeader, TableRow, or TableDelimiter,
// then expands to cover the entire table.
export const getTableRangeAtCursor = (state: EditorState): TableRange | null => {
	const pos = state.selection.main.head;
	const tree = syntaxTree(state);
	let node = tree.resolveInner(pos, -1);

	// Walk up to find a table-related node
	while (node) {
		if (node.name === 'Table') break;
		if (node.name === 'TableHeader' || node.name === 'TableRow' || node.name === 'TableDelimiter') {
			// Go to parent Table node
			if (node.parent && node.parent.name === 'Table') {
				node = node.parent;
				break;
			}
		}
		if (!node.parent || node.parent.name === 'Document') return null;
		node = node.parent;
	}

	if (node.name !== 'Table') return null;

	return {
		from: node.from,
		to: node.to,
		text: state.doc.sliceString(node.from, node.to),
	};
};

// Determine which cell (row, col) the cursor is in within a table.
// Row 0 = header row, row 1+ = body rows (skipping the delimiter row).
// A cursor on a delimiter belongs to the cell before it.
export const getCellAtCursor = (state: EditorState, tableRange: TableRange): CellLocation | null => {
	const pos = state.selection.main.head;
	const ranges = resolveTableSource(tableRange.text, tableRange.from);
	const rowIndex = ranges?.rows.findIndex(row => pos >= row.lineFrom && pos <= row.lineTo) ?? -1;
	if (!ranges || rowIndex < 0) return null;

	const cells = ranges.rows[rowIndex].cells;
	const col = cells.findIndex(cell => pos <= cell.gapTo);
	return { row: rowIndex, col: Math.min(col < 0 ? cells.length - 1 : col, ranges.columnCount - 1) };
};

// Find the document offset for the content of a specific cell. Edge padding is
// layout, so this is the start of the cell's text.
const getCellContentPosition = (
	tableRange: TableRange,
	row: number,
	col: number,
): number | null => {
	const cell = resolveTableSource(tableRange.text, tableRange.from)?.rows[row]?.cells[col];
	return cell ? cell.contentFrom : null;
};

// Get the total number of rows and columns in a table.
const getTableDimensions = (tableRange: TableRange): { rows: number; cols: number } | null => {
	const table = parseTable(tableRange.text);
	if (!table) return null;

	return {
		rows: 1 + table.body.length, // header + body rows
		cols: table.header.cells.length,
	};
};

// ---------------------------------------------------------------------------
// Table editing commands
// ---------------------------------------------------------------------------

// Replace the table text in the document with new table text,
// and move the cursor to the specified cell in the same transaction.
// An active table cell editor follows the cursor to the target.
const replaceTableAndMoveCursor = (
	view: EditorView,
	tableRange: TableRange,
	newTableText: string,
	targetRow: number,
	targetCol: number,
): boolean => {
	if (getActiveCell(view.state)) {
		const table = parseTable(newTableText);
		const source = findTableAt(view.state.doc, tableRange.from);
		if (table && source) return replaceTable(view, source, table, { row: targetRow, column: targetCol });
	}

	const newRange: TableRange = { from: tableRange.from, to: tableRange.from + newTableText.length, text: newTableText };
	const cellPos = getCellContentPosition(newRange, targetRow, targetCol);
	view.dispatch({
		changes: { from: tableRange.from, to: tableRange.to, insert: newTableText },
		selection: cellPos === null ? undefined : { anchor: cellPos },
		annotations: structuralTableEdit.of(true),
	});
	return true;
};

// Add a row below the current cursor position.
export const tableAddRow = (view: EditorView): boolean => {
	const tableRange = getTableRangeAtCursor(view.state);
	if (!tableRange) return false;

	const table = parseTable(tableRange.text);
	if (!table) return false;

	const cell = getCellAtCursor(view.state, tableRange);
	if (!cell) return false;

	// Determine which body row to insert after
	// row 0 = header → insert at body index 0 (afterIndex = -1)
	// row 1 = first body row → insert after body index 0
	const bodyRowIndex = cell.row === 0 ? -1 : cell.row - 1;
	const newTable = addRow(table, bodyRowIndex);
	const newText = serializeTable(newTable);

	// Move cursor to the new row
	const newRowIndex = cell.row === 0 ? 1 : cell.row + 1;
	return replaceTableAndMoveCursor(view, tableRange, newText, newRowIndex, 0);
};

// Add a column to the right of the current cursor position.
export const tableAddColumn = (view: EditorView): boolean => {
	const tableRange = getTableRangeAtCursor(view.state);
	if (!tableRange) return false;

	const table = parseTable(tableRange.text);
	if (!table) return false;

	const cell = getCellAtCursor(view.state, tableRange);
	if (!cell) return false;

	const newTable = addColumn(table, cell.col);
	const newText = serializeTable(newTable);

	return replaceTableAndMoveCursor(view, tableRange, newText, cell.row, cell.col + 1);
};

// Delete the current row.
// If the cursor is on the header row, the entire table is deleted.
// If deleting the row would leave no body rows, the table is still valid (header only).
export const tableDeleteRow = (view: EditorView): boolean => {
	const tableRange = getTableRangeAtCursor(view.state);
	if (!tableRange) return false;

	const table = parseTable(tableRange.text);
	if (!table) return false;

	const cell = getCellAtCursor(view.state, tableRange);
	if (!cell) return false;

	if (cell.row === 0) {
		// Delete entire table when on header row
		const source = getActiveCell(view.state) && findTableAt(view.state.doc, tableRange.from);
		if (source) return replaceTable(view, source, null, null);
		view.dispatch({
			changes: { from: tableRange.from, to: tableRange.to, insert: '' },
		});
		return true;
	}

	const bodyRowIndex = cell.row - 1;
	const newTable = deleteRow(table, bodyRowIndex);
	if (!newTable) return false;

	const newText = serializeTable(newTable);

	// Move cursor to previous row or header
	const newRow = Math.min(cell.row, newTable.body.length);
	return replaceTableAndMoveCursor(view, tableRange, newText, newRow, cell.col);
};

// Delete the current column.
// Returns false (no-op) if it would delete the last column.
export const tableDeleteColumn = (view: EditorView): boolean => {
	const tableRange = getTableRangeAtCursor(view.state);
	if (!tableRange) return false;

	const table = parseTable(tableRange.text);
	if (!table) return false;

	const cell = getCellAtCursor(view.state, tableRange);
	if (!cell) return false;

	const newTable = deleteColumn(table, cell.col);
	if (!newTable) return false;

	const newText = serializeTable(newTable);

	// Move cursor to previous column or stay at same position
	const newCol = Math.min(cell.col, newTable.header.cells.length - 1);
	return replaceTableAndMoveCursor(view, tableRange, newText, cell.row, newCol);
};

// Move the cursor to the next cell (Tab behavior).
// If at the last cell of the last row, add a new row.
export const tableNextCell = (view: EditorView): boolean => {
	if (getActiveCell(view.state)) return moveToAdjacentCell(view, 1);
	const tableRange = getTableRangeAtCursor(view.state);
	if (!tableRange) return false;

	const dims = getTableDimensions(tableRange);
	if (!dims) return false;

	const cell = getCellAtCursor(view.state, tableRange);
	if (!cell) return false;

	let nextRow = cell.row;
	let nextCol = cell.col + 1;

	if (nextCol >= dims.cols) {
		nextCol = 0;
		nextRow++;
	}

	// If we've gone past the last row, add a new row
	if (nextRow >= dims.rows) {
		const table = parseTable(tableRange.text);
		if (!table) return false;

		const newTable = addRow(table, table.body.length - 1);
		const newText = serializeTable(newTable);
		return replaceTableAndMoveCursor(view, tableRange, newText, nextRow, 0);
	}

	// Move cursor to the target cell
	const cellPos = getCellContentPosition(tableRange, nextRow, nextCol);
	if (cellPos === null) return false;

	view.dispatch({
		selection: { anchor: cellPos, head: cellPos },
	});
	return true;
};

// Move the cursor to the previous cell (Shift+Tab behavior).
export const tablePreviousCell = (view: EditorView): boolean => {
	if (getActiveCell(view.state)) return moveToAdjacentCell(view, -1);
	const tableRange = getTableRangeAtCursor(view.state);
	if (!tableRange) return false;

	const dims = getTableDimensions(tableRange);
	if (!dims) return false;

	const cell = getCellAtCursor(view.state, tableRange);
	if (!cell) return false;

	let prevRow = cell.row;
	let prevCol = cell.col - 1;

	if (prevCol < 0) {
		prevRow--;
		prevCol = dims.cols - 1;
	}

	// Can't go before the first cell of the header
	if (prevRow < 0) return false;

	const cellPos = getCellContentPosition(tableRange, prevRow, prevCol);
	if (cellPos === null) return false;

	view.dispatch({
		selection: { anchor: cellPos, head: cellPos },
	});
	return true;
};
