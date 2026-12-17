import { EditorView } from '@codemirror/view';
import { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { getActiveCell } from '../../../tables/activeCellState';
import { closeCell } from '../../../tables/tableEditing';
import { cleanupEditors } from '../../../testing/createTestEditor';
import { cellEditor, cellElement, clickContextMenuItem, clickElement, createEditor, openCellByClick, pressKey, simpleTable, type } from '../../../testing/tableTestUtils';

const openMenu = (editor: EditorView, row: number, column: number) => {
	cellElement(editor, row, column).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	return editor.dom.querySelector<HTMLElement>('.cm-tw-ctx');
};

describe('tableContextMenu', () => {
	afterEach(cleanupEditors);

	test('rebuilding the table releases the menu keyboard listener immediately', async () => {
		const editor = await createEditor(simpleTable);
		const menu = openMenu(editor, 1, 0)!;
		const settings = editor.state.facet(editorSettingsFacet)!;
		// Changing any setting reconfigures the editor, which rebuilds the table widget.
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, markdownMarkEnabled: !settings.markdownMarkEnabled }) });
		expect(menu.isConnected).toBe(false);

		const event = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
		window.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(false);
	});

	test('inserting a row keeps the clicked column and deleting it returns to the previous row', async () => {
		const editor = await createEditor(simpleTable);
		await clickContextMenuItem(editor, 1, 1, 'Insert row below');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });

		await clickContextMenuItem(editor, 2, 1, 'Delete row');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
	});

	test('deleting the header promotes the first body row and deleting the only row removes the table', async () => {
		const editor = await createEditor('| a | b |\n|:--|--:|\n| x | y |');
		await clickContextMenuItem(editor, 0, 1, 'Delete row');
		expect(editor.state.doc.toString()).toBe('| x   |   y |\n| :-- | --: |');

		await clickContextMenuItem(editor, 0, 1, 'Delete row');
		expect(editor.state.doc.toString()).toBe('');
	});

	test('moving a column opens the moved cell and deleting without an active cell leaves the editor closed', async () => {
		const editor = await createEditor(simpleTable);
		await clickContextMenuItem(editor, 1, 1, 'Move column left');
		expect(editor.state.doc.line(3).text).toBe('| y   | x   |');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');

		closeCell(editor);
		await clickContextMenuItem(editor, 1, 1, 'Delete column');
		expect(editor.state.doc.line(3).text).toBe('| y   |');
		expect(getActiveCell(editor.state)).toBeNull();

		await clickContextMenuItem(editor, 1, 0, 'Delete column');
		expect(editor.state.doc.toString()).toBe('');
	});

	test('keyboard navigation should select, highlight, and activate items without moving the cell caret', async () => {
		const editor = await createEditor(simpleTable);
		const nested = (await openCellByClick(editor, 1, 0))!;
		nested.dispatch({ selection: { anchor: 1 } });

		const menu = openMenu(editor, 1, 0)!;
		expect(menu).not.toBeNull();
		const items = [...menu.querySelectorAll<HTMLElement>('.cm-tw-ctx-item')];

		await pressKey(nested, 'ArrowDown');
		expect(items[0].classList.contains('cm-tw-ctx-active')).toBe(true);
		expect(nested.state.selection.main.head).toBe(1);

		await pressKey(nested, 'ArrowLeft');
		expect(items[0].classList.contains('cm-tw-ctx-active')).toBe(true);
		expect(nested.state.selection.main.head).toBe(1);

		// Wraps to last item ("Delete column"), highlighting column 0.
		await pressKey(nested, 'ArrowUp');
		expect(items[items.length - 1].classList.contains('cm-tw-ctx-active')).toBe(true);
		expect(cellElement(editor, 0, 0).classList.contains('cm-tw-hl')).toBe(true);
		expect(cellElement(editor, 1, 0).classList.contains('cm-tw-hl')).toBe(true);

		const before = editor.state.doc.toString();
		await pressKey(nested, 'Escape');
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
		expect(editor.dom.querySelector('.cm-tw-hl')).toBeNull();
		expect(editor.state.doc.toString()).toBe(before);

		openMenu(editor, 1, 0);
		await pressKey(nested, 'ArrowDown');
		await pressKey(nested, 'Enter');
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
		expect(editor.state.doc.lines).toBe(4);
	});

	test('should close on clicking inside the active cell, document edits, and window blur', async () => {
		const editor = await createEditor(simpleTable);
		const nested = (await openCellByClick(editor, 1, 0))!;

		expect(openMenu(editor, 1, 0)).not.toBeNull();
		await clickElement(nested.contentDOM);
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();

		expect(openMenu(editor, 1, 0)).not.toBeNull();
		type(nested, '!');
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();

		expect(openMenu(editor, 1, 0)).not.toBeNull();
		window.dispatchEvent(new Event('blur'));
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
	});

	test('right-clicking a menu item should not execute its action', async () => {
		const editor = await createEditor(simpleTable);
		const before = editor.state.doc.toString();
		const menu = openMenu(editor, 1, 0)!;
		const items = menu.querySelectorAll<HTMLElement>('.cm-tw-ctx-item');
		const target = items[items.length - 1];

		target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 }));
		const contextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		target.dispatchEvent(contextMenu);

		expect(contextMenu.defaultPrevented).toBe(true);
		expect(editor.state.doc.toString()).toBe(before);
		expect(editor.dom.querySelector('.cm-tw-ctx')).not.toBeNull();
	});
});
