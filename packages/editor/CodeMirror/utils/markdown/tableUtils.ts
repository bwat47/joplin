// Pure utility functions for parsing and manipulating Markdown tables.
// No CodeMirror dependencies — all operations work on plain strings.

interface TableCell {
	content: string;
}

interface TableRow {
	cells: TableCell[];
}

export enum ColumnAlignment {
	Left = 'left',
	Right = 'right',
	Center = 'center',
	None = 'none',
}

export interface Table {
	header: TableRow;
	alignments: ColumnAlignment[];
	body: TableRow[];
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

// Check if a pipe at position `i` in `text` is unescaped.
// A pipe is escaped if preceded by an odd number of backslashes.
const isUnescapedPipe = (text: string, i: number): boolean => {
	if (text[i] !== '|') return false;
	let backslashes = 0;
	let j = i - 1;
	while (j >= 0 && text[j] === '\\') {
		backslashes++;
		j--;
	}
	return backslashes % 2 === 0;
};

// ---------------------------------------------------------------------------
// Source ranges
// ---------------------------------------------------------------------------

// Offsets into the original source. `gap` is everything between two delimiters (or the line
// edge when there is no outer pipe). `content` excludes edge spaces and tabs, which are layout.
// An all-padding gap has a collapsed content range just after its first padding character.
interface CellSourceRange {
	gapFrom: number;
	gapTo: number;
	contentFrom: number;
	contentTo: number;
}

interface RowSourceRange {
	lineFrom: number;
	lineTo: number;
	// A ragged row has fewer cells than the table has columns. Missing cells have no range.
	cells: CellSourceRange[];
}

export interface CellLocation {
	row: number;
	column: number;
}

export interface TextRange {
	from: number;
	to: number;
}

export interface TextEdit {
	from: number;
	to: number;
	insert: string;
}

export interface TableSource {
	from: number;
	to: number;
	text: string;
	// Row 0 is the header. The delimiter row is skipped.
	rows: RowSourceRange[];
	delimiter: RowSourceRange;
	columnCount: number;
}

const isLayoutChar = (c: string) => c === ' ' || c === '\t';

const makeCellRange = (line: string, gapFrom: number, gapTo: number, offset: number) => {
	let contentFrom = gapFrom;
	let contentTo = gapTo;
	while (contentFrom < contentTo && isLayoutChar(line[contentFrom])) contentFrom++;
	while (contentTo > contentFrom && isLayoutChar(line[contentTo - 1])) contentTo--;
	if (contentFrom === contentTo) {
		contentFrom = contentTo = gapTo > gapFrom ? gapFrom + 1 : gapFrom;
	}
	return {
		gapFrom: gapFrom + offset,
		gapTo: gapTo + offset,
		contentFrom: contentFrom + offset,
		contentTo: contentTo + offset,
	};
};

const splitRowSource = (line: string, offset: number) => {
	let start = 0;
	while (start < line.length && isLayoutChar(line[start])) start++;
	let end = line.length;
	while (end > start && isLayoutChar(line[end - 1])) end--;

	const hasLeadingPipe = line[start] === '|';
	const hasTrailingPipe = end - 1 > (hasLeadingPipe ? start : start - 1) && isUnescapedPipe(line, end - 1);
	const firstGapFrom = hasLeadingPipe ? start + 1 : 0;
	const lastGapTo = hasTrailingPipe ? end - 1 : line.length;

	const cells: CellSourceRange[] = [];
	let gapFrom = firstGapFrom;
	for (let i = firstGapFrom; i < lastGapTo; i++) {
		if (isUnescapedPipe(line, i)) {
			cells.push(makeCellRange(line, gapFrom, i, offset));
			gapFrom = i + 1;
		}
	}
	cells.push(makeCellRange(line, gapFrom, lastGapTo, offset));
	return cells;
};

export const resolveTableSource = (text: string, offset: number) => {
	const rows: RowSourceRange[] = [];
	let lineFrom = offset;
	let delimiter: RowSourceRange | null = null;
	let columnCount = 0;
	const lines = text.split('\n');
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim().length === 0) return null;
		const lineTo = lineFrom + line.length;
		const cells = splitRowSource(line, lineFrom);
		if (i === 1 && (!isDelimiterRow(line) || cells.length !== columnCount)) {
			return null;
		}
		// The header and delimiter must agree, but body rows may add columns.
		columnCount = Math.max(columnCount, cells.length);
		const row = { lineFrom, lineTo, cells };
		if (i === 1) delimiter = row;
		else rows.push(row);
		lineFrom = lineTo + 1;
	}
	return delimiter ? { from: offset, to: offset + text.length, text, rows, columnCount, delimiter } : null;
};

