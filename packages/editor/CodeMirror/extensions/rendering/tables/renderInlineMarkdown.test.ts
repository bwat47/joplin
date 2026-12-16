import { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { EditorSelection, EditorState } from '@codemirror/state';
import { syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import { createHighlighting } from '../../../theme';
import createEditorSettings from '../../../../testing/createEditorSettings';
import visibleEditorText from '../../../testing/visibleEditorText';
import { getActiveCell } from './activeCellState';
import renderInlineMarkdown from './renderInlineMarkdown';
import { cellEditor, cellElement, cellTextElement, cleanupEditors, createEditor, flush, openCellByClick, pressKey, type } from '../../../testing/tableTestUtils';

describe('renderInlineMarkdown', () => {
	const render = (source: string, state: EditorState | null = null) => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, source, state);
		return div;
	};
	afterEach(() => {
		Reflect.deleteProperty(document, 'caretPositionFromPoint');
		Reflect.deleteProperty(document, 'caretRangeFromPoint');
		cleanupEditors();
	});

	test.each([
		{ input: 'plain text', expected: 'plain text', inner: 'plain text' },
		{ input: '**bold**', expected: 'bold', inner: '<strong>bold</strong>' },
		{ input: '__bold__', expected: 'bold', inner: '<strong>bold</strong>' },
		{ input: '*italic*', expected: 'italic', inner: '<em>italic</em>' },
		{ input: '_italic_', expected: 'italic', inner: '<em>italic</em>' },
		{ input: '`code`', expected: 'code', inner: '<code class="cm-inlineCode">code</code>' },
		{ input: '~~strike~~', expected: 'strike', inner: '<del class="cm-strike">strike</del>' },
		{ input: '[label](https://example.com)', expected: 'label', inner: '<a href="https://example.com">label</a>' },
		{ input: 'a **b** c', expected: 'a b c', inner: 'a <strong>b</strong> c' },
		{ input: 'a \\| b', expected: 'a | b', inner: 'a | b' },
		{ input: '**[label](https://example.com)**', expected: 'label', inner: '<strong><a href="https://example.com">label</a></strong>' },
		{ input: '[**label**](https://example.com)', expected: 'label', inner: '<a href="https://example.com"><strong>label</strong></a>' },
		{ input: '*[label](https://example.com)*', expected: 'label', inner: '<em><a href="https://example.com">label</a></em>' },
		{ input: '**~~strike~~**', expected: 'strike', inner: '<strong><del class="cm-strike">strike</del></strong>' },
		{ input: '`**not bold**`', expected: '**not bold**', inner: '<code class="cm-inlineCode">**not bold**</code>' },
		{ input: '``a`b``', expected: 'a`b', inner: '<code class="cm-inlineCode">a`b</code>' },
		{ input: '`a\\|b`', expected: 'a|b', inner: '<code class="cm-inlineCode">a|b</code>' },
		{ input: '`a<br/>b`', expected: 'ab', inner: '<code class="cm-inlineCode">a<br>b</code>' },
		{ input: 'a*b*c', expected: 'abc', inner: 'a<em>b</em>c' },
		{ input: '\\*literal\\*', expected: '*literal*', inner: '*literal*' },
		{ input: '***both***', expected: 'both', inner: '<em><strong>both</strong></em>' },
		{ input: '**a<BR />b**', expected: 'ab', inner: '<strong>a<br>b</strong>' },
		{ input: '[a](https://example.com/a(b) "title")', expected: 'a', inner: '<a href="https://example.com/a(b)">a</a>' },
		{ input: '[www.example.com](url)', expected: 'www.example.com', inner: '<a href="url">www.example.com</a>' },
		{ input: '[a][ref]', expected: '[a][ref]', inner: '[a][ref]' },
		{ input: 'foo_bar_baz', expected: 'foo_bar_baz', inner: 'foo_bar_baz' },
		{ input: 'line1<br>line2', expected: 'line1line2', inner: 'line1<br>line2' },
	])('renders $input', ({ input, expected, inner }) => {
		const div = render(input);
		expect(div.textContent).toBe(expected);
		expect(div.innerHTML).toBe(inner);
	});

	test.each([
		['H<sub>2</sub>O and x<SUP>2</SUP>', 'H<sub>2</sub>O and x<sup>2</sup>'],
		['<strike>**old** <sup>2</sup></strike>', '<strike><strong>old</strong> <sup>2</sup></strike>'],
		['*<sub>a<sub>b</sub>c</sub>*', '<em><sub>a<sub>b</sub>c</sub></em>'],
		['<sup>a<br>b\\|c</sup>', '<sup>a<br>b|c</sup>'],
	])('renders supported inline HTML in %s', (source, expected) => {
		expect(render(source).innerHTML).toBe(expected);
	});

	test('applies only the supported color from inline HTML', () => {
		const div = render('<span onclick="test()" style="position:fixed; color: red;">**red**</span><sup id="test">2</sup>');
		expect(div.innerHTML).toBe('<span style="color: red;"><strong>red</strong></span><sup>2</sup>');
	});

	test.each(['<sup>x', '<sub></sub>', '<strike> </strike>', '<sup />', '<sup>x</sub>', '<sup><sub>x</sup></sub>'])(
		'keeps incomplete or empty HTML visible in %s', source => {
			const div = render(source, EditorState.create({ extensions: syntaxHighlighting(classHighlighter) }));
			expect(div.textContent).toBe(source);
			expect(div.querySelector('sup, sub, strike')).toBeNull();
			expect(div.querySelector('.cm-htmlTag')).not.toBeNull();
		},
	);

	test('does not let raw HTML through', () => {
		const div = render('<script>alert(1)</script>');
		expect(div.querySelector('script')).toBeNull();
		expect(div.textContent).toBe('<script>alert(1)</script>');
	});

	test.each([
		'[click](javascript:alert(1))',
		'[click](JavaScript:alert(1))',
		'[click](data:text/html,<script>alert(1)</script>)',
		'[click](vbscript:msgbox)',
	])('strips dangerous href schemes: %s', (input) => {
		const div = render(input);
		expect(div.textContent).toBe('click');
		// DOMPurify may keep the anchor element but must remove the unsafe
		// href so clicking it does nothing.
		expect(div.querySelector('a[href]')).toBeNull();
		expect(div.querySelector('script')).toBeNull();
	});

	test.each([
		{ url: 'https://example.com', expected: 'https://example.com' },
		{ url: 'http://example.com', expected: 'http://example.com' },
		{ url: 'mailto:test@example.com', expected: 'mailto:test@example.com' },
		{ url: '/relative/path', expected: '/relative/path' },
		{ url: ':/abc1234567890def', expected: ':/abc1234567890def' },
	])('produces anchors for safe URLs: $url', ({ url, expected }) => {
		const div = render(`[label](${url})`);
		const a = div.querySelector('a');
		expect(a).not.toBeNull();
		expect(a!.getAttribute('href')).toBe(expected);
	});

	test('highlights literal Markdown alongside rendered markup with the active editor theme', () => {
		const settings = createEditorSettings(1);
		settings.markdownInsertEnabled = false;
		const state = EditorState.create({ extensions: [
			editorSettingsFacet.of(settings), createHighlighting(settings.themeData), syntaxHighlighting(classHighlighter),
		] });
		const source = '++insert++ [label] https://example.com [^1] $x+2$ <small title="test">2</small>';
		const div = render(`**bold** ${source}`, state);
		expect(div.textContent).toBe(`bold ${source}`);
		expect(div.querySelector('strong.tok-strong')?.textContent).toBe('bold');
		expect(div.querySelector('ins, a, small')).toBeNull();
		expect(div.querySelector('.tok-link.tok-meta')?.textContent).toBe('[');
		expect([...div.querySelectorAll('.tok-link')].map(el => el.textContent).join('')).toBe('[label][^1]');
		expect(div.querySelector('.cm-url .tok-url')?.textContent).toBe('https://example.com');
		expect(div.querySelector('.cm-inlineMath')?.textContent).toBe('$x+2$');
		expect(div.querySelector('.cm-inlineMath .tok-number')?.textContent).toBe('2');
		expect(div.querySelector('.cm-htmlTag .tok-typeName')?.textContent).toBe('small');
		expect(div.querySelector('.cm-htmlTag .tok-string')?.textContent).toBe('"test"');
	});

	test('preserves table breaks and escaped pipes inside highlighted source', () => {
		const state = EditorState.create({ extensions: syntaxHighlighting(classHighlighter) });
		const div = render('[a\\|b<BR />c] <br> [d]', state);
		expect(div.textContent).toBe('[a|bc]  [d]');
		expect(div.querySelectorAll('br')).toHaveLength(2);
		expect(div.querySelector('.tok-link')?.textContent).toBe('[');
	});

	// JSDOM has no layout. Supply the DOM caret a browser would return before the
	// cell is replaced, then check both selections after normalization and focus.
	test.each([
		{ source: 'x<sup>ab^c</sup>', selector: 'sup', offset: 2 },
		{ source: '^plain', selector: '.cm-tw-text', offset: 0 },
		{ source: 'same [**sa^me**](url) same', selector: 'strong', offset: 2 },
		{ source: '**bold^** end', selector: 'strong', offset: 4 },
		{ source: 'a<BR />`b\\|cd^e`', selector: 'code', offset: 2 },
	])('places the caret from a rendered cell for $source', async ({ source, selector, offset }) => {
		const text = source.replace('^', '');
		const editor = await createEditor(`| A | B |\n|---|---|\n| x | ${text} |`);
		const offsetNode = cellElement(editor, 1, 1).querySelector(selector)!.lastChild!;
		Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset }) });
		const nested = await openCellByClick(editor, 1, 1);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + source.indexOf('^'));
		expect(nested.state.selection.main.head).toBe(source.replace('<BR />', '\n').indexOf('^'));
		type(nested, 'x');
		expect(editor.state.doc.toString()).toContain(source.replace('^', 'x'));
	});

	test('maps clicks in highlighted text and restores highlighting after editing', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| **bold** [cat] | y |', {
			extensions: [syntaxHighlighting(classHighlighter)],
		});
		const label = () => cellTextElement(editor, 1, 0).querySelector('.tok-link:not(.tok-meta)')!;
		const offsetNode = label().firstChild;
		Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset: 2 }) });
		const nested = await openCellByClick(editor, 1, 0);
		expect(nested.state.selection.main.head).toBe('**bold** [ca'.length);
		type(nested, 'r');
		await pressKey(nested, 'Escape');
		expect(label().textContent).toBe('cart');
	});

	test('accepts a range at an element boundary and ignores hits in another cell', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| **one**<br>two | other |');
		const range = document.createRange();
		range.setStart(cellTextElement(editor, 1, 0), 2);
		Object.assign(document, { caretRangeFromPoint: () => range });
		const nested = await openCellByClick(editor, 1, 0);
		expect(nested.state.selection.main.head).toBe('**one**\n'.length);
		range.setStart(cellTextElement(editor, 0, 0).firstChild!, 0);
		const other = await openCellByClick(editor, 1, 1);
		expect(other.state.selection.main.head).toBe('other'.length);
	});

	test('previews inline Markdown and reveals the formatting at the cursor', async () => {
		const text = '**bold** and [link](url) end';
		const editor = await createEditor(`| a | b |\n|---|---|\n| ${text} | y |`);
		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe('bold and link end');
		nested.dispatch({ selection: EditorSelection.cursor(3) });
		expect(visibleEditorText(nested)).toBe('**bold** and link end');
		nested.dispatch({ selection: EditorSelection.cursor(text.indexOf('link')) });
		expect(visibleEditorText(nested)).toBe('bold and [link](url) end');
		type(nested, 'b');
		expect(editor.state.doc.toString()).toContain('**bold** and [blink](url) end');
	});

	test.each([true, false])('uses Markdown decorations in static and active cells (inline preview = %s)', async preview => {
		const text = '~~strike~~ ==mark== ++insert++ `code` [link](url) end';
		const editor = await createEditor(`| a | b |\n|---|---|\n| ${text} | y |`, { inlineRenderingEnabled: preview });
		const cell = cellElement(editor, 1, 0);
		expect(cell.querySelector('del.cm-strike')?.textContent).toBe('strike');
		expect(cell.querySelector('mark.cm-highlighted')?.textContent).toBe('mark');
		expect(cell.querySelector('ins.cm-insert')?.textContent).toBe('insert');
		expect(cell.querySelector('code.cm-inlineCode')?.textContent).toBe('code');
		expect(getComputedStyle(cell.querySelector('a')!).textDecoration).toBe('underline');

		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe(preview ? 'strike mark insert code link end' : text);
		expect(nested.contentDOM.querySelector('.cm-strike')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-highlighted')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-insert')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-inlineCode')).not.toBeNull();
	});

	test('renders the same inline HTML in the static cell and nested editor', async () => {
		const source = 'x<sup>2</sup> <span style="color: red;"><sub>old</sub></span> end';
		const editor = await createEditor(`| a | b |\n|---|---|\n| ${source} | y |`);
		const staticCell = () => cellTextElement(editor, 1, 0);
		const checkFormatting = (root: HTMLElement) => {
			expect(root.querySelector('sup')?.textContent).toBe('2');
			expect(root.querySelector('sub')?.textContent).toBe('old');
			expect(root.querySelector<HTMLElement>('span[style*="color"]')?.style.color).toBe('red');
		};

		checkFormatting(staticCell());
		const nested = await openCellByClick(editor, 1, 0);
		checkFormatting(nested.contentDOM);
		expect(visibleEditorText(nested)).toBe('x2 old end');
		type(nested, '!');
		await pressKey(nested, 'Escape');
		checkFormatting(staticCell());
		expect(staticCell().textContent).toBe('x2 old end!');
	});

	test('follows the inline rendering setting without reopening the cell', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| **bold** end | y |', { inlineRenderingEnabled: false });
		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe('**bold** end');
		const selection = nested.state.selection;
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, inlineRenderingEnabled: true }) });
		await flush();
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.state.selection.eq(selection)).toBe(true);
		expect(visibleEditorText(nested)).toBe('bold end');
	});

	test('refreshes static formatting when Markdown settings change or a cell closes', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| ==mark== | y |');
		const cell = () => cellTextElement(editor, 1, 0);
		expect(cell().querySelector('mark')?.textContent).toBe('mark');
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, markdownMarkEnabled: false }) });
		expect(cell().textContent).toBe('==mark==');

		const nested = await openCellByClick(editor, 1, 0);
		type(nested, ' ++new++');
		await openCellByClick(editor, 1, 1);
		expect(cell().textContent).toBe('==mark== new');
		expect(cell().querySelector('ins')?.textContent).toBe('new');
	});

	test('keeps block markers literal while previewing inline formatting', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| # **title**<br>> quote<br>- [ ] item | y |');
		const nested = await openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe('# title> quote- [ ] item');
	});
});
