// Joplin-native interactive table editor widget for CodeMirror 6.
// Clean design: no grip columns, table stays flush-left.
// - Hover near row/column edges → "+" button appears via absolute positioning
// - Right-click any cell → context menu for insert/move/delete
// - Clicking a cell edits its Markdown in a nested CodeMirror editor (see tables/cellEditor.ts)
// - Tab/Shift+Tab → navigate cells, Enter → next row (adds new row on last row)

import { EditorView, keymap, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { cellAtPosition, tableFromSource, TableSource, addRow, addColumn } from '../../utils/markdown/tableUtils';
import { EditorSettings } from '../../../types';
import { RenderedContentContext } from './types';
import { editorSettingsFacet } from '../editorSettingsExtension';
import { activeCellField } from '../../tables/activeCellState';
import { openCell } from '../../tables/tableEditing';
import tableAlignmentExtension from './tables/tableAlignmentExtension';
import tableHistoryExtension from './tables/tableHistoryExtension';
import tableSearchExtension from './tables/tableSearchExtension';
import tableDecorationField from './tables/tableDecorationField';
import tableContextMenu from './tables/tableContextMenu';
import { activeCellClass, activeCellCoords, cellEditorPlugin } from './tables/cellEditor';
import { applyStructuralEdit, cellTextClass, tableContainerClass, tableContainers, TableHeight, tableRangeForContainer, tableSourceForContainer } from './tables/tableDom';
import { enterTable } from './tables/cellNavigation';
import renderInlineMarkdown, { cellOffsetAtPoint } from './tables/renderInlineMarkdown';

// Short class name prefix
const W = tableContainerClass;
const CELL = 'cm-tw-c';
const HDR = 'cm-tw-h';

class TableWidget extends WidgetType {
	// Widgets that reuse a table DOM must also share its live measurement.
	private readonly measurement: TableHeight;

	public constructor(
		private source: TableSource,
		private context: RenderedContentContext,
		private readOnly: boolean,
		private settings: EditorSettings | null,
		previous: WidgetType | undefined,
		private reuseActiveDOM: boolean,
	) {
		super();
		this.measurement = previous instanceof TableWidget ? previous.measurement : new TableHeight();
	}

	public eq(other: TableWidget) {
		// CodeMirror can recycle DOM between identical tables as they scroll in and out
		// of view. Its ResizeObserver must still write to this table's measurement.
		if (this.measurement !== other.measurement) return false;
		return this.source.text === other.source.text && this.readOnly === other.readOnly && this.settings === other.settings;
	}

	public updateDOM(dom: HTMLElement, _view: EditorView, previous: TableWidget) {
		return this.reuseActiveDOM && this.measurement === previous.measurement && !!dom.querySelector(`.${activeCellClass}`);
	}

	public get estimatedHeight() {
		return this.measurement.estimate;
	}

	public destroy(dom: HTMLElement) {
		this.measurement.stopObserving(dom);
	}

	// CodeMirror passes a position relative to this widget. Prefer exact caret
	// coordinates, then use the rendered cell (e.g. after structural undo).
	public coordsAt(dom: HTMLElement, pos: number, side: number) {
		const caret = activeCellCoords(dom, pos, side);
		if (caret) return caret;

		// The Markdown delimiter has no DOM row. Use the corresponding header cell.
		// `this.source.from` may be stale on a reused widget, but it matches the offset
		// baked into `this.source.rows`, so adding the widget-relative `pos` cancels it out.
		const location = cellAtPosition(this.source, this.source.from + pos, 'header');
		if (!location) return null;
		const table = dom.querySelector('table');
		const cell = table?.rows[location.row]?.cells[location.column];
		return cell?.getBoundingClientRect() ?? null;
	}

	public toDOM(view: EditorView) {
		// Use the owning document/window instead of globals so that
		// the widget works correctly in separate Electron windows.
		const doc = view.dom.ownerDocument;

		const table = tableFromSource(this.source);
		const numCols = table.header.cells.length;
		const numBodyRows = table.body.length;

		const container = doc.createElement('div');
		container.classList.add(W);

		const tableEl = doc.createElement('table');

		const findModifiedLink = (e: MouseEvent) => {
			const settings = view.state.facet(editorSettingsFacet);
			const modifier = settings?.preferMacShortcuts ? e.metaKey : e.ctrlKey;
			return modifier ? (e.target as Element | null)?.closest<HTMLAnchorElement>('a[href]') ?? null : null;
		};

		const mkCell = (text: string, r: number, c: number, isHdr: boolean) => {
			const el = doc.createElement(isHdr ? 'th' : 'td');
			el.classList.add(CELL);
			if (isHdr) el.classList.add(HDR);
			el.dataset.row = String(r);
			el.dataset.col = String(c);

			// Shows rendered inline markdown. The active cell hides it behind the cell editor.
			const textDiv = doc.createElement('div');
			textDiv.classList.add(cellTextClass);
			textDiv.contentEditable = 'false';
			renderInlineMarkdown(textDiv, text, view.state);
			el.appendChild(textDiv);

			if (!this.readOnly) {
				el.onmousedown = (e) => {
					if (e.button !== 0 || findModifiedLink(e)) return;
					e.preventDefault();
					const offset = cellOffsetAtPoint(textDiv, e.clientX, e.clientY);
					const source = tableSourceForContainer(view, container);
					if (source) openCell(view, source, { row: r, column: c }, offset);
				};
				el.oncontextmenu = (e) => view.plugin(tableContextMenu)?.open(e, container, { row: r, column: c });
			}

			return el;
		};

		// ---- Hover "+" buttons (absolute positioned) ----
		// These are tiny buttons that sit on the right/bottom edge of each cell
		// and appear only on hover. No extra columns needed.
		const mkAddBtn = (kind: 'ac' | 'ar', title: string, anchorCell: HTMLElement, onClick: ()=> void) => {
			const wrapper = doc.createElement('span');
			wrapper.contentEditable = 'false';
			wrapper.classList.add(`cm-tw-${kind}-wrap`);
			const btn = doc.createElement('button');
			btn.classList.add(`cm-tw-${kind}`);
			btn.textContent = '+';
			btn.title = title;
			btn.tabIndex = -1;
			btn.onmousedown = (e) => {
				if (e.button !== 0) return; // left-click only
				e.preventDefault();
				e.stopPropagation();
				onClick();
			};
			wrapper.appendChild(btn);
			anchorCell.appendChild(wrapper);
		};

		const mkAddColBtn = (afterCol: number, anchorCell: HTMLElement) => {
			mkAddBtn('ac', view.state.phrase('Add column to the right'), anchorCell, () => {
				applyStructuralEdit(view, container, { row: 0, column: afterCol }, t => addColumn(t, afterCol), () => ({ row: 0, column: afterCol + 1 }));
			});
		};

		const mkAddRowBtn = (afterBodyIdx: number, anchorCell: HTMLElement) => {
			mkAddBtn('ar', view.state.phrase('Add row below'), anchorCell, () => {
				applyStructuralEdit(view, container, { row: afterBodyIdx + 1, column: 0 }, t => addRow(t, afterBodyIdx), () => ({ row: afterBodyIdx + 2, column: 0 }));
			});
		};

		// ---- Build header ----
		const thead = doc.createElement('thead');
		const headerTr = doc.createElement('tr');
		for (let c = 0; c < numCols; c++) {
			const cell = mkCell(table.header.cells[c].content, 0, c, true);
			// "+" on right edge of every header cell → add column
			if (!this.readOnly) mkAddColBtn(c, cell);
			// "+" on bottom edge of first header cell → add row below header
			if (!this.readOnly && c === 0) mkAddRowBtn(-1, cell);
			headerTr.appendChild(cell);
		}
		thead.appendChild(headerTr);
		tableEl.appendChild(thead);

		// ---- Build body ----
		const tbody = doc.createElement('tbody');
		for (let r = 0; r < numBodyRows; r++) {
			const tr = doc.createElement('tr');
			for (let c = 0; c < numCols; c++) {
				const cell = mkCell(table.body[r].cells[c].content, r + 1, c, false);
				// "+" on bottom edge of first column cell → add row
				if (!this.readOnly && c === 0) mkAddRowBtn(r, cell);
				tr.appendChild(cell);
			}
			tbody.appendChild(tr);
		}
		tableEl.appendChild(tbody);
		container.appendChild(tableEl);

		this.measurement.observe(container);

		container.addEventListener('mousedown', (e) => {
			// Scrollbar clicks must not move focus out of the active cell editor.
			if (e.target === container) {
				e.preventDefault();
				return;
			}
			if (e.button !== 0) return;
			const anchor = findModifiedLink(e);
			if (!anchor) return;
			e.preventDefault();
			this.context.openLink(anchor.getAttribute('href')!);
		});

		// Mousemove carries the live modifier state, so it can toggle the
		// pointer cursor without separate keydown/keyup tracking.
		container.addEventListener('mousemove', (e) => {
			container.classList.toggle('cm-tw-mod-link', !!findModifiedLink(e));
		});

		return container;
	}

	public ignoreEvent() { return true; }
}

// ===================== THEME =====================
const tableTheme = EditorView.theme({
	// Root — no border, no background, just positioning context
	[`& .${W}`]: {
		position: 'relative',
		display: 'block',
		width: '100%',
		maxWidth: '100%',
		overflowX: 'auto',
		contain: 'inline-size',
		outline: 'none',
		padding: '18px 14px',
		boxSizing: 'border-box',
	},
	[`& .${W} table`]: {
		borderCollapse: 'collapse',
		tableLayout: 'auto',
	},
	// Selection halo when the document selection covers the whole table.
	[`& .${W}.cm-tw-selected`]: {
		backgroundColor: 'var(--joplin-selected-color, rgba(0,120,255,0.18))',
		borderRadius: '4px',
	},
	'& .cm-line.cm-tw-source': {
		// A long row must not increase the wrapping width of surrounding paragraphs.
		contain: 'inline-size',
		whiteSpace: 'pre',
		overflowWrap: 'normal',
		wordBreak: 'normal',
		fontFamily: 'var(--joplin-monospace-font, monospace)',
	},
	'& .cm-tw-match-current': {
		outline: '2px solid var(--joplin-color3, #0078ff)',
		outlineOffset: '-2px',
	},
	[`& .${cellTextClass} a[href]`]: {
		textDecoration: 'underline',
	},
	[`& .${W}.cm-tw-mod-link .${cellTextClass} a[href]`]: {
		cursor: 'pointer',
	},

	// Cells
	[`& .${CELL}`]: {
		border: '1px solid var(--joplin-divider-color, #ddd)',
		padding: '6px 10px',
		// Narrow columns wrap down to this width, then the table scrolls horizontally instead.
		minWidth: '5em',
		// The root editor's line wrapping lets text break inside words, which would let columns collapse.
		wordBreak: 'normal',
		overflowWrap: 'normal',
		verticalAlign: 'top',
		lineHeight: '1.5',
		fontSize: 'inherit',
		fontFamily: 'inherit',
		position: 'relative', // anchor for + buttons
	},
	// Keep empty cells clickable and preserve whitespace in rendered Markdown.
	// Matches the nested editor's lineWrapping white-space so text wraps the same when a cell opens.
	[`& .${cellTextClass}`]: {
		minHeight: '1.2em',
		cursor: 'text',
		whiteSpace: 'break-spaces',
	},
	[`& .${CELL}:focus-within`]: {
		backgroundColor: 'var(--joplin-selected-color, rgba(0,120,255,0.06))',
		boxShadow: 'inset 0 0 0 2px var(--joplin-color3, #0078ff)',
	},
	[`& .${HDR}`]: {
		fontWeight: 'bold',
		backgroundColor: 'var(--joplin-background-color3, #f0f0f0)',
	},

	['& .cm-tw-ac-wrap']: {
		position: 'absolute',
		top: '50%',
		right: '-12px',
		transform: 'translateY(-50%)',
		zIndex: '30',
		display: 'none',
	},
	['& .cm-tw-ar-wrap']: {
		position: 'absolute',
		bottom: '-12px',
		left: '50%',
		transform: 'translateX(-50%)',
		zIndex: '30',
		display: 'none',
	},
	// Show add buttons on hover for pointer devices, and on focus for touch devices so
	// tapping an unfocused cell cannot accidentally hit an invisible "+" button.
	'@media (hover: hover)': {
		[`.${CELL}:hover > .cm-tw-ac-wrap`]: {
			display: 'block',
		},
		[`.${CELL}:hover > .cm-tw-ar-wrap`]: {
			display: 'block',
		},
	},
	'@media (hover: none)': {
		[`.${CELL}:focus-within > .cm-tw-ac-wrap`]: {
			display: 'block',
		},
		[`.${CELL}:focus-within > .cm-tw-ar-wrap`]: {
			display: 'block',
		},
	},
	// "+" button styles (shared)
	['& .cm-tw-ac, & .cm-tw-ar']: {
		width: '22px',
		height: '22px',
		lineHeight: '20px',
		fontSize: '16px',
		fontWeight: 'bold',
		border: '1px solid var(--joplin-divider-color, #ccc)',
		borderRadius: '50%',
		backgroundColor: 'var(--joplin-background-color, #fff)',
		color: 'var(--joplin-color3, #0078ff)',
		cursor: 'pointer',
		padding: '0',
		textAlign: 'center',
		'&:hover': {
			backgroundColor: 'var(--joplin-color3, #0078ff)',
			color: '#fff',
			borderColor: 'var(--joplin-color3, #0078ff)',
		},
	},
});

// View plugin that tags table widget containers with a class when the
// document selection fully covers their range, so they visually pick up
// the selection halo (drag-select, Ctrl+A, etc.) like other text would.
const selectionHighlight = ViewPlugin.fromClass(class {
	public constructor(view: EditorView) { this.update_(view); }
	public update(update: ViewUpdate) {
		if (update.selectionSet || update.docChanged || update.viewportChanged) {
			this.update_(update.view);
		}
	}
	private update_(view: EditorView) {
		const sel = view.state.selection.main;
		for (const c of tableContainers(view)) {
			const range = tableRangeForContainer(view, c);
			if (!range) continue;
			const covered = sel.from <= range.from && sel.to >= range.to && sel.from !== sel.to;
			c.classList.toggle('cm-tw-selected', covered);
		}
	}
});

// ===================== EXTENSION =====================
const renderTables = (context: RenderedContentContext) => {
	const decorations = tableDecorationField((source, state, previous, reuseActiveDOM) => new TableWidget(source, context, state.readOnly, state.facet(editorSettingsFacet), previous, reuseActiveDOM));
	return [
		tableTheme,
		activeCellField,
		tableSearchExtension,
		tableAlignmentExtension,
		tableHistoryExtension,
		decorations,
		tableContextMenu,
		cellEditorPlugin,
		selectionHighlight,
		keymap.of([
			{ key: 'ArrowLeft', run: view => enterTable(view, decorations, 'left') },
			{ key: 'ArrowRight', run: view => enterTable(view, decorations, 'right') },
			{ key: 'ArrowUp', run: view => enterTable(view, decorations, 'up') },
			{ key: 'ArrowDown', run: view => enterTable(view, decorations, 'down') },
		]),
		EditorView.domEventHandlers({
			mousedown: (event) => {
				if ((event.target as Element).closest(`.${W}`)) return true;
				return false;
			},
		}),
	];
};

export default renderTables;
