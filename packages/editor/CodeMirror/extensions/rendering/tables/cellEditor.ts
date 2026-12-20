import { EditorSelection, EditorState, Prec, SelectionRange, Transaction, TransactionSpec } from '@codemirror/state';
import { closeSearchPanel, findNext, findPrevious, openSearchPanel, searchPanelOpen } from '@codemirror/search';
import { Command, EditorView, keymap, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { emacsStyleKeymap, insertNewline, redo, standardKeymap, undo } from '@codemirror/commands';
import { highlightingFor, syntaxHighlighting } from '@codemirror/language';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { focus } from '@joplin/lib/utils/focusHandler';
import { EditorKeymap } from '../../../../types';
import { inlineFormattingBindings } from '../../../editorCommands/markdownCommands';
import { markdownLanguageExtension, markdownOpeningBrackets } from '../../../markdownExtensions';
import { focusedSelectionColors } from '../../../theme';
import decoratorExtension from '../../markdownDecorationExtension';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { activeCellField, ActiveCellSession, cellRangeEffect, cellSyncAnnotation, closeCellEffect, getActiveCell, implicitCellOpen, selectionInCell, structuralTableEdit } from './activeCellState';
import { minimalTextChange } from '../../../utils/markdown/tableUtils';
import { closeCell, getActiveTable, moveToAdjacentCell } from './tableEditing';
import { handleCellEnter, moveCellHorizontally, moveCellVertically } from './cellNavigation';
import { historySelection } from './tableHistoryExtension';
import { cellText, cellTextFilter } from './cellText';
import inlineRenderingExtensions from '../inlineRenderingExtensions';
import renderInlineMarkdown from './renderInlineMarkdown';
import { cellElementAt, cellTextClass, findTableContainer, getContainerFrom, tableContainerClass, tableSourceForContainer } from './tableDom';

export const activeCellClass = 'cm-tw-active';
const editorHostClass = 'cm-tw-editor';
// Soft keyboards have no Shift+Enter, so plain Enter inserts the line break on touch devices.
const isTouchDevice = (view: EditorView) => !!view.dom.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)').matches;

