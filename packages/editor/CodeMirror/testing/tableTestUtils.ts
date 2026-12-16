import createEditorSettings from '../../testing/createEditorSettings';
import editorSettingsExtension from '../extensions/editorSettingsExtension';
import { EditorSelection, EditorState, Extension, SelectionRange } from '@codemirror/state';
import { Command, EditorView } from '@codemirror/view';
import { history } from '@codemirror/commands';
import createTestEditor from './createTestEditor';
import renderTables from '../extensions/rendering/renderTables';
import { RenderedContentContext } from '../extensions/rendering/types';
import { EditorSettings } from '../../types';
import { cellTextClass } from '../extensions/rendering/tables/tableDom';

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

const activeEditors: EditorView[] = [];

export const trackEditor = (editor: EditorView) => {
	activeEditors.push(editor);
	return editor;
};

export const cleanupEditors = () => {
	while (activeEditors.length) activeEditors.pop()!.destroy();
	document.body.innerHTML = '';
};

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

export const clickContextMenuItem = async (editor: EditorView, row: number, column: number, label: string) => {
	cellElement(editor, row, column).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	const item = [...editor.dom.querySelectorAll('.cm-tw-ctx-item')].find(el => el.textContent?.includes(label))!;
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
	nested.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
	await flush();
};

export const rootCommand = async (editor: EditorView, command: Command) => {
	command(editor);
	await flush();
};
