import { EditorState } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import { SyntaxNodeRef } from '@lezer/common';
import inlineHtml from './utils/inlineHtml';
import makeHideReplaceExtension from './utils/makeHideReplaceExtension';
import makeInlineReplaceExtension from './utils/makeInlineReplaceExtension';

const selectionTouchesTag = (node: SyntaxNodeRef, state: EditorState) => {
	const pair = inlineHtml(node, state);
	const selection = state.selection.main;
	return !!pair && selection.from <= pair.to && selection.to >= pair.from;
};

const hideTags = makeHideReplaceExtension({
	getRevealStrategy: selectionTouchesTag,
	shouldHide: (node, state) => !!inlineHtml(node, state),
	getSelectionOwner: inlineHtml,
});

const styleContent = makeInlineReplaceExtension({
	getRevealStrategy: selectionTouchesTag,
	createDecoration: (node, state) => {
		const pair = inlineHtml(node, state);
		if (!pair || node.from !== pair.from) return null;
		return Decoration.mark({
			tagName: pair.tagName,
			attributes: pair.color ? { style: `color: ${pair.color};` } : undefined,
		});
	},
	getDecorationRange: (node, state) => {
		const pair = inlineHtml(node, state);
		return pair ? [pair.contentFrom, pair.contentTo] : null;
	},
});

export default [hideTags, styleContent];
