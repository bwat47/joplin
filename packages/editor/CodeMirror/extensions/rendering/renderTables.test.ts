import { EditorSelection, EditorState } from '@codemirror/state';
import { closeSearchPanel, openSearchPanel, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import { editorSettingsFacet } from '../editorSettingsExtension';
import { createHighlighting } from '../../theme';
import createEditorSettings from '../../../testing/createEditorSettings';
import createTestEditor from '../../testing/createTestEditor';
import renderTables from './renderTables';
import renderInlineMarkdown from './tables/renderInlineMarkdown';
import { RenderedContentContext } from './types';

const createEditor = async (initialMarkdown: string, context?: Partial<RenderedContentContext>, readOnly = false) => {
	const fullContext: RenderedContentContext = {
		resolveImageSrc: async () => '',
		openLink: () => {},
		...context,
	};
	return await createTestEditor(
		initialMarkdown,
		EditorSelection.cursor(0),
		['TableHeader'],
		[EditorState.readOnly.of(readOnly), renderTables(fullContext)],
	);
};

const findCellTextDivs = (editor: EditorView) => {
	return editor.dom.querySelectorAll<HTMLElement>('.cm-tw-text');
};

describe('renderTables', () => {
	test.each([
		{ input: 'plain text', expected: 'plain text', inner: '' },
		{ input: '**bold**', expected: 'bold', inner: '<strong>bold</strong>' },
		{ input: '__bold__', expected: 'bold', inner: '<strong>bold</strong>' },
		{ input: '*italic*', expected: 'italic', inner: '<em>italic</em>' },
		{ input: '_italic_', expected: 'italic', inner: '<em>italic</em>' },
		{ input: '`code`', expected: 'code', inner: '<code class="cm-inlineCode">code</code>' },
		{ input: '~~strike~~', expected: 'strike', inner: '<del class="cm-strike">strike</del>' },
		{ input: '[label](https://example.com)', expected: 'label', inner: '<a href="https://example.com">label</a>' },
		{ input: 'a **b** c', expected: 'a b c', inner: 'a <strong>b</strong> c' },
		// Escaped pipes are unescaped for display.
		{ input: 'a \\| b', expected: 'a | b', inner: 'a | b' },
		// Nested markup renders both layers.
		{ input: '**[label](https://example.com)**', expected: 'label', inner: '<strong><a href="https://example.com">label</a></strong>' },
		{ input: '[**label**](https://example.com)', expected: 'label', inner: '<a href="https://example.com"><strong>label</strong></a>' },
		{ input: '*[label](https://example.com)*', expected: 'label', inner: '<em><a href="https://example.com">label</a></em>' },
		{ input: '**~~strike~~**', expected: 'strike', inner: '<strong><del class="cm-strike">strike</del></strong>' },
		// Code spans stay literal.
		{ input: '`**not bold**`', expected: '**not bold**', inner: '<code class="cm-inlineCode">**not bold**</code>' },
		{ input: '``a`b``', expected: 'a`b', inner: '<code class="cm-inlineCode">a`b</code>' },
		{ input: '`a\\|b`', expected: 'a|b', inner: '<code class="cm-inlineCode">a|b</code>' },
		{ input: '`a<br/>b`', expected: 'ab', inner: '<code class="cm-inlineCode">a<br>b</code>' },
		// Follow the editor's Markdown grammar for emphasis and escapes.
		{ input: 'a*b*c', expected: 'abc', inner: 'a<em>b</em>c' },
		{ input: '\\*literal\\*', expected: '*literal*', inner: '*literal*' },
		{ input: '***both***', expected: 'both', inner: '<em><strong>both</strong></em>' },
		{ input: '**a<BR />b**', expected: 'ab', inner: '<strong>a<br>b</strong>' },
		{ input: '[a](https://example.com/a(b) "title")', expected: 'a', inner: '<a href="https://example.com/a(b)">a</a>' },
		{ input: '[www.example.com](url)', expected: 'www.example.com', inner: '<a href="url">www.example.com</a>' },
		{ input: '[a][ref]', expected: '[a][ref]', inner: '[a][ref]' },
	])('renderInlineMarkdown should render $input', ({ input, expected, inner }) => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, input);
		expect(div.textContent).toBe(expected);
		if (inner) expect(div.innerHTML).toBe(inner);
	});

	test.each([
		'foo_bar_baz',
		'my_var_name',
		'snake_case_identifier',
	])('renderInlineMarkdown should not treat intra-word underscores as emphasis: %s', (input) => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, input);
		expect(div.querySelector('em')).toBeNull();
		expect(div.textContent).toBe(input);
	});

	test('renderInlineMarkdown should treat literal <br> as a line break', () => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, 'line1<br>line2');
		expect(div.querySelectorAll('br')).toHaveLength(1);
		expect(div.textContent).toBe('line1line2');
	});

	test.each([
		['H<sub>2</sub>O and x<SUP>2</SUP>', 'H<sub>2</sub>O and x<sup>2</sup>'],
		['<strike>**old** <sup>2</sup></strike>', '<strike><strong>old</strong> <sup>2</sup></strike>'],
		['*<sub>a<sub>b</sub>c</sub>*', '<em><sub>a<sub>b</sub>c</sub></em>'],
		['<sup>a<br>b\\|c</sup>', '<sup>a<br>b|c</sup>'],
	])('renders supported inline HTML in %s', (source, expected) => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, source);
		expect(div.innerHTML).toBe(expected);
	});

	test('applies only the supported color from inline HTML', () => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, '<span onclick="test()" style="position:fixed; color: red;">**red**</span><sup id="test">2</sup>');
		expect(div.innerHTML).toBe('<span style="color: red;"><strong>red</strong></span><sup>2</sup>');
	});

	test.each(['<sup>x', '<sub></sub>', '<strike> </strike>', '<sup />', '<sup>x</sub>', '<sup><sub>x</sup></sub>'])(
		'keeps incomplete or empty HTML visible in %s', source => {
			const div = document.createElement('div');
			renderInlineMarkdown(div, source, EditorState.create({ extensions: syntaxHighlighting(classHighlighter) }));
			expect(div.textContent).toBe(source);
			expect(div.querySelector('sup, sub, strike')).toBeNull();
			expect(div.querySelector('.cm-htmlTag')).not.toBeNull();
		},
	);

	test('renderInlineMarkdown should not let raw HTML through', () => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, '<script>alert(1)</script>');
		expect(div.querySelector('script')).toBeNull();
		expect(div.textContent).toBe('<script>alert(1)</script>');
	});

	test.each([
		'[click](javascript:alert(1))',
		'[click](JavaScript:alert(1))',
		'[click](data:text/html,<script>alert(1)</script>)',
		'[click](vbscript:msgbox)',
	])('renderInlineMarkdown should strip dangerous href schemes: %s', (input) => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, input);
		// DOMPurify may keep the anchor element but must remove the unsafe
		// href so clicking it does nothing.
		const anchor = div.querySelector('a');
		expect(anchor?.getAttribute('href')).toBeFalsy();
		// And nothing executable should have leaked in.
		expect(div.querySelector('script')).toBeNull();
	});

	test.each([
		{ url: 'https://example.com', expected: 'https://example.com' },
		{ url: 'http://example.com', expected: 'http://example.com' },
		{ url: 'mailto:test@example.com', expected: 'mailto:test@example.com' },
		{ url: '/relative/path', expected: '/relative/path' },
		{ url: ':/abc1234567890def', expected: ':/abc1234567890def' },
	])('renderInlineMarkdown should produce anchors for safe URLs: $url', ({ url, expected }) => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, `[label](${url})`);
		const a = div.querySelector('a');
		expect(a).not.toBeNull();
		expect(a!.getAttribute('href')).toBe(expected);
	});

	test.each([true, false])('uses editor highlighting and respects optional Markdown syntax (enabled = %s)', enabled => {
		const settings = createEditorSettings(1);
		settings.markdownMarkEnabled = settings.markdownInsertEnabled = enabled;
		const state = EditorState.create({ extensions: [editorSettingsFacet.of(settings), syntaxHighlighting(classHighlighter)] });
		const div = document.createElement('div');
		renderInlineMarkdown(div, '# **bold** ==mark== ++insert++', state);
		expect(div.querySelector('strong.tok-strong')?.textContent).toBe('bold');
		expect(div.textContent).toBe(enabled ? '# bold mark insert' : '# bold ==mark== ++insert++');
		expect(!!div.querySelector('mark')).toBe(enabled);
		expect(!!div.querySelector('ins')).toBe(enabled);
	});

	test('highlights literal Markdown alongside rendered markup with the active editor theme', () => {
		const settings = createEditorSettings(1);
		const state = EditorState.create({ extensions: [
			editorSettingsFacet.of(settings), createHighlighting(settings.themeData), syntaxHighlighting(classHighlighter),
		] });
		const div = document.createElement('div');
		const source = '[label] https://example.com [^1] $x+2$ <small title="test">2</small>';
		renderInlineMarkdown(div, `**bold** ${source}`, state);
		expect(div.textContent).toBe(`bold ${source}`);
		expect(div.querySelector('strong')?.textContent).toBe('bold');
		expect(div.querySelector('a, small')).toBeNull();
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
		const div = document.createElement('div');
		renderInlineMarkdown(div, '[a\\|b<BR />c] <br> [d]', state);
		expect(div.textContent).toBe('[a|bc]  [d]');
		expect(div.querySelectorAll('br')).toHaveLength(2);
		expect(div.querySelector('.tok-link')?.textContent).toBe('[');
	});

	test('search should skip inactive tables and clear matches when the panel closes or the query becomes inactive', async () => {
		const editor = await createEditor('Intro\n\n| A | B |\n|---|---|\n| apple | pear |');
		const table = editor.dom.querySelector<HTMLElement>('.cm-tw');
		const scan = jest.spyOn(table, 'querySelectorAll');
		const matches = () => editor.dom.querySelectorAll('.cm-tw-match');
		const query = (search: string, regexp = false) => {
			editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, regexp })) });
		};
		try {
			editor.dispatch({ selection: { anchor: 1 } });
			expect(scan).not.toHaveBeenCalledWith('.cm-tw-text');

			openSearchPanel(editor);
			query('apple');
			expect(matches()).toHaveLength(1);
			closeSearchPanel(editor);
			expect(matches()).toHaveLength(0);
			scan.mockClear();
			editor.dispatch({ changes: { from: 1, insert: 'x' } });
			expect(scan).not.toHaveBeenCalledWith('.cm-tw-text');

			openSearchPanel(editor);
			expect(matches()).toHaveLength(1);
			query('');
			expect(matches()).toHaveLength(0);
			query('pear');
			expect(matches()[0].textContent).toBe('pear');
			query('[', true);
			expect(matches()).toHaveLength(0);
		} finally {
			scan.mockRestore();
			editor.destroy();
		}
	});

	test('cells should render inline markdown when not focused', async () => {
		const editor = await createEditor('| **bold** | *italic* |\n|---|---|\n| `code` | plain |');
		const cells = findCellTextDivs(editor);
		// 2 header cells + 2 body cells
		expect(cells).toHaveLength(4);
		expect(cells[0].querySelector('strong')?.textContent).toBe('bold');
		expect(cells[1].querySelector('em')?.textContent).toBe('italic');
		expect(cells[2].querySelector('code')?.textContent).toBe('code');
		expect(cells[3].textContent).toBe('plain');
	});

	test('table editing controls should be hidden when read-only', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| C | D |', undefined, true);
		const cells = findCellTextDivs(editor);
		expect([...cells].every(cell => cell.contentEditable === 'false')).toBe(true);
		expect(editor.dom.querySelector('.cm-tw-ac-wrap, .cm-tw-ar-wrap')).toBeNull();

		cells[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
	});

	test('cells should preserve markdown source in the underlying document', async () => {
		// After mounting, the document source should be unchanged — the widget
		// must not rewrite the markdown just because cells render formatting.
		const source = '| **bold** | b |\n|---|---|\n| x | y |';
		const editor = await createEditor(source);
		expect(editor.state.doc.toString()).toBe(source);
	});

	test('ctrl/cmd-clicking a rendered cell link should open it', async () => {
		const opened: string[] = [];
		const editor = await createEditor(
			'| [label](https://example.com) | b |\n|---|---|\n| x | y |',
			{ openLink: (link) => opened.push(link) },
		);
		const anchor = editor.dom.querySelector<HTMLAnchorElement>('.cm-tw-text a[href]');
		expect(anchor).not.toBeNull();

		anchor!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		expect(opened).toEqual([]);

		anchor!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, ctrlKey: true }));
		expect(opened).toEqual(['https://example.com']);
	});

	test('holding the modifier over a link should show the pointer cursor', async () => {
		const editor = await createEditor('| [label](https://example.com) | b |\n|---|---|\n| x | y |');
		const container = editor.dom.querySelector<HTMLElement>('.cm-tw')!;
		const anchor = editor.dom.querySelector<HTMLAnchorElement>('.cm-tw-text a[href]')!;

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		expect(container.classList.contains('cm-tw-mod-link')).toBe(false);

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ctrlKey: true }));
		expect(container.classList.contains('cm-tw-mod-link')).toBe(true);

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		expect(container.classList.contains('cm-tw-mod-link')).toBe(false);
	});
});