const clampCellTarget = (table: Table, row: number, column: number) => ({
	row: Math.max(0, Math.min(row, table.body.length)),
	column: Math.max(0, Math.min(column, table.header.cells.length - 1)),
});

// Return null before the first cell. Moving past the last cell targets the start
// of the next row so the caller can append it or exit the table.
export const adjacentCell = (cell: CellLocation, columnCount: number, direction: 1 | -1) => {
	const index = cell.row * columnCount + cell.column + direction;
	if (index < 0) return null;
	return { row: Math.floor(index / columnCount), column: index % columnCount };
};

// Positions are absolute. A cursor on a separating pipe belongs to the preceding cell.
export const cellAtPosition = (source: TableSource, pos: number, delimiterRow: 'ignore' | 'header') => {
	const containsPosition = (line: RowSourceRange) => pos >= line.lineFrom && pos <= line.lineTo;
	const inDelimiter = containsPosition(source.delimiter);
	if (inDelimiter && delimiterRow === 'ignore') return null;

	const row = inDelimiter ? 0 : source.rows.findIndex(containsPosition);
	if (row < 0) return null;
	const { cells } = inDelimiter ? source.delimiter : source.rows[row];
	const column = cells.findIndex(cell => pos <= cell.gapTo);
	return { row, column: column < 0 ? cells.length - 1 : column };
};

// Unescaped pipes would split the cell when written to the Markdown source.
export const findPipeEscapes = (text: string) => {
	const fixes: TextEdit[] = [];
	for (let i = 0; i < text.length; i++) {
		if (isUnescapedPipe(text, i)) fixes.push({ from: i, to: i, insert: '\\' });
	}
	return fixes;
};

// Parse a delimiter cell (e.g. "---", ":---", "---:", ":---:") into a ColumnAlignment.
const parseAlignment = (cell: string): ColumnAlignment => {
	const trimmed = cell.trim();
	const left = trimmed.startsWith(':');
	const right = trimmed.endsWith(':');

	if (left && right) return ColumnAlignment.Center;
	if (right) return ColumnAlignment.Right;
	if (left) return ColumnAlignment.Left;
	return ColumnAlignment.None;
};

// Check whether a line looks like a table delimiter row.
// A delimiter row contains only pipes, dashes, colons, and whitespace.
const isDelimiterRow = (line: string): boolean => {
	const trimmed = line.trim();
	// Must contain at least one dash
	if (!trimmed.includes('-')) return false;
	// Must only contain valid delimiter characters
	return /^[|\-:\s]+$/.test(trimmed);
};

// Parse a Markdown table string into a structured Table object.
// Returns null if the text is not a valid Markdown table.
//
// Expected format:
//   | Header1 | Header2 |
//   |---------|---------|
//   | Cell1   | Cell2   |
export const parseTable = (text: string): Table | null => {
	const source = resolveTableSource(text, 0);
	return source && tableFromSource(source);
};

const cellContent = (source: TableSource, cell: CellSourceRange) =>
	source.text.slice(cell.contentFrom - source.from, cell.contentTo - source.from);

export const tableFromSource = (source: TableSource) => {
	const { rows, columnCount, delimiter } = source;

	// Pad the rendered table to its widest row without changing the source until
	// a cell is edited. Extra body cells get empty headers and default alignment.
	const [header, ...body] = rows.map(row => {
		const cells = row.cells.map(cell => ({ content: cellContent(source, cell) }));
		while (cells.length < columnCount) cells.push({ content: '' });
		return { cells };
	});
	const alignments = delimiter.cells.map(cell => parseAlignment(cellContent(source, cell)));
	while (alignments.length < columnCount) alignments.push(ColumnAlignment.None);
	return { header, alignments, body };
};

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

// Compute the display width of each column based on the widest cell content.
// Minimum width is 3 (for the delimiter "---").
const computeColumnWidths = (table: Table): number[] => {
	const colCount = table.header.cells.length;
	const widths: number[] = new Array(colCount).fill(3);

	for (let col = 0; col < colCount; col++) {
		widths[col] = Math.max(widths[col], table.header.cells[col].content.length);
		for (const row of table.body) {
			if (col < row.cells.length) {
				widths[col] = Math.max(widths[col], row.cells[col].content.length);
			}
		}
	}

	return widths;
};

