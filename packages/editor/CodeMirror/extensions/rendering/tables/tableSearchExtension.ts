import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { searchPanelOpen, setSearchQuery } from '@codemirror/search';
import { EditorState, MapMode, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { cellAtPosition, TextRange } from '../../../utils/markdown/tableUtils';
import { sourceRangesFacet } from '../utils/makeInlineReplaceExtension';
import { closeCellEffect, createCellSession, getActiveCell, openCellEffect, selectionInCell, tableSourceAt } from '../../../tables/activeCellState';
import { findTableRange, readTableSource, tableTreeReady } from '../../../tables/tableSource';
import { findTableContainer } from './tableDom';

const sourceLine = Decoration.line({ class: 'cm-tw-source' });

// Opening Find with a selection seeds the query from the selected text.
const isSearchNavigation = (tr: Transaction) => tr.isUserEvent('select.search')
	|| tr.isUserEvent('input.replace')
	|| (!tr.newSelection.main.empty && !searchPanelOpen(tr.startState) && searchPanelOpen(tr.state));

const closingRevealedTable = (tr: Transaction) =>
	searchPanelOpen(tr.state) ? null : tr.startState.field(revealedTable, false) ?? null;

const isTreeCatchUp = (tr: Transaction) =>
	!!tr.startState.field(pendingSearchTable, false)
	&& !tr.docChanged && !tr.selection
	&& searchPanelOpen(tr.state) === searchPanelOpen(tr.startState)
	&& syntaxTree(tr.state) !== syntaxTree(tr.startState);

const overlapsRange = (selection: TextRange, range: TextRange) => selection.from === selection.to
	? selection.from >= range.from && selection.from <= range.to
	: selection.from < range.to && selection.to > range.from;

const tableRangeForSelection = (state: EditorState, selection: TextRange) => {
	const atFrom = findTableRange(state, selection.from);
	if (atFrom && overlapsRange(selection, atFrom)) return atFrom;
	if (selection.to > selection.from) {
		const atTo = findTableRange(state, selection.to - 1);
		if (atTo && overlapsRange(selection, atTo)) return atTo;
	}
	return null;
};

const selectionTreeReady = (state: EditorState, selection: TextRange) =>
	tableTreeReady(state, selection.from)
	&& (selection.to <= selection.from || tableTreeReady(state, selection.to - 1));

const mapRevealedTable = (previous: TextRange, tr: Transaction): TextRange | null => {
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

// Tracks a search navigation that landed before Lezer finished parsing the target table.
const pendingSearchTable = StateField.define<boolean>({
	create: () => false,
	update(pending, tr) {
		if (tr.docChanged || getActiveCell(tr.state)) return false;
		if (isSearchNavigation(tr) || isTreeCatchUp(tr)) {
			const selection = tr.newSelection.main;
			return !tableRangeForSelection(tr.state, selection) && !selectionTreeReady(tr.state, selection);
		}
		return pending && !tr.selection && searchPanelOpen(tr.state) === searchPanelOpen(tr.startState);
	},
});

// The panel searches the original Markdown. Keep the same table visible while
// editing the query or moving within it, until another result is selected.
export const revealedTable = StateField.define<TextRange | null>({
	create: () => null,
	update(previous, tr) {
		if (!searchPanelOpen(tr.state) || getActiveCell(tr.state)) return null;
		const selection = tr.newSelection.main;
		const navigating = isSearchNavigation(tr) || isTreeCatchUp(tr);
		if (!navigating && !previous) return null;
		if (!tr.docChanged) {
			if (previous && overlapsRange(selection, previous)) return previous;
			if (!navigating) return null;
		}
		return tableRangeForSelection(tr.state, selection)
			?? (previous && tr.docChanged ? mapRevealedTable(previous, tr) : null);
	},
	provide: field => [
		sourceRangesFacet.from(field),
		EditorView.decorations.compute([field, 'doc'], state => {
			const table = state.field(field);
			if (!table) return Decoration.none;
			const lines = [];
			for (let pos = table.from; pos <= table.to; pos = state.doc.lineAt(pos).to + 1) {
				lines.push(sourceLine.range(pos));
			}
			return Decoration.set(lines);
		}),
	],
});

const cellEffectForSearch = (tr: Transaction, closingRevealed: TextRange | null) => {
	if (tr.state.readOnly) return null;
	const active = getActiveCell(tr.startState);
	if (searchPanelOpen(tr.state)) return active ? closeCellEffect.of(null) : null;
	if (tr.docChanged) return null;
	const selection = tr.newSelection.main;
	if (tr.newSelection.ranges.length === 1 && (closingRevealed || !selection.empty)) {
		if (active && selectionInCell(selection, active)) return null;
		const table = tableSourceAt(tr.state, selection.from)
			?? (closingRevealed && selection.from >= closingRevealed.from && selection.from <= closingRevealed.to
				? readTableSource(tr.state.doc, closingRevealed)
				: null);
		const target = table && cellAtPosition(table, selection.from, 'ignore');
		const session = target && createCellSession(table, target);
		if (session && selectionInCell(selection, session)) {
			return openCellEffect.of({ ...session, unnormalized: true });
		}
	}
	return active ? closeCellEffect.of(null) : null;
};

// Keep the root search selection intact. Unlike ordinary entry, finding a
// result must never normalize the table, including compact and ragged rows.
const activateSearchCell = EditorState.transactionExtender.of(tr => {
	const closingRevealed = closingRevealedTable(tr);
	if (!isSearchNavigation(tr) && !closingRevealed && !isTreeCatchUp(tr)) return null;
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
	private searching = false;
	private cell: HTMLElement | null = null;

	public update(update: ViewUpdate) {
		for (const tr of update.transactions) {
			if (tr.selection || tr.docChanged || tr.effects.some(e => e.is(setSearchQuery))
				|| searchPanelOpen(tr.state) !== searchPanelOpen(tr.startState)
				|| getActiveCell(tr.state) !== getActiveCell(tr.startState)) {
				this.clearCell();
				this.searching = (tr.isUserEvent('select.search') || !!closingRevealedTable(tr))
					&& !searchPanelOpen(tr.state) && !getActiveCell(tr.state)
					&& tr.newSelection.ranges.length === 1 && !tr.newSelection.main.empty;
			}
		}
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
		if (!this.searching || this.cell?.isConnected) return;
		const selection = view.state.selection.main;
		const range = tableRangeForSelection(view.state, selection);
		const source = range && readTableSource(view.state.doc, range);
		const target = source && cellAtPosition(source, Math.max(selection.from, source.from), 'header');
		if (!target) {
			if (selectionTreeReady(view.state, selection)) this.searching = false;
			return;
		}
		const container = findTableContainer(view, source.from);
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
	pendingSearchTable,
	revealedTable,
	activateSearchCell,
	matchOutlinePlugin,
];

export default tableSearchExtension;
