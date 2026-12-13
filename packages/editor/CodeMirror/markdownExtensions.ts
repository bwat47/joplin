import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { Command } from '@codemirror/view';
import lookUpLanguage from './utils/markdown/codeBlockLanguages/lookUpLanguage';
import { Autolink, MarkdownExtension, Strikethrough, GFM as GitHubFlavoredMarkdownExtension } from '@lezer/markdown';
import markdownMathExtension, { inlineMathConfig } from './extensions/markdownMathExtension';
import markdownHighlightExtension, { markdownInsertExtension } from './extensions/markdownHighlightExtension';
import markdownFrontMatterExtension from './extensions/markdownFrontMatterExtension';
import { toggleBolded, toggleCode, toggleItalicized, toggleMath } from './editorCommands/markdownCommands';
import { showLinkEditor } from './utils/handleLinkEditRequests';
import { EditorSettings } from '../types';

export const markdownOpeningBrackets = '`([{\'"‘“（《「『【〔〖〘〚'.split('');

export const inlineFormattingBindings: readonly (readonly [string, Command])[] = [
	['Mod-b', toggleBolded],
	['Mod-i', toggleItalicized],
	['Mod-$', toggleMath],
	['Mod-`', toggleCode],
	['Mod-k', showLinkEditor],
];

const markdownExtensions = (settings: EditorSettings | null, inlineOnly: boolean): MarkdownExtension => [
	// A cell's lines are separated by <br> in the note. Block markers on
	// those lines are literal text, even when the cursor moves away.
	inlineOnly ? [
		Autolink, Strikethrough,
		{ remove: [
			'LinkReference', 'IndentedCode', 'FencedCode', 'Blockquote', 'HorizontalRule',
			'BulletList', 'OrderedList', 'ATXHeading', 'HTMLBlock', 'SetextHeading',
		] },
	] : [GitHubFlavoredMarkdownExtension, markdownFrontMatterExtension],
	settings?.markdownMarkEnabled ? markdownHighlightExtension : [],
	settings?.markdownInsertEnabled ? markdownInsertExtension : [],
	// Don't highlight KaTeX if the user disabled it
	settings?.katexEnabled ? (inlineOnly ? inlineMathConfig : markdownMathExtension) : [],
];

// The main editor and the table cell editor supply their own keymaps.
export const markdownLanguageExtension = (settings: EditorSettings, inlineOnly = false) => {
	return markdown({
		extensions: markdownExtensions(settings, inlineOnly),
		codeLanguages: lookUpLanguage,
		addKeymap: false,
		...(!settings.autocompleteMarkup && {
			completeHTMLTags: false,
			htmlTagLanguage: html({ matchClosingTags: false, autoCloseTags: false }),
		}),
	});
};

export default markdownExtensions;
