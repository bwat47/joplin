import sanitizeHtml from '../../../../ProseMirror/utils/sanitizeHtml';

// HTML-escape a string so captured cell text can be safely embedded into the
// HTML fragment we hand to DOMPurify. DOMPurify is the actual safety net for
// tag/attribute/URL filtering; this just keeps angle brackets and quotes in
// the input from being interpreted as markup at all.
const escapeHtml = (s: string): string => {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
};

// Render a small subset of inline markdown into DOM children appended to
// `parent`. Supports: **bold**, *italic* / _italic_, `code`, ~~strike~~,
// [label](url), and literal <br> as a line break. Escaped pipes (\|) are
// shown as plain |. The assembled HTML is run through DOMPurify before
// insertion, so unsafe URL schemes (javascript:, data:, ...) and any tags
// or attributes that slipped through the regex are removed.
// Wrapper contents recurse so nested markup works (**[label](url)** is a bold
// link). Code spans do not: their contents are literal in markdown.
const inlineMarkdownToHtml = (segment: string): string => {
	// Single regex with alternatives, scanned left-to-right. Each branch
	// captures its inner content. Single * and _ emphasis use word-
	// boundary guards so identifiers like `foo_bar_baz` or `a*b*c` are
	// not rendered as emphasis.
	const re = /\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|(?<![A-Za-z0-9])\*([^*]+)\*(?![A-Za-z0-9])|(?<![A-Za-z0-9])_([^_]+)_(?![A-Za-z0-9])|`([^`]+)`|~~([\s\S]+?)~~|\[([^\]]*)\]\(([^)\s]+)\)/g;
	const parts: string[] = [];
	let lastIdx = 0;
	let m: RegExpExecArray | null;
	while ((m = re.exec(segment)) !== null) {
		if (m.index > lastIdx) {
			parts.push(escapeHtml(segment.slice(lastIdx, m.index)));
		}
		if (m[1] !== undefined || m[2] !== undefined) {
			parts.push(`<strong>${inlineMarkdownToHtml((m[1] ?? m[2])!)}</strong>`);
		} else if (m[3] !== undefined || m[4] !== undefined) {
			parts.push(`<em>${inlineMarkdownToHtml((m[3] ?? m[4])!)}</em>`);
		} else if (m[5] !== undefined) {
			parts.push(`<code>${escapeHtml(m[5])}</code>`);
		} else if (m[6] !== undefined) {
			parts.push(`<del>${inlineMarkdownToHtml(m[6])}</del>`);
		} else {
			parts.push(`<a href="${escapeHtml(m[8]!)}">${inlineMarkdownToHtml(m[7]!)}</a>`);
		}
		lastIdx = m.index + m[0].length;
	}
	if (lastIdx < segment.length) {
		parts.push(escapeHtml(segment.slice(lastIdx)));
	}
	return parts.join('');
};

const renderInlineMarkdown = (parent: HTMLElement, text: string) => {
	// Normalise: escaped pipes → |, and split on literal <br> for soft breaks.
	const normalised = text.replace(/\\\|/g, '|');
	const html = normalised
		.split(/<br\s*\/?>/i)
		.map(inlineMarkdownToHtml)
		.join('<br>');
	parent.innerHTML = sanitizeHtml(html);
};

export default renderInlineMarkdown;
