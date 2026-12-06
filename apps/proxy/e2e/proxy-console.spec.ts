import { expect, test } from '@playwright/test';
import { resetMock, startMockProxy, type MockProxy } from './harness';
import { openSettingsPage, openWorkbenchPane } from './langs';

let mock: MockProxy;

test.beforeAll(async () => {
  mock = await startMockProxy();
});

test.afterEach(() => {
  resetMock(mock);
});

test.afterAll(async () => {
  await mock.server.close();
});

test.describe('CWS Proxy console', () => {
  test('given no logs, when Console is visible, then the waiting copy is shown without clipping', async ({
    page,
  }) => {
    await page.goto(mock.server.url);
    await openWorkbenchPane(page, 'console');
    await expect(page.getByTestId('proxy-logs')).toContainText('Waiting for the host');
    await expect(page.getByTestId('log-badge')).toBeHidden();
  });

  test('given mixed log lines and APDU frames, when filters, semantic decode, search, and Settings display controls are used, then visible logs update', async ({
    page,
  }) => {
    await page.goto(mock.server.url);
    mock.bus.log('ble => 10b 0500000005b001000000');
    mock.bus.log('hid <= apdu cla=e0 ins=04');
    mock.bus.log('THP cid 7');
    mock.bus.log('fail gadget busy');
    await expect(page.getByTestId('log-badge')).toHaveText('4');
    await openWorkbenchPane(page, 'console');
    await expect(page.getByTestId('proxy-logs')).toContainText('GET_APP_AND_VERSION');

    await page.getByTestId('log-filter-ble').click();
    await expect(page.getByTestId('proxy-logs')).toContainText('GET_APP_AND_VERSION');
    await expect(page.getByTestId('proxy-logs')).not.toContainText('SIGN_TX');
    await page.getByTestId('log-filter-hid').click();
    await expect(page.getByTestId('proxy-logs')).toContainText('SIGN_TX');
    await page.getByTestId('log-filter-gatt').click();
    await expect(page.getByTestId('proxy-logs')).toContainText('THP cid 7');
    await page.getByTestId('log-filter-error').click();
    await expect(page.getByTestId('proxy-logs')).toContainText('fail gadget');
    await page.getByTestId('log-filter-all').click();

    await page.getByTestId('log-decode').click();
    await expect(page.getByTestId('proxy-logs')).not.toContainText('GET_APP_AND_VERSION');
    await page.getByTestId('log-decode').click();
    await expect(page.getByTestId('proxy-logs')).toContainText('GET_APP_AND_VERSION');

    await page.getByTestId('log-search').fill('050000');
    await expect(page.getByTestId('log-count')).not.toHaveText('0/0');
    await page.getByTestId('log-case').click();
    await page.getByTestId('log-regex').click();

    await openSettingsPage(page);
    await page.getByTestId('log-wrap').click();
    await page.getByTestId('log-follow').click();
    await page.getByTestId('log-font-up').click();
    await page.getByTestId('log-font-down').click();
    await openWorkbenchPane(page, 'console');
  });

  test('given logs, when Clear is tapped, then the list returns to waiting', async ({ page }) => {
    await page.goto(mock.server.url);
    mock.bus.log('ble scan found');
    await openWorkbenchPane(page, 'console');
    await page.getByTestId('log-clear').click();
    await expect(page.getByTestId('proxy-logs')).toContainText('Waiting for the host');
    await expect(page.getByTestId('log-badge')).toBeHidden();
  });
});
