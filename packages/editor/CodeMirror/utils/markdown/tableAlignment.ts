import { buildDelimiter, cellPadding, parseAlignment, TableSourceRanges } from './tableUtils';

interface EditedCell {
	row: number;
	column: number;
	from: number;
	to: number;
}

// All positions refer to the document after the content edit, before adjusting padding.
// Only the active cell owns its typed edge spaces. Other cells use their parsed bounds.
const alignColumn = (ranges: TableSourceRanges, active: EditedCell, delimiterText: string) => {
	const { column, row } = active;
	const alignment = parseAlignment(delimiterText);
	const delimiter = ranges.delimiter.cells[column];
	const cells = ranges.rows.map((line, index) => {
		const cell = line.cells[column];
		return {
			...cell,
			from: index === row ? active.from : cell.contentFrom,
			to: index === row ? active.to : cell.contentTo,
		};
	});
	let width = 3;
	for (const cell of cells) width = Math.max(width, cell.to - cell.from);

	const changes: { from: number; to: number; insert: string }[] = [];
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

export default alignColumn;