// Includes the required space next to each pipe.
const cellPadding = (length: number, width: number, alignment: ColumnAlignment) => {
	const extra = width - length;
	const left = alignment === ColumnAlignment.Right ? extra : alignment === ColumnAlignment.Center ? Math.floor(extra / 2) : 0;
	return { left: 1 + left, right: 1 + extra - left };
};

// Build a delimiter string for a column, e.g. "---", ":---", "---:", ":---:"
const buildDelimiter = (width: number, alignment: ColumnAlignment): string => {
	switch (alignment) {
	case ColumnAlignment.Left:
		return `:${'-'.repeat(width - 1)}`;
	case ColumnAlignment.Right:
		return `${'-'.repeat(width - 1)}:`;
	case ColumnAlignment.Center:
		return `:${'-'.repeat(width - 2)}:`;
	default:
		return '-'.repeat(width);
	}
};

// Serialize a row of cells into a Markdown table line.
const serializeRow = (cells: TableCell[], widths: number[], alignments: ColumnAlignment[]): string => {
	const parts = cells.map((cell, i) => {
		const { left, right } = cellPadding(cell.content.length, widths[i], alignments[i]);
		return ' '.repeat(left) + cell.content + ' '.repeat(right);
	});
	return `|${parts.join('|')}|`;
};

const serializeDelimiter = (widths: number[], alignments: ColumnAlignment[]) => {
	const parts = widths.map((width, i) => ` ${buildDelimiter(width, alignments[i])} `);
	return `|${parts.join('|')}|`;
};

// Convert a Table object back into a Markdown table string.
// Columns are padded to align pipes.
export const serializeTable = (table: Table): string => {
	const widths = computeColumnWidths(table);
	const lines: string[] = [];

	// Header row
	lines.push(serializeRow(table.header.cells, widths, table.alignments));

	// Delimiter row
	lines.push(serializeDelimiter(widths, table.alignments));

	// Body rows
	for (const row of table.body) {
		lines.push(serializeRow(row.cells, widths, table.alignments));
	}

	return lines.join('\n');
};

interface EditedCell {
	row: number;
	column: number;
	from: number;
	to: number;
}

// Use the original cell boundaries: deleting an outer cell or typing a backslash
// next to a pipe can make the intermediate Markdown parse as a different table.
// Emit only layout changes, in coordinates after the content edit.
export const normalizeAfterEdit = (source: TableSource, active: EditedCell, content: string) => {
	const table = tableFromSource(source);
	const rows = [table.header, ...table.body];
	const edited = rows[active.row].cells[active.column];
	const contentDelta = content.length - (active.to - active.from);
	edited.content = content;
	const widths = computeColumnWidths(table);
	const changes: TextEdit[] = [];
	let shift = 0;
	let paddingDelta = 0;
	let activeFrom = 0;

	const layout = (from: number, to: number, insert: string) => {
		if (source.text.slice(from - source.from, to - source.from) === insert) return;
		changes.push({ from: from + shift, to: to + shift, insert });
		paddingDelta += insert.length - (to - from);
	};

	for (const [row, line] of source.rows.entries()) {
		let pos = line.lineFrom;
		let gap = '|';
		for (const [column, cell] of rows[row].cells.entries()) {
			const { left, right } = cellPadding(cell.content.length, widths[column], table.alignments[column]);
			gap += ' '.repeat(left);
			// Missing cells contribute only layout until we reach the edited cell or line end.
			const range = line.cells[column];
			if (cell === edited) {
				layout(pos, active.from, gap);
				activeFrom = active.from + paddingDelta;
				shift = contentDelta;
				pos = active.to;
				gap = '';
			} else if (range) {
				layout(pos, range.contentFrom, gap);
				pos = range.contentTo;
				gap = '';
			}
			gap += `${' '.repeat(right)}|`;
		}
		layout(pos, line.lineTo, gap);
		if (row === 0) {
			layout(source.delimiter.lineFrom, source.delimiter.lineTo, serializeDelimiter(widths, table.alignments));
		}
	}
	return { changes, activeFrom, tableTo: source.to + contentDelta + paddingDelta };
};

