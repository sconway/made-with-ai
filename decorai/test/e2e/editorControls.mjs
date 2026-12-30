/**
 * Getting to the floor plan editor's controls the way a person does. Many of them are in a
 * menu or a panel, and which one depends on the screen: on a phone, More has the rest.
 */
const OPENED_BY = {
  'plan-menu': 'plan-menu-btn',
  'render-menu': 'layout-render-btn',
  'export-menu': 'layout-export-btn',
  'layout-options-panel': 'layout-options-toggle',
  'furniture-panel': 'furniture-sheet-toggle',
};

/** The control, on screen: whatever it is inside gets opened first. */
export async function reach(page, selector) {
  const control = page.locator(selector).first();
  if (await control.isVisible()) return control;
  const inside = await control.evaluate((el, ids) => ids.find((id) => el.closest(`#${id}`) && el.id !== id), Object.keys(OPENED_BY));
  if (inside) await press(page, `#${OPENED_BY[inside]}`);
  await control.waitFor({ state: 'visible' });
  return control;
}

export async function press(page, selector) {
  const row = page.locator(`#more-menu [data-press="${selector.slice(1)}"]`);
  if (!(await page.locator(selector).first().isVisible()) && await row.count() && await page.locator('#more-menu-btn').isVisible()) {
    await page.locator('#more-menu-btn').click();
    await row.click();
    return;
  }
  await (await reach(page, selector)).click();
}

/** Back from View and settings to the tools. */
export async function leaveSettings(page) {
  if (await page.locator('#layout-options-panel').isHidden()) return;
  const back = page.locator('#layout-options-back');
  if (await back.isVisible()) await back.click();
  else await page.keyboard.press('Escape');
  await page.locator('#layout-options-panel').waitFor({ state: 'hidden' });
}

export async function setUnit(page, unit) {
  await (await reach(page, '#unit-select')).selectOption(unit);
  await leaveSettings(page);
}

/** Something in View and settings, then back to the tools. */
export async function pressSetting(page, selector) {
  await press(page, selector);
  await leaveSettings(page);
}

export async function rename(page, text) {
  await press(page, '#plan-rename-btn');
  const name = page.locator('#layout-name-display');
  await name.fill(text);
  await name.blur(); // Enter saves as well
}

/** Answers the window that asks for a name. */
export async function giveName(page, text) {
  const asking = page.locator('#text-modal');
  await asking.locator('input').fill(text);
  await asking.locator('.primary-btn').click();
  await asking.waitFor({ state: 'detached' });
}

/** A slider, box or field in View and settings, changed and left. */
export async function setting(page, selector, change) {
  await change(await reach(page, selector));
  await leaveSettings(page);
}

/** The tools for what is picked: on a phone they start folded away. */
export async function openEditing(page) {
  const more = page.locator('[data-inspector-edit]:visible').first();
  if (await more.count() && await more.getAttribute('aria-expanded') !== 'true') await more.click();
}
