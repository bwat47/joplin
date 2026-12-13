import { highlightingFor } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { SyntaxNode } from '@lezer/common';
import { getStyleTags } from '@lezer/highlight';
import { MarkdownParser, parser } from '@lezer/markdown';
import dompurify = require('dompurify');
import { EditorSettings } from '../../../../types';
import markdownExtensions from '../../../markdownExtensions';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { cellBreakPattern } from './cellText';

// A cell can close before the note's incremental parser reaches its edits.
// Parse just the cell with the same inline grammar as the nested editor.
const parsers = new WeakMap<EditorSettings, MarkdownParser>();
const defaultParser = parser.configure(markdownExtensions(null, true));
const cellParser = (settings: EditorSettings | null) => {
	if (!settings) return defaultParser;
	let configured = parsers.get(settings);
	if (!configured) {
		configured = parser.configure(markdownExtensions(settings, true));
		parsers.set(settings, configured);
	}
	return configured;
};

// These nodes have matching opening and closing markers as their outer children.
const wrappers = new Map<string, { tag: string; className?: string }>([
	['StrongEmphasis', { tag: 'strong' }],
	['Emphasis', { tag: 'em' }],
	['InlineCode', { tag: 'code', className: 'cm-inlineCode' }],
	['Strikethrough', { tag: 'del', className: 'cm-strike' }],
	['Highlight', { tag: 'mark', className: 'cm-highlighted' }],
	['Insert', { tag: 'ins', className: 'cm-insert' }],
	['Link', { tag: 'a' }],
]);

const renderInlineMarkdown = (parent: HTMLElement, text: string, state?: EditorState) => {
	parent.replaceChildren();
	if (!text) return;
	const doc = parent.ownerDocument;
	const tree = cellParser(state?.facet(editorSettingsFacet) ?? null).parse(text);

	// Table breaks and escaped pipes also occur inside literal code spans.
	const appendLiteral = (target: HTMLElement, source: string) => {
		const lines = source.replace(/\\\|/g, '|').split(cellBreakPattern);
		for (let i = 0; i < lines.length; i++) {
			if (i) target.appendChild(doc.createElement('br'));
			if (lines[i]) target.append(lines[i]);
		}
	};

	// Only create known elements. All other input, including arbitrary HTML,
	// stays in text nodes. The only user-supplied attribute is the link URL.
	const render = (target: HTMLElement, node: SyntaxNode) => {
		if (node.name === 'Document' || node.name === 'Paragraph') {
			renderChildren(target, node, node.from, node.to);
			return;
		}
		if (node.name === 'Escape') {
			target.append(text.slice(node.from + 1, node.to));
			return;
		}

		const wrapper = wrappers.get(node.name);
		if (!wrapper || !node.firstChild || !node.lastChild) {
			appendLiteral(target, text.slice(node.from, node.to));
			return;
		}
		const element = doc.createElement(wrapper.tag);
		const from = node.firstChild.to;
		let to = node.lastChild.from;
		if (node.name === 'Link') {
			// A URL can itself be the label. Only use the destination after ']'.
			const close = node.getChildren('LinkMark')[1];
			const url = close && node.getChildren('URL').find(child => child.from >= close.to);
			if (!url || close.from === from) {
				appendLiteral(target, text.slice(node.from, node.to));
				return;
			}
			to = close.from;
			let href = text.slice(url.from, url.to).replace(/\\\|/g, '|');
			if (href.startsWith('<') && href.endsWith('>')) href = href.slice(1, -1);
			if (dompurify.isValidAttribute('a', 'href', href)) element.setAttribute('href', href);
		}

		const style = getStyleTags(node);
		const classes = state && style && highlightingFor(state, style.tags);
		if (classes) element.className = classes;
		if (wrapper.className) element.classList.add(wrapper.className);
		if (node.name === 'InlineCode') {
			appendLiteral(element, text.slice(from, to));
		} else {
			renderChildren(element, node, from, to);
		}
		target.appendChild(element);
	};

	// Lezer leaves plain text in the gaps between syntax nodes.
	const renderChildren = (target: HTMLElement, node: SyntaxNode, from: number, to: number) => {
		let pos = from;
		for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
			if (child.from < from) continue;
			if (pos < child.from) target.append(text.slice(pos, child.from));
			render(target, child);
			pos = child.to;
		}
		if (pos < to) target.append(text.slice(pos, to));
	};

	render(parent, tree.topNode);
};

export default renderInlineMarkdown;