// All positions refer to the document after the content edit, before adjusting padding.
// Only the active cell owns its typed edge spaces. Other cells use their parsed bounds.
export const alignColumn = (source: TableSource, active: EditedCell) => {
	const { column, row } = active;
	const delimiter = source.delimiter.cells[column];
	if (!delimiter || source.rows.some(line => !line.cells[column])) {
		return { changes: [], leftPadding: 0 };
	}
	const delimiterText = cellContent(source, delimiter);
	const alignment = parseAlignment(delimiterText);
	const cells = source.rows.map((line, index) => {
		const cell = line.cells[column];
		return {
			...cell,
			from: index === row ? active.from : cell.contentFrom,
			to: index === row ? active.to : cell.contentTo,
		};
	});
	let width = 3;
	for (const cell of cells) width = Math.max(width, cell.to - cell.from);

	const changes: TextEdit[] = [];
	const resize = (from: number, to: number, length: number) => {
		const delta = length - (to - from);
		if (delta > 0) changes.push({ from, to: from, insert: ' '.repeat(delta) });
		if (delta < 0) changes.push({ from, to: from - delta, insert: '' });
	};
	let leftPadding = 0;
	for (const [index, cell] of cells.entries()) {
		const { left, right } = cellPadding(cell.to - cell.from, width, alignment);
		if (index === row) leftPadding = left;
		if (index !== row && cell.from === cell.to) {
			// An inactive empty cell has a single gap, regardless of alignment.
			resize(cell.gapFrom, cell.gapTo, width + 2);
		} else {
			resize(cell.gapFrom, cell.from, left);
			resize(cell.to, cell.gapTo, right);
		}
		if (index === 0 && delimiterText.length !== width) {
			changes.push({ from: delimiter.contentFrom, to: delimiter.contentTo, insert: buildDelimiter(width, alignment) });
		}
	}
	return { changes, leftPadding };
};

// ---------------------------------------------------------------------------
// Manipulation
// ---------------------------------------------------------------------------

// Create an empty row with the specified number of columns.
const emptyRow = (colCount: number): TableRow => {
	return { cells: new Array(colCount).fill(null).map(() => ({ content: '' })) };
};

const assertAfterIndex = (afterIndex: number, max: number): void => {
	if (!Number.isInteger(afterIndex) || afterIndex < -1 || afterIndex > max) {
		throw new RangeError(`afterIndex must be an integer between -1 and ${max}`);
	}
};

// Insert a new empty row after the given index.
// Use afterIndex = -1 to insert at the beginning of the body.
export const addRow = (table: Table, afterIndex: number): Table => {
	assertAfterIndex(afterIndex, table.body.length - 1);
	const colCount = table.header.cells.length;
	const newBody = [...table.body];
	newBody.splice(afterIndex + 1, 0, emptyRow(colCount));

	return { ...table, body: newBody };
};

// Insert a new empty column after the given index.
// Use afterIndex = -1 to insert at the beginning.
export const addColumn = (table: Table, afterIndex: number): Table => {
	assertAfterIndex(afterIndex, table.header.cells.length - 1);
	const insertAt = afterIndex + 1;
	const emptyCell = (): TableCell => ({ content: '' });

	const newHeader: TableRow = {
		cells: [...table.header.cells],
	};
	newHeader.cells.splice(insertAt, 0, emptyCell());

	const newAlignments = [...table.alignments];
	newAlignments.splice(insertAt, 0, ColumnAlignment.None);

	const newBody = table.body.map(row => {
		const newCells = [...row.cells];
		newCells.splice(insertAt, 0, emptyCell());
		return { cells: newCells };
	});

	return { header: newHeader, alignments: newAlignments, body: newBody };
};

// Delete a row at the given index.
// Returns null if the table would become invalid (no body rows is fine,
// but we need at least a header).
export const deleteRow = (table: Table, rowIndex: number): Table | null => {
	if (rowIndex < 0 || rowIndex >= table.body.length) return null;

	const newBody = table.body.filter((_, i) => i !== rowIndex);
	return { ...table, body: newBody };
};

// Delete a column at the given index.
// Returns null if the table would have zero columns.
export const deleteColumn = (table: Table, colIndex: number): Table | null => {
	const colCount = table.header.cells.length;
	if (colCount <= 1) return null;
	if (colIndex < 0 || colIndex >= colCount) return null;

	const newHeader: TableRow = {
		cells: table.header.cells.filter((_, i) => i !== colIndex),
	};

	const newAlignments = table.alignments.filter((_, i) => i !== colIndex);

	const newBody = table.body.map(row => ({
		cells: row.cells.filter((_, i) => i !== colIndex),
	}));

	return { header: newHeader, alignments: newAlignments, body: newBody };
};

