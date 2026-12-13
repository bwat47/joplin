import { Line, Text } from '@codemirror/state';
import { resolveTableSource, TableSourceRanges } from '../../../utils/markdown/tableUtils';

export interface TableSource {
	from: number;
	to: number;
	text: string;
	ranges: TableSourceRanges;
}

export const getTableEnd = (doc: Text, headerLine: Line) => {
	let endLine = headerLine;
	for (let n = headerLine.number + 1; n <= doc.lines; n++) {
		const line = doc.line(n);
		if (!line.text.includes('|')) break;
		endLine = line;
	}
	return endLine.to;
};

// Text-based, so it does not depend on how far the syntax tree has been parsed.
export const findTableAt = (doc: Text, tableFrom: number): TableSource | null => {
	if (tableFrom < 0 || tableFrom > doc.length) return null;
	const headerLine = doc.lineAt(tableFrom);
	if (headerLine.from !== tableFrom) return null;
	const to = getTableEnd(doc, headerLine);
	const text = doc.sliceString(tableFrom, to);
	const ranges = resolveTableSource(text, tableFrom);
	return ranges ? { from: tableFrom, to, text, ranges } : null;
};

export const getCellRange = (table: TableSource, row: number, column: number) => {
	return table.ranges.rows[row]?.cells[column] ?? null;
};
