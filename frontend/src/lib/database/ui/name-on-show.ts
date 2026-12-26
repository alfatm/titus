// Databases just made from the slash menu: their block takes the focus into the database's name once it can be named,
// as offidia's does, so a member types the name at once. Asked for before the block is placed, taken once.

const naming = new Set<string>();

/** The block that next shows database `id` in a state to be named takes the focus into its name. */
export function nameOnShow(id: string): void {
	naming.add(id);
}

/** Whether database `id`'s block should take the focus into its name; true once, the ask then forgotten. */
export function takeNaming(id: string): boolean {
	return naming.delete(id);
}
