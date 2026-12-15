import { SyntaxNodeRef } from '@lezer/common';
import htmlNodeInfo, { HtmlSource } from '../../../utils/htmlNodeInfo';

type TagName = 'sub' | 'sup' | 'strike' | 'span';

interface OpenTag {
	tagName: TagName;
	from: number;
	to: number;
	color: string | undefined;
}

interface InlineHtml {
	tagName: TagName;
	color: string | undefined;
	from: number;
	to: number;
	contentFrom: number;
	contentTo: number;
}

// Only a foreground color can be carried over from user-supplied attributes.
const spanColor = (style: string) => {
	return style.match(/(?:^|;)\s*color:\s*(#?[a-z0-9]+|rgba?\([0-9., ]+\))\s*(?:;|$)/i)?.[1];
};

// Markdown parses opening and closing tags as siblings. Pair each sibling list
// once, including misses, since both decorations query each end of a pair.
const matches = new WeakMap<HtmlSource, Map<number, InlineHtml | null>>();
const inlineHtml = (node: SyntaxNodeRef, source: HtmlSource) => {
	if (node.name !== 'HTMLTag') return null;
	let pairs = matches.get(source);
	if (!pairs) {
		pairs = new Map();
		matches.set(source, pairs);
	}
	const cached = pairs.get(node.from);
	if (cached !== undefined) return cached;

	const stack: OpenTag[] = [];
	for (let tag = node.node.parent?.firstChild; tag; tag = tag.nextSibling) {
		if (tag.name !== 'HTMLTag') continue;
		pairs.set(tag.from, null);
		const info = htmlNodeInfo(tag, source);
		if (!info) continue;
		const tagName = info.tagName()?.toLowerCase();
		if (tagName !== 'sub' && tagName !== 'sup' && tagName !== 'strike' && tagName !== 'span') continue;
		if (info.opening) {
			if (info.closing || source.sliceDoc(tag.to - 2, tag.to) === '/>') continue;
			const color = tagName === 'span' ? spanColor(info.getAttr('style') ?? '') : undefined;
			stack.push({ tagName, from: tag.from, to: tag.to, color });
		} else if (info.closing) {
			const top = stack[stack.length - 1];
			if (!top) continue;
			if (top.tagName !== tagName) {
				// Crossing tags invalidate the mismatched frames; a stray closing tag with no opener is ignored.
				let matchIndex = stack.length - 1;
				while (matchIndex >= 0 && stack[matchIndex].tagName !== tagName) matchIndex--;
				if (matchIndex >= 0) stack.length = matchIndex;
				continue;
			}
			const open = stack.pop()!;
			if (!source.sliceDoc(open.to, tag.from).trim()) continue;
			const pair = { tagName: open.tagName, color: open.color, from: open.from, to: tag.to, contentFrom: open.to, contentTo: tag.from };
			pairs.set(open.from, pair);
			pairs.set(tag.from, pair);
		}
	}
	return pairs.get(node.from) ?? null;
};

export default inlineHtml;
