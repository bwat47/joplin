import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { EditorState, Text } from '@codemirror/state';
import { SyntaxNode } from '@lezer/common';
import { resolveTableSource } from '../../../utils/markdown/tableUtils';

interface TableRange {
	from: number;
	to: number;
}

// Lezer accepts ordinary text immediately below a table as more rows. Replacing
// those lines with a widget would swallow typing and interrupt IME composition.
// Require an unescaped pipe in each row. If the header starts with a pipe,
// body rows must too, so typing "a | b" below the table stays outside it.
export const getTableRange = (state: EditorState, node: SyntaxNode): TableRange | null => {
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
	const last = doc.lineAt(to);
	const through = last.number < doc.lines ? doc.line(last.number + 1).to : doc.length;
	// ensureSyntaxTree advances the parse in place, so availability can run ahead of this state's tree.
	if (last.to !== to || syntaxTree(state).length < through || !syntaxTreeAvailable(state, through)) return null;
	return { from: doc.lineAt(node.from).from, to };
};

export const findTableRange = (state: EditorState, pos: number) => {
	if (pos < 0 || pos > state.doc.length) return null;
	const tree = syntaxTree(state);
	const line = state.doc.lineAt(pos);
	let node: SyntaxNode | null = tree.resolve(line.to, -1);
	while (node && node.name !== 'Table') node = node.parent;
	const range = node && getTableRange(state, node);
	return range && pos >= range.from && pos <= range.to ? range : null;
};

export const readTableSource = (doc: Text, { from, to }: TableRange) => {
	if (from < 0 || to > doc.length || from >= to || doc.lineAt(from).from !== from || doc.lineAt(to).to !== to) return null;
	return resolveTableSource(doc.sliceString(from, to), from);
};

// A known table can be read even while the incremental parser is catching up.
export const readActiveTable = (doc: Text, session: { tableFrom: number; tableTo: number }) =>
	readTableSource(doc, { from: session.tableFrom, to: session.tableTo });
