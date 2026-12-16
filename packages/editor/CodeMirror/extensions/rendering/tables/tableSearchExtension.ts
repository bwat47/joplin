import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { searchPanelOpen, setSearchQuery } from '@codemirror/search';
import { EditorState, MapMode, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { cellAtPosition, CellLocation, TextRange } from '../../../utils/markdown/tableUtils';
import { sourceRangesFacet } from '../utils/makeInlineReplaceExtension';
import { closeCellEffect, createCellSession, getActiveCell, openCellEffect, selectionInCell, tableSourceAt } from '../../../tables/activeCellState';
import { findTableRange, readTableSource, tableTreeReady } from '../../../tables/tableSource';
import { findTableContainer } from './tableDom';

const sourceLine = Decoration.line({ class: 'cm-tw-source' });

type TableSearchState =
	| { type: 'pending' }
	| { type: 'revealed'; range: TextRange }
	| { type: 'outlined'; tableFrom: number; target: CellLocation }
	| null;

const revealedRange = (search: TableSearchState) => search?.type === 'revealed' ? search.range : null;

export const getRevealedTable = (state: EditorState) => revealedRange(state.field(tableSearchState, false) ?? null);

// Opening Find with a selection seeds the query from the selected text.
const isSearchNavigation = (tr: Transaction) => tr.isUserEvent('select.search')
	|| tr.isUserEvent('input.replace')
	|| (!tr.newSelection.main.empty && !searchPanelOpen(tr.startState) && searchPanelOpen(tr.state))
	// Retry a pending match when Lezer advances without changing the selection.
	|| (tr.startState.field(tableSearchState, false)?.type === 'pending'
	&& !tr.docChanged && !tr.selection
	&& searchPanelOpen(tr.state) === searchPanelOpen(tr.startState)
	&& syntaxTree(tr.state) !== syntaxTree(tr.startState));

const overlapsRange = (selection: TextRange, range: TextRange) => selection.from === selection.to
	? selection.from >= range.from && selection.from <= range.to
	: selection.from < range.to && selection.to > range.from;

const mapRevealedTable = (previous: TextRange, tr: Transaction) => {
	const selection = tr.newSelection.main;
	for (const [fromAssoc, toAssoc] of [[1, -1], [-1, 1]] as const) {
		const from = tr.changes.mapPos(previous.from, fromAssoc, MapMode.TrackDel);
		const to = tr.changes.mapPos(previous.to, toAssoc, MapMode.TrackDel);
		if (from !== null && to !== null && overlapsRange(selection, { from, to })
			&& readTableSource(tr.state.doc, { from, to })) {
			return { from, to };
		}
	}
	return null;
};

const resolveSearchTable = (tr: Transaction, revealed: TextRange | null) => {
	const { state } = tr;
	const selection = tr.newSelection.main;
	const positions = [selection.from];
	if (selection.to > selection.from) positions.push(selection.to - 1);
	for (const pos of positions) {
		const range = findTableRange(state, pos);
		if (range && overlapsRange(selection, range)) return range;
	}
	// During replacement the old table may still be readable before Lezer catches up.
	if (tr.docChanged) return revealed && mapRevealedTable(revealed, tr);
	return positions.every(pos => tableTreeReady(state, pos)) ? null : 'pending';
};

const tableSearchState = StateField.define<TableSearchState>({
	create: () => null,
	update(previous, tr) {
		if (getActiveCell(tr.state)) return null;
		const panelOpen = searchPanelOpen(tr.state);
		const selection = tr.newSelection.main;
		const revealed = revealedRange(previous);
		const navigating = isSearchNavigation(tr);

		if (panelOpen && revealed && !tr.docChanged) {
			// Keep the source visible while editing the query or moving within the table.
			if (overlapsRange(selection, revealed)) return previous;
			if (!navigating) return null;
		} else if (!revealed && !navigating) {
			if (tr.selection || tr.docChanged || panelOpen !== searchPanelOpen(tr.startState)) return null;
			if (!panelOpen && tr.effects.some(e => e.is(setSearchQuery))) return null;
			return previous;
		}

		if (!panelOpen && (tr.newSelection.ranges.length !== 1 || selection.empty || tr.isUserEvent('input.replace'))) return null;
		const range = resolveSearchTable(tr, revealed);
		if (range === 'pending') return { type: 'pending' };
		if (!range) return null;
		if (panelOpen) return { type: 'revealed', range };

		const source = readTableSource(tr.state.doc, range);
		const target = source && cellAtPosition(source, Math.max(selection.from, range.from), 'header');
		return target ? { type: 'outlined', tableFrom: range.from, target } : null;
	},
	provide: field => [
		sourceRangesFacet.from(field, revealedRange),
		EditorView.decorations.compute([field, 'doc'], state => {
			const table = revealedRange(state.field(field));
			if (!table) return Decoration.none;
			const lines = [];
			for (let pos = table.from; pos <= table.to; pos = state.doc.lineAt(pos).to + 1) {
				lines.push(sourceLine.range(pos));
			}
			return Decoration.set(lines);
		}),
	],
});

const searchCellSession = (state: EditorState, revealed: TextRange | null) => {
	const selection = state.selection.main;
	// The revealed table can still be read while the parser catches up.
	const table = tableSourceAt(state, selection.from) ?? (revealed && readTableSource(state.doc, revealed));
	const target = table && cellAtPosition(table, selection.from, 'ignore');
	const session = target && createCellSession(table, target);
	if (!session || !selectionInCell(selection, session)) return null;
	return { ...session, unnormalized: true };
};

const cellEffectForSearch = (tr: Transaction, closingRevealed: TextRange | null) => {
	if (tr.state.readOnly) return null;
	const active = getActiveCell(tr.startState);
	const close = active ? closeCellEffect.of(null) : null;
	if (searchPanelOpen(tr.state)) return close;
	if (tr.docChanged) return null;

	const selection = tr.newSelection.main;
	if (tr.newSelection.ranges.length !== 1 || (selection.empty && !closingRevealed)) return close;
	if (active && selectionInCell(selection, active)) return null;

	const session = searchCellSession(tr.state, closingRevealed);
	return session ? openCellEffect.of(session) : close;
};

// Keep the root search selection intact. Unlike ordinary entry, finding a
// result must never normalize the table, including compact and ragged rows.
const activateSearchCell = EditorState.transactionExtender.of(tr => {
	const closingRevealed = searchPanelOpen(tr.state) ? null : getRevealedTable(tr.startState);
	if (!isSearchNavigation(tr) && !closingRevealed) return null;
	const cellEffect = cellEffectForSearch(tr, closingRevealed);
	const effects: StateEffect<unknown>[] = [];
	if (cellEffect) effects.push(cellEffect);
	// Re-rendering the revealed table changes its height; scroll the match into view
	// so CodeMirror does not anchor-drift to the bottom of the document.
	if (closingRevealed) effects.push(EditorView.scrollIntoView(tr.newSelection.main));
	if (!effects.length) return null;
	return cellEffect?.is(openCellEffect)
		? { effects, annotations: isolateHistory.of('after') }
		: { effects };
});

// With the panel closed there is no source view. The nested editor handles
// editable matches. Outline the first cell for read-only or cross-cell matches.
const matchOutlinePlugin = ViewPlugin.fromClass(class {
	private cell: HTMLElement | null = null;

	public update(update: ViewUpdate) {
		if (update.startState.field(tableSearchState) !== update.state.field(tableSearchState)) this.clearCell();
		this.showMatch(update.view);
	}

	public docViewUpdate(view: EditorView) {
		this.showMatch(view);
	}

	private clearCell() {
		this.cell?.classList.remove('cm-tw-match-current');
		this.cell = null;
	}

	private showMatch(view: EditorView) {
		const search = view.state.field(tableSearchState);
		if (search?.type !== 'outlined' || this.cell?.isConnected) return;
		const { tableFrom, target } = search;
		const container = findTableContainer(view, tableFrom);
		const cell = container?.querySelector('table')?.rows[target.row]?.cells[target.column];
		if (!cell) return;
		this.cell = cell;
		cell.classList.add('cm-tw-match-current');

		// CodeMirror handles vertical scrolling. Move only the table's own scroller.
		view.requestMeasure({
			key: this,
			read: () => {
				if (cell !== this.cell) return 0;
				const bounds = container.getBoundingClientRect();
				const rect = cell.getBoundingClientRect();
				const left = rect.left - bounds.left;
				const right = rect.right - bounds.right;
				if (left < 0 && right < 0) return Math.max(left, right);
				if (left > 0 && right > 0) return Math.min(left, right);
				return 0;
			},
			write: delta => {
				if (delta) container.scrollLeft += delta;
			},
		});
	}

	public destroy() {
		this.clearCell();
	}
});

const tableSearchExtension = [
	tableSearchState,
	activateSearchCell,
	matchOutlinePlugin,
];

export default tableSearchExtension;
