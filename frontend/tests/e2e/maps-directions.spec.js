// @ts-check
import { test, expect } from 'playwright/test';

/**
 * The clinic's address opens Google Maps at the clinic. [1.174.0]
 *
 * The footer and the header's Contact Us showed the address as plain text, and About's "Get
 * directions" searched Maps for the address. All three now open one link (lib/clinic.js
 * directionsUrl): the clinic's own pin when CLINIC_MAPS_URL / mapsUrl is set, else a search for the
 * clinic's name and address. Whole row, new tab, said to a screen reader, and the address wraps.
 */

const opensMaps = async (link) => {
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
  await expect(link).toHaveAttribute('rel', /noreferrer/);
  await expect(link).toContainText('(opens Google Maps in a new tab)');
  const href = await link.getAttribute('href');
  expect(href).toMatch(/^https:\/\/(www\.google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.)/);
  return href;
};

test('the footer, Contact Us and Get directions open the same Maps link', async ({ page }) => {
  await page.goto('/');
  const footer = page.getByTestId('footer-address');
  await footer.scrollIntoViewIfNeeded();
  const fromFooter = await opensMaps(footer);
  // The pin icon is inside the link: the whole row is the target.
  expect(await footer.locator('svg').count()).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Contact Us' }).click();
  const fromPopover = await opensMaps(page.getByTestId('contact-address'));

  await page.goto('/');
  const burger = page.getByRole('button', { name: 'Open menu' });
  if (await burger.isVisible()) {
    await burger.click();
    await page.getByTestId('public-menu').getByRole('button', { name: 'About Us', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'About Us', exact: true }).first().click();
  }
  const directions = page.getByRole('link', { name: /Get directions/ });
  await directions.scrollIntoViewIfNeeded();
  const fromAbout = await directions.getAttribute('href');

  expect(fromPopover, 'Contact Us agrees with the footer').toBe(fromFooter);
  expect(fromAbout, 'About agrees with the footer').toBe(fromFooter);
});

test.describe('on a 320 px phone', () => {
  test.use({ viewport: { width: 320, height: 700 } });

  test('the address wraps and is never cut short', async ({ page }) => {
    await page.goto('/');
    const footer = page.getByTestId('footer-address');
    await footer.scrollIntoViewIfNeeded();
    const clipped = await footer.evaluate((a) => {
      const text = a.querySelector('span');
      const style = getComputedStyle(text);
      return { ellipsis: style.textOverflow === 'ellipsis', overflow: text.scrollWidth > text.clientWidth + 1, right: a.getBoundingClientRect().right };
    });
    expect(clipped.ellipsis).toBe(false);
    expect(clipped.overflow).toBe(false);
    expect(clipped.right).toBeLessThanOrEqual(320);
  });
});
