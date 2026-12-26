// The words of rollups (D-061): what each works out, and why one shows nothing, in the reader's language. The model
// keeps keys; only this file words them.

import * as m from '#lib/paraglide/messages.js';
import type { RollupFault } from '../rollup';
import type { RollupCalc } from '../types';
import { calcLabel } from './labels';

/** What a rollup works out, as its menu offers it. */
export function rollupCalcLabel(calc: RollupCalc): string {
	switch (calc) {
		case 'show':
			return m.db_rollup_show();
		case 'show_unique':
			return m.db_rollup_show_unique();
		case 'percent_done':
			return m.db_rollup_percent_done();
		default:
			return calcLabel(calc).full;
	}
}

const FAULT_WORDS: Readonly<Record<RollupFault, () => string>> = {
	choose_relation: m.db_rollup_choose_relation,
	relation_gone: m.db_rollup_relation_gone,
	unlinked: m.db_related_unlinked,
	choose_of: m.db_rollup_choose_of,
	of_gone: m.db_rollup_of_gone,
	of_rollup: m.db_rollup_of_rollup,
	of_relations: m.db_rollup_of_relations,
	of_broken: m.db_rollup_of_broken,
	calc: m.db_rollup_calc_unfit,
	trashed: m.db_related_trashed,
	refused: m.db_related_refused,
	gone: m.db_related_gone
};

/** Why a rollup shows nothing, in one sentence. */
export function rollupFaultText(fault: RollupFault): string {
	return FAULT_WORDS[fault]();
}
