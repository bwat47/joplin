import { Compartment, EditorSelection, EditorState, Extension, Prec, SelectionRange, Transaction, TransactionSpec } from '@codemirror/state';
import { Command, EditorView, keymap, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { emacsStyleKeymap, insertNewline, redo, selectAll, standardKeymap, undo } from '@codemirror/commands';
import { syntaxHighlighting } from '@codemirror/language';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { classHighlighter } from '@lezer/highlight';
import { focus } from '@joplin/lib/utils/focusHandler';
import { EditorKeymap } from '../../../../types';
import { inlineFormattingBindings, markdownLanguageExtension, markdownOpeningBrackets } from '../../../markdownExtensions';
import { createHighlighting, focusedSelectionColors } from '../../../theme';
import decoratorExtension from '../../markdownDecorationExtension';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { ActiveCellSession, cellRangeEffect, cellSyncAnnotation, closeCellEffect, getActiveCell, selectionInCell, settleOpenEffect } from './activeCellState';
import { closeCell, handleCellEnter, moveCellHorizontally, moveCellVertically, moveToAdjacentCell } from './cellCommands';
import { historySelection } from './tableHistoryExtension';
import { cellText, cellTextFilter } from './cellText';
import inlineRenderingExtensions from '../inlineRenderingExtensions';
import renderInlineMarkdown from './renderInlineMarkdown';
import { cellTextClass, findTableContainer, getContainerFrom, tableContainerClass, tableSourceForContainer } from './tableDom';

export const activeCellClass = 'cm-tw-active';
const editorHostClass = 'cm-tw-editor';
const maxMountAttempts = 3;
const inlinePreview = new Compartment();
const noPreview: Extension = [];
const previewExtensions = (state: EditorState) => state.facet(editorSettingsFacet)?.inlineRenderingEnabled ? inlineRenderingExtensions : noPreview;

const findCellElement = (view: EditorView, tableFrom: number, row: number, column: number) => {
	return findTableContainer(view, tableFrom)?.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${column}"]`) ?? null;
};

// `pos` is relative to the table widget's start.
export const activeCellCoords = (container: HTMLElement, pos: number, side: number) => {
	const nestedDom = container.querySelector<HTMLElement>(`.${activeCellClass} > .${editorHostClass} > .cm-editor`);
	const rootDom = container.closest<HTMLElement>('.cm-editor');
	const nested = nestedDom && EditorView.findFromDOM(nestedDom);
	const root = rootDom && EditorView.findFromDOM(rootDom);
	const session = root && getActiveCell(root.state);
	if (!nested || !session) return null;
	const absolute = getContainerFrom(root, container) + pos;
	if (absolute < session.from || absolute > session.to) return null;
	const local = cellText(root.state, session).toLocal(absolute, side);
	if (local > nested.state.doc.length) return null;
	return nested.coordsAtPos(local, side < 0 ? -1 : 1);
};

const cellEditorTheme = EditorView.theme({
	'&': { backgroundColor: 'transparent' },
	'&.cm-focused': { outline: 'none' },
	'& .cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit' },
	'& .cm-content': { minHeight: '1.2em' },
	// Let revealed link destinations wrap without widening the column.
	'& .tok-url': { overflowWrap: 'anywhere' },
});

