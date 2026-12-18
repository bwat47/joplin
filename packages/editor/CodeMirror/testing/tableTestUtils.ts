import createEditorSettings from '../../testing/createEditorSettings';
import editorSettingsExtension from '../extensions/editorSettingsExtension';
import { EditorSelection, EditorState, Extension, SelectionRange, StateCommand, TransactionSpec } from '@codemirror/state';
import { Command, EditorView } from '@codemirror/view';
import { history } from '@codemirror/commands';
import createTestEditor, { trackEditor } from './createTestEditor';
import renderTables from '../extensions/rendering/renderTables';
import { RenderedContentContext } from '../extensions/rendering/types';
import { EditorSettings } from '../../types';
import { cellTextClass } from '../extensions/rendering/tables/tableDom';
import { activeCellField, getActiveCell, openCellEffect } from '../extensions/rendering/tables/activeCellState';
import { readTableSource } from '../extensions/rendering/tables/tableSource';

interface CreateEditorOptions {
	inlineRenderingEnabled?: boolean;
	readOnly?: boolean;
	selection?: SelectionRange | SelectionRange[];
	expectedTags?: string[];
	context?: Partial<RenderedContentContext>;
	settings?: Partial<EditorSettings>;
	extensions?: Extension[];
}

export const simpleTable = '| a | b |\n|---|---|\n| x | y |';

export const createEditor = async (
	markdown: string,
	options: CreateEditorOptions = {},
) => {
	const settings = createEditorSettings(1);
	settings.inlineRenderingEnabled = options.inlineRenderingEnabled ?? true;
	Object.assign(settings, options.settings);
	const context: RenderedContentContext = {
		resolveImageSrc: async () => '',
		openLink: () => {},
		...options.context,
	};
	const editor = await createTestEditor(
		markdown,
		options.selection ?? EditorSelection.cursor(0),
		options.expectedTags ?? ['TableHeader'],
		[
			history(),
			editorSettingsExtension(settings),
			...(options.readOnly ? [EditorState.readOnly.of(true)] : []),
			renderTables(context),
			...(options.extensions ?? []),
		],
	);
	document.body.appendChild(editor.dom);
	return trackEditor(editor);
};

export const flush = async () => {
	for (let i = 0; i < 3; i++) await Promise.resolve();
};

export const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

export const cellElement = (editor: EditorView, row: number, column: number) => {
	return editor.dom.querySelector<HTMLElement>(`.cm-tw-c[data-row="${row}"][data-col="${column}"]`)!;
};

export const cellTextElement = (editor: EditorView, row: number, column: number) => {
	return cellElement(editor, row, column).querySelector<HTMLElement>(`.${cellTextClass}`)!;
};

export const cellEditor = (editor: EditorView) => {
	const dom = editor.dom.querySelector<HTMLElement>('.cm-tw-editor .cm-editor');
	return dom ? EditorView.findFromDOM(dom)! : null;
};

export const clickElement = async (element: Element, init: MouseEventInit = {}) => {
	element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }));
	await flush();
};

export const openContextMenu = (editor: EditorView, row: number, column: number) => {
	cellElement(editor, row, column).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	return editor.dom.querySelector<HTMLElement>('.cm-tw-ctx');
};

export const clickContextMenuItem = async (editor: EditorView, row: number, column: number, label: string) => {
	const menu = openContextMenu(editor, row, column)!;
	const item = [...menu.querySelectorAll('.cm-tw-ctx-item')].find(el => el.textContent?.includes(label))!;
	await clickElement(item);
};

export const openCellByClick = async (editor: EditorView, row: number, column: number) => {
	await clickElement(cellElement(editor, row, column));
	return cellEditor(editor);
};

export const type = (nested: EditorView, text: string) => {
	nested.dispatch({ ...nested.state.replaceSelection(text), userEvent: 'input.type' });
};

export const pressKey = async (nested: EditorView, key: string, init: KeyboardEventInit = {}) => {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
	nested.contentDOM.dispatchEvent(event);
	await flush();
	return event;
};

export const rootCommand = async (editor: EditorView, command: Command) => {
	command(editor);
	await flush();
};

export const createTableState = (doc: string, extensions: Extension[] = []) => EditorState.create({
	doc,
	extensions: [activeCellField, history(), ...extensions],
});

// A state without a Markdown parser ends the table at the last consecutive line that starts with a pipe.
const tableEnd = (state: EditorState, tableFrom: number) => {
	let line = state.doc.lineAt(tableFrom);
	while (line.number < state.doc.lines && state.doc.line(line.number + 1).text.startsWith('|')) {
		line = state.doc.line(line.number + 1);
	}
	return line.to;
};

export const openCellInState = (state: EditorState, row: number, column: number, tableFrom = 0) => {
	const tableTo = tableEnd(state, tableFrom);
	const cell = readTableSource(state.doc, { from: tableFrom, to: tableTo })?.rows[row]?.cells[column];
	if (!cell) throw new Error('No such cell');
	return state.update({
		effects: openCellEffect.of({ tableFrom, tableTo, row, column, opening: {}, from: cell.contentFrom, to: cell.contentTo }),
		selection: EditorSelection.cursor(cell.contentTo),
	}).state;
};

export const applySpec = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;

export const activeCellText = (state: EditorState) => {
	const session = getActiveCell(state)!;
	return state.doc.sliceString(session.from, session.to);
};

export const runStateCommand = (state: EditorState, command: StateCommand) => {
	let result = state;
	command({ state, dispatch: tr => { result = tr.state; } });
	return result;
};
