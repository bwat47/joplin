// Joplin-native interactive table editor widget for CodeMirror 6.
// Clean design: no grip columns, table stays flush-left.
// - Hover near row/column edges → "+" button appears via absolute positioning
// - Right-click any cell → context menu for insert/move/delete
// - Clicking a cell edits its Markdown in a nested CodeMirror editor (see tables/cellEditor.ts)
// - Tab/Shift+Tab → navigate cells, Enter in last cell → adds new row

import { EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { getSearchQuery, searchPanelOpen, SearchQuery } from '@codemirror/search';
import {
	parseTable, resolveTableSource, TableSourceRanges,
	addRow, addColumn, deleteRow, deleteColumn,
	swapRows, swapColumns,
	Table,
} from '../../utils/markdown/tableUtils';
import { EditorSettings } from '../../../types';
import { RenderedContentContext } from './types';
import { editorSettingsFacet } from '../editorSettingsExtension';
import { activeCellField, getActiveCell } from './tables/activeCellState';
import tableAlignmentExtension from './tables/tableAlignmentExtension';
import tableHistoryExtension from './tables/tableHistoryExtension';
import tableDecorationField from './tables/tableDecorationField';
import { activeCellClass, activeCellCoords, cellEditorPlugin, getContainerFrom, tableContainerClass } from './tables/cellEditor';
import { CellTarget, openCell, replaceTable } from './tables/cellCommands';
import { findTableAt } from './tables/tableSource';
import renderInlineMarkdown, { cellOffsetAtPoint } from './tables/renderInlineMarkdown';

// Short class name prefix
const W = tableContainerClass;
const CELL = 'cm-tw-c';
const HDR = 'cm-tw-h';
const CTX = 'cm-tw-ctx';

const heightObservers = new WeakMap<HTMLElement, ResizeObserver>();

// The widget DOM is reused while its table is edited, so handlers resolve the current source
// at event time instead of capturing positions or a table snapshot.
const currentTableSource = (view: EditorView, container: Element) => {
	return findTableAt(view.state.doc, getContainerFrom(view, container));
};

class TableWidget extends WidgetType {
	// Widgets that reuse a table DOM must also share its live measurement.
	private readonly measurement: { height: number };
	private sourceRanges?: TableSourceRanges | null;

	public constructor(
		private tableText: string,
		private context: RenderedContentContext,
		private readOnly: boolean,
		private settings: EditorSettings | null,
		previous?: WidgetType,
		private reuseActiveDOM = false,
	) {
		super();
		this.measurement = previous instanceof TableWidget ? previous.measurement : { height: -1 };
	}

	public eq(other: TableWidget) {
		// Syntax options and theme classes are part of the rendered DOM.
		return this.tableText === other.tableText && this.readOnly === other.readOnly && this.settings === other.settings;
	}

	public updateDOM(dom: HTMLElement) {
		return this.reuseActiveDOM && !!dom.querySelector(`.${activeCellClass}`);
	}

	public get estimatedHeight() {
		return this.measurement.height;
	}

	public destroy(dom: HTMLElement) {
		heightObservers.get(dom)?.disconnect();
		heightObservers.delete(dom);
	}

	// CodeMirror passes a position relative to this widget. Prefer exact caret
	// coordinates, then use the rendered cell (e.g. after structural undo).
	public coordsAt(dom: HTMLElement, pos: number, side: number) {
		const caret = activeCellCoords(dom, pos, side);
		if (caret) return caret;

		if (this.sourceRanges === undefined) this.sourceRanges = resolveTableSource(this.tableText);
		if (!this.sourceRanges) return null;
		const { rows, delimiter } = this.sourceRanges;
		// The Markdown delimiter has no DOM row. Use the corresponding header cell.
		const inDelimiter = pos >= delimiter.lineFrom && pos <= delimiter.lineTo;
		const row = inDelimiter ? 0 : rows.findIndex(r => pos >= r.lineFrom && pos <= r.lineTo);
		if (row < 0) return null;
		const { cells } = inDelimiter ? delimiter : rows[row];
		const column = cells.findIndex(cell => pos <= cell.gapTo);
		const table = dom.querySelector('table');
		const cell = table?.rows[row]?.cells[column < 0 ? cells.length - 1 : column];
		return cell?.getBoundingClientRect() ?? null;
	}

	public toDOM(view: EditorView) {
		// Use the owning document/window instead of globals so that
		// the widget works correctly in separate Electron windows.
		const doc = view.dom.ownerDocument;
		const win = doc.defaultView!;

		const table = parseTable(this.tableText);
		if (!table) {
			const pre = doc.createElement('pre');
			pre.textContent = this.tableText;
			return pre;
		}

		const numCols = table.header.cells.length;
		const numBodyRows = table.body.length;
		const allCells: HTMLElement[][] = [];

		const container = doc.createElement('div');
		container.classList.add(W);

		const tableEl = doc.createElement('table');

		// Save the horizontal scroll position before a structural edit rebuilds
		// the widget, then restore it on the rebuilt container.
		const restoreScrollAfterRebuild = () => {
			const scrollLeft = container.scrollLeft;
			const from = getContainerFrom(view, container);
			if (scrollLeft <= 0) return;
			requestAnimationFrame(() => {
				for (const c of view.contentDOM.querySelectorAll<HTMLElement>(`.${W}`)) {
					if (getContainerFrom(view, c) === from) c.scrollLeft = scrollLeft;
				}
			});
		};

		// An edit returns null when it does not apply, or 'delete' to remove the table.
		const applyStructuralEdit = (origin: CellTarget, edit: (current: Table)=> Table | 'delete' | null, target: ((next: Table)=> CellTarget) | null) => {
			const source = currentTableSource(view, container);
			const current = source && parseTable(source.text);
			const next = current && edit(current);
			if (!source || !next) return;
			restoreScrollAfterRebuild();
			if (next === 'delete') replaceTable(view, source, null, null, origin);
			else replaceTable(view, source, next, target ? target(next) : null, origin);
		};

		const hasOpenLinkModifier = (e: MouseEvent) => {
			const settings = view.state.facet(editorSettingsFacet);
			return settings?.preferMacShortcuts ? e.metaKey : e.ctrlKey;
		};

		// ---- Cell ----
		const mkCell = (text: string, r: number, c: number, isHdr: boolean) => {
			const el = doc.createElement(isHdr ? 'th' : 'td');
			el.classList.add(CELL);
			if (isHdr) el.classList.add(HDR);
			el.dataset.row = String(r);
			el.dataset.col = String(c);

			// Shows rendered inline markdown. The active cell hides it behind the cell editor.
			const textDiv = doc.createElement('div');
			textDiv.classList.add('cm-tw-text');
			textDiv.contentEditable = 'false';
			renderInlineMarkdown(textDiv, text, view.state);
			el.appendChild(textDiv);

			if (!this.readOnly) {
				el.onmousedown = (e) => {
					if (e.button !== 0) return;
					const target = e.target as Element;
					if (hasOpenLinkModifier(e) && target.closest('a[href]')) return;
					e.preventDefault();
					const offset = cellOffsetAtPoint(textDiv, e.clientX, e.clientY);
					openCell(view, getContainerFrom(view, container), { row: r, column: c, offset });
				};
				el.oncontextmenu = (e) => showCtx(e, r, c);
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

		// Focus the new column's header cell
		const mkAddColBtn = (afterCol: number, anchorCell: HTMLElement) => {
			mkAddBtn('ac', 'Add column to the right', anchorCell, () => {
				applyStructuralEdit({ row: 0, column: afterCol }, t => addColumn(t, afterCol), () => ({ row: 0, column: afterCol + 1 }));
			});
		};

		// Focus the first cell of the new row
		const mkAddRowBtn = (afterBodyIdx: number, anchorCell: HTMLElement) => {
			mkAddBtn('ar', 'Add row below', anchorCell, () => {
				applyStructuralEdit({ row: afterBodyIdx + 1, column: 0 }, t => addRow(t, afterBodyIdx), () => ({ row: afterBodyIdx + 2, column: 0 }));
			});
		};

		// ---- Build header ----
		const thead = doc.createElement('thead');
		const headerTr = doc.createElement('tr');
		allCells[0] = [];
		for (let c = 0; c < numCols; c++) {
			const cell = mkCell(table.header.cells[c].content, 0, c, true);
			// "+" on right edge of every header cell → add column
			if (!this.readOnly) mkAddColBtn(c, cell);
			// "+" on bottom edge of first header cell → add row below header
			if (!this.readOnly && c === 0) mkAddRowBtn(-1, cell);
			allCells[0].push(cell);
			headerTr.appendChild(cell);
		}
		thead.appendChild(headerTr);
		tableEl.appendChild(thead);

		// ---- Build body ----
		const tbody = doc.createElement('tbody');
		for (let r = 0; r < numBodyRows; r++) {
			const tr = doc.createElement('tr');
			allCells[r + 1] = [];
			for (let c = 0; c < numCols; c++) {
				const cell = mkCell(table.body[r].cells[c].content, r + 1, c, false);
				// "+" on bottom edge of first column cell → add row
				if (!this.readOnly && c === 0) mkAddRowBtn(r, cell);
				allCells[r + 1].push(cell);
				tr.appendChild(cell);
			}
			tbody.appendChild(tr);
		}
		tableEl.appendChild(tbody);
		container.appendChild(tableEl);


		// ---- Highlight helpers ----
		const highlightRow = (rowIdx: number) => {
			if (rowIdx >= 0 && rowIdx < allCells.length) {
				for (const cell of allCells[rowIdx]) {
					cell.classList.add('cm-tw-hl');
				}
			}
		};
		const highlightCol = (colIdx: number) => {
			for (const row of allCells) {
				if (colIdx >= 0 && colIdx < row.length) {
					row[colIdx].classList.add('cm-tw-hl');
				}
			}
		};
		const clearHighlight = () => {
			for (const el of tableEl.querySelectorAll('.cm-tw-hl')) {
				el.classList.remove('cm-tw-hl');
			}
		};

		// ---- Context menu ----
		const showCtx = (e: MouseEvent, r: number, c: number) => {
			e.preventDefault();
			container.querySelector(`.${CTX}`)?.remove();
			clearHighlight();

			const menu = doc.createElement('div');
			menu.classList.add(CTX);
			// Use viewport coordinates since the menu is position:fixed
			menu.style.left = `${e.clientX}px`;
			menu.style.top = `${e.clientY}px`;

			type MenuItem = { icon: string; label: string; action: ()=> void; hlRow?: number; hlCol?: number; danger?: boolean };
			type MenuEntry = MenuItem | 'divider';

			// Localised via the CodeMirror phrase table. Each string below must
			// also exist as a _() entry in the host's localisation table (desktop:
			// gui/NoteEditor/NoteBody/CodeMirror/v6/utils/localisation.ts).
			const _ = (text: string) => view.state.phrase(text);

			// Dimensions come from the current source, not the snapshot this widget was built from.
			const current = parseTable(currentTableSource(view, container)?.text ?? '');
			if (!current) return;
			const cols = current.header.cells.length;
			const bodyRows = current.body.length;

			// Inserted and moved cells are opened. Deletions keep editing only if a cell was active.
			const keepEditing = !!getActiveCell(view.state);
			const edit = (change: (t: Table)=> Table | 'delete' | null, target: (t: Table)=> CellTarget, opensCell = true) => () => {
				applyStructuralEdit({ row: r, column: c }, change, opensCell || keepEditing ? target : null);
			};

			// Grouped into: insert, move, then delete, with dividers between.
			const insertGroup: MenuItem[] = [
				{ icon: '⤒', label: _('Insert row above'), action: edit(t => addRow(t, r <= 0 ? -1 : r - 2), () => ({ row: r <= 0 ? 1 : r, column: c })) },
				{ icon: '⤓', label: _('Insert row below'), action: edit(t => addRow(t, r === 0 ? -1 : r - 1), () => ({ row: r + 1, column: c })) },
				{ icon: '⇤', label: _('Insert column left'), action: edit(t => addColumn(t, c - 1), () => ({ row: r, column: c })) },
				{ icon: '⇥', label: _('Insert column right'), action: edit(t => addColumn(t, c), () => ({ row: r, column: c + 1 })) },
			];

			const moveGroup: MenuItem[] = [];
			if (r > 1) moveGroup.push({ icon: '↑', label: _('Move row up'), action: edit(t => swapRows(t, r - 1, r - 2), () => ({ row: r - 1, column: c }), false), hlRow: r });
			if (r > 0 && r < bodyRows) moveGroup.push({ icon: '↓', label: _('Move row down'), action: edit(t => swapRows(t, r - 1, r), () => ({ row: r + 1, column: c }), false), hlRow: r });
			if (c > 0) moveGroup.push({ icon: '←', label: _('Move column left'), action: edit(t => swapColumns(t, c, c - 1), () => ({ row: r, column: c - 1 }), false), hlCol: c });
			if (c < cols - 1) moveGroup.push({ icon: '→', label: _('Move column right'), action: edit(t => swapColumns(t, c, c + 1), () => ({ row: r, column: c + 1 }), false), hlCol: c });

			const deleteGroup: MenuItem[] = [];
			// Delete row: only for body rows (header row cannot be removed)
			if (r > 0) {
				deleteGroup.push({
					icon: '✕',
					label: _('Delete row'),
					danger: true,
					action: edit(t => deleteRow(t, r - 1), t => ({ row: Math.min(r, t.body.length), column: c }), false),
					hlRow: r,
				});
			}
			// Delete column: last column → delete entire table, otherwise delete that column
			deleteGroup.push({
				icon: '✕',
				label: _('Delete column'),
				danger: true,
				action: edit(t => (cols <= 1 ? 'delete' : deleteColumn(t, c)), t => ({ row: r, column: Math.min(c, t.header.cells.length - 1) }), false),
				hlCol: c,
			});

			const entries: MenuEntry[] = [];
			for (const group of [insertGroup, moveGroup, deleteGroup]) {
				if (!group.length) continue;
				if (entries.length) entries.push('divider');
				entries.push(...group);
			}

			for (const entry of entries) {
				if (entry === 'divider') {
					const sep = doc.createElement('div');
					sep.classList.add('cm-tw-ctx-divider');
					menu.appendChild(sep);
					continue;
				}
				const div = doc.createElement('div');
				div.classList.add('cm-tw-ctx-item');
				if (entry.danger) div.classList.add('cm-tw-ctx-danger');
				const icon = doc.createElement('span');
				icon.classList.add('cm-tw-ctx-icon');
				icon.textContent = entry.icon;
				const label = doc.createElement('span');
				label.classList.add('cm-tw-ctx-label');
				label.textContent = entry.label;
				div.appendChild(icon);
				div.appendChild(label);
				div.onmouseenter = () => {
					clearHighlight();
					if (entry.hlRow !== undefined) highlightRow(entry.hlRow);
					if (entry.hlCol !== undefined) highlightCol(entry.hlCol);
				};
				div.onmouseleave = () => clearHighlight();
				div.onmousedown = (ev) => {
					ev.preventDefault();
					ev.stopPropagation();
					clearHighlight();
					menu.remove();
					entry.action();
				};
				menu.appendChild(div);
			}
			container.appendChild(menu);
			// Clamp menu position so it stays within the viewport
			const menuRect = menu.getBoundingClientRect();
			const vw = win.innerWidth;
			const vh = win.innerHeight;
			if (menuRect.right > vw) menu.style.left = `${vw - menuRect.width - 4}px`;
			if (menuRect.bottom > vh) menu.style.top = `${vh - menuRect.height - 4}px`;
			const close = () => {
				clearHighlight();
				menu.remove();
				doc.removeEventListener('mousedown', close);
				win.removeEventListener('scroll', close, true);
			};
			setTimeout(() => {
				doc.addEventListener('mousedown', close);
				// Close menu on any scroll (capture phase catches scrollable parents)
				win.addEventListener('scroll', close, true);
			}, 0);
		};

		// Observe wrapping and cell edits even when updateDOM keeps this container.
		const measurement = this.measurement;
		const measure = () => {
			const height = container.offsetHeight;
			if (height > 0) measurement.height = height;
		};
		if (win.ResizeObserver) {
			const observer = new win.ResizeObserver(measure);
			observer.observe(container, { box: 'border-box' });
			heightObservers.set(container, observer);
		} else {
			win.requestAnimationFrame(measure);
		}

		// Scrollbar clicks must not move focus out of the active cell editor.
		container.addEventListener('mousedown', (e) => {
			if (e.target === container) e.preventDefault();
		});

		// Runs on mousedown, before the cell handler opens the cell, and
		// preventDefault so the cell stays out of edit mode.
		container.addEventListener('mousedown', (e) => {
			if (!hasOpenLinkModifier(e)) return;
			const anchor = (e.target as Element | null)?.closest<HTMLAnchorElement>('a[href]');
			if (!anchor) return;
			e.preventDefault();
			this.context.openLink(anchor.getAttribute('href')!);
		});

		// Mousemove carries the live modifier state, so it can toggle the
		// pointer cursor without separate keydown/keyup tracking.
		container.addEventListener('mousemove', (e) => {
			const overLink = hasOpenLinkModifier(e)
				&& !!(e.target as Element | null)?.closest('a[href]');
			container.classList.toggle('cm-tw-mod-link', overLink);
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
	// Search match highlight on a cell whose text matches the active query.
	['& .cm-tw-text.cm-tw-match']: {
		backgroundColor: 'var(--joplin-search-marker-background-color, rgba(255, 220, 0, 0.45))',
		color: 'var(--joplin-search-marker-color, inherit)',
	},
	'& .cm-tw-text a[href]': {
		textDecoration: 'underline',
	},
	[`& .${W}.cm-tw-mod-link .cm-tw-text a[href]`]: {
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
	'& .cm-tw-text': {
		minHeight: '1.2em',
		cursor: 'text',
		whiteSpace: 'break-spaces',
	},
	// Highlight the cell while its nested editor has focus.
	[`& .${CELL}:focus-within`]: {
		backgroundColor: 'var(--joplin-selected-color, rgba(0,120,255,0.06))',
		boxShadow: 'inset 0 0 0 2px var(--joplin-color3, #0078ff)',
	},
	[`& .${HDR}`]: {
		fontWeight: 'bold',
		backgroundColor: 'var(--joplin-background-color3, #f0f0f0)',
	},

	// Highlight for row/column on context menu hover
	['& .cm-tw-hl']: {
		backgroundColor: 'var(--joplin-selected-color, rgba(0,120,255,0.12)) !important',
	},

	// Position the add buttons at the column and row edges.
	['& .cm-tw-ac-wrap']: {
		position: 'absolute',
		top: '50%',
		right: '-12px',
		transform: 'translateY(-50%)',
		zIndex: '30',
		display: 'none',
	},
	[`& .${CELL}:hover > .cm-tw-ac-wrap`]: {
		display: 'block',
	},
	['& .cm-tw-ar-wrap']: {
		position: 'absolute',
		bottom: '-12px',
		left: '50%',
		transform: 'translateX(-50%)',
		zIndex: '30',
		display: 'none',
	},
	[`& .${CELL}:hover > .cm-tw-ar-wrap`]: {
		display: 'block',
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

	// Context menu
	[`& .${CTX}`]: {
		position: 'fixed',
		backgroundColor: 'var(--joplin-background-color, #fff)',
		border: '1px solid var(--joplin-divider-color, #ccc)',
		borderRadius: '6px',
		boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
		zIndex: '100',
		minWidth: '190px',
		padding: '4px 0',
		fontSize: '13px',
		'& .cm-tw-ctx-item': {
			display: 'flex',
			alignItems: 'center',
			gap: '10px',
			padding: '6px 14px',
			cursor: 'pointer',
			whiteSpace: 'nowrap',
			color: 'var(--joplin-color, #222)',
			'&:hover': {
				backgroundColor: 'var(--joplin-background-color-hover3, #f0f0f0)',
			},
		},
		'& .cm-tw-ctx-icon': {
			flex: '0 0 auto',
			width: '16px',
			textAlign: 'center',
			fontSize: '14px',
			lineHeight: '1',
			opacity: '0.75',
		},
		'& .cm-tw-ctx-danger': {
			color: 'var(--joplin-destructive-color, #d3392c)',
		},
		'& .cm-tw-ctx-danger:hover': {
			backgroundColor: 'var(--joplin-background-color-hover3, #f0f0f0)',
		},
		'& .cm-tw-ctx-divider': {
			height: '1px',
			margin: '4px 0',
			backgroundColor: 'var(--joplin-divider-color, #ddd)',
		},
	},
});

// Current bounds of a table widget. Widget DOM is reused while editing, so
// positions are read from the DOM and source rather than stored on the widget.
const getWidgetTableRange = (view: EditorView, container: HTMLElement) => {
	const from = getContainerFrom(view, container);
	const table = from < 0 ? null : findTableAt(view.state.doc, from);
	return table ? { from, to: table.to } : null;
};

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
		const containers = view.dom.querySelectorAll<HTMLElement>(`.${W}`);
		for (const c of containers) {
			const range = getWidgetTableRange(view, c);
			if (!range) continue;
			const covered = sel.from <= range.from && sel.to >= range.to && sel.from !== sel.to;
			c.classList.toggle('cm-tw-selected', covered);
		}
	}
});

// View plugin that highlights table cells whose text contains the active
// search query, and scrolls the table's internal horizontal overflow so
// the cell containing the current match (the document selection) is
// visible. Block-replaced widgets normally swallow CM6's match
// highlights, so this brings basic search feedback to tables.
const searchHighlight = ViewPlugin.fromClass(class {
	private lastQuerySig_ = '';
	public constructor(view: EditorView) { this.update_(view, true); }
	public update(update: ViewUpdate) {
		const q = getSearchQuery(update.state);
		const open = searchPanelOpen(update.state);
		const sig = `${open ? '1' : '0'}|${q.search}|${q.caseSensitive}|${q.regexp}|${q.wholeWord}|${q.valid}`;
		const queryChanged = sig !== this.lastQuerySig_;
		if (queryChanged) this.lastQuerySig_ = sig;
		if (queryChanged || update.selectionSet || update.docChanged || update.viewportChanged) {
			this.update_(update.view, queryChanged);
		}
	}
	private buildMatcher(q: SearchQuery): ((s: string)=> boolean) | null {
		if (!q.valid || !q.search) return null;
		const flags = q.caseSensitive ? 'g' : 'gi';
		try {
			const pattern = q.regexp ? q.search : q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const wrapped = q.wholeWord ? `\\b(?:${pattern})\\b` : pattern;
			const re = new RegExp(wrapped, flags);
			return (s: string) => { re.lastIndex = 0; return re.test(s); };
		} catch (_) {
			return null;
		}
	}
	private update_(view: EditorView, scrollIfActive = false) {
		const q = getSearchQuery(view.state);
		// Treat search as inactive when the panel is closed, so closing the
		// panel clears the cell highlights even if the query string is
		// retained in state.
		const matcher = searchPanelOpen(view.state) ? this.buildMatcher(q) : null;
		const sel = view.state.selection.main;
		const containers = view.dom.querySelectorAll<HTMLElement>(`.${W}`);
		for (const container of containers) {
			const range = getWidgetTableRange(view, container);
			const selInTable = !!range && sel.from >= range.from && sel.to <= range.to;
			let firstMatch: HTMLElement | null = null;
			const cells = container.querySelectorAll<HTMLElement>('.cm-tw-text');
			for (const cell of cells) {
				const text = cell.textContent ?? '';
				const isMatch = matcher ? matcher(text) : false;
				cell.classList.toggle('cm-tw-match', isMatch);
				if (isMatch && !firstMatch) firstMatch = cell;
			}
			// When search lands the document selection inside this table,
			// nudge the table's internal horizontal overflow so a matching
			// cell is at least partially visible.
			if (scrollIfActive && selInTable && firstMatch) {
				firstMatch.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		}
	}
});

// ===================== EXTENSION =====================
const renderTables = (context: RenderedContentContext) => [
	tableTheme,
	activeCellField,
	tableAlignmentExtension,
	tableHistoryExtension,
	tableDecorationField((text, state, previous, reuseActiveDOM) => new TableWidget(text, context, state.readOnly, state.facet(editorSettingsFacet), previous, reuseActiveDOM)),
	cellEditorPlugin,
	selectionHighlight,
	searchHighlight,
	EditorView.domEventHandlers({
		mousedown: (event) => {
			if ((event.target as Element).closest(`.${W}`)) return true;
			return false;
		},
	}),
];

export default renderTables;