// Registered on the root editor: its theme (content padding, max width) and drawSelection's
// caret and selection hiding also match the nested editor, so these must outrank them.
const nestedSelector = `& .${editorHostClass}`;
// drawSelection gives focused descendants `Highlight` at equal specificity and higher precedence.
const nestedSelection = `${nestedSelector} .cm-content .cm-line ::selection, ${nestedSelector} .cm-content .cm-line::selection`;
const rootTheme = EditorView.baseTheme({
	[`& .${activeCellClass} > .${cellTextClass}`]: { display: 'none' },
	// The desktop app's `.cm-scroller { overflow: auto }` also matches the nested editor. A transient scrollbar
	// widens the cell's intrinsic width, and Chromium keeps the stale column widths until the cell is restyled.
	[`${nestedSelector} .cm-scroller`]: { overflow: 'hidden !important' },
	[`${nestedSelector} .cm-content`]: {
		margin: '0 !important',
		padding: '0 !important',
		maxWidth: 'none !important',
		fontSize: 'inherit !important',
		fontFamily: 'inherit !important',
		lineHeight: 'inherit !important',
		// Override lineWrapping's breaking so text wraps exactly as it does in the rendered cell.
		wordBreak: 'normal !important',
		overflowWrap: 'normal !important',
	},
	[`${nestedSelector} .cm-line`]: {
		padding: '0 !important',
		caretColor: 'currentColor !important',
	},
	[nestedSelection.replace(/&/g, '&light')]: { backgroundColor: `${focusedSelectionColors.light} !important` },
	[nestedSelection.replace(/&/g, '&dark')]: { backgroundColor: `${focusedSelectionColors.dark} !important` },
});

interface MountedCell {
	row: number;
	column: number;
	cell: HTMLElement;
	host: HTMLElement;
	editor: EditorView;
}

class CellEditorPlugin {
	private mounted: MountedCell | null = null;
	private reconcileScheduled = false;
	private focusedRequest = 0;
	private seenRequest = 0;
	private focusAtRequest: Element | null = null;
	private mountAttempts = 0;
	private pressed = false;
	private pressTimer?: number;
	private destroyed = false;
	private restoredSelection: EditorSelection | null = null;
	private restoreRootFocus = false;
	private backgroundRequest?: number;

	public constructor(private view: EditorView) {}

	public update(update: ViewUpdate) {
		const before = getActiveCell(update.startState);
		const after = getActiveCell(update.state);
		if (!before && !after) return;
		for (const tr of update.transactions) {
			if (tr.docChanged || tr.selection) this.restoredSelection = null;
			if (!tr.isUserEvent('undo') && !tr.isUserEvent('redo')) continue;
			const active = this.view.dom.ownerDocument.activeElement;
			this.restoreRootFocus = this.view.dom.contains(active) && !after;
			this.backgroundRequest = this.hasExternalFocus(active) ? after?.pendingOpenId : undefined;
			const selection = tr.effects.find(effect => effect.is(historySelection));
			if (after && selection) this.restoredSelection = selection.value;
		}
		if (after?.pendingOpenId && after.pendingOpenId !== this.seenRequest) {
			this.seenRequest = after.pendingOpenId;
			this.focusAtRequest = this.view.dom.ownerDocument.activeElement;
		}
		const echo = update.transactions.length > 0 && update.transactions.every(tr => tr.annotation(cellSyncAnnotation));
		const sameCell = before && after && before.row === after.row && before.column === after.column && !after.pendingOpenId;
		if (echo && sameCell && this.mounted) return;
		this.scheduleReconcile();
	}

	public destroy() {
		this.destroyed = true;
		if (this.pressTimer !== undefined) {
			this.view.dom.ownerDocument.defaultView?.clearTimeout(this.pressTimer);
			this.pressTimer = undefined;
		}
		this.unmount();
	}

	// Touch focuses the root from the mousedown that follows pointerup, in the same task.
	public onPress() {
		this.pressed = true;
		const win = this.view.dom.ownerDocument.defaultView;
		if (!win) return;
		if (this.pressTimer !== undefined) win.clearTimeout(this.pressTimer);
		this.pressTimer = win.setTimeout(() => {
			this.pressTimer = undefined;
			this.pressed = false;
		}, 0);
	}

