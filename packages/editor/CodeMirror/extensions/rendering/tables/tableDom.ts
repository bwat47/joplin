import { EditorView } from '@codemirror/view';
import { tableRangeAt, tableSourceAt } from '../../../tables/activeCellState';
import { replaceTable } from '../../../tables/tableEditing';
import { CellLocation, Table, tableFromSource } from '../../../utils/markdown/tableUtils';

export const tableContainerClass = 'cm-tw';
export const cellTextClass = 'cm-tw-text';

export const getContainerFrom = (view: EditorView, container: Element) => {
	try {
		return view.posAtDOM(container);
	} catch (_error) {
		return -1;
	}
};

export const tableContainers = (view: EditorView) => {
	return view.contentDOM.querySelectorAll<HTMLElement>(`.${tableContainerClass}`);
};

export const tableSourceForContainer = (view: EditorView, container: Element) => {
	return tableSourceAt(view.state, getContainerFrom(view, container));
};

export const tableRangeForContainer = (view: EditorView, container: Element) => {
	return tableRangeAt(view.state, getContainerFrom(view, container));
};

export const findTableContainer = (view: EditorView, tableFrom: number) => {
	for (const container of tableContainers(view)) {
		if (getContainerFrom(view, container) === tableFrom) return container;
	}
	return null;
};

const restoreScrollAfterRebuild = (view: EditorView, container: HTMLElement, from: number) => {
	const scrollLeft = container.scrollLeft;
	if (scrollLeft <= 0) return;
	container.ownerDocument.defaultView?.requestAnimationFrame(() => {
		const rebuilt = findTableContainer(view, from);
		if (rebuilt) rebuilt.scrollLeft = scrollLeft;
	});
};

export type StructuralChange = (current: Table)=> Table | 'delete' | null;

// A change returns null when it does not apply, or 'delete' to remove the table.
export const applyStructuralEdit = (view: EditorView, container: HTMLElement, origin: CellLocation, change: StructuralChange, target: ((next: Table)=> CellLocation) | null) => {
	const source = tableSourceForContainer(view, container);
	const current = source && tableFromSource(source);
	const next = current && change(current);
	if (!source || !next) return;
	if (next === 'delete') {
		replaceTable(view, source, null, null, origin, true);
	} else {
		restoreScrollAfterRebuild(view, container, source.from);
		replaceTable(view, source, next, target ? target(next) : null, origin, true);
	}
};

// Shared by successive widgets for the same table. CodeMirror asks for the replacement's
// height before removing the old DOM, including for history and direct document edits.
export class TableHeight {
	private height = -1;
	private pending: HTMLElement | null = null;
	private observers = new WeakMap<HTMLElement, ResizeObserver>();

	public get estimate() {
		// A newly mounted table may have wrapped differently since it was last visible.
		if (this.pending) this.measure(this.pending);
		return this.height;
	}

	private measure(container: HTMLElement) {
		const height = container.offsetHeight;
		if (height <= 0) return;
		this.height = height;
		if (this.pending === container) this.pending = null;
	}

	public observe(container: HTMLElement) {
		this.pending = container;
		const win = container.ownerDocument.defaultView!;
		if (win.ResizeObserver) {
			const observer = new win.ResizeObserver(() => this.measure(container));
			observer.observe(container, { box: 'border-box' });
			this.observers.set(container, observer);
		} else {
			win.requestAnimationFrame(() => {
				if (this.pending === container) this.measure(container);
			});
		}
	}

	public stopObserving(container: HTMLElement) {
		if (this.pending === container) this.pending = null;
		this.observers.get(container)?.disconnect();
		this.observers.delete(container);
	}
}
