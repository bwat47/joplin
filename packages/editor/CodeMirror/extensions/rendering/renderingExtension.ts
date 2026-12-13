import inlineRenderingExtensions from './inlineRenderingExtensions';
import replaceBulletLists from './replaceBulletLists';
import replaceCheckboxes from './replaceCheckboxes';
import replaceDividers from './replaceDividers';
import renderTables from './renderTables';
import { RenderedContentContext } from './types';

export default (context: RenderedContentContext, tableEditingEnabled = true) => {
	return [
		replaceCheckboxes,
		replaceBulletLists,
		inlineRenderingExtensions,
		replaceDividers,
		...(tableEditingEnabled ? [renderTables(context)] : []),
	];
};