	// A command that refocuses the root (for example after a toolbar click) returns focus to
	// the cell. A press means the user chose a new position instead.
	public onRootFocus() {
		if (this.pressed) return;
		queueMicrotask(() => {
			const session = getActiveCell(this.view.state);
			if (!session || session.pendingOpenId || !this.mounted || !this.isMountedFor(session)) return;
			if (this.view.dom.ownerDocument.activeElement !== this.view.contentDOM) return;
			// A command may have edited the root right after focusing it. Focusing the cell forwards its
			// selection, so it must not be stale.
			this.mirrorFromRoot(session);
			focus('cellEditor', this.mounted.editor);
		});
	}

	// CodeMirror updates the DOM after plugins, so mounting waits for a microtask.
	private scheduleReconcile() {
		if (this.reconcileScheduled) return;
		this.reconcileScheduled = true;
		queueMicrotask(() => {
			this.reconcileScheduled = false;
			if (!this.destroyed) this.reconcile();
		});
	}

	private reconcile() {
		const selection = this.restoredSelection;
		this.restoredSelection = null;
		if (selection && !selection.eq(this.view.state.selection)) {
			this.view.dispatch({ selection, annotations: [cellSyncAnnotation.of(true), Transaction.addToHistory.of(false)] });
		}
		const session = getActiveCell(this.view.state);
		if (this.mounted && (!session || !this.isMountedFor(session))) this.unmount();
		const doc = this.view.dom.ownerDocument;
		if (this.restoreRootFocus && !session && doc.activeElement === doc.body) {
			focus('cellEditor', this.view);
		}
		this.restoreRootFocus = false;
		if (!session) {
			this.mountAttempts = 0;
			return;
		}

		if (!this.mounted) {
			const cell = findCellElement(this.view, session.tableFrom, session.row, session.column);
			if (!cell) {
				this.retryMount();
				return;
			}
			this.mountAttempts = 0;
			this.mount(cell, session);
		} else {
			this.mirrorFromRoot(session);
		}

		if (session.pendingOpenId && session.pendingOpenId !== this.focusedRequest) {
			this.completeOpen(session.pendingOpenId);
		}
	}

	private isMountedFor(session: ActiveCellSession) {
		const mounted = this.mounted;
		if (!mounted || mounted.row !== session.row || mounted.column !== session.column || !mounted.cell.isConnected) return false;
		const container = mounted.cell.closest(`.${tableContainerClass}`);
		return !!container && getContainerFrom(this.view, container) === session.tableFrom;
	}

