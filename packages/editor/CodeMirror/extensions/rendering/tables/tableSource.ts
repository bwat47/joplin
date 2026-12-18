import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { EditorState, Text } from '@codemirror/state';
import { SyntaxNode } from '@lezer/common';
import { resolveTableSource, TextRange } from '../../../utils/markdown/tableUtils';

interface TableBounds {
	tableFrom: number;
	tableTo: number;
}

const isParsedThroughNextLine = (state: EditorState, pos: number) => {
	const { doc } = state;
	const line = doc.lineAt(pos);
	const through = line.number < doc.lines ? doc.line(line.number + 1).to : doc.length;
	// ensureSyntaxTree advances the parse in place, so availability can run ahead of this state's tree.
	return syntaxTree(state).length >= through && syntaxTreeAvailable(state, through);
};

const tableNodeAt = (state: EditorState, pos: number) => {
	let node: SyntaxNode | null = syntaxTree(state).resolve(state.doc.lineAt(pos).to, -1);
	while (node && node.name !== 'Table') node = node.parent;
	return node;
};

// Lezer absorbs following lines as rows; require pipes matching the header's
// leading-pipe style so typing below a table stays outside the widget.
export const getTableRange = (state: EditorState, node: SyntaxNode) => {
	// Rewriting a nested table would lose its list or blockquote prefixes.
	if (node.parent?.name !== 'Document') return null;
	const delimiter = node.getChild('TableDelimiter');
	if (!delimiter) return null;
	const { doc } = state;
	const requiresLeadingPipe = doc.sliceString(node.from, node.from + 1) === '|';
	let to = delimiter.to;
	for (let row = delimiter.nextSibling; row; row = row.nextSibling) {
		if (row.name !== 'TableRow') break;
		const pipe = row.getChild('TableDelimiter');
		if (!pipe || (requiresLeadingPipe && pipe.from !== row.from)) break;
		to = row.to;
	}

	// Wait for the line after the candidate before allowing a whole-table rewrite.
	if (doc.lineAt(to).to !== to || !isParsedThroughNextLine(state, to)) return null;
	return { from: doc.lineAt(node.from).from, to };
};

export const findTableRange = (state: EditorState, pos: number) => {
	if (pos < 0 || pos > state.doc.length) return null;
	const node = tableNodeAt(state, pos);
	const range = node && getTableRange(state, node);
	return range && pos >= range.from && pos <= range.to ? range : null;
};

export const tableTreeReady = (state: EditorState, pos: number) => {
	if (pos < 0 || pos > state.doc.length) return true;
	if (!isParsedThroughNextLine(state, pos)) return false;
	const node = tableNodeAt(state, pos);
	return !node || isParsedThroughNextLine(state, node.to);
};

// A blank line keeps the parser from absorbing the following block as table rows.
export const needsTableSeparator = (doc: Text, tableTo: number) =>
	tableTo < doc.length && /\S/.test(doc.lineAt(tableTo + 1).text);

export const readTableSource = (doc: Text, { from, to }: TextRange) => {
	if (from < 0 || to > doc.length || from >= to || doc.lineAt(from).from !== from || doc.lineAt(to).to !== to) return null;
	return resolveTableSource(doc.sliceString(from, to), from);
};

// A known table can be read even while the incremental parser is catching up.
export const readActiveTable = (doc: Text, session: TableBounds) =>
	readTableSource(doc, { from: session.tableFrom, to: session.tableTo });
