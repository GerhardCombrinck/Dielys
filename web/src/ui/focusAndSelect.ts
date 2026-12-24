/**
 * A `ref` for a rename field that replaces the thing just clicked: puts the
 * cursor in it with the old name selected, so typing replaces it and Enter,
 * Escape and clicking away all work at once. Without it the click's focus dies
 * with the button it landed on, and the field sits there until clicked again,
 * with nothing to blur and so nothing to close it.
 *
 * A ref rather than `autoFocus`: the field appears because of a click, long
 * after the page loaded, which is the case the attribute's a11y warning is not
 * about. React calls a ref with `null` on unmount; that is the `?.`.
 */
export function focusAndSelect(field: HTMLInputElement | null): void {
  field?.focus();
  field?.select();
}