	// The table may not be drawn yet (viewport or parser lag). Recovery is bounded.
	private retryMount() {
		if (this.mountAttempts++ < maxMountAttempts) {
			this.view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
				if (!this.destroyed) this.scheduleReconcile();
			});
		} else {
			this.mountAttempts = 0;
			this.view.dispatch({ effects: closeCellEffect.of(null) });
		}
	}

	private localSelection(session: ActiveCellSession, toLocal: (pos: number, side: number)=> number) {
		const selection = this.view.state.selection.main;
		if (!selectionInCell(selection, session)) return null;
		return EditorSelection.single(toLocal(selection.anchor, -1), toLocal(selection.head, -1));
	}

	private mount(cell: HTMLElement, session: ActiveCellSession) {
		const host = cell.ownerDocument.createElement('div');
		host.classList.add(editorHostClass);
		cell.classList.add(activeCellClass);
		cell.insertBefore(host, cell.firstChild);

		const { text, toLocal } = cellText(this.view.state, session);
		const selection = this.localSelection(session, toLocal) ?? EditorSelection.single(text.length);
		const editor = new EditorView({
			state: EditorState.create({ doc: text, selection, extensions: this.createExtensions() }),
			parent: host,
			dispatchTransactions: (transactions, nestedView) => this.onCellTransactions(transactions, nestedView),
		});
		this.mounted = { row: session.row, column: session.column, cell, host, editor };
	}

	private unmount() {
		const mounted = this.mounted;
		if (!mounted) return;
		this.mounted = null;
		mounted.editor.destroy();
		mounted.host.remove();
		mounted.cell.classList.remove(activeCellClass);
		if (this.destroyed) return;

		// The widget DOM is kept while cells are edited, so the departing cell is refreshed from source.
		const container = mounted.cell.closest(`.${tableContainerClass}`);
		const textElement = mounted.cell.querySelector<HTMLElement>(`.${cellTextClass}`);
		const table = container && tableSourceForContainer(this.view, container);
		const range = table?.rows[mounted.row]?.cells[mounted.column];
		if (textElement && range) {
			renderInlineMarkdown(textElement, this.view.state.doc.sliceString(range.contentFrom, range.contentTo), this.view.state);
		}
	}

	private hasExternalFocus(active: Element | null) {
		return !!active && active !== this.view.dom.ownerDocument.body && !this.view.dom.contains(active);
	}

	private completeOpen(requestId: number) {
		this.focusedRequest = requestId;
		if (requestId === this.backgroundRequest) {
			this.view.dispatch({ effects: settleOpenEffect.of(requestId) });
			return;
		}
		const editor = this.mounted!.editor;
		const doc = this.view.dom.ownerDocument;
		const active = doc.activeElement;
		// The user moved focus elsewhere (for example by tapping another field) while the open
		// was pending. Do not steal it back.
		if (active !== this.focusAtRequest && this.hasExternalFocus(active)) {
			this.view.dispatch({ effects: closeCellEffect.of(null) });
			return;
		}

		focus('cellEditor', editor);
		this.mounted!.cell.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
		this.forwardSelection(editor.state.selection.main);

		// Navigation keys stay suppressed until the frame after the editor has focus.
		doc.defaultView?.requestAnimationFrame(() => {
			if (!this.destroyed && getActiveCell(this.view.state)?.pendingOpenId === requestId) {
				this.view.dispatch({ effects: settleOpenEffect.of(requestId) });
			}
		});
	}

	// Root formatting, undo and redo are mirrored only where the cell editor differs, so the
	// focused DOM is not replaced.
	private mirrorFromRoot(session: ActiveCellSession) {
		const editor = this.mounted!.editor;
		const { text: expected, toLocal } = cellText(this.view.state, session);
		const current = editor.state.doc.toString();
		const spec: TransactionSpec = { annotations: cellSyncAnnotation.of(true) };

		if (expected !== current) {
			let start = 0;
			while (start < expected.length && start < current.length && expected[start] === current[start]) start++;
			let end = 0;
			while (end < expected.length - start && end < current.length - start && expected[expected.length - 1 - end] === current[current.length - 1 - end]) end++;
			spec.changes = { from: start, to: current.length - end, insert: expected.slice(start, expected.length - end) };
		}
		const local = this.localSelection(session, toLocal);
		const selection = editor.state.selection.main;
		if (local && (spec.changes || local.main.anchor !== selection.anchor || local.main.head !== selection.head)) {
			spec.selection = local;
		}
		const preview = previewExtensions(this.view.state);
		if (preview !== inlinePreview.get(editor.state)) {
			spec.effects = inlinePreview.reconfigure(preview);
		}
		if (spec.changes || spec.selection || spec.effects) editor.dispatch(spec);
	}

	private onCellTransactions(transactions: readonly Transaction[], editor: EditorView) {
		editor.update(transactions);
		if (editor !== this.mounted?.editor) return;
		for (const tr of transactions) {
			if (tr.annotation(cellSyncAnnotation)) continue;
			if (tr.docChanged) this.forwardChanges(tr);
			else if (tr.selection) this.forwardSelection(tr.state.selection.main);
		}
	}

	private forwardSelection(selection: SelectionRange) {
		const session = getActiveCell(this.view.state);
		if (!session) return;
		const root = cellText(this.view.state, session).rootSelection(selection);
		if (root.eq(this.view.state.selection)) return;
		this.view.dispatch({
			selection: root,
			annotations: [cellSyncAnnotation.of(true), Transaction.addToHistory.of(false)],
			scrollIntoView: false,
		});
	}

	// Changes use the old range start. The resulting selection uses the new one.
	private forwardChanges(tr: Transaction) {
		const session = getActiveCell(this.view.state);
		if (!session) return;
		const { length, changes, rootSelection } = cellText(this.view.state, session).encodeEdit(tr);
		this.view.dispatch({
			changes,
			selection: rootSelection(tr.state.selection.main),
			effects: cellRangeEffect.of({ from: session.from, to: session.from + length }),
			annotations: cellSyncAnnotation.of(true),
			userEvent: tr.annotation(Transaction.userEvent),
			scrollIntoView: false,
		});
	}

	private rootCommand(command: Command) {
		return () => {
			command(this.view);
			return true;
		};
	}

	private createExtensions() {
		const settings = this.view.state.facet(editorSettingsFacet);
		const root = this.view;
		const formattingKeys = settings && !settings.ignoreModifiers
			? inlineFormattingBindings.map(([key, run]) => ({ key, run: this.rootCommand(run) }))
			: [];
		const editingExtensions = settings ? [
			...(settings.automatchBraces ? [
				markdownLanguage.data.of({ closeBrackets: { brackets: markdownOpeningBrackets } }),
				closeBrackets(),
				keymap.of(closeBracketsKeymap),
			] : []),
			...(settings.keymap === EditorKeymap.Emacs ? [keymap.of(emacsStyleKeymap)] : []),
		] : [];

		return [
			settings ? [
				markdownLanguageExtension(settings, true),
				createHighlighting(settings.themeData),
				decoratorExtension,
			] : [],
			inlinePreview.of(previewExtensions(root.state)),
			syntaxHighlighting(classHighlighter),
			EditorView.lineWrapping,
			EditorView.contentAttributes.of({
				autocapitalize: 'sentences',
				autocorrect: settings?.spellcheckEnabled ? 'true' : 'false',
				spellcheck: settings?.spellcheckEnabled ? 'true' : 'false',
			}),
			cellTextFilter,
			cellEditorTheme,
			...editingExtensions,
			Prec.high(keymap.of([
				{ key: 'Tab', run: () => moveToAdjacentCell(root, 1), shift: () => moveToAdjacentCell(root, -1) },
				{ key: 'Enter', run: () => handleCellEnter(root), shift: insertNewline },
				{ key: 'Escape', run: () => { closeCell(root); return true; } },
				{ key: 'ArrowLeft', run: nested => moveCellHorizontally(root, nested, -1) },
				{ key: 'ArrowRight', run: nested => moveCellHorizontally(root, nested, 1) },
				{ key: 'ArrowUp', run: nested => moveCellVertically(root, nested, -1) },
				{ key: 'ArrowDown', run: nested => moveCellVertically(root, nested, 1) },
				{ key: 'Mod-a', run: selectAll },
				{ key: 'Mod-z', run: this.rootCommand(undo), preventDefault: true },
				{ key: 'Mod-y', run: this.rootCommand(redo), preventDefault: true },
				{ key: 'Mod-Shift-z', run: this.rootCommand(redo), preventDefault: true },
				...formattingKeys,
			])),
			keymap.of(standardKeymap),
			EditorView.domEventHandlers({
				// The table widget opens cells on mousedown. Clicks inside the editor are its own.
				mousedown: event => {
					event.stopPropagation();
					return false;
				},
				focus: (_event, nestedView) => {
					this.forwardSelection(nestedView.state.selection.main);
					return false;
				},
			}),
		];
	}
}

export const cellEditorPlugin = ViewPlugin.fromClass(CellEditorPlugin, {
	provide: () => rootTheme,
	eventHandlers: {
		mousedown() {
			this.onPress();
		},
		focus() {
			this.onRootFocus();
		},
		// A key that reaches the root while an open is pending must not navigate away.
		keydown(event, view) {
			if (!getActiveCell(view.state)?.pendingOpenId) return false;
			if (!['Tab', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return false;
			event.preventDefault();
			return true;
		},
	},
});
