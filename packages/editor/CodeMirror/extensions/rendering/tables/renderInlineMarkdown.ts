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

// Cell-relative Markdown ranges survive table realignment. A browser caret in a
// text node counts characters, while a caret in an element counts child nodes.
const sourceRanges = new WeakMap<Node, { from: number; to: number }>();

export const cellOffsetAtPoint = (cell: HTMLElement, x: number, y: number) => {
	const doc = cell.ownerDocument;
	const caret = doc.caretPositionFromPoint?.(x, y);
	const range = caret ? null : doc.caretRangeFromPoint?.(x, y);
	const node = caret?.offsetNode ?? range?.startContainer;
	const offset = caret?.offset ?? range?.startOffset;
	if (!node || offset === undefined || !cell.contains(node)) return undefined;

	if (node.nodeType === Node.TEXT_NODE) {
		const source = sourceRanges.get(node);
		if (!source) return undefined;
		// A single escaped character spans both the backslash and the character.
		return offset === node.nodeValue!.length ? source.to : source.from + offset;
	}
	const next = node.childNodes[offset];
	return next ? sourceRanges.get(next)?.from : sourceRanges.get(node.lastChild ?? node)?.to;
};

const literalToken = new RegExp([cellBreakPattern.source, /\\\|/.source].join('|'), 'gi');

const renderInlineMarkdown = (parent: HTMLElement, text: string, state?: EditorState) => {
	parent.replaceChildren();
	if (!text) return;
	const doc = parent.ownerDocument;
	const tree = cellParser(state?.facet(editorSettingsFacet) ?? null).parse(text);

	const appendText = (target: HTMLElement, from: number, to: number) => {
		if (from === to) return;
		const node = target.appendChild(doc.createTextNode(text.slice(from, to)));
		sourceRanges.set(node, { from, to });
	};

	// Table breaks and escaped pipes also occur inside literal code spans.
	const appendLiteral = (target: HTMLElement, from: number, to: number) => {
		let pos = from;
		for (const match of text.slice(from, to).matchAll(literalToken)) {
			const start = from + match.index;
			appendText(target, pos, start);
			pos = start + match[0].length;
			const token = match[0] === '\\|' ? doc.createTextNode('|') : doc.createElement('br');
			sourceRanges.set(target.appendChild(token), { from: start, to: pos });
		}
		appendText(target, pos, to);
	};

	// Only create known elements. All other input, including arbitrary HTML,
	// stays in text nodes. The only user-supplied attribute is the link URL.
	const render = (target: HTMLElement, node: SyntaxNode) => {
		if (node.name === 'Document' || node.name === 'Paragraph') {
			renderChildren(target, node, node.from, node.to);
			return;
		}
		if (node.name === 'Escape') {
			const escaped = target.appendChild(doc.createTextNode(text.slice(node.from + 1, node.to)));
			sourceRanges.set(escaped, { from: node.from, to: node.to });
			return;
		}

		const wrapper = wrappers.get(node.name);
		if (!wrapper || !node.firstChild || !node.lastChild) {
			appendLiteral(target, node.from, node.to);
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
				appendLiteral(target, node.from, node.to);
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
			appendLiteral(element, from, to);
		} else {
			renderChildren(element, node, from, to);
		}
		sourceRanges.set(target.appendChild(element), { from: node.from, to: node.to });
	};

	// Lezer leaves plain text in the gaps between syntax nodes.
	const renderChildren = (target: HTMLElement, node: SyntaxNode, from: number, to: number) => {
		let pos = from;
		for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
			if (child.from < from) continue;
			appendText(target, pos, child.from);
			render(target, child);
			pos = child.to;
		}
		appendText(target, pos, to);
	};

	render(parent, tree.topNode);
};

export default renderInlineMarkdown;