// Swap two body rows. Row indices are 0-based body indices.
export const swapRows = (table: Table, indexA: number, indexB: number): Table | null => {
	if (indexA < 0 || indexA >= table.body.length) return null;
	if (indexB < 0 || indexB >= table.body.length) return null;
	if (indexA === indexB) return table;

	const newBody = [...table.body];
	[newBody[indexA], newBody[indexB]] = [newBody[indexB], newBody[indexA]];

	return { header: table.header, alignments: table.alignments, body: newBody };
};

// Swap two columns by index.
export const swapColumns = (table: Table, indexA: number, indexB: number): Table | null => {
	const colCount = table.header.cells.length;
	if (indexA < 0 || indexA >= colCount) return null;
	if (indexB < 0 || indexB >= colCount) return null;
	if (indexA === indexB) return table;

	const swapInRow = (cells: TableCell[]): TableCell[] => {
		const newCells = [...cells];
		[newCells[indexA], newCells[indexB]] = [newCells[indexB], newCells[indexA]];
		return newCells;
	};

	const newHeader: TableRow = { cells: swapInRow(table.header.cells) };
	const newAlignments = [...table.alignments];
	[newAlignments[indexA], newAlignments[indexB]] = [newAlignments[indexB], newAlignments[indexA]];
	const newBody = table.body.map(row => ({ cells: swapInRow(row.cells) }));

	return { header: newHeader, alignments: newAlignments, body: newBody };
};

export type TableAction =
	| 'insertRowAbove' | 'insertRowBelow' | 'insertColumnLeft' | 'insertColumnRight'
	| 'moveRowUp' | 'moveRowDown' | 'moveColumnLeft' | 'moveColumnRight'
	| 'deleteRow' | 'deleteColumn';

// Locations include the header at row zero. The row helpers index only the body.
// A null edit is inapplicable. Empty replacement text removes the entire table.
export const editTable = (source: TableSource, { row, column }: CellLocation, action: TableAction) => {
	const table = tableFromSource(source);
	const bodyRow = row - 1;
	switch (action) {
	case 'insertRowAbove':
	case 'insertRowBelow': {
		const nextRow = action === 'insertRowAbove' ? row : row + 1;
		if (nextRow === 0) return null;
		return { text: serializeTable(addRow(table, nextRow - 2)), opensCell: true, target: { row: nextRow, column } };
	}
	case 'insertColumnLeft':
	case 'insertColumnRight': {
		const nextColumn = action === 'insertColumnLeft' ? column : column + 1;
		return { text: serializeTable(addColumn(table, nextColumn - 1)), opensCell: true, target: { row, column: nextColumn } };
	}
	case 'moveRowUp':
	case 'moveRowDown': {
		const delta = action === 'moveRowUp' ? -1 : 1;
		const next = swapRows(table, bodyRow, bodyRow + delta);
		return next && { text: serializeTable(next), opensCell: true, target: { row: row + delta, column } };
	}
	case 'moveColumnLeft':
	case 'moveColumnRight': {
		const nextColumn = column + (action === 'moveColumnLeft' ? -1 : 1);
		const next = swapColumns(table, column, nextColumn);
		return next && { text: serializeTable(next), opensCell: true, target: { row, column: nextColumn } };
	}
	case 'deleteRow':
	case 'deleteColumn': {
		const deletingRow = action === 'deleteRow';
		if (deletingRow && row === 0) {
			const [promoted, ...body] = table.body;
			if (!promoted) return { text: '', opensCell: false, target: null };
			return { text: serializeTable({ ...table, header: promoted, body }), opensCell: false, target: { row, column } };
		}
		if (!deletingRow && table.header.cells.length === 1) return { text: '', opensCell: false, target: null };
		const next = deletingRow ? deleteRow(table, bodyRow) : deleteColumn(table, column);
		return next && { text: serializeTable(next), opensCell: false, target: clampCellTarget(next, row, column) };
	}
	}
};

// ---------------------------------------------------------------------------
// Table generation
// ---------------------------------------------------------------------------

// Generate a new empty Markdown table with the specified dimensions.
export const generateTable = (rows: number, columns: number): string => {
	if (!Number.isInteger(columns) || columns <= 0) throw new RangeError('columns must be a positive integer');
	if (!Number.isInteger(rows) || rows < 0) throw new RangeError('rows must be a non-negative integer');

	const header: TableRow = {
		cells: new Array(columns).fill(null).map(() => ({ content: '   ' })),
	};
	const alignments = new Array(columns).fill(ColumnAlignment.None);
	const body: TableRow[] = [];
	for (let i = 0; i < rows; i++) {
		body.push(emptyRow(columns));
	}

	return serializeTable({ header, alignments, body });
};
