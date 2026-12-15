// The categories, in their order of precedence: when two find something for the same item, the earlier one wins (flow.ts). This order is
// the order the app always settled items in, so a statement gets the same suggestions as before the graph was split by category.
import { bills } from './bills.ts';
import { duplicate } from './duplicate.ts';
import type { Category } from './kit.ts';
import { part } from './part.ts';
import { pending } from './pending.ts';
import { tie } from './tie.ts';
import { typo } from './typo.ts';
import { unrecorded } from './unrecorded.ts';

export const CATEGORIES: Category[] = [tie, typo, bills, part, unrecorded, duplicate, pending];
