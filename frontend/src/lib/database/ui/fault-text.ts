// A fault in words, for a cell, a row and a database just made alike. Apart from the view, so that the page's editor,
// which makes databases too, does not load a whole view for a sentence.

import * as m from '#lib/paraglide/messages.js';
import type { Fault } from '../rows-api';

export function faultText(fault: Fault): string {
	switch (fault) {
		case 'unsent':
			return m.db_fault_unsent();
		case 'signed-out':
			return m.db_fault_signed_out();
		case 'locked':
			return m.db_fault_locked();
		case 'trashed':
			return m.db_fault_trashed();
		case 'gone':
			return m.db_fault_gone();
		case 'full':
			return m.db_fault_full();
		case 'invalid':
			return m.db_fault_invalid();
		case 'too-long':
			return m.db_fault_too_long();
		case 'refused':
			return m.db_fault_refused();
	}
}