// `pos` is relative to the table widget's start.
export const activeCellCoords = (container: HTMLElement, pos: number, side: number) => {
	// `findFromDOM(container)` would match the nested editor's `.cm-content` first.
	const rootDom = container.closest<HTMLElement>('.cm-editor');
	const root = rootDom && EditorView.findFromDOM(rootDom);
	return root?.plugin(cellEditorPlugin)?.coordsInWidget(container, pos, side) ?? null;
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

type PendingOpen = 'focus' | 'delayed' | 'background';

class CellEditorPlugin {
	private mounted: MountedCell | null = null;
	private needsReconcile = false;
	private reconciling = false;
	private pendingOpen: PendingOpen | null = null;
	private pressTimer: number | null = null;
	private destroyed = false;
	private restoredSelection: EditorSelection | null = null;
	private restoreRootFocus = false;

	public constructor(private view: EditorView) {}

	public coordsInWidget(container: HTMLElement, pos: number, side: number) {
		const session = getActiveCell(this.view.state);
		const mounted = session && this.mountedCellFor(session);
		if (!mounted || !container.contains(mounted.cell)) return null;
		const absolute = session.tableFrom + pos;
		if (absolute < session.from || absolute > session.to) return null;
		const local = cellText(this.view.state, session).toLocal(absolute, side);
		if (local > mounted.editor.state.doc.length) return null;
		return mounted.editor.coordsAtPos(local, side < 0 ? -1 : 1);
	}

	public cancelDelayedOpen() {
		if (this.isWaitingForWidget()) {
			this.view.dispatch({ effects: closeCellEffect.of(null) });
		}
	}

	public update(update: ViewUpdate) {
		const before = getActiveCell(update.startState);
		const after = getActiveCell(update.state);
		if (!before && !after) return;
		for (const tr of update.transactions) {
			if (tr.docChanged || tr.selection) this.restoredSelection = null;
			if (tr.isUserEvent('select.search') && !after && this.mounted?.editor.hasFocus) this.restoreRootFocus = true;
			const history = tr.isUserEvent('undo') || tr.isUserEvent('redo');
			const session = getActiveCell(tr.state);
			// History can restore a selection in the same layout without reopening the editor.
			if (!session) {
				this.pendingOpen = null;
			} else if (session.opening !== getActiveCell(tr.startState)?.opening || tr.annotation(structuralTableEdit)) {
				const active = this.view.dom.ownerDocument.activeElement;
				const background = (history || !!tr.annotation(implicitCellOpen)) && this.hasExternalFocus(active);
				this.pendingOpen = background ? 'background' : 'focus';
			}
			if (!history) continue;
			this.restoreRootFocus = !after && this.view.dom.contains(this.view.dom.ownerDocument.activeElement);
			const selection = tr.effects.find(effect => effect.is(historySelection));
			if (after && selection) this.restoredSelection = selection.value;
		}
		const echo = update.transactions.length > 0 && update.transactions.every(tr => tr.annotation(cellSyncAnnotation));
		const sameCell = before && after && before.opening === after.opening && !this.pendingOpen;
		if (echo && sameCell && this.mounted) return;
		this.needsReconcile = true;
	}

	// Runs from EditorView.updateListener after docView.update and docViewUpdate, when widget DOM
	// is ready and view.dispatch is allowed again.
	public afterUpdate() {
		if (!this.needsReconcile || this.reconciling || this.destroyed) return;
		this.reconciling = true;
		try {
			while (this.needsReconcile && !this.destroyed) {
				this.needsReconcile = false;
				this.reconcile();
			}
		} finally {
			this.reconciling = false;
		}
	}

	public destroy() {
		this.destroyed = true;
		this.pendingOpen = null;
		if (this.pressTimer !== null) {
			this.view.dom.ownerDocument.defaultView?.clearTimeout(this.pressTimer);
			this.pressTimer = null;
		}
		this.unmount();
	}

	// Marks a press until the end of the current task. On touch, the mousedown that follows pointerup
	// focuses the root in that task, and onRootFocus must not treat it as a command refocusing the root.
	public onPress() {
		const win = this.view.dom.ownerDocument.defaultView;
		if (!win) return;
		if (this.pressTimer !== null) win.clearTimeout(this.pressTimer);
		this.pressTimer = win.setTimeout(() => {
			this.pressTimer = null;
		}, 0);
	}

	// A command that refocuses the root (for example after a toolbar click) returns focus to
	// the cell. A press means the user chose a new position instead.
	public onRootFocus() {
		if (this.pressTimer !== null) return;
		queueMicrotask(() => {
			if (this.destroyed) return;
			const session = getActiveCell(this.view.state);
			if (!session || this.pendingOpen) return;
			if (this.view.dom.ownerDocument.activeElement !== this.view.contentDOM) return;
			const mounted = this.mountedCellFor(session);
			if (!mounted) return;
			focus('cellEditor', mounted.editor);
		});
	}

	private isWaitingForWidget() {
		return !!this.pendingOpen && !this.mounted;
	}

	private reconcile() {
		this.restoreHistorySelection();
		// Clears the flag set by our own selection dispatch above, which needs no second pass.
		this.needsReconcile = false;
		const session = getActiveCell(this.view.state);
		if (!session) {
			const doc = this.view.dom.ownerDocument;
			if (this.restoreRootFocus && (this.mounted?.editor.dom.contains(doc.activeElement) || doc.activeElement === doc.body)) {
				focus('cellEditor', this.view);
			}
			this.unmount();
		} else if (this.pendingOpen === 'delayed' && this.hasExternalFocus(this.view.dom.ownerDocument.activeElement)) {
			// The user moved focus elsewhere while waiting for the widget to render. Do not steal it back.
			this.pendingOpen = null;
			this.view.dispatch({ effects: closeCellEffect.of(null) });
		} else {
			const mounted = this.ensureMounted(session);
			if (mounted && this.pendingOpen) {
				this.completeOpen(mounted, this.pendingOpen);
			} else if (!mounted && this.pendingOpen === 'focus') {
				this.pendingOpen = 'delayed';
			}
		}
		this.restoreRootFocus = false;
	}

	private restoreHistorySelection() {
		const selection = this.restoredSelection;
		this.restoredSelection = null;
		if (selection) this.setRootSelection(selection);
	}

	private ensureMounted(session: ActiveCellSession) {
		const mounted = this.mountedCellFor(session);
		if (mounted) {
			this.mirrorFromRoot(mounted, session);
			return mounted;
		}

		this.unmount();
		// A viewport or decoration update will reconcile again when the widget is drawn.
		const container = findTableContainer(this.view, session.tableFrom);
		if (!container) return null;
		const cell = cellElementAt(container, session);
		if (!cell) {
			// A mounted table renders all its cells synchronously.
			this.view.dispatch({ effects: closeCellEffect.of(null) });
			return null;
		}
		return this.mount(cell, session);
	}

	private mountedCellFor(session: ActiveCellSession) {
		const mounted = this.mounted;
		if (!mounted || mounted.row !== session.row || mounted.column !== session.column || !mounted.cell.isConnected) return null;
		const container = mounted.cell.closest(`.${tableContainerClass}`);
		return container && getContainerFrom(this.view, container) === session.tableFrom ? mounted : null;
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
		const fallback = this.view.state.selection.main.head < session.from ? 0 : text.length;
		const selection = this.localSelection(session, toLocal) ?? EditorSelection.single(fallback);
		const editor = new EditorView({
			state: EditorState.create({ doc: text, selection, extensions: this.createExtensions() }),
			parent: host,
			dispatchTransactions: (transactions, nestedView) => this.onCellTransactions(transactions, nestedView),
		});
		this.mounted = { row: session.row, column: session.column, cell, host, editor };
		return this.mounted;
	}

	private unmount() {
		const mounted = this.mounted;
		if (!mounted) return;
		this.mounted = null;
		mounted.editor.destroy();
		mounted.host.remove();
		mounted.cell.classList.remove(activeCellClass);
		if (this.destroyed || !mounted.cell.isConnected) return;

		// The widget DOM is kept while cells are edited, so the departing cell is refreshed from source.
		const container = mounted.cell.closest(`.${tableContainerClass}`);
		const textElement = mounted.cell.querySelector<HTMLElement>(`.${cellTextClass}`);
		const table = container && tableSourceForContainer(this.view, container);
		const range = table?.rows[mounted.row]?.cells[mounted.column];
		if (textElement && table) {
			const content = range ? this.view.state.doc.sliceString(range.contentFrom, range.contentTo) : '';
			renderInlineMarkdown(textElement, content, this.view.state);
		}
	}

	private hasExternalFocus(active: Element | null) {
		return !!active && active !== this.view.dom.ownerDocument.body && !this.view.dom.contains(active);
	}

	private completeOpen(mounted: MountedCell, request: PendingOpen) {
		this.pendingOpen = null;
		if (request === 'background') return;

		focus('cellEditor', mounted.editor);
		mounted.cell.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
	}

	// Copies root-side edits (formatting commands, undo, redo) into the cell editor. Only the span that
	// differs is replaced, so the focused DOM survives.
	private mirrorFromRoot({ editor }: MountedCell, session: ActiveCellSession) {
		const { text: expected, toLocal } = cellText(this.view.state, session);
		const current = editor.state.doc.toString();
		const spec: TransactionSpec = { annotations: cellSyncAnnotation.of(true) };

		spec.changes = minimalTextChange(current, expected);
		const local = this.localSelection(session, toLocal);
		const selection = editor.state.selection.main;
		if (local && (spec.changes || local.main.anchor !== selection.anchor || local.main.head !== selection.head)) {
			spec.selection = local;
		}
		if (spec.changes || spec.selection) editor.dispatch(spec);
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
		this.setRootSelection(cellText(this.view.state, session).rootSelection(selection));
	}

	private setRootSelection(selection: EditorSelection) {
		if (selection.eq(this.view.state.selection)) return;
		this.view.dispatch({
			selection,
			annotations: [cellSyncAnnotation.of(true), Transaction.addToHistory.of(false)],
			scrollIntoView: false,
		});
	}

	// `changes` use pre-edit root positions and the selection post-edit positions, as a transaction spec expects.
	private forwardChanges(tr: Transaction) {
		const session = getActiveCell(this.view.state);
		if (!session) return;
		const { length, changes, rootSelection } = cellText(this.view.state, session).encodeEdit(tr);
		this.view.dispatch({
			changes,
			selection: rootSelection(tr.state.selection.main),
			effects: cellRangeEffect.of({ from: session.from, to: session.from + length, tableTo: null }),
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
		const handleTab = (direction: 1 | -1) => () => {
			if (root.state.facet(editorSettingsFacet)?.tabMovesFocus) return false;
			return moveToAdjacentCell(root, direction, getActiveTable(root.state));
		};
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
				decoratorExtension,
				...(settings.inlineRenderingEnabled ? [inlineRenderingExtensions] : []),
			] : [],
			// The root's highlight styles are already mounted. Defining new ones per cell would leak their CSS rules.
			syntaxHighlighting({ style: tags => highlightingFor(root.state, tags) }),
			EditorView.lineWrapping,
			EditorView.contentAttributes.of({
				autocapitalize: 'sentences',
				autocorrect: settings?.spellcheckEnabled ? 'true' : 'false',
				spellcheck: settings?.spellcheckEnabled ? 'true' : 'false',
			}),
			cellTextFilter,
			cellEditorTheme,
			...editingExtensions,
			// After the Emacs keymap so that its bindings (e.g. Ctrl-b) win, as in the root editor.
			keymap.of(formattingKeys),
			Prec.high(keymap.of([
				{ key: 'Tab', run: handleTab(1), shift: handleTab(-1) },
				{ key: 'Enter', run: nested => isTouchDevice(nested) ? insertNewline(nested) : handleCellEnter(root), shift: insertNewline },
				{ key: 'Escape', run: () => { closeCell(root); return true; } },
				{ key: 'ArrowLeft', run: nested => moveCellHorizontally(root, nested, -1) },
				{ key: 'ArrowRight', run: nested => moveCellHorizontally(root, nested, 1) },
				{ key: 'ArrowUp', run: nested => moveCellVertically(root, nested, -1) },
				{ key: 'ArrowDown', run: nested => moveCellVertically(root, nested, 1) },
				{ key: 'Mod-f', run: this.rootCommand(view => searchPanelOpen(view.state) ? closeSearchPanel(view) : openSearchPanel(view)) },
				{ key: 'Mod-g', run: this.rootCommand(findNext), shift: this.rootCommand(findPrevious) },
				{ key: 'F3', run: this.rootCommand(findNext), shift: this.rootCommand(findPrevious) },
				{ key: 'Mod-z', run: this.rootCommand(undo) },
				{ key: 'Mod-y', run: this.rootCommand(redo) },
				{ key: 'Mod-Shift-z', run: this.rootCommand(redo) },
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

// Keep root.contentDOM out of the tab order while a cell is active so Shift+Tab
// leaves the editor instead of focusing the root and bouncing back via onRootFocus.
const rootTabIndex = Prec.high(
	EditorView.contentAttributes.compute([activeCellField], state => getActiveCell(state) ? { tabindex: '-1' } : {}),
);

const delayedOpenCancelKeys = new Set(['Tab', 'Enter', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

export const cellEditorPlugin = ViewPlugin.fromClass(CellEditorPlugin, {
	provide: plugin => [
		rootTheme,
		rootTabIndex,
		// Lowest precedence: dispatching from here before other listeners would deliver this update to them after the nested one.
		Prec.lowest(EditorView.updateListener.of(update => update.view.plugin(plugin)?.afterUpdate())),
	],
	eventHandlers: {
		mousedown() {
			this.onPress();
		},
		focus() {
			this.onRootFocus();
		},
	},
	eventObservers: {
		// If the widget hasn't appeared, let root navigation proceed without refocusing it later.
		keydown(event) {
			if (delayedOpenCancelKeys.has(event.key)) {
				this.cancelDelayedOpen();
			}
		},
	},
});
